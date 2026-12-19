import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = path.join(root, "infrastructure", "geo", "data");
const mbtiles = path.join(dataDir, "ethiopia.mbtiles");
const pmtiles = path.join(dataDir, "ethiopia.pmtiles");

if (!existsSync(mbtiles)) {
  throw new Error(`Missing source archive: ${mbtiles}`);
}
if (existsSync(pmtiles)) {
  throw new Error(`Output archive already exists; refusing to overwrite it: ${pmtiles}`);
}

let result = spawnSync(process.env.PMTILES_CLI?.trim() || "pmtiles", ["convert", mbtiles, pmtiles], {
  cwd: root,
  stdio: "inherit",
  windowsHide: true
});
if (result.error?.code === "ENOENT") {
  result = spawnSync("docker", [
    "run", "--rm",
    "-v", `${dataDir}:/data`,
    "ghcr.io/protomaps/go-pmtiles:v1.31.2",
    "convert", "/data/ethiopia.mbtiles", "/data/ethiopia.pmtiles"
  ], { cwd: root, stdio: "inherit", windowsHide: true });
}

if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
if (!existsSync(pmtiles)) throw new Error("PMTiles conversion completed without an output archive.");
console.log(`Created ignored archive: ${path.relative(root, pmtiles)}`);
