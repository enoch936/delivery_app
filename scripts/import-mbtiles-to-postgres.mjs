import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const { Pool } = pg;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mbtiles = path.resolve(process.env.MBTILES_PATH ?? path.join(root, "infrastructure", "geo", "data", "ethiopia.mbtiles"));
const assetRoot = path.resolve(process.env.MAP_ASSETS_DIRECTORY ?? path.join(root, "infrastructure", "geo", "public"));
const connectionString = process.env.MAP_TILES_DATABASE_URL;
if (!connectionString) throw new Error("Set MAP_TILES_DATABASE_URL to the dedicated map database direct connection string.");

const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 10_000 });
const client = await pool.connect();
let transactionStarted = false;
try {
  await client.query(await readFile(path.join(root, "infrastructure", "geo", "postgres-schema.sql"), "utf8"));
  await client.query("DROP TABLE IF EXISTS map_tiles_import; CREATE TABLE map_tiles_import (LIKE map_tiles INCLUDING ALL)");
  await client.query("DROP TABLE IF EXISTS map_assets_import; CREATE TABLE map_assets_import (LIKE map_assets INCLUDING ALL)");

  let batch = [];
  let imported = 0;
  const flushTiles = async () => {
    if (!batch.length) return;
    const values = [];
    const tuples = batch.map((row, index) => {
      const offset = index * 4;
      values.push(row.z, row.x, row.tmsY, row.data);
      return `($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4})`;
    });
    await client.query(`INSERT INTO map_tiles_import (zoom_level, tile_column, tile_row, tile_data) VALUES ${tuples.join(",")}`, values);
    imported += batch.length;
    batch = [];
    if (imported % 25_000 === 0) console.log(`Imported ${imported.toLocaleString()} map tiles`);
  };

  const python = process.env.PYTHON ?? "python";
  const pythonCode = "import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); q=c.execute('SELECT zoom_level,tile_column,tile_row,tile_data FROM tiles ORDER BY zoom_level,tile_column,tile_row'); [sys.stdout.write(f'{r[0]}\\t{r[1]}\\t{r[2]}\\t{bytes(r[3]).hex()}\\n') for r in q]";
  const child = spawn(python, ["-u", "-c", pythonCode, mbtiles], { stdio: ["ignore", "pipe", "inherit"] });
  const pythonExit = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  const lines = createInterface({ input: child.stdout });
  for await (const line of lines) {
    const [z, x, tmsY, hex] = line.split("\t");
    if (!hex || !/^\d+$/.test(z) || !/^\d+$/.test(x) || !/^\d+$/.test(tmsY)) throw new Error("Invalid MBTiles export row.");
    batch.push({ z: Number(z), x: Number(x), tmsY: Number(tmsY), data: Buffer.from(hex, "hex") });
    if (batch.length === 1_000) await flushTiles();
  }
  const exitCode = await pythonExit;
  if (exitCode !== 0) throw new Error(`Python MBTiles reader exited with status ${exitCode}.`);
  await flushTiles();

  const assets = await listFiles(assetRoot);
  for (let index = 0; index < assets.length; index += 50) {
    const chunk = assets.slice(index, index + 50);
    const values = new Array(chunk.length * 4);
    const tuples = await Promise.all(chunk.map(async (file, chunkIndex) => {
      const content = await readFile(file.absolutePath);
      const assetPath = file.relativePath.replaceAll(path.sep, "/");
      const type = contentType(file.relativePath);
      const etag = createHash("sha256").update(content).digest("hex");
      const offset = chunkIndex * 4;
      values.splice(offset, 4, assetPath, type, content, etag);
      return `($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4})`;
    }));
    await client.query(`INSERT INTO map_assets_import (asset_path, content_type, content, etag) VALUES ${tuples.join(",")}`, values);
  }

  await client.query("BEGIN");
  transactionStarted = true;
  await client.query("DROP TABLE map_tiles; ALTER TABLE map_tiles_import RENAME TO map_tiles; DROP TABLE map_assets; ALTER TABLE map_assets_import RENAME TO map_assets");
  await client.query("COMMIT");
  transactionStarted = false;
  console.log(`Imported ${imported.toLocaleString()} tiles and ${assets.length} map assets.`);
} catch (error) {
  if (transactionStarted) await client.query("ROLLBACK");
  throw error;
} finally {
  client.release();
  await pool.end();
}

async function listFiles(directory, prefix = "") {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const relativePath = path.join(prefix, entry.name);
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await listFiles(absolutePath, relativePath));
    else if (entry.isFile()) files.push({ absolutePath, relativePath });
  }
  return files;
}

function contentType(file) {
  if (file.endsWith(".pbf")) return "application/x-protobuf";
  if (file.endsWith(".png")) return "image/png";
  if (file.endsWith(".json")) return "application/json; charset=utf-8";
  if (file.endsWith(".txt")) return "text/plain; charset=utf-8";
  throw new Error(`Unsupported map asset: ${file}`);
}
