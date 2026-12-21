import assert from "node:assert/strict";
import test from "node:test";
import type { PoolClient } from "pg";
import { CourierService } from "../src/modules/courier/courier.service.js";
import {
  canCourierAcceptParcel,
  canCourierTakeDeliveryOrder,
  hasActiveParcelRequest
} from "../src/modules/dispatch/courier-work.js";

test("an active parcel blocks every delivery assignment entry point", () => {
  assert.equal(canCourierTakeDeliveryOrder(true), false);
  assert.equal(canCourierTakeDeliveryOrder(false), true);
});

test("parcel acceptance rejects active order work even if availability is inconsistent", () => {
  assert.equal(canCourierAcceptParcel({ activeOrderId: "order-1", hasActiveDeliveryAssignment: false, hasActiveParcel: false }), false);
  assert.equal(canCourierAcceptParcel({ activeOrderId: null, hasActiveDeliveryAssignment: true, hasActiveParcel: false }), false);
  assert.equal(canCourierAcceptParcel({ activeOrderId: null, hasActiveDeliveryAssignment: false, hasActiveParcel: true }), false);
  assert.equal(canCourierAcceptParcel({ activeOrderId: null, hasActiveDeliveryAssignment: false, hasActiveParcel: false }), true);
});

test("active parcel lookup only uses columns available before migration 0042", async () => {
  const statements: string[] = [];
  let values: readonly unknown[] = [];
  const client = {
    query: async (sql: string, args?: readonly unknown[]) => {
      statements.push(sql);
      values = args ?? [];
      return sql.includes("to_regclass")
        ? { rows: [{ available: true }], rowCount: 1 }
        : { rows: [{ "?column?": 1 }], rowCount: 1 };
    }
  } as unknown as PoolClient;

  assert.equal(await hasActiveParcelRequest(client, "courier-1"), true);
  assert.equal(statements.length, 2);
  assert.match(statements[1] ?? "", /assigned_courier_user_id/);
  assert.match(statements[1] ?? "", /status/);
  assert.doesNotMatch(statements[1] ?? "", /assigned_at|picked_up_at|delivered_at|parcel_status_events/);
  assert.deepEqual(values, ["courier-1", ["assigned", "picked_up", "in_transit"]]);
});

test("older databases without parcel migration continue existing order dispatch", async () => {
  let statementCount = 0;
  const client = {
    query: async () => {
      statementCount += 1;
      return { rows: [{ available: false }], rowCount: 1 };
    }
  } as unknown as PoolClient;

  assert.equal(await hasActiveParcelRequest(client, "courier-1"), false);
  assert.equal(statementCount, 1);
});

test("courier location retention cleanup deletes old samples in bounded batches", async () => {
  const statements: Array<{ text: string; values: readonly unknown[] }> = [];
  const database = {
    query: async (text: string, values: readonly unknown[] = []) => {
      statements.push({ text, values });
      return { rows: [], rowCount: statements.length === 1 ? 1_000 : 10 };
    }
  };
  const service = new CourierService(
    database as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never
  );
  await (service as unknown as { cleanupLocationHistory(): Promise<void> }).cleanupLocationHistory();

  assert.equal(statements.length, 2);
  assert.match(statements[0]?.text ?? "", /DELETE FROM courier_location_samples/);
  assert.match(statements[0]?.text ?? "", /FOR UPDATE SKIP LOCKED/);
  assert.deepEqual(statements[0]?.values, [1_000, 30]);
});

test("recordLocation uses Redis fast path and batches DB writes when Redis is healthy", async () => {
  const queries: Array<{ text: string; values: readonly unknown[] }> = [];
  let txCalls = 0;
  const database = {
    query: async (text: string, values: readonly unknown[] = []) => {
      queries.push({ text, values });
      return { rows: [], rowCount: 1 };
    },
    withTransaction: async () => { txCalls += 1; throw new Error("should not open transaction"); }
  };
  const published: unknown[] = [];
  const latestLocation = {
    record: async (loc: unknown) => { published.push(loc); return true; }
  };
  const seenKeys = new Set<string>();
  const redis = {
    getJson: async (key: string) => key.startsWith("courier:availability:") ? { isOnline: true, activeOrderId: "order-1" } : null,
    setJson: async () => true,
    setIfAbsent: async (key: string) => { if (seenKeys.has(key)) return false; seenKeys.add(key); return true; },
    del: async () => true
  };
  const service = new CourierService(database as never, {} as never, {} as never, latestLocation as never, redis as never);

  const first = await service.recordLocation("courier-1", { latitude: 9.01, longitude: 38.75, accuracyMeters: 5 }, "op-key-1234567890");
  const dup = await service.recordLocation("courier-1", { latitude: 9.01, longitude: 38.75 }, "op-key-1234567890");
  assert.deepEqual(first, { recorded: true });
  assert.deepEqual(dup, { recorded: true });
  assert.equal(txCalls, 0);
  assert.equal(published.length, 1);
  assert.equal(queries.length, 0);

  await service.flushLocationBuffer();
  assert.equal(queries.length, 2);
  assert.match(queries[0]?.text ?? "", /UPDATE courier_availability ca SET/);
  assert.match(queries[1]?.text ?? "", /INSERT INTO courier_location_samples/);
});

test("recordLocation falls back to PostgreSQL transaction when Redis is unavailable", async () => {
  let txCalls = 0;
  const database = {
    query: async () => ({ rows: [], rowCount: 0 }),
    withTransaction: async (fn: (client: PoolClient) => Promise<unknown>) => {
      txCalls += 1;
      const client = {
        query: async (sql: string) => {
          if (sql.includes("FROM courier_availability")) return { rows: [{ active_order_id: null, is_online: true }], rowCount: 1 };
          return { rows: [], rowCount: 0 };
        }
      } as unknown as PoolClient;
      return fn(client);
    }
  };
  const latestLocation = { record: async () => false };
  const redis = {
    getJson: async () => null,
    setJson: async () => false,
    setIfAbsent: async () => null,
    del: async () => false
  };
  const service = new CourierService(database as never, {} as never, {} as never, latestLocation as never, redis as never);

  const res = await service.recordLocation("courier-1", { latitude: 9.01, longitude: 38.75 }, "op-key-abcdefghij");
  assert.deepEqual(res, { recorded: true });
  assert.equal(txCalls, 1);
});

test("setAvailability invalidates cached courier availability", async () => {
  const deleted: string[] = [];
  const database = {
    query: async () => ({ rows: [{ status: "approved" }], rowCount: 1 }),
    withTransaction: async (fn: (client: PoolClient) => Promise<unknown>) => fn({ query: async () => ({ rows: [], rowCount: 1 }) } as unknown as PoolClient)
  };
  const redis = { del: async (key: string) => { deleted.push(key); return true; } };
  const service = new CourierService(database as never, {} as never, {} as never, {} as never, redis as never);

  await service.setAvailability("courier-1", { isOnline: false });
  assert.deepEqual(deleted, ["courier:availability:courier-1"]);
});
