import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const source = require.resolve("maplibre-gl/dist/maplibre-gl-worker.mjs");
const target = fileURLToPath(new URL("../public/maplibre-gl-worker.mjs", import.meta.url));

mkdirSync(dirname(target), { recursive: true });
copyFileSync(source, target);
console.log(`Copied MapLibre worker to ${target}`);
