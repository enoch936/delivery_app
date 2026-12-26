import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PoolClient } from "pg";
import { BadRequestException } from "@nestjs/common";
import sharp from "sharp";
import type { AuditInput } from "../src/common/audit.service.js";
import type { AuditService } from "../src/common/audit.service.js";
import type { DatabaseService } from "../src/database/database.service.js";
import { SocialMediaService } from "../src/modules/social/social-media.service.js";
import { SocialMediaStorage } from "../src/modules/social/social-media-storage.js";
import { CloudinaryMediaClient } from "../src/modules/social/cloudinary-media.js";

type QueryResultLike = Readonly<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
type QueryHandler = (sql: string, values?: readonly unknown[]) => Promise<QueryResultLike>;

function sha256(bytes: Buffer) { return createHash("sha256").update(bytes).digest("hex"); }

function png(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write("IHDR", 12, "ascii");
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

test("social media upload verifies chunks and full checksum, then serves only visible attached media", async () => {
  const root = await mkdtemp(join(tmpdir(), "delivery-social-media-"));
  const previousRoot = process.env.SOCIAL_MEDIA_STORAGE_DIR;
  process.env.SOCIAL_MEDIA_STORAGE_DIR = root;
  const id = "4d58eebd-4896-4ca7-aa54-b971dd74bb23";
  // A real, decodable PNG: images are now re-encoded server-side.
  const bytes = await sharp({ create: { width: 640, height: 480, channels: 3, background: { r: 30, g: 90, b: 140 } } }).png().toBuffer();
  const chunks = new Map<number, { size: number; checksum: string; path: string }>();
  let state: "uploading" | "ready" | "attached" = "uploading";
  let storageKey: string | null = null;
  let storedBytes: Buffer | null = null;
  let storedContentType: string | null = null;
  let checkedPost = false;
  const handler: QueryHandler = async (sql, values = []) => {
    if (sql.includes("count(*)::text AS count")) return { rows: [{ count: "0", bytes: "0" }], rowCount: 1 };
    if (sql.startsWith("UPDATE social_media_uploads SET status='expired'")) return { rows: [], rowCount: 0 };
    if (sql.startsWith("INSERT INTO social_media_uploads")) return { rows: [{ id, expires_at: new Date(Date.now() + 86_400_000) }], rowCount: 1 };
    if (sql.startsWith("SELECT id,size_bytes,total_chunks,status,expires_at FROM social_media_uploads")) {
      return { rows: [{ id, size_bytes: bytes.length, total_chunks: 1, status: state, expires_at: new Date(Date.now() + 86_400_000) }], rowCount: 1 };
    }
    if (sql.startsWith("SELECT checksum_sha256,size_bytes FROM social_media_upload_chunks")) {
      const chunk = chunks.get(Number(values[1]));
      return { rows: chunk ? [{ checksum_sha256: chunk.checksum, size_bytes: chunk.size }] : [], rowCount: chunk ? 1 : 0 };
    }
    if (sql.startsWith("INSERT INTO social_media_upload_chunks")) {
      chunks.set(Number(values[1]), { size: Number(values[2]), checksum: String(values[3]), path: String(values[4]) });
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith("SELECT id,content_type,size_bytes,checksum_sha256,total_chunks,status,expires_at")) {
      return { rows: [{ id, content_type: "image/png", size_bytes: bytes.length, checksum_sha256: sha256(bytes), total_chunks: 1, status: state, expires_at: new Date(Date.now() + 86_400_000), file_name: "cover.png" }], rowCount: 1 };
    }
    if (sql.startsWith("SELECT chunk_index,size_bytes,storage_key FROM social_media_upload_chunks")) {
      return { rows: [...chunks].map(([chunk_index, chunk]) => ({ chunk_index, size_bytes: chunk.size, storage_key: chunk.path })), rowCount: chunks.size };
    }
    if (sql.startsWith("UPDATE social_media_uploads SET storage_key=$2,status='ready'")) {
      storageKey = String(values[1]);
      storedContentType = String(values[2]);
      storedBytes = await readFile(join(root, String(values[1]))).catch(() => null);
      state = "ready";
      return { rows: [{ id }], rowCount: 1 };
    }
    if (sql.startsWith("DELETE FROM social_media_upload_chunks")) { chunks.clear(); return { rows: [], rowCount: 1 }; }
    if (sql.includes("FROM social_media_uploads u") && sql.includes("LEFT JOIN social_post_media pm")) {
      state = "attached";
      const served = storedBytes ?? bytes;
      return { rows: [{ post_id: "post-1", storage_key: storageKey, content_type: storedContentType ?? "image/png", file_name: "cover.webp", size_bytes: served.length }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  };
  const client = { query: handler } as unknown as PoolClient;
  const database = {
    query: handler,
    withTransaction: async <T>(work: (transaction: PoolClient) => Promise<T>) => work(client)
  } as unknown as DatabaseService;
  const events: AuditInput[] = [];
  const audit = { record: async (input: AuditInput) => { events.push(input); } } as unknown as AuditService;
  const social = { assertPostVisible: async (userId: string, postId: string) => { checkedPost = userId === "viewer-1" && postId === "post-1"; } } as never;
  try {
    const service = new SocialMediaService(database, audit, social, new SocialMediaStorage({ env: { NODE_ENV: "test", SOCIAL_MEDIA_STORAGE_DIR: root } }));
    const started = await service.startUpload("owner-1", { fileName: "../cover.png", contentType: "image/png", sizeBytes: bytes.length, checksumSha256: sha256(bytes) }, "request-1");
    assert.equal(started.uploadId, id);
    await service.uploadChunk("owner-1", id, 0, bytes.toString("base64"), sha256(bytes));
    await service.completeUpload("owner-1", id, "request-2");
    assert.equal(state, "ready");
    assert.equal(storageKey, `${id}/media.webp`);
    const stored = await readFile(join(root,id,"media.webp"));
    assert.ok(stored.length < bytes.length, "stored image should be optimized");
    assert.equal((await sharp(stored).metadata()).format, "webp");
    const download = await service.download("viewer-1",id);
    assert.deepEqual(download.body, stored);
    assert.equal(download.contentType,"image/webp");
    assert.equal(checkedPost,true);
    assert.equal(events.length,2);
    assert.equal((events[1]?.metadata as Record<string, unknown> | undefined)?.contentType, "image/webp");
  } finally {
    if (previousRoot === undefined) delete process.env.SOCIAL_MEDIA_STORAGE_DIR;
    else process.env.SOCIAL_MEDIA_STORAGE_DIR = previousRoot;
    await rm(root,{recursive:true,force:true});
  }
});

test("social media upload rejects images that exceed safe pixel dimensions", async () => {
  const root = await mkdtemp(join(tmpdir(), "delivery-social-image-limit-"));
  const previousRoot = process.env.SOCIAL_MEDIA_STORAGE_DIR;
  process.env.SOCIAL_MEDIA_STORAGE_DIR = root;
  const id = "722d0a50-579b-47ed-b57c-b7cdb869add6";
  const bytes = png(5000, 5000);
  const checksum = sha256(bytes);
  const expiresAt = new Date(Date.now() + 86_400_000);
  const handler: QueryHandler = async (sql, values = []) => {
    if (sql.includes("count(*)::text AS count")) return { rows: [{ count: "0", bytes: "0" }], rowCount: 1 };
    if (sql.startsWith("UPDATE social_media_uploads SET status='expired'")) return { rows: [], rowCount: 0 };
    if (sql.startsWith("INSERT INTO social_media_uploads")) return { rows: [{ id, expires_at: expiresAt }], rowCount: 1 };
    if (sql.startsWith("SELECT id,size_bytes,total_chunks,status,expires_at FROM social_media_uploads")) return { rows: [{ id, size_bytes: bytes.length, total_chunks: 1, status: "uploading", expires_at: expiresAt }], rowCount: 1 };
    if (sql.startsWith("SELECT checksum_sha256,size_bytes FROM social_media_upload_chunks")) return { rows: [], rowCount: 0 };
    if (sql.startsWith("INSERT INTO social_media_upload_chunks")) return { rows: [], rowCount: 1 };
    if (sql.startsWith("SELECT id,content_type,size_bytes,checksum_sha256,total_chunks,status,expires_at")) return { rows: [{ id, content_type: "image/png", size_bytes: bytes.length, checksum_sha256: checksum, total_chunks: 1, status: "uploading", expires_at: expiresAt }], rowCount: 1 };
    if (sql.startsWith("SELECT chunk_index,size_bytes,storage_key FROM social_media_upload_chunks")) return { rows: [{ chunk_index: 0, size_bytes: bytes.length, storage_key: `${id}/chunks/0.part` }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  };
  const client = { query: handler } as unknown as PoolClient;
  const database = { query: handler, withTransaction: async <T>(work: (transaction: PoolClient) => Promise<T>) => work(client) } as unknown as DatabaseService;
  const service = new SocialMediaService(database, { record: async () => undefined } as unknown as AuditService, { assertPostVisible: async () => undefined } as never, new SocialMediaStorage({ env: { NODE_ENV: "test", SOCIAL_MEDIA_STORAGE_DIR: root } }));
  try {
    await service.startUpload("owner-1", { fileName: "large-pixels.png", contentType: "image/png", sizeBytes: bytes.length, checksumSha256: checksum }, null);
    await service.uploadChunk("owner-1", id, 0, bytes.toString("base64"), checksum);
    await assert.rejects(service.completeUpload("owner-1", id, null), /dimensions exceed/);
  } finally {
    if (previousRoot === undefined) delete process.env.SOCIAL_MEDIA_STORAGE_DIR;
    else process.env.SOCIAL_MEDIA_STORAGE_DIR = previousRoot;
    await rm(root,{recursive:true,force:true});
  }
});

test("social media upload rejects unsupported content and incorrect chunk checksums", async () => {
  let queries = 0;
  const handler: QueryHandler = async () => { queries += 1; return { rows: [], rowCount: 0 }; };
  const client = { query: handler } as unknown as PoolClient;
  const database = { query: handler, withTransaction: async <T>(work: (transaction: PoolClient) => Promise<T>) => work(client) } as unknown as DatabaseService;
  const service = new SocialMediaService(database, { record: async () => undefined } as unknown as AuditService, { assertPostVisible: async () => undefined } as never);
  await assert.rejects(service.startUpload("owner-1", { fileName: "x.txt", contentType: "text/plain", sizeBytes: 4, checksumSha256: "0".repeat(64) }, null), BadRequestException);
  await assert.rejects(service.uploadChunk("owner-1", "4d58eebd-4896-4ca7-aa54-b971dd74bb23", 0, Buffer.from("data").toString("base64"), "0".repeat(64)), BadRequestException);
  assert.equal(queries,0);
});

test("Cloudinary provider stores the returned media URL, type and public id", async () => {
  const root = await mkdtemp(join(tmpdir(), "delivery-social-cloudinary-"));
  const previousRoot = process.env.SOCIAL_MEDIA_STORAGE_DIR;
  process.env.SOCIAL_MEDIA_STORAGE_DIR = root;
  const id = "8d1e3e73-9f0a-4d1b-a5ab-5c9f6d1a1a11";
  const bytes = await sharp({ create: { width: 320, height: 240, channels: 3, background: { r: 30, g: 90, b: 140 } } }).png().toBuffer();
  const checksum = sha256(bytes);
  const expiresAt = new Date(Date.now() + 86_400_000);
  const cloudPublicId = "delivery-media/cloudinary-photo";
  const cloudUrl = "https://res.cloudinary.com/demo-cloud/image/upload/f_auto,q_auto/delivery-media/cloudinary-photo";
  let finalizeValues: readonly unknown[] = [];
  const handler: QueryHandler = async (sql, values = []) => {
    if (sql.includes("count(*)::text AS count")) return { rows: [{ count: "0", bytes: "0" }], rowCount: 1 };
    if (sql.startsWith("UPDATE social_media_uploads SET status='expired'")) return { rows: [], rowCount: 0 };
    if (sql.startsWith("INSERT INTO social_media_uploads")) return { rows: [{ id, expires_at: expiresAt }], rowCount: 1 };
    if (sql.startsWith("SELECT id,size_bytes,total_chunks,status,expires_at FROM social_media_uploads")) return { rows: [{ id, size_bytes: bytes.length, total_chunks: 1, status: "uploading", expires_at: expiresAt }], rowCount: 1 };
    if (sql.startsWith("SELECT checksum_sha256,size_bytes FROM social_media_upload_chunks")) return { rows: [], rowCount: 0 };
    if (sql.startsWith("INSERT INTO social_media_upload_chunks")) return { rows: [], rowCount: 1 };
    if (sql.startsWith("SELECT id,content_type,size_bytes,checksum_sha256,total_chunks,status,expires_at")) return { rows: [{ id, content_type: "image/png", size_bytes: bytes.length, checksum_sha256: checksum, total_chunks: 1, status: "uploading", expires_at: expiresAt, file_name: "photo.png" }], rowCount: 1 };
    if (sql.startsWith("SELECT chunk_index,size_bytes,storage_key FROM social_media_upload_chunks")) return { rows: [{ chunk_index: 0, size_bytes: bytes.length, storage_key: `${id}/chunks/0.part` }], rowCount: 1 };
    if (sql.startsWith("UPDATE social_media_uploads SET storage_key=$2,status='ready'")) {
      finalizeValues = values;
      return { rows: [{ id }], rowCount: 1 };
    }
    if (sql.startsWith("DELETE FROM social_media_upload_chunks")) return { rows: [], rowCount: 1 };
    if (sql.includes("FROM social_media_uploads u") && sql.includes("LEFT JOIN social_post_media pm")) {
      return { rows: [{ post_id: "post-1", storage_key: cloudPublicId, content_type: "image/webp", file_name: "photo.webp", size_bytes: 40, media_url: cloudUrl, media_type: "image" }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  };
  const client = { query: handler } as unknown as PoolClient;
  const database = { query: handler, withTransaction: async <T>(work: (transaction: PoolClient) => Promise<T>) => work(client) } as unknown as DatabaseService;
  let uploaded = false;
  let downloaded = false;
  const cloudinary = {
    settings: { cloudName: "demo-cloud", apiKey: "key", apiSecret: "secret", folder: "delivery-media" },
    upload: async (input: { data: Buffer; contentType: string; resourceType: string }) => {
      uploaded = input.contentType === "image/webp" && input.resourceType === "image" && input.data.length > 0;
      return { url: cloudUrl, publicId: cloudPublicId, resourceType: "image" as const, format: "webp", bytes: input.data.length, version: "1" };
    },
    destroy: async () => undefined,
    fetchBytes: async () => { downloaded = true; return Buffer.from("cloud-bytes"); }
  } as unknown as CloudinaryMediaClient;
  const service = new SocialMediaService(
    database,
    { record: async () => undefined } as unknown as AuditService,
    { assertPostVisible: async () => undefined } as never,
    new SocialMediaStorage({ env: { NODE_ENV: "test", SOCIAL_MEDIA_STORAGE_DIR: root } }),
    cloudinary
  );
  try {
    await service.startUpload("owner-1", { fileName: "photo.png", contentType: "image/png", sizeBytes: bytes.length, checksumSha256: checksum }, null);
    await service.uploadChunk("owner-1", id, 0, bytes.toString("base64"), checksum);
    await service.completeUpload("owner-1", id, null);
    assert.equal(uploaded, true);
    assert.equal(finalizeValues[5], cloudUrl);
    assert.equal(finalizeValues[6], "image");
    assert.equal(finalizeValues[7], cloudPublicId);
    assert.equal(finalizeValues[8], "1");
    const download = await service.download("viewer-1", id);
    assert.equal(downloaded, true);
    assert.equal(download.body.toString(), "cloud-bytes");
  } finally {
    if (previousRoot === undefined) delete process.env.SOCIAL_MEDIA_STORAGE_DIR;
    else process.env.SOCIAL_MEDIA_STORAGE_DIR = previousRoot;
    await rm(root, { recursive: true, force: true });
  }
});
