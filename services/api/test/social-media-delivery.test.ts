import assert from "node:assert/strict";
import test from "node:test";
import { NotFoundException, StreamableFile } from "@nestjs/common";
import type { FastifyReply } from "fastify";
import type { PoolClient } from "pg";
import { PublicSocialController, SocialController } from "../src/modules/social/social.controller.js";
import { SocialMediaService } from "../src/modules/social/social-media.service.js";
import { SocialMediaStorage } from "../src/modules/social/social-media-storage.js";
import { SocialService } from "../src/modules/social/social.service.js";
import type { AuditService } from "../src/common/audit.service.js";
import type { DatabaseService } from "../src/database/database.service.js";

type Row = Record<string, unknown>;

function makeMediaService(rows: Row[], storageBytes: Buffer | null, visible: (userId: string) => boolean = () => true) {
  let storageReads = 0;
  const query = async () => ({ rows, rowCount: rows.length });
  const database = { query, withTransaction: async (fn: (c: PoolClient) => unknown) => fn({ query } as unknown as PoolClient) } as unknown as DatabaseService;
  const audit = { record: async () => undefined } as unknown as AuditService;
  const social = {
    assertPostVisible: async (userId: string) => {
      if (!visible(userId)) throw new NotFoundException("Post not visible.");
    }
  } as never;
  const storage = {
    get: async () => {
      storageReads += 1;
      if (!storageBytes) throw new Error("storage.get should not be called for Cloudinary media");
      return storageBytes;
    }
  } as unknown as SocialMediaStorage;
  const service = new SocialMediaService(database, audit, social, storage, null);
  return { service, storageReads: () => storageReads };
}

type FakeReply = FastifyReply & { headersMap: Record<string, string>; sentPayload?: unknown };

function fakeReply(): FakeReply {
  const state: { statusCode: number; headersMap: Record<string, string>; sentPayload?: unknown } = {
    statusCode: 200,
    headersMap: {}
  };
  const reply = {
    get statusCode() { return state.statusCode; },
    set statusCode(v: number) { state.statusCode = v; },
    get headersMap() { return state.headersMap; },
    get sentPayload() { return state.sentPayload; },
    code(status: number) { state.statusCode = status; return reply; },
    status(status: number) { state.statusCode = status; return reply; },
    header(name: string, value: unknown) { state.headersMap[name.toLowerCase()] = String(value); return reply; },
    getHeader(name: string) { return state.headersMap[name.toLowerCase()]; },
    send(payload?: unknown) { state.sentPayload = payload; return reply; }
  };
  return reply as unknown as FakeReply;
}

const uploadId = "33333333-3333-4333-8333-333333333333";

test("mediaDelivery redirects Cloudinary uploads without reading bytes and still checks visibility", async () => {
  const cloudUrl = "https://res.cloudinary.com/demo/video/upload/v123/delivery-media/clip.mp4";
  const { service, storageReads } = makeMediaService(
    [{ post_id: "p1", storage_key: "delivery-media/clip", content_type: "video/mp4", file_name: "clip.mp4", size_bytes: 10_000_000, media_url: cloudUrl, media_type: "video" }],
    null
  );
  const delivery = await service.mediaDelivery("viewer-1", uploadId);
  assert.equal(delivery.kind, "redirect");
  if (delivery.kind === "redirect") assert.equal(delivery.url, cloudUrl);
  assert.equal(storageReads(), 0, "Cloudinary redirect never buffers video bytes in API memory");

  const forbidden = makeMediaService(
    [{ post_id: "p1", storage_key: "k", content_type: "video/mp4", file_name: "c.mp4", size_bytes: 10, media_url: cloudUrl, media_type: "video" }],
    null,
    () => false
  );
  await assert.rejects(() => forbidden.service.mediaDelivery("stranger", uploadId), NotFoundException);
});

