import { spawnSync } from "node:child_process";
import { basename, isAbsolute, relative, resolve } from "node:path";

const suppliedPath = process.argv[2];
if (!suppliedPath) {
  console.error("Usage: node scripts/apply-one-sql.mjs <path-to-migration-sql>");
  process.exit(1);
}

const migrationDirectory = resolve(process.cwd(), "infrastructure", "postgres", "migrations");
const targetPath = resolve(process.cwd(), suppliedPath);
const pathFromMigrations = relative(migrationDirectory, targetPath);
if (isAbsolute(pathFromMigrations) || pathFromMigrations.startsWith("..")) {
  console.error("Only files inside infrastructure/postgres/migrations can use this command.");
  process.exit(1);
}

const result = spawnSync(process.execPath, [
  resolve(process.cwd(), "scripts", "apply-sql.mjs"),
  "migrations",
  "--only",
  basename(targetPath)
], { stdio: "inherit", env: process.env });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
