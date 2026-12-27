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
  const service = new CourierService(database as never, {} as never, {} as never, latestLocation as never, redis as never, {} as never);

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
  const service = new CourierService(database as never, {} as never, {} as never, latestLocation as never, redis as never, {} as never);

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
  const service = new CourierService(database as never, {} as never, {} as never, {} as never, redis as never, {} as never);

  await service.setAvailability("courier-1", { isOnline: false });
  assert.deepEqual(deleted, ["courier:availability:courier-1"]);
});

test("courier profile exposes server-computed verification progress with required documents", async () => {
  const database = {
    query: async (sql: string) => {
      if (sql.includes("FROM courier_profiles cp")) {
        return {
          rows: [{
            user_id: "courier-1", status: "pending", full_name: "Courier One", email: null, avatar_url: null,
            vehicle_type: "motorcycle", vehicle_model: "Bajaj", vehicle_plate: "AA-1111", license_number: null,
            service_zone_id: null, city_id: "city-1", service_category_slug: "parcel", capacity_units: 2,
            rating_average: "0", completed_deliveries: 0, rejection_reason: null, last_decision_reason: null,
            availability_preferences: {}, verification_submitted_at: null, suspended_at: null, reactivated_at: null,
            is_online: false, accepting_offers: false, last_seen_at: null, active_order_id: null,
            latitude: null, longitude: null, created_at: new Date("2026-12-01T00:00:00.000Z")
          }],
          rowCount: 1
        };
      }
      if (sql.includes("FROM courier_documents WHERE")) {
        return {
          rows: [
            { id: "doc-1", document_type: "national_id", status: "approved", review_notes: null, original_name: "id.jpg", content_type: "image/jpeg", size_bytes: 100, expires_at: null, created_at: new Date("2026-12-01T00:00:00.000Z") },
            { id: "doc-2", document_type: "driving_license", status: "rejected", review_notes: "Blurry", original_name: "license.jpg", content_type: "image/jpeg", size_bytes: 100, expires_at: null, created_at: new Date("2026-12-01T00:00:00.000Z") }
          ],
          rowCount: 2
        };
      }
      if (sql.includes("FROM courier_vehicles")) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("FROM payout_accounts")) {
        return { rows: [{ "?column?": 1 }], rowCount: 1 };
      }
      if (sql.includes("FROM courier_profiles WHERE")) {
        return { rows: [{ city_id: "city-1", service_category_slug: "parcel", vehicle_type: "motorcycle" }], rowCount: 1 };
      }
      if (sql.includes("FROM courier_verification_requirements")) {
        return {
          rows: [
            { document_type: "national_id", is_required: true, requires_expiry: false, max_age_days: null, sort_order: 10 },
            { document_type: "driving_license", is_required: true, requires_expiry: true, max_age_days: 3650, sort_order: 20 },
            { document_type: "insurance", is_required: true, requires_expiry: true, max_age_days: 365, sort_order: 50 }
          ],
          rowCount: 3
        };
      }
      throw new Error(`Unexpected query: ${sql}`);
    }
  };
  const service = new CourierService(database as never, {} as never, {} as never, {} as never, { getJson: async () => null, setJson: async () => false } as never, {} as never);

  const profile = await service.profile("courier-1");
  assert.equal(profile.verificationProgress.total, 4);
  assert.equal(profile.verificationProgress.completed, 2);
  assert.equal(profile.verificationProgress.percent, 50);
  assert.deepEqual(profile.verificationProgress.steps.map((step) => [step.key, step.done]), [
    ["documents", false],
    ["vehicle", true],
    ["payout", true],
    ["training", false]
  ]);
  assert.deepEqual(profile.verificationProgress.steps[0]?.missing, ["Driving License", "Insurance"]);
  assert.equal(profile.verificationProgress.steps[0]?.fixAction, "upload_document:driving_license");
  assert.equal(profile.verificationProgress.steps[3]?.fixAction, "complete_training");
});

test("completing safety training records a verification event and returns updated progress", async () => {
  const statements: Array<{ sql: string; values: readonly unknown[] | undefined }> = [];
  const database = {
    query: async (sql: string, values?: readonly unknown[]) => {
      statements.push({ sql, values });
      if (sql.includes("UPDATE courier_profiles")) {
        return { rows: [{ status: "draft" }], rowCount: 1 };
      }
      if (sql.includes("INSERT INTO courier_verification_events")) {
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("FROM courier_profiles cp")) {
        return {
          rows: [{
            user_id: "courier-1", status: "draft", full_name: "Courier One", email: null, avatar_url: null,
            vehicle_type: "motorcycle", vehicle_model: "Bajaj", vehicle_plate: "AA-1111", license_number: null,
            service_zone_id: null, city_id: "city-1", service_category_slug: "parcel", capacity_units: 2,
            rating_average: "0", completed_deliveries: 0, rejection_reason: null, last_decision_reason: null,
            availability_preferences: { onboarding: { trainingCompletedAt: "2026-12-22T15:00:00Z" } },
            verification_submitted_at: null, suspended_at: null, reactivated_at: null,
            is_online: false, accepting_offers: false, last_seen_at: null, active_order_id: null,
            latitude: null, longitude: null, created_at: new Date("2026-12-01T00:00:00.000Z")
          }],
          rowCount: 1
        };
      }
      if (sql.includes("FROM courier_documents WHERE")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM courier_vehicles")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM payout_accounts")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM courier_profiles WHERE")) return { rows: [{ city_id: "city-1", service_category_slug: "parcel", vehicle_type: "motorcycle" }], rowCount: 1 };
      if (sql.includes("FROM courier_verification_requirements")) return { rows: [], rowCount: 0 };
      throw new Error(`Unexpected query: ${sql}`);
    }
  };
  const service = new CourierService(database as never, {} as never, {} as never, {} as never, { getJson: async () => null, setJson: async () => false } as never, {} as never);

  const result = await service.completeTraining("courier-1", { trainingAcknowledged: true });
  assert.match(statements[0]?.sql ?? "", /jsonb_set/);
  assert.match(statements[1]?.sql ?? "", /courier_verification_events/);
  assert.equal(result.verificationProgress.steps[3]?.done, true);
  assert.equal(result.verificationProgress.percent, 75);
});

