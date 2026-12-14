import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";
import { listMigrationFiles, migrationBaselineFiles, migrationChecksum, pendingMigrations, validateMigrationPrefix } from "./migration-files.mjs";

const folder = process.argv[2];
const args = process.argv.slice(3);
const local = args.includes("--local");
const planOnly = args.includes("--plan");
const baselineIndex = args.indexOf("--baseline");
const onlyIndex = args.indexOf("--only");
const baselineName = baselineIndex >= 0 ? args[baselineIndex + 1] : undefined;
const onlyName = onlyIndex >= 0 ? args[onlyIndex + 1] : undefined;
const usage = "Usage: node scripts/apply-sql.mjs <migrations|seeds> [--local] [--plan] [--baseline <verified-file>] [--only <file>]";

if (!folder || !["migrations", "seeds"].includes(folder)) {
  console.error(usage);
  process.exit(1);
}
if ((baselineIndex >= 0 && !baselineName) || (onlyIndex >= 0 && !onlyName) || (baselineName && onlyName)) {
  console.error(`${usage}\n--baseline and --only each require a filename and cannot be combined.`);
  process.exit(1);
}
if (folder === "seeds" && (baselineName || onlyName || planOnly)) {
  console.error("Migration tracking options apply only to the migrations folder.");
  process.exit(1);
}

const databaseUrl = local
  ? "postgresql://delivery_app:delivery_app@127.0.0.1:5433/delivery_app"
  : process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL_UNPOOLED (preferred) or DATABASE_URL is required. Use --local for the Docker Compose development database.");
  process.exit(1);
}
if (!local) {
  const hostname = new URL(databaseUrl).hostname.toLowerCase();
  if (hostname.includes("-pooler.")) {
    console.error("Schema migrations require a direct database connection. Set DATABASE_URL_UNPOOLED instead of a pooled DATABASE_URL.");
    process.exit(1);
  }
}

const directory = join(process.cwd(), "infrastructure", "postgres", folder);
const entries = await readdir(directory);
const files = folder === "migrations"
  ? listMigrationFiles(entries)
  : entries.filter((file) => file.endsWith(".sql")).sort();
const client = new pg.Client({
  connectionString: databaseUrl,
  ssl: !local && databaseUrl.includes("sslmode=require") ? { rejectUnauthorized: false } : undefined,
  application_name: "delivery-app-migration-runner"
});

