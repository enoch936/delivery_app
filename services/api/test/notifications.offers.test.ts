import assert from "node:assert/strict";
import test from "node:test";
import type { DatabaseService } from "../src/database/database.service.js";
import type { PushService } from "../src/modules/push/push.service.js";
import type { RedisService } from "../src/redis/redis.service.js";
import { NotificationsService } from "../src/modules/notifications/notifications.service.js";

test("offer alert preferences reject daily caps above the server limit", async () => {
  const database = {
    query: async () => ({ rows: [], rowCount: 0 })
  } as unknown as DatabaseService;
  const service = new NotificationsService(database, {} as PushService, {} as RedisService);

  await assert.rejects(service.updatePreferences("user-1", { offerPushDailyCap: 6 }), /0 to 5 per day/);
});

test("offer push dispatch stops at the configured daily cap", async () => {
  const queries: string[] = [];
  let flushes = 0;
  const database = {
    query: async (sql: string) => {
      queries.push(sql);
      if (sql.includes("FROM notification_preferences np")) return { rows: [{ user_id: "user-1", daily_cap: 1 }], rowCount: 1 };
      if (sql.includes("FROM notification_deliveries d JOIN notifications")) return { rows: [{ count: "1" }], rowCount: 1 };
      throw new Error(`Unexpected query: ${sql}`);
    }
  } as unknown as DatabaseService;
  const push = { enabled: true, flushPending: async () => { flushes += 1; } } as unknown as PushService;
  const service = new NotificationsService(database, push, {} as RedisService);

  await (service as unknown as { dispatchOfferPushes(): Promise<void> }).dispatchOfferPushes();

  assert.equal(queries.length, 2);
  assert.equal(queries.some((sql) => sql.includes("FROM discovery_banners")), false);
  assert.equal(flushes, 0);
});

test("offer push dispatch rechecks opt-in and cap inside a per-user transaction", async () => {
  const statements: string[] = [];
  let flushes = 0;
  const offerRow = {
    offer_id: "banner:11111111-1111-4111-8111-111111111111", source_type: "banner", title: "Lunch deal", body: "Today only",
    image_url: null, accent_color: "#123456", code: "LUNCH", starts_at: new Date(), ends_at: null,
    target_merchant_id: null, target_category_slug: null, merchant_name: null, offer_kind: null, offer_value: null,
    currency: null, minimum_order_minor: null, read_at: null, push_sent_at: null, created_at: new Date()
  };
  const databaseHandler = async (sql: string) => {
    statements.push(sql);
    if (sql.includes("FROM notification_preferences np")) return { rows: [{ user_id: "user-1", daily_cap: 1 }], rowCount: 1 };
    if (sql.includes("FROM notification_deliveries d JOIN notifications")) return { rows: [{ count: "0" }], rowCount: 1 };
    if (sql.includes("FROM discovery_banners")) return { rows: [offerRow], rowCount: 1 };
    throw new Error(`Unexpected query: ${sql}`);
  };
  const client = {
    query: async (sql: string) => {
      statements.push(sql);
      if (sql.includes("pg_advisory_xact_lock")) return { rows: [], rowCount: 1 };
      if (sql.includes("SELECT offer_push_daily_cap")) return { rows: [{ daily_cap: 1 }], rowCount: 1 };
      if (sql.includes("SELECT count(*)::text AS count FROM notification_deliveries")) return { rows: [{ count: "0" }], rowCount: 1 };
      if (sql.includes("INSERT INTO notification_offer_state")) return { rows: [{ offer_id: offerRow.offer_id }], rowCount: 1 };
      if (sql.includes("INSERT INTO notifications")) return { rows: [{ id: "notification-1" }], rowCount: 1 };
      if (sql.includes("INSERT INTO notification_deliveries")) return { rows: [], rowCount: 2 };
      if (sql.includes("UPDATE notification_preferences SET offer_push_last_sent_at")) return { rows: [], rowCount: 1 };
      throw new Error(`Unexpected transaction query: ${sql}`);
    }
  };
  const database = {
    query: databaseHandler,
    withTransaction: async <T>(work: (tx: never) => Promise<T>) => work(client as never)
  } as unknown as DatabaseService;
  const push = { enabled: true, flushPending: async () => { flushes += 1; } } as unknown as PushService;
  const redis = { publish: async () => undefined } as unknown as RedisService;
  const service = new NotificationsService(database, push, redis);

  await (service as unknown as { dispatchOfferPushes(): Promise<void> }).dispatchOfferPushes();

  assert.equal(statements.some((sql) => sql.includes("pg_advisory_xact_lock")), true);
  assert.equal(statements.some((sql) => sql.includes("offer_push_daily_cap > 0")), true);
  assert.equal(statements.some((sql) => sql.includes("INSERT INTO notification_offer_state")), true);
  assert.equal(flushes, 1);
});

test("offer push opt-in gates push delivery creation", async () => {
  const queries: Array<{ sql: string; values: readonly unknown[] }> = [];
  const published: Array<{ channel: string; payload: unknown }> = [];
  const database = {
    query: async (sql: string, values: readonly unknown[] = []) => {
      queries.push({ sql, values });
      return { rows: [], rowCount: 1 };
    },
    getPool: () => ({ query: async (sql: string, values: readonly unknown[] = []) => {
      queries.push({ sql, values });
      if (sql.includes("INSERT INTO notifications")) return { rows: [{ id: "notification-1", created_at: new Date("2026-12-30T12:00:00.000Z") }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    } })
  } as unknown as DatabaseService;
  const push = { flushPending: async () => undefined } as unknown as PushService;
  const redis = { publish: async (channel: string, payload: unknown) => { published.push({ channel, payload }); } } as unknown as RedisService;
  const service = new NotificationsService(database, push, redis);

  await service.create({ userId: "user-1", type: "offer.available", title: "Lunch deal", body: "Available today", data: { offerId: "offer-1" } });

  const delivery = queries.find((query) => query.sql.includes("INSERT INTO notification_deliveries"));
  assert.match(delivery?.sql ?? "", /np\.promotions AND np\.offer_push_enabled/);
  assert.equal(delivery?.values[2], true);
  assert.equal(published.length, 1);
  assert.equal(published[0]?.channel, "app:realtime");
  const event = published[0]?.payload as { userId?: string; type?: string; data?: Record<string, unknown> };
  assert.equal(event.userId, "user-1");
  assert.equal(event.type, "notification.created");
  assert.deepEqual({
    id: event.data?.id,
    category: event.data?.category,
    title: event.data?.title,
    body: event.data?.body,
    createdAt: event.data?.createdAt,
    offerId: event.data?.offerId,
    nestedOfferId: (event.data?.data as Record<string, unknown> | undefined)?.offerId
  }, {
    id: "notification-1",
    category: "offers",
    title: "Lunch deal",
    body: "Available today",
    createdAt: "2026-12-30T12:00:00.000Z",
    offerId: "offer-1",
    nestedOfferId: "offer-1"
  });
});
