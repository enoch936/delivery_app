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