test("controller media endpoints redirect Cloudinary with immutable Cache-Control and stream local bytes with ETag/304/Range", async () => {
  const cloudUrl = "https://res.cloudinary.com/demo/image/upload/v1/photo.webp";
  const cloudService = makeMediaService(
    [{ post_id: "p1", storage_key: "k", content_type: "image/webp", file_name: "p.webp", size_bytes: 10, media_url: cloudUrl, media_type: "image" }],
    null
  ).service;
  const socialController = new SocialController({} as SocialService, cloudService);

  const redirectReply = fakeReply();
  await socialController.mediaFile({ headers: {}, authSession: { user: { id: "u1" } } } as never, uploadId, redirectReply as never);
  assert.equal(redirectReply.statusCode, 302);
  assert.equal(redirectReply.headersMap["location"], cloudUrl);
  assert.equal(redirectReply.headersMap["cache-control"], "private, max-age=86400, immutable");
  assert.equal(redirectReply.headersMap["x-content-type-options"], "nosniff");

  // Public media redirect uses public immutable Cache-Control.
  const publicReply = fakeReply();
  const publicController = new PublicSocialController({} as SocialService, cloudService);
  await publicController.merchantMedia({ headers: {} } as never, uploadId, publicReply as never);
  assert.equal(publicReply.statusCode, 302);
  assert.equal(publicReply.headersMap["location"], cloudUrl);
  assert.equal(publicReply.headersMap["cache-control"], "public, max-age=86400, immutable");

  // Local bytes path: ETag + 304 on If-None-Match + Range 206 support.
  const bytes = Buffer.from("0123456789abcdef", "utf8");
  const localService = makeMediaService(
    [{ post_id: "p1", storage_key: "k", content_type: "video/mp4", file_name: "clip.mp4", size_bytes: bytes.length, media_url: null, media_type: null }],
    bytes
  ).service;
  const localController = new SocialController({} as SocialService, localService);

  const fullReply = fakeReply();
  const fullResult = await localController.mediaFile({ headers: {}, authSession: { user: { id: "u1" } } } as never, uploadId, fullReply as never);
  assert.ok(fullResult instanceof StreamableFile);
  assert.equal(fullReply.statusCode, 200);
  assert.ok(fullReply.headersMap["etag"]);
  assert.equal(fullReply.headersMap["cache-control"], "private, max-age=86400, immutable");
  assert.equal(fullReply.headersMap["content-length"], String(bytes.length));

  const notModifiedReply = fakeReply();
  const etag = fullReply.headersMap["etag"] ?? "";
  await localController.mediaFile(
    { headers: { "if-none-match": etag }, authSession: { user: { id: "u1" } } } as never,
    uploadId,
    notModifiedReply as never
  );
  assert.equal(notModifiedReply.statusCode, 304);
  assert.equal(notModifiedReply.headersMap["cache-control"], "private, max-age=86400, immutable");

  const rangeReply = fakeReply();
  await localController.mediaFile(
    { headers: { range: "bytes=4-7" }, authSession: { user: { id: "u1" } } } as never,
    uploadId,
    rangeReply as never
  );
  assert.equal(rangeReply.statusCode, 206);
  assert.equal(rangeReply.headersMap["content-range"], `bytes 4-7/${bytes.length}`);
  assert.equal(rangeReply.headersMap["content-length"], "4");

  const invalidRangeReply = fakeReply();
  await localController.mediaFile(
    { headers: { range: "bytes=999-1000" }, authSession: { user: { id: "u1" } } } as never,
    uploadId,
    invalidRangeReply as never
  );
  assert.equal(invalidRangeReply.statusCode, 416);
  assert.equal(invalidRangeReply.headersMap["content-range"], `bytes */${bytes.length}`);
});

test("public media delivery covers public posts from public profiles, active businesses and public communities", async () => {
  let captured = "";
  const query = async (sql: string) => {
    captured = sql;
    return { rows: [{ storage_key: "k", content_type: "image/jpeg", file_name: "photo.jpg", size_bytes: 4, media_url: null, media_type: null }], rowCount: 1 };
  };
  const database = { query, withTransaction: async (fn: (c: PoolClient) => unknown) => fn({ query } as unknown as PoolClient) } as unknown as DatabaseService;
  const audit = { record: async () => undefined } as unknown as AuditService;
  const storage = { get: async () => Buffer.from("test") } as unknown as SocialMediaStorage;
  const service = new SocialMediaService(database, audit, {} as SocialService, storage, null);

  const delivery = await service.publicMediaDelivery(uploadId);
  assert.equal(delivery.kind, "bytes");
  assert.match(captured, /p\.visibility='public' AND p\.is_hidden=false/);
  assert.match(captured, /COALESCE\(sp\.visibility,'public'\)='public'/);
  assert.match(captured, /m\.status='active' AND COALESCE\(mp\.visibility,'public'\)='public'/);
  assert.match(captured, /ba\.status='active' AND COALESCE\(bp\.visibility,'public'\)='public'/);
  assert.match(captured, /c\.visibility='public'/);
  assert.doesNotMatch(captured, /storefront_enabled/);
});

test("feed enrichment exposes aspectRatio and public merchant feed prefers direct Cloudinary media URLs", async () => {
  let publicSql = "";
  const query = async (sql: string) => {
    if (sql.includes("m.storefront_enabled=true")) {
      publicSql = sql;
      return {
        rows: [{
          id: "44444444-4444-4444-8444-444444444444",
          body: "Store update",
          created_at: new Date("2026-12-20T10:00:00Z"),
          edited_at: null,
          merchant_name: "Cafe",
          logo_url: null,
          cover_image_url: null,
          like_count: "2",
          comment_count: "1",
          share_count: "0",
          media: [{ id: uploadId, contentType: "video/mp4", url: "https://res.cloudinary.com/demo/video/upload/v1/clip.mp4", width: 1080, height: 1920, thumbnailUrl: null, hlsUrl: null }],
          product_id: null
        }],
        rowCount: 1
      };
    }
    return {
      rows: [{
        id: "55555555-5555-4555-8555-555555555555",
        author_user_id: "author-1",
        body: "Wide video",
        created_at: new Date("2026-12-20T10:00:00Z"),
        display_name: "Author",
        media: [{ id: uploadId, contentType: "video/mp4", url: "/v1/social/media/" + uploadId, width: 1280, height: 720 }]
      }],
      rowCount: 1
    };
  };
  const db = { query, withTransaction: async (fn: (c: PoolClient) => unknown) => fn({ query } as unknown as PoolClient) } as unknown as DatabaseService;
  const social = new SocialService(db, {} as AuditService, {} as never);

  const storefront = await social.publicMerchantStorefrontFeed("m-1", 10, 0);
  assert.match(publicSql, /COALESCE\(u\.media_url,'\/v1\/social\/public\/media\/'\|\|u\.id\)/);
  const storeMedia = (storefront.items[0] as Record<string, unknown>).media as Row[];
  assert.equal(storeMedia[0]?.aspectRatio, 1080 / 1920);

  const feed = await social.feed("viewer-1", 20, 0);
  const feedMedia = (feed.items[0] as Record<string, unknown>).media as Row[];
  assert.ok(Math.abs(Number(feedMedia[0]?.aspectRatio) - 16 / 9) < 1e-9);
  assert.equal(feedMedia[0]?.width, 1280);
  assert.equal(feedMedia[0]?.height, 720);
});
