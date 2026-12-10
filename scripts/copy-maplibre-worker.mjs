import { copyFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const source = require.resolve("maplibre-gl/dist/maplibre-gl-worker.mjs");
const targets = ["merchant-web", "admin-web"].map((app) =>
  fileURLToPath(new URL(`../apps/${app}/public/maplibre-gl-worker.mjs`, import.meta.url))
);

for (const target of targets) {
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(source, target);
  console.log(`Copied MapLibre worker to ${target}`);
}
