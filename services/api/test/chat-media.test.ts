import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { DatabaseService } from "../src/database/database.service.js";
import {
  CHAT_MEDIA_CHUNK_BYTES,
  ChatMediaService,
  chatMediaSignatureError,
  parseChatMediaRange,
  resolveChatMediaType,
  sanitizeChatAttachmentsForSend,
} from "../src/modules/chat/chat-media.service.js";
import type { SocialMediaStorage } from "../src/modules/social/social-media-storage.js";
import { ChatService } from "../src/modules/chat/chat.service.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";

test("resolveChatMediaType accepts photos, voice, video, and office/pdf/zip documents and strips codec parameters", () => {
  assert.deepEqual(resolveChatMediaType("photo.JPG", "image/jpeg"), { contentType: "image/jpeg", extension: ".jpg" });
  assert.deepEqual(resolveChatMediaType("voice.m4a", "audio/mp4"), { contentType: "audio/mp4", extension: ".m4a" });
  assert.deepEqual(resolveChatMediaType("voice.webm", "audio/webm;codecs=opus"), { contentType: "audio/webm", extension: ".webm" });
  assert.deepEqual(resolveChatMediaType("clip.webm", "video/webm;codecs=vp9"), { contentType: "video/webm", extension: ".webm" });
  assert.deepEqual(resolveChatMediaType("notes.pdf", "application/octet-stream"), { contentType: "application/pdf", extension: ".pdf" });
  assert.deepEqual(
    resolveChatMediaType("report.docx", "application/octet-stream"),
    { contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", extension: ".docx" },
  );
  assert.deepEqual(resolveChatMediaType("archive.zip", "application/x-zip-compressed"), { contentType: "application/zip", extension: ".zip" });
  assert.throws(() => resolveChatMediaType("malware.exe", "application/x-msdownload"), /Unsupported file type/);
  assert.throws(() => resolveChatMediaType("vector.svg", "image/svg+xml"), /Unsupported file type/);
});

test("chatMediaSignatureError verifies image and PDF signatures without rejecting audio or office formats", () => {
  assert.equal(chatMediaSignatureError(Buffer.from([0xff, 0xd8, 0xff, 0xdb, 1, 2]), "image/jpeg"), null);
  assert.match(chatMediaSignatureError(Buffer.from("not a jpg"), "image/jpeg") ?? "", /not a valid JPG/);
  assert.equal(chatMediaSignatureError(Buffer.from("%PDF-1.7\nrest"), "application/pdf"), null);
  assert.equal(chatMediaSignatureError(Buffer.from("any-m4a-bytes"), "audio/mp4"), null);
});

test("parseChatMediaRange handles full, partial, suffix, and unsatisfiable ranges", () => {
  assert.deepEqual(parseChatMediaRange(undefined, 10), {
    partial: false, sizeBytes: 10, totalBytes: 10, start: 0, end: 9, contentRange: null, rangeNotSatisfiable: false,
  });
  const partial = parseChatMediaRange("bytes=2-5", 10);
  assert.equal(partial.partial, true);
  assert.equal(partial.sizeBytes, 4);
  assert.equal(partial.contentRange, "bytes 2-5/10");
  assert.equal(parseChatMediaRange("bytes=50-60", 10).rangeNotSatisfiable, true);
  assert.equal(parseChatMediaRange("bytes=0-1,4-5", 10).rangeNotSatisfiable, true);
});

function createFakeMediaDatabase() {
  const uploads = new Map<string, Record<string, unknown>>();
  const chunks = new Map<string, { chunk_index: number; data: Buffer }[]>();
  let seq = 0;
  const db = {
    async query(sql: string, params: unknown[] = []) {
      if (sql.startsWith("CREATE TABLE") || sql.startsWith("CREATE INDEX") || sql.startsWith("DELETE FROM chat_media_uploads WHERE status")) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("count(*)::text AS count FROM chat_media_uploads")) {
        const active = [...uploads.values()].filter((u) => u.owner_user_id === params[0] && u.status === "uploading").length;
        return { rows: [{ count: String(active) }], rowCount: 1 };
      }
      if (sql.includes("INSERT INTO chat_media_uploads")) {
        seq += 1;
        const id = `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`;
        const row = {
          id,
          owner_user_id: params[0],
          file_name: params[1],
          content_type: params[2],
          size_bytes: params[3],
          checksum_sha256: params[4],
          status: "uploading",
          provider: null,
          object_key: null,
          url: null,
          resource_type: null,
        };
        uploads.set(id, row);
        chunks.set(id, []);
        return { rows: [{ id, created_at: new Date() }], rowCount: 1 };
      }
      if (sql.includes("FROM chat_media_uploads WHERE id = $1 AND owner_user_id = $2")) {
        const row = uploads.get(params[0] as string);
        if (!row || row.owner_user_id !== params[1]) return { rows: [], rowCount: 0 };
        return { rows: [row], rowCount: 1 };
      }
      if (sql.includes("FROM chat_media_uploads WHERE id = $1 AND status = 'ready'")) {
        const row = uploads.get(params[0] as string);
        if (!row || row.status !== "ready") return { rows: [], rowCount: 0 };
        return { rows: [row], rowCount: 1 };
      }
      if (sql.includes("FROM attachments a") && sql.includes("conversation_members cm")) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("INSERT INTO chat_media_upload_chunks")) {
        const list = chunks.get(params[0] as string)!;
        const idx = Number(params[1]);
        const existing = list.findIndex((c) => c.chunk_index === idx);
        const entry = { chunk_index: idx, data: params[2] as Buffer };
        if (existing >= 0) list[existing] = entry; else list.push(entry);
        list.sort((a, b) => a.chunk_index - b.chunk_index);
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("SELECT chunk_index, data FROM chat_media_upload_chunks")) {
        return { rows: chunks.get(params[0] as string) ?? [], rowCount: (chunks.get(params[0] as string) ?? []).length };
      }
      if (sql.includes("sum(octet_length(data))")) {
        const list = chunks.get(params[0] as string) ?? [];
        const sum = list.reduce((s, c) => s + c.data.length, 0);
        return { rows: [{ received: String(sum) }], rowCount: 1 };
      }
      if (sql.includes("DELETE FROM chat_media_upload_chunks")) {
        chunks.set(params[0] as string, []);
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("UPDATE chat_media_uploads") && sql.includes("SET status = 'ready'")) {
        const row = uploads.get(params[0] as string)!;
        Object.assign(row, { status: "ready", provider: params[1], object_key: params[2], url: params[3], resource_type: params[4] });
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected SQL in fake DB: ${sql}`);
    },
    async withTransaction<T>(fn: (client: unknown) => Promise<T>): Promise<T> {
      return fn(db);
    },
  };
  return db as unknown as DatabaseService;
}

test("ChatMediaService stores completed chunks durably in storage, serves authorized ranged downloads, and never expires ready files", async () => {
  const db = createFakeMediaDatabase();
  const objects = new Map<string, Buffer>();
  const fakeStorage = {
    storageMode: "s3",
    async put(key: string, body: Buffer) { objects.set(key, Buffer.from(body)); },
    async get(key: string) { return objects.get(key)!; },
  } as unknown as SocialMediaStorage;
  const service = new ChatMediaService(db, fakeStorage);

  // 1x1 PNG signature header + payload
  const payload = Buffer.concat([
    Buffer.from("89504E470D0A1A0A", "hex"),
    Buffer.alloc(700_000, 7),
  ]);
  const wholeHash = createHash("sha256").update(payload).digest("hex");
  const started = await service.startUpload(USER_ID, { fileName: "receipt.png", contentType: "image/png", sizeBytes: payload.length, checksumSha256: wholeHash });
  assert.equal(started.contentType, "image/png");

  const chunk0 = payload.subarray(0, CHAT_MEDIA_CHUNK_BYTES);
  const chunk1 = payload.subarray(CHAT_MEDIA_CHUNK_BYTES);
  await service.uploadChunk(USER_ID, started.uploadId, 0, { dataBase64: chunk0.toString("base64"), checksumSha256: createHash("sha256").update(chunk0).digest("hex") });
  await service.uploadChunk(USER_ID, started.uploadId, 1, { dataBase64: chunk1.toString("base64"), checksumSha256: createHash("sha256").update(chunk1).digest("hex") });

  // Non-owner cannot upload chunks or complete into someone else's session.
  await assert.rejects(
    service.completeUpload("22222222-2222-4222-8222-222222222222", started.uploadId),
    /Upload session not found/,
  );

  const done = await service.completeUpload(USER_ID, started.uploadId);
  assert.equal(done.sizeBytes, payload.length);
  assert.equal(done.url, `/v1/conversations/media/${started.uploadId}`);

  // Complete is idempotent (safe client retry after lost response).
  const doneAgain = await service.completeUpload(USER_ID, started.uploadId);
  assert.equal(doneAgain.uploadId, started.uploadId);

  const fullDownload = await service.prepareDownload(USER_ID, started.uploadId, undefined);
  assert.equal(fullDownload.body.length, payload.length);
  assert.equal(fullDownload.contentType, "image/png");
  assert.equal(fullDownload.rangeNotSatisfiable, false);

  const rangeDownload = await service.prepareDownload(USER_ID, started.uploadId, "bytes=0-15");
  assert.equal(rangeDownload.partial, true);
  assert.equal(rangeDownload.body.toString("hex"), payload.subarray(0, 16).toString("hex"));
});

test("ChatMediaService rejects oversized uploads with a specific message before touching storage", async () => {
  const db = createFakeMediaDatabase();
  const service = new ChatMediaService(db);
  await assert.rejects(
    service.startUpload(USER_ID, { fileName: "big-video.mp4", contentType: "video/mp4", sizeBytes: 25 * 1024 * 1024 }),
    /25\.0 MB\. Chat attachments must be 10 MB or smaller/,
  );
  await assert.rejects(
    service.startUpload(USER_ID, { fileName: "empty.pdf", contentType: "application/pdf", sizeBytes: 0 }),
    /is empty/,
  );
});

test("sanitizeChatAttachmentsForSend enforces 10 MB cap, uploader ownership, and ready state", async () => {
  const uploadUuid = "33333333-3333-4333-8333-333333333333";
  const queries: string[] = [];
  const db = {
    async query(sql: string) {
      queries.push(sql);
      if (sql.startsWith("CREATE ") || sql.includes("DELETE FROM chat_media_uploads WHERE status")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM chat_media_uploads WHERE id = ANY")) {
        return {
          rows: [{ id: uploadUuid, owner_user_id: USER_ID, file_name: "a.pdf", content_type: "application/pdf", size_bytes: 1234, status: "ready" }],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    },
  } as unknown as DatabaseService;

  const clean = await sanitizeChatAttachmentsForSend(db, USER_ID, [{ storageKey: uploadUuid, contentType: "text/plain", sizeBytes: 99, fileName: "spoof.txt" }]);
  assert.equal(clean[0]?.contentType, "application/pdf");
  assert.equal(clean[0]?.sizeBytes, 1234);
  assert.equal(clean[0]?.fileName, "a.pdf");
  assert.ok(queries.some((q) => q.includes("FROM chat_media_uploads WHERE id = ANY")));

  await assert.rejects(
    sanitizeChatAttachmentsForSend(db, "other-user-id", [{ storageKey: uploadUuid, contentType: "application/pdf", sizeBytes: 1234 }]),
    /only attach files that you uploaded/,
  );
  await assert.rejects(
    sanitizeChatAttachmentsForSend(db, USER_ID, [{ storageKey: "legacy-key", contentType: "application/pdf", sizeBytes: 20 * 1024 * 1024 }]),
    /between 1 byte and 10 MB/,
  );
});

test("ChatService.ensureOrderConversation converges merchant and courier channels into one shared member set", async () => {
  const ORDER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const CUSTOMER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const MERCHANT_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const COURIER_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const CONV_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

  const conversations: { id: string; channel: string; created_at: Date }[] = [];
  const members = new Map<string, Map<string, { member_role: string; last_read_at: Date | null; last_delivered_at: Date | null }>>();
  let convSeq = 0;

  const makeClient = () => ({
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes("SELECT id FROM conversations WHERE order_id = $1")) {
        const sorted = [...conversations].sort((a, b) => a.created_at.getTime() - b.created_at.getTime());
        return { rows: sorted[0] ? [{ id: sorted[0].id }] : [], rowCount: sorted.length ? 1 : 0 };
      }
      if (sql.includes("INSERT INTO conversations")) {
        convSeq += 1;
        const id = convSeq === 1 ? CONV_ID : `eeeeeeee-eeee-4eee-8eee-${String(convSeq).padStart(12, "0")}`;
        conversations.push({ id, channel: params[2] as string, created_at: new Date(Date.now() + convSeq * 1000) });
        members.set(id, new Map());
        return { rows: [{ id }], rowCount: 1 };
      }
      if (sql.includes("FROM merchant_members WHERE merchant_id = $1 AND is_active = true")) {
        return { rows: [{ user_id: MERCHANT_ID }], rowCount: 1 };
      }
      if (sql.includes("INSERT INTO conversation_members")) {
        const cid = params[0] as string;
        const uid = params[1] as string;
        const map = members.get(cid)!;
        const prev = map.get(uid);
        map.set(uid, { member_role: params[2] as string, last_read_at: prev?.last_read_at ?? null, last_delivered_at: prev?.last_delivered_at ?? new Date() });
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("DELETE FROM conversation_members WHERE conversation_id = $1 AND NOT")) {
        const cid = params[0] as string;
        const keep = new Set(params[1] as string[]);
        for (const key of [...members.get(cid)!.keys()]) if (!keep.has(key)) members.get(cid)!.delete(key);
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("UPDATE conversation_members SET last_delivered_at = now() WHERE conversation_id = $1 AND user_id = $2")) {
        const m = members.get(params[0] as string)?.get(params[1] as string);
        if (!m) return { rows: [], rowCount: 0 };
        m.last_delivered_at = new Date();
        return { rows: [{ last_delivered_at: m.last_delivered_at }], rowCount: 1 };
      }
      if (sql.includes("SELECT c.id, c.order_id, c.kind, c.channel")) {
        return { rows: [{ id: CONV_ID, order_id: ORDER_ID, kind: "order", channel: "courier", joined_at: new Date(), last_read_at: null, last_delivered_at: new Date() }], rowCount: 1 };
      }
      if (sql.includes("JOIN users u ON u.id = cm.user_id")) {
        return {
          rows: [
            { user_id: CUSTOMER_ID, member_role: "customer", display_name: "Cust", avatar_url: null },
            { user_id: MERCHANT_ID, member_role: "merchant", display_name: "Shop", avatar_url: null },
            { user_id: COURIER_ID, member_role: "courier", display_name: "Rider", avatar_url: null },
          ],
          rowCount: 3,
        };
      }
      return { rows: [], rowCount: 1 };
    },
  });

  const db = {
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes("FROM orders WHERE id = $1")) {
        return { rows: [{ id: ORDER_ID, user_id: CUSTOMER_ID, merchant_id: "m-1", courier_user_id: COURIER_ID }], rowCount: 1 };
      }
      if (sql.includes("FROM merchant_members WHERE merchant_id = $1 AND user_id = $2")) {
        return { rows: params[1] === MERCHANT_ID ? [{ ok: 1 }] : [], rowCount: params[1] === MERCHANT_ID ? 1 : 0 };
      }
      if (sql.includes("FROM user_role_assignments")) return { rows: [], rowCount: 0 };
      if (sql.includes("UPDATE conversation_members SET last_delivered_at = now() WHERE conversation_id = $1 AND user_id = $2")) {
        return { rows: [{ last_delivered_at: new Date() }], rowCount: 1 };
      }
      return makeClient().query(sql, params);
    },
    async withTransaction<T>(fn: (client: unknown) => Promise<T>): Promise<T> {
      return fn(makeClient());
    },
  } as unknown as DatabaseService;

  const redis = { publish: async () => 1 } as never;
  const chat = new ChatService(db, redis);

  const c1 = await chat.ensureOrderConversation(CUSTOMER_ID, ORDER_ID, "courier");
  const c2 = await chat.ensureOrderConversation(MERCHANT_ID, ORDER_ID, "merchant");
  const c3 = await chat.ensureOrderConversation(COURIER_ID, ORDER_ID, "courier");
  assert.equal(c1.id, CONV_ID);
  assert.equal(c2.id, CONV_ID);
  assert.equal(c3.id, CONV_ID);
  assert.equal(conversations.length, 1, "Only one conversation row should exist for the order");
});
