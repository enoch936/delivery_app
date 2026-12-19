import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { generateGlyphPbfFiles, range256 } from "maplibre-font-maker-node";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.join(root, "infrastructure", "geo", "public");
const fontstack = "Noto Sans Ethiopic Regular";
const fontFiles = [
  "noto-sans-ethiopic-ethiopic-standard-normal.woff2",
  "noto-sans-ethiopic-latin-standard-normal.woff2",
  "noto-sans-ethiopic-latin-ext-standard-normal.woff2"
].map((name) => require.resolve(`@fontsource-variable/noto-sans-ethiopic/files/${name}`));

const fonts = await Promise.all(fontFiles.map(async (filename) => ({
  name: fontstack,
  bytes: new Uint8Array(await readFile(filename))
})));
const ranges = [0, 256, 512, 4608, 4864, 11520, 43776].map(range256);
const glyphFiles = await generateGlyphPbfFiles({ fontstack, fonts, ranges });
for (const file of glyphFiles) {
  const destination = path.join(output, "fonts", file.filename);
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, file.bytes);
}

const fontLicense = require.resolve("@fontsource-variable/noto-sans-ethiopic/LICENSE");
const licenseDestination = path.join(output, "fonts", fontstack, "OFL.txt");
await copyFile(fontLicense, licenseDestination);

const spriteSvg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><path d="M16 1.5C8.9 1.5 3.2 7.2 3.2 14.2c0 8.5 12.8 16.3 12.8 16.3s12.8-7.8 12.8-16.3C28.8 7.2 23.1 1.5 16 1.5Z" fill="#20301f" stroke="#fff" stroke-width="2"/><circle cx="16" cy="14" r="4.2" fill="#b6f34a"/></svg>`);
const spriteDir = path.join(output, "sprites");
await mkdir(spriteDir, { recursive: true });
await sharp(spriteSvg).png().toFile(path.join(spriteDir, "map.png"));
await sharp(spriteSvg).resize(64, 64).png().toFile(path.join(spriteDir, "map@2x.png"));
const spriteEntry = { "map-pin": { width: 26, height: 30, x: 3, y: 1, pixelRatio: 1, visible: true, sdf: false } };
const spriteEntry2x = { "map-pin": { width: 52, height: 60, x: 6, y: 2, pixelRatio: 2, visible: true, sdf: false } };
await writeFile(path.join(spriteDir, "map.json"), JSON.stringify(spriteEntry, null, 2) + "\n");
await writeFile(path.join(spriteDir, "map@2x.json"), JSON.stringify(spriteEntry2x, null, 2) + "\n");

console.log(`Generated ${glyphFiles.length} glyph ranges, a map sprite, and the Noto Sans Ethiopic OFL license under ${path.relative(root, output)}.`);