await client.connect();
let lockAcquired = false;
try {
  if (folder === "seeds") {
    for (const file of files) {
      const sql = await readFile(join(directory, file), "utf8");
      process.stdout.write(`Applying ${folder}/${file}... `);
      await client.query(sql);
      console.log("ok");
    }
  } else {
    await client.query("SET search_path TO public");
    await client.query("SELECT pg_advisory_lock(hashtext('delivery-app-schema-migrations'))");
    lockAcquired = true;

    const tablesResult = await client.query(
      `SELECT EXISTS (
         SELECT 1
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
           AND c.relname <> 'app_schema_migrations'
           AND NOT EXISTS (
             SELECT 1 FROM pg_depend d
             WHERE d.objid = c.oid AND d.deptype = 'e'
           )
       ) AS has_application_tables`
    );
    const hasApplicationTables = tablesResult.rows[0]?.has_application_tables ?? false;
    const ledgerResult = await client.query("SELECT to_regclass('public.app_schema_migrations') IS NOT NULL AS is_ledger_present");
    const ledgerExists = ledgerResult.rows[0]?.is_ledger_present ?? false;

    if (baselineName) {
      if (ledgerExists) throw new Error("A migration ledger already exists; refusing to baseline over it.");
      if (!hasApplicationTables) throw new Error("The database has no application tables. Run the full migration chain instead of baselining.");
      const baselineFiles = migrationBaselineFiles(files, baselineName);
      if (planOnly) {
        console.log(`Would record ${baselineFiles.length} migrations as already applied through ${baselineName}.`);
      } else {
        console.warn("Baseline mode records existing schema as applied; it does not execute migration SQL.");
        console.warn(`Recording ${baselineFiles.length} migration files through ${baselineName}. Verify this exact schema on a restored clone before continuing.`);
        await client.query("BEGIN");
        try {
          await createLedger(client);
          for (const file of baselineFiles) {
            const sql = await readFile(join(directory, file), "utf8");
            await client.query(
            `INSERT INTO public.app_schema_migrations (migration_name, sha256, state, applied_at)
               VALUES ($1, $2, 'applied', now())`,
              [file, migrationChecksum(sql)]
            );
          }
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK").catch(() => undefined);
          throw error;
        }
        console.log(`Baseline recorded through ${baselineName}.`);
      }
    } else {
      if (!ledgerExists && hasApplicationTables) {
        throw new Error("This database already has application tables but no migration ledger. Inspect a restored clone, then run with --baseline <verified-file>; migrations will not be replayed automatically.");
      }
      if (!ledgerExists && planOnly) {
        if (onlyName) throw new Error("--only requires an existing migration ledger; run the complete chain on a fresh database.");
        console.log(`Fresh database: ${files.length} migrations would be applied in filename order.`);
      } else {
        if (!ledgerExists && onlyName) throw new Error("--only requires an existing migration ledger; run the complete chain on a fresh database.");
        if (!ledgerExists) await createLedger(client);
        const rows = await client.query(
          "SELECT migration_name, sha256, state FROM public.app_schema_migrations ORDER BY migration_name"
        );
        const applied = new Set();
        for (const row of rows.rows) {
          if (row.state !== "applied") {
            throw new Error(`Migration ${row.migration_name} is marked ${row.state}; inspect the database before retrying.`);
          }
          const current = await readFile(join(directory, row.migration_name), "utf8").catch(() => null);
          if (current === null) throw new Error(`Recorded migration ${row.migration_name} is missing from the repository.`);
          if (migrationChecksum(current) !== row.sha256) throw new Error(`Recorded migration ${row.migration_name} has changed; add a forward-only migration instead.`);
          applied.add(row.migration_name);
        }

        validateMigrationPrefix(files, applied);
        const pending = pendingMigrations(files, applied, onlyName);
        if (planOnly) {
          console.log(pending.length ? `Pending migrations:\n${pending.map((file) => `  ${file}`).join("\n")}` : "No pending migrations.");
        } else {
          for (const file of pending) await applyMigration(client, directory, file);
          console.log(pending.length ? `Applied ${pending.length} migration(s).` : "No pending migrations.");
        }
      }
    }
  }
} finally {
  if (lockAcquired) await client.query("SELECT pg_advisory_unlock(hashtext('delivery-app-schema-migrations'))").catch(() => undefined);
  await client.end();
}

async function createLedger(database) {
  await database.query(`
    CREATE TABLE public.app_schema_migrations (
      migration_name text PRIMARY KEY,
      sha256 char(64) NOT NULL,
      state text NOT NULL CHECK (state IN ('running', 'applied', 'failed')),
      started_at timestamptz NOT NULL DEFAULT now(),
      applied_at timestamptz,
      CHECK ((state = 'applied') = (applied_at IS NOT NULL))
    )
  `);
}

async function applyMigration(database, migrationDirectory, file) {
  const sql = await readFile(join(migrationDirectory, file), "utf8");
  const sha256 = migrationChecksum(sql);
  await database.query(
    "INSERT INTO public.app_schema_migrations (migration_name, sha256, state) VALUES ($1, $2, 'running')",
    [file, sha256]
  );
  process.stdout.write(`Applying migrations/${file}... `);
  try {
    await database.query(sql);
    await database.query(
      "UPDATE public.app_schema_migrations SET state = 'applied', applied_at = now() WHERE migration_name = $1",
      [file]
    );
    console.log("ok");
  } catch (error) {
    await database.query("ROLLBACK").catch(() => undefined);
    await database.query(
      "UPDATE public.app_schema_migrations SET state = 'failed' WHERE migration_name = $1",
      [file]
    ).catch(() => undefined);
    throw error;
  }
}
