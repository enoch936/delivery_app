import { createHash } from "node:crypto";

export function listMigrationFiles(files) {
  return [...new Set(files.filter((file) => /^\d+_[a-z0-9][a-z0-9_-]*\.sql$/i.test(file)))]
    .sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
}

export function migrationChecksum(sql) {
  return createHash("sha256").update(sql, "utf8").digest("hex");
}

export function migrationBaselineFiles(files, baselineName) {
  const migrations = listMigrationFiles(files);
  if (!migrations.includes(baselineName)) {
    throw new Error(`Baseline migration '${baselineName}' is not present in the migrations directory.`);
  }
  return migrations.filter((file) => file <= baselineName);
}

export function pendingMigrations(files, appliedNames, onlyName) {
  const migrations = listMigrationFiles(files);
  if (onlyName && !migrations.includes(onlyName)) {
    throw new Error(`Migration '${onlyName}' is not present in the migrations directory.`);
  }
  const applied = new Set(appliedNames);
  if (onlyName) {
    const index = migrations.indexOf(onlyName);
    const prerequisites = migrations.slice(0, index).filter((file) => !applied.has(file));
    if (prerequisites.length > 0) {
      throw new Error(`Cannot run '${onlyName}' before earlier migrations are recorded as applied: ${prerequisites.join(", ")}`);
    }
    return applied.has(onlyName) ? [] : [onlyName];
  }
  return migrations.filter((file) => !applied.has(file));
}

export function validateMigrationPrefix(files, appliedNames) {
  const migrations = listMigrationFiles(files);
  const applied = new Set(appliedNames);
  const unknown = [...applied].filter((file) => !migrations.includes(file));
  if (unknown.length > 0) {
    throw new Error(`Applied migration ledger contains files missing from the repository: ${unknown.join(", ")}`);
  }
  let foundGap = false;
  for (const file of migrations) {
    if (!applied.has(file)) {
      foundGap = true;
    } else if (foundGap) {
      throw new Error(`Migration ledger is not a contiguous prefix; ${file} is applied after a missing earlier migration.`);
    }
  }
}
