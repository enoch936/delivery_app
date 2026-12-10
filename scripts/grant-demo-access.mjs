import { readFileSync } from "node:fs";
import pg from "pg";

function resolveDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  for (const file of [".env", "services/api/.env"]) {
    try {
      const line = readFileSync(file, "utf8")
        .split(/\r?\n/)
        .find((entry) => entry.startsWith("DATABASE_URL="));
      if (line) return line.slice("DATABASE_URL=".length).trim().replace(/^["']|["']$/g, "");
    } catch {
      // Try the next file.
    }
  }
  return null;
}

const databaseUrl = resolveDatabaseUrl();
if (!databaseUrl) {
  console.error("DATABASE_URL is required.");
  process.exit(1);
}

const phoneE164 = process.env.DEMO_PHONE_E164 ?? "+251918184887";
const merchantSlugs = (process.env.DEMO_MERCHANT_SLUGS ?? "sunrise-kitchen,harvest-grocery")
  .split(",")
  .map((slug) => slug.trim())
  .filter(Boolean);

const client = new pg.Client({
  connectionString: databaseUrl,
  ssl: databaseUrl.includes("sslmode=require") ? { rejectUnauthorized: false } : undefined
});
await client.connect();
try {
  await client.query("BEGIN");
  const user = await client.query("SELECT id FROM users WHERE phone_e164 = $1", [phoneE164]);
  const userId = user.rows[0]?.id;
  if (!userId) {
    await client.query("ROLLBACK");
    console.error(`No user for ${phoneE164}. Sign in once with OTP, then rerun this script.`);
    process.exit(1);
  }
  for (const role of ["customer", "merchant_staff", "admin"]) {
    await client.query(
      "INSERT INTO user_role_assignments (user_id, role) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [userId, role]
    );
  }
  for (const slug of merchantSlugs) {
    const merchant = await client.query("SELECT id FROM merchants WHERE slug = $1", [slug]);
    const merchantId = merchant.rows[0]?.id;
    if (!merchantId) throw new Error(`Unknown merchant slug: ${slug}`);
    await client.query(
      `INSERT INTO merchant_members (user_id, merchant_id, role, is_active)
       VALUES ($1, $2, 'owner', true)
       ON CONFLICT (user_id, merchant_id) DO UPDATE
       SET role = 'owner', is_active = true, updated_at = now()`,
      [userId, merchantId]
    );
  }
  await client.query("COMMIT");
  const roles = await client.query("SELECT role FROM user_role_assignments WHERE user_id = $1 ORDER BY role", [userId]);
  const members = await client.query(
    `SELECT m.slug, mm.role, mm.is_active
     FROM merchant_members mm JOIN merchants m ON m.id = mm.merchant_id
     WHERE mm.user_id = $1 ORDER BY m.slug`,
    [userId]
  );
  console.log(`Granted demo access to ${phoneE164}`);
  console.log(`Roles: ${roles.rows.map((row) => row.role).join(", ")}`);
  console.log(`Merchants: ${members.rows.map((row) => `${row.slug} (${row.role})`).join(", ")}`);
} catch (error) {
  await client.query("ROLLBACK").catch(() => undefined);
  throw error;
} finally {
  await client.end();
}
