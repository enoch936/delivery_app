import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PoolClient } from "pg";
import { BadRequestException } from "@nestjs/common";
import type { AuditInput } from "../src/common/audit.service.js";
import type { AuditService } from "../src/common/audit.service.js";
import type { DatabaseService } from "../src/database/database.service.js";
import { SocialMediaService } from "../src/modules/social/social-media.service.js";

type QueryResultLike = Readonly<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
type QueryHandler = (sql: string, values?: readonly unknown[]) => Promise<QueryResultLike>;

function sha256(bytes: Buffer) { return createHash("sha256").update(bytes).digest("hex"); }

test("social media upload verifies chunks and full checksum, then serves only visible attached media", async () => {
  const root = await mkdtemp(join(tmpdir(), "delivery-social-media-"));
  const previousRoot = process.env.SOCIAL_MEDIA_STORAGE_DIR;
  process.env.SOCIAL_MEDIA_STORAGE_DIR = root;
  const id = "4d58eebd-4896-4ca7-aa54-b971dd74bb23";
  const bytes = Buffer.from([0xff, 0xd8, 0xff]);
  const chunks = new Map<number, { size: number; checksum: string; path: string }>();
  let state: "uploading" | "ready" | "attached" = "uploading";
  let storageKey: string | null = null;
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
      return { rows: [{ id, content_type: "image/jpeg", size_bytes: bytes.length, checksum_sha256: sha256(bytes), total_chunks: 1, status: state, expires_at: new Date(Date.now() + 86_400_000) }], rowCount: 1 };
    }
    if (sql.startsWith("SELECT chunk_index,size_bytes,storage_key FROM social_media_upload_chunks")) {
      return { rows: [...chunks].map(([chunk_index, chunk]) => ({ chunk_index, size_bytes: chunk.size, storage_key: chunk.path })), rowCount: chunks.size };
    }
    if (sql.startsWith("UPDATE social_media_uploads SET storage_key=$2,status='ready'")) {
      storageKey = String(values[1]); state = "ready"; return { rows: [{ id }], rowCount: 1 };
    }
    if (sql.startsWith("DELETE FROM social_media_upload_chunks")) { chunks.clear(); return { rows: [], rowCount: 1 }; }
    if (sql.includes("FROM social_post_media pm")) {
      state = "attached";
      return { rows: [{ post_id: "post-1", storage_key: storageKey, content_type: "image/jpeg", file_name: "safe.jpg", size_bytes: bytes.length }], rowCount: 1 };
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
    const service = new SocialMediaService(database, audit, social);
    const started = await service.startUpload("owner-1", { fileName: "../cover.jpg", contentType: "image/jpeg", sizeBytes: bytes.length, checksumSha256: sha256(bytes) }, "request-1");
    assert.equal(started.uploadId, id);
    await service.uploadChunk("owner-1", id, 0, bytes.toString("base64"), sha256(bytes));
    await service.completeUpload("owner-1", id, "request-2");
    assert.equal(state, "ready");
    assert.equal(storageKey, `${id}/media.jpg`);
    assert.deepEqual(await readFile(join(root,id,"media.jpg")),bytes);
    const download = await service.download("viewer-1",id);
    assert.deepEqual(download.body,bytes);
    assert.equal(download.contentType,"image/jpeg");
    assert.equal(checkedPost,true);
    assert.equal(events.length,2);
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
