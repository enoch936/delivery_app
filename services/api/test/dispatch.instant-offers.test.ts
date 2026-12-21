import assert from "node:assert/strict";
import test from "node:test";
import type { PoolClient } from "pg";
import { DispatchService } from "../src/modules/dispatch/dispatch.service.js";

test("offerOrder flushes push and publishes realtime events after commit", async () => {
  const events: string[] = [];
  let flushCount = 0;
  const orderCreatedAt = new Date(Date.now() - 1_500);
  const client = {
    query: async (sql: string) => {
      if (sql.includes("FROM orders WHERE id = $1 FOR UPDATE")) {
        return { rows: [{ id: "order-1", status: "READY_FOR_PICKUP", fulfillment_type: "delivery", delivery_fee_minor: "5000", tip_minor: "0", currency: "ETB", user_id: "cust-1", created_at: orderCreatedAt }], rowCount: 1 };
      }
      if (sql.includes("FROM delivery_assignments WHERE order_id = $1")) return { rows: [], rowCount: 0 };
      if (sql.includes("information_schema.columns")) return { rows: [{ available: true }], rowCount: 1 };
      if (sql.includes("INSERT INTO delivery_assignments")) return { rows: [{ id: "assign-1" }], rowCount: 1 };
      if (sql.includes("INSERT INTO dispatch_offers")) return { rows: [{ id: "offer-1" }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    }
  } as unknown as PoolClient;
  const db = {
    query: async (sql: string) => {
      if (sql.includes("ST_DWithin")) {
        return {
          rows: [{
            user_id: "courier-1", courier_latitude: 9.01, courier_longitude: 38.75,
            pickup_latitude: 9.011, pickup_longitude: 38.751,
            active_assignments: "0", rating: "4.9", acceptance_rate: 0.95, pending_offers: "0", capacity_units: 2
          }],
          rowCount: 1
        };
      }
      return { rows: [], rowCount: 0 };
    },
    withTransaction: async (fn: (c: PoolClient) => Promise<unknown>) => {
      const res = await fn(client);
      events.push("tx.committed");
      return res;
    }
  };
  const notifications = { create: async () => ({ id: "notif-1" }) };
  const audit = { record: async () => undefined };
  const redis = {
    publish: async (_ch: string, payload: { type: string }) => { events.push(`redis:${payload.type}`); }
  };
  const push = {
    flushPending: async () => { flushCount += 1; events.push("push.flushed"); }
  };
  const service = new DispatchService(db as never, notifications as never, audit as never, redis as never, push as never);

  const result = await service.offerOrder({ orderId: "order-1", actorUserId: null, requestId: null });
  assert.equal(result.offersCreated, 1);
  assert.equal(flushCount, 1);
  assert.equal(events[0], "tx.committed");
  assert.ok(events.includes("redis:dispatch.offer.updated"));
  assert.ok(events.includes("redis:offer.received"));
  assert.ok(events.includes("push.flushed"));
});

test("sweepExpiredOffers expires overdue offers and reoffers to the next candidate", async () => {
  const published: string[] = [];
  let reofferedWithExclusion: boolean | null = null;
  const db = {
    withTransaction: async (fn: (c: PoolClient) => Promise<unknown>) => fn({
      query: async (sql: string) => {
        if (sql.includes("UPDATE dispatch_offers")) {
          return { rows: [{ id: "offer-1", order_id: "order-1", assignment_id: "assign-1", courier_user_id: "courier-1" }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }
    } as unknown as PoolClient)
  };
  const redis = {
    publish: async (_ch: string, payload: { type: string }) => { published.push(payload.type); }
  };
  const service = new DispatchService(db as never, {} as never, {} as never, redis as never);
  service.offerOrder = async (input) => {
    reofferedWithExclusion = input.excludeRecentOffers === true;
    return { assignmentId: "assign-2", offersCreated: 1, candidatesEvaluated: 1 };
  };

  const result = await service.sweepExpiredOffers();
  assert.deepEqual(result, { expired: 1, reoffered: 1 });
  assert.equal(reofferedWithExclusion, true);
  assert.ok(published.includes("dispatch.offer.updated"));
  assert.ok(published.includes("offer.expired"));
});

test("markOfferSeen updates only the owning courier offer and emits realtime event", async () => {
  const published: unknown[] = [];
  const db = {
    query: async (sql: string, values?: readonly unknown[]) => {
      if (sql.includes("information_schema.columns")) return { rows: [{ available: true }], rowCount: 1 };
      assert.deepEqual(values, ["offer-1", "courier-1"]);
      return { rows: [{ id: "offer-1", order_id: "order-1", assignment_id: "assign-1" }], rowCount: 1 };
    }
  };
  const redis = { publish: async (_ch: string, payload: unknown) => { published.push(payload); } };
  const service = new DispatchService(db as never, {} as never, {} as never, redis as never);

  const result = await service.markOfferSeen("courier-1", "offer-1");
  assert.deepEqual(result, { offerId: "offer-1", seen: true });
  assert.equal(published.length, 1);
});
