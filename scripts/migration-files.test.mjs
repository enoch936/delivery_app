import assert from "node:assert/strict";
import test from "node:test";
import { listMigrationFiles, migrationBaselineFiles, migrationChecksum, pendingMigrations, validateMigrationPrefix } from "./migration-files.mjs";

test("migration ordering uses complete names for duplicate numeric prefixes", () => {
  assert.deepEqual(listMigrationFiles([
    "notes.txt",
    "0029_business_phase3.sql",
    "0029_business_fleet.sql",
    "0040_b2b_relationships_skeleton.sql",
    "0041_qr_pickup_checkout.sql",
    "0029_business_fleet.sql"
  ]), [
    "0029_business_fleet.sql",
    "0029_business_phase3.sql",
    "0040_b2b_relationships_skeleton.sql",
    "0041_qr_pickup_checkout.sql"
  ]);
});

test("baseline includes every sorted migration through the full filename", () => {
  const files = ["0030.sql", "0029_business_phase3.sql", "0029_business_fleet.sql", "0031.sql"];
  assert.deepEqual(migrationBaselineFiles(files, "0029_business_phase3.sql"), [
    "0029_business_fleet.sql",
    "0029_business_phase3.sql"
  ]);
  assert.throws(() => migrationBaselineFiles(files, "0029"), /not present/);
});

test("checksum is stable and changes with migration contents", () => {
  assert.equal(migrationChecksum("SELECT 1;"), migrationChecksum("SELECT 1;"));
  assert.notEqual(migrationChecksum("SELECT 1;"), migrationChecksum("SELECT 2;"));
});

test("single migration mode requires every prior migration to be recorded", () => {
  const files = ["0001_core.sql", "0029_business_fleet.sql", "0029_business_phase3.sql"];
  assert.throws(() => pendingMigrations(files, ["0001_core.sql"], "0029_business_phase3.sql"), /0029_business_fleet.sql/);
  assert.deepEqual(pendingMigrations(files, ["0001_core.sql", "0029_business_fleet.sql"], "0029_business_phase3.sql"), ["0029_business_phase3.sql"]);
  assert.deepEqual(pendingMigrations(files, files, "0029_business_phase3.sql"), []);
});

test("ledger must be a contiguous prefix of the migration chain", () => {
  const files = ["0001_core.sql", "0002_identity.sql", "0003_catalog.sql"];
  assert.doesNotThrow(() => validateMigrationPrefix(files, ["0001_core.sql", "0002_identity.sql"]));
  assert.throws(() => validateMigrationPrefix(files, ["0001_core.sql", "0003_catalog.sql"]), /not a contiguous prefix/);
  assert.throws(() => validateMigrationPrefix(files, ["0099_missing.sql"]), /missing from the repository/);
});
