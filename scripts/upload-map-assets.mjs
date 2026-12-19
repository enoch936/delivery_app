import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const required = ["CLOUDFLARE_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET", "R2_PUBLIC_BASE_URL"];
const missing = required.filter((name) => !process.env[name]?.trim());
if (missing.length > 0) throw new Error(`Set these R2 upload variables before running: ${missing.join(", ")}`);

const accountId = process.env.CLOUDFLARE_ACCOUNT_ID.trim();
const bucket = process.env.R2_BUCKET.trim();
const publicBaseUrl = new URL(process.env.R2_PUBLIC_BASE_URL.trim().replace(/\/$/, ""));
if (publicBaseUrl.protocol !== "https:") throw new Error("R2_PUBLIC_BASE_URL must use HTTPS.");

const dataDir = path.join(root, "infrastructure", "geo", "data");
const publicDir = path.join(root, "infrastructure", "geo", "public");
const assets = [{ file: path.join(dataDir, "ethiopia.pmtiles"), key: "ethiopia.pmtiles" }];

async function walk(directory, prefix = "") {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const local = path.join(directory, entry.name);
    const key = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) await walk(local, key);
    else assets.push({ file: local, key });
  }
}

await walk(path.join(publicDir, "fonts"), "fonts");
await walk(path.join(publicDir, "sprites"), "sprites");
if (assets.length < 6) {
  throw new Error("Build PMTiles, glyphs, and map sprites first with the geo:convert-pmtiles and geo:build-map-assets scripts.");
}

const client = new S3Client({
  region: "auto",
  endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY
  }
});

function contentType(filename) {
  if (filename.endsWith(".pmtiles")) return "application/vnd.pmtiles";
  if (filename.endsWith(".pbf")) return "application/x-protobuf";
  if (filename.endsWith(".json")) return "application/json; charset=utf-8";
  if (filename.endsWith(".png")) return "image/png";
  if (filename.endsWith(".txt")) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

for (const asset of assets) {
  const metadata = await stat(asset.file);
  if (!metadata.isFile() || metadata.size === 0) throw new Error(`Missing or empty map asset: ${asset.file}`);
  await client.send(new PutObjectCommand({
    Bucket: bucket,
    Key: asset.key,
    Body: createReadStream(asset.file),
    ContentLength: metadata.size,
    ContentType: contentType(asset.file),
    CacheControl: "public, max-age=86400"
  }));
  console.log(`Uploaded ${asset.key} (${metadata.size} bytes) to ${publicBaseUrl.origin}.`);
}
