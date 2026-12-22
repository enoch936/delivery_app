import assert from "node:assert/strict";
import test from "node:test";
import { BadRequestException } from "@nestjs/common";
import type { AuditService } from "../src/common/audit.service.js";
import { decodeKeysetCursor, encodeKeysetCursor } from "../src/common/cursor.js";
import type { DatabaseService } from "../src/database/database.service.js";
import type { LedgerService } from "../src/modules/ledger/ledger.service.js";
import { MerchantService } from "../src/modules/merchant/merchant.service.js";
import type { NotificationsService } from "../src/modules/notifications/notifications.service.js";
import { OrdersService } from "../src/modules/orders/orders.service.js";
import { SocialService } from "../src/modules/social/social.service.js";

type QueryHandler = (sql: string, values?: readonly unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;

function database(handler: QueryHandler): DatabaseService {
  return { query: handler, withTransaction: async () => { throw new Error("not used"); } } as unknown as DatabaseService;
}

const POST_ID = "11111111-1111-4111-8111-111111111111";
const ORDER_ID = "22222222-2222-4222-8222-222222222222";
const MERCHANT_ID = "33333333-3333-4333-8333-333333333333";
const CREATED_AT = new Date("2026-12-20T10:00:00.000Z");

test("keyset cursors round-trip and reject malformed values", () => {
  const cursor = encodeKeysetCursor({ id: POST_ID, created_at: CREATED_AT });
  assert.deepEqual(decodeKeysetCursor(cursor), { createdAt: CREATED_AT.toISOString(), id: POST_ID });
  assert.equal(decodeKeysetCursor(null), null);
  assert.throws(() => decodeKeysetCursor("not-a-cursor"), BadRequestException);
  assert.throws(() => encodeKeysetCursor({ id: "not-a-uuid", created_at: CREATED_AT }), /UUID id/);
});

test("order list uses a cursor filter without shrinking the reported total", async () => {
  let countValues: readonly unknown[] = [];
  let listSql = "";
  let listValues: readonly unknown[] = [];
  const db = database(async (sql, values = []) => {
    if (sql.includes("count(*) FILTER")) return { rows: [{ all: "7", active: "2", past: "3", cancelled: "1", failed: "1" }], rowCount: 1 };
    if (sql.includes("SELECT count(*)::text AS count")) {
      countValues = values;
      return { rows: [{ count: "7" }], rowCount: 1 };
    }
    listSql = sql;
    listValues = values;
    return { rows: [{ id: ORDER_ID, order_number: "D-1", status: "DELIVERED", payment_status: "PAID", currency: "ETB", total_minor: "100", merchant_name: "Merchant", item_count: "1", delivery_estimate_minutes: 20, created_at: CREATED_AT, updated_at: CREATED_AT }], rowCount: 1 };
  });
  const service = new OrdersService(db, {} as AuditService, {} as NotificationsService, {} as LedgerService);
  const cursor = encodeKeysetCursor({ id: ORDER_ID, created_at: CREATED_AT });
  const decoded = decodeKeysetCursor(cursor);
  assert.ok(decoded);

  const result = await service.list({ userId: "user-1", limit: 1, offset: 5, cursor });

  assert.deepEqual(countValues, ["user-1"]);
  assert.match(listSql, /o\.created_at < \$2::timestamptz/);
  assert.match(listSql, /o\.id < \$3::uuid/);
  assert.deepEqual(listValues, ["user-1", decoded.createdAt, ORDER_ID, 1, 0]);
  assert.equal(result.total, 7);
  assert.equal(result.nextCursor, encodeKeysetCursor({ id: ORDER_ID, created_at: CREATED_AT }));
});

test("merchant order list forwards a cursor and keeps the full total", async () => {
  let countValues: readonly unknown[] = [];
  let countSql = "";
  let listSql = "";
  let previewSql = "";
  let listValues: readonly unknown[] = [];
  const db = database(async (sql, values = []) => {
    if (sql.includes("FROM merchant_members mm")) {
      return { rows: [{ user_id: "owner-1", merchant_id: MERCHANT_ID, role: "owner", display_name: "Merchant", commission_bps: 0, is_active: true, permissions: [] }], rowCount: 1 };
    }
    if (sql.includes("SELECT count(*)::int AS count FROM orders")) {
      countSql = sql;
      countValues = values;
      return { rows: [{ count: 7 }], rowCount: 1 };
    }
    if (sql.includes("FROM orders o JOIN merchants m")) {
      listSql = sql;
      listValues = values;
      return { rows: [{ id: ORDER_ID, order_number: "D-1", status: "DELIVERED", payment_status: "PAID", total_minor: "100", currency: "ETB", created_at: CREATED_AT, item_count: "1", fulfillment_type: "delivery", pickup_location_id: null }], rowCount: 1 };
    }
    if (sql.includes("FROM order_items oi")) {
      previewSql = sql;
      return {
        rows: [{
          order_id: ORDER_ID,
          display_name: "Injera",
          quantity: 1,
          image_url: "/injera.jpg",
          options: [{ displayName: "Extra injera", priceDeltaMinor: 2000 }],
        }],
        rowCount: 1,
      };
    }
    return { rows: [], rowCount: 0 };
  });
  const service = new MerchantService(db, {} as never, {} as never, {} as never, {} as never, {} as never);
  const cursor = encodeKeysetCursor({ id: ORDER_ID, created_at: CREATED_AT });
  const decoded = decodeKeysetCursor(cursor);
  assert.ok(decoded);

  const result = await service.listOrders("owner-1", "history", 1, 5, cursor);

  assert.deepEqual(countValues, [MERCHANT_ID, "history"]);
  assert.match(countSql, /status IN \('DELIVERED','CANCELLED','FAILED'/);
  assert.match(listSql, /o\.created_at < \$3::timestamptz/);
  assert.match(listSql, /o\.id < \$4::uuid/);
  assert.match(listSql, /o\.status IN \('DELIVERED','CANCELLED','FAILED'/);
  assert.deepEqual(listValues, [MERCHANT_ID, "history", decoded.createdAt, ORDER_ID, 1, 0]);
  assert.equal(result.total, 7);
  assert.equal(result.nextCursor, encodeKeysetCursor({ id: ORDER_ID, created_at: CREATED_AT }));
  assert.match(previewSql, /oi\.options/);
  assert.deepEqual(result.items[0]?.previewItems[0]?.options, [
    { displayName: "Extra injera", priceDeltaMinor: 2000 },
  ]);
});

test("social feed uses a keyset cursor and ignores offset when one is supplied", async () => {
  let feedSql = "";
  let feedValues: readonly unknown[] = [];
  const db = database(async (sql, values = []) => {
    feedSql = sql;
    feedValues = values;
    return { rows: [{ id: POST_ID, author_user_id: "author-1", can_delete: false, author_type: "user", author_entity_id: "author-1", author_name: "Author", handle: null, body: "Hello", visibility: "public", created_at: CREATED_AT, edited_at: null, like_count: "0", comment_count: "0", share_count: "0", repost_count: "0", viewer_liked: false, viewer_bookmarked: false, viewer_reposted: false, media: [] }], rowCount: 1 };
  });
  const service = new SocialService(db, {} as AuditService, {} as NotificationsService);
  const cursor = encodeKeysetCursor({ id: POST_ID, created_at: CREATED_AT });
  const decoded = decodeKeysetCursor(cursor);
  assert.ok(decoded);

  const result = await service.feed("viewer-1", 1, 7, undefined, undefined, false, undefined, cursor);

  assert.match(feedSql, /p\.created_at < \$9::timestamptz/);
  assert.match(feedSql, /p\.id < \$10::uuid/);
  assert.equal(feedValues[3], 0);
  assert.deepEqual(feedValues.slice(-2), [decoded.createdAt, POST_ID]);
  assert.equal(result.nextCursor, encodeKeysetCursor({ id: POST_ID, created_at: CREATED_AT }));
});

test("public storefront feed uses a keyset cursor with stable parameter positions", async () => {
  let feedSql = "";
  let feedValues: readonly unknown[] = [];
  const db = database(async (sql, values = []) => {
    feedSql = sql;
    feedValues = values;
    return { rows: [{ id: POST_ID, body: "Hello", created_at: CREATED_AT, edited_at: null, merchant_name: "Merchant", logo_url: null, cover_image_url: null, like_count: "0", comment_count: "0", share_count: "0", media: [] }], rowCount: 1 };
  });
  const service = new SocialService(db, {} as AuditService, {} as NotificationsService);
  const cursor = encodeKeysetCursor({ id: POST_ID, created_at: CREATED_AT });
  const decoded = decodeKeysetCursor(cursor);
  assert.ok(decoded);

  const result = await service.publicMerchantStorefrontFeed(MERCHANT_ID, 1, 7, cursor);

  assert.match(feedSql, /p\.created_at < \$2::timestamptz/);
  assert.match(feedSql, /p\.id < \$3::uuid/);
  assert.match(feedSql, /LIMIT \$4 OFFSET \$5/);
  assert.deepEqual(feedValues, [MERCHANT_ID, decoded.createdAt, POST_ID, 1, 0]);
  assert.equal(result.nextCursor, encodeKeysetCursor({ id: POST_ID, created_at: CREATED_AT }));
});
