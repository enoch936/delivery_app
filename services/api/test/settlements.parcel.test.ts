import assert from "node:assert/strict";
import test from "node:test";
import type { PoolClient } from "pg";
import type { AuditService } from "../src/common/audit.service.js";
import type { DatabaseService } from "../src/database/database.service.js";
import { CourierService } from "../src/modules/courier/courier.service.js";
import type { LatestLocationService } from "../src/redis/latest-location.service.js";
import type { OrdersService } from "../src/modules/orders/orders.service.js";
import type { SupportService } from "../src/modules/support/support.service.js";
import { SettlementsService } from "../src/modules/settlements/settlements.service.js";

type QueryResult = { rows: Record<string, unknown>[]; rowCount: number | null };
type Query = (sql: string, values?: readonly unknown[]) => Promise<QueryResult>;

const orderRow = {
  order_id: "order-1", courier_user_id: "courier-1", courier_name: "Courier One", courier_phone: "+251900000001",
  currency: "ETB", courier_earning_minor: "500", tip_minor: "50"
};
const parcelRow = {
  parcel_request_id: "parcel-1", courier_user_id: "courier-1", courier_name: "Courier One", courier_phone: "+251900000001",
  currency: "ETB", courier_earning_minor: "2000", delivered_at: new Date("2026-12-14T10:00:00.000Z")
};

function settlementService(query: Query, options: { transaction?: boolean } = {}) {
  const client = { query } as unknown as PoolClient;
  const database = {
    query,
    getPool: () => ({ query }),
    withTransaction: async <T>(work: (tx: PoolClient) => Promise<T>) => {
      assert.equal(options.transaction, true);
      return work(client);
    }
  } as unknown as DatabaseService;
  const audit = { record: async () => undefined } as unknown as AuditService;
  return new SettlementsService(database, {} as never, audit);
}

test("courier settlement preview combines paid parcel earnings with order earnings", async () => {
  const service = settlementService(async (sql) => {
    if (sql.includes("FROM parcel_financials pf")) return { rows: [parcelRow], rowCount: 1 };
    if (sql.includes("JOIN delivery_assignments da")) return { rows: [orderRow], rowCount: 1 };
    throw new Error(`Unexpected query: ${sql}`);
  });
  const preview = await service.preview("courier", new Date("2026-12-01T00:00:00Z"), new Date("2026-12-15T00:00:00Z"));
  const item = preview.items[0];
  assert.ok(item);
  assert.ok("parcelCount" in item);
  assert.equal(item.orderCount, 1);
  assert.equal(item.parcelCount, 1);
  assert.equal(item.deliveryCount, 2);
  assert.equal(item.grossMinor, 2500);
  assert.equal(item.tipsMinor, 50);
  assert.equal(item.netPayableMinor, 2550);
});

test("payout generation inserts parcel payout lines and includes them in totals", async () => {
  const statements: Array<{ sql: string; values: readonly unknown[] | undefined }> = [];
  const service = settlementService(async (sql, values) => {
    statements.push({ sql, values });
    if (sql.includes("FROM parcel_financials pf")) return { rows: [parcelRow], rowCount: 1 };
    if (sql.includes("JOIN delivery_assignments da")) return { rows: [orderRow], rowCount: 1 };
    if (sql.includes("SELECT id, status FROM courier_payouts")) return { rows: [], rowCount: 0 };
    if (sql.includes("INSERT INTO courier_payouts")) return { rows: [{ id: "payout-1" }], rowCount: 1 };
    if (sql.includes("INSERT INTO courier_payout_orders")) return { rows: [], rowCount: 1 };
    if (sql.includes("INSERT INTO courier_payout_parcels")) return { rows: [], rowCount: 1 };
    if (sql.includes("FROM (")) return { rows: [{ earnings: "2500", tips: "50", net: "2550", order_count: 1, parcel_count: 1 }], rowCount: 1 };
    if (sql.includes("UPDATE courier_payouts SET")) return { rows: [], rowCount: 1 };
    throw new Error(`Unexpected query: ${sql}`);
  }, { transaction: true });
  const result = await service.generate({
    kind: "courier", from: new Date("2026-12-01T00:00:00Z"), to: new Date("2026-12-15T00:00:00Z"),
    actorUserId: "admin-1", requestId: "req-1"
  });
  const payout = result.generated[0];
  assert.ok(payout);
  assert.ok("parcelCount" in payout);
  assert.equal(payout.parcelCount, 1);
  assert.equal(payout.orderCount, 1);
  assert.equal(payout.netPayableMinor, 2550);
  const parcelInsert = statements.find(({ sql }) => sql.includes("INSERT INTO courier_payout_parcels"));
  assert.deepEqual(parcelInsert?.values, ["payout-1", "parcel-1", 2000]);
  assert.ok(statements.some(({ sql }) => sql.includes("FROM courier_payout_parcels WHERE payout_id = $1")));
});

test("courier earnings include paid delivered parcels in totals and recent history", async () => {
  const database = {
    query: async (sql: string) => {
      if (sql.includes("AS delivered")) return { rows: [{ delivered: 2, gross: "700", tips: "25" }], rowCount: 1 };
      if (sql.includes("SELECT id, period_start")) return { rows: [], rowCount: 0 };
      if (sql.includes("SELECT source_type, order_number")) return {
        rows: [{ source_type: "parcel", order_number: "P-PARCEL-1", parcel_request_id: "parcel-1", delivered_at: new Date("2026-12-14T10:00:00.000Z"), courier_earning_minor: "200", tip_minor: "0", currency: "ETB" }],
        rowCount: 1
      };
      if (sql.includes("acceptance_rate")) return { rows: [{ rating_average: "4.8", acceptance_rate: 0.9 }], rowCount: 1 };
      if (sql.includes("daily_rows")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM cod_collections")) return { rows: [], rowCount: 0 };
      throw new Error(`Unexpected query: ${sql}`);
    }
  } as unknown as DatabaseService;
  const service = new CourierService(database, {} as OrdersService, {} as SupportService, {} as LatestLocationService, { getJson: async () => null, setJson: async () => true } as never, {} as never);
  const earnings = await service.earnings("courier-1");
  assert.equal(earnings.completedDeliveries, 2);
  assert.equal(earnings.grossEarningsMinor, 700);
  assert.equal(earnings.tipsMinor, 25);
  assert.equal(earnings.recentDeliveries[0]?.sourceType, "parcel");
  assert.equal(earnings.recentDeliveries[0]?.parcelRequestId, "parcel-1");
  assert.equal(earnings.recentDeliveries[0]?.earningMinor, 200);
  assert.equal(earnings.weeklyEarnings.length, 7);
  assert.equal(earnings.todayEarningsMinor, 0);
  assert.equal(earnings.cashOnHand.amountMinor, 0);
});

test("courier earnings report today, weekly bars, cash on hand and delivery breakdown", async () => {
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const todayKey = today.toISOString().slice(0, 10);
  const database = {
    query: async (sql: string) => {
      if (sql.includes("AS delivered")) return { rows: [{ delivered: 1, gross: "500", tips: "50" }], rowCount: 1 };
      if (sql.includes("SELECT id, period_start")) return {
        rows: [{ id: "payout-1", period_start: today, period_end: today, gross_earnings_minor: "500", deductions_minor: "30", tips_minor: "50", net_payable_minor: "520", currency: "ETB", status: "PENDING", paid_at: null }],
        rowCount: 1
      };
      if (sql.includes("SELECT source_type, order_number")) return {
        rows: [{ source_type: "order", order_number: "ORD-1", parcel_request_id: null, delivered_at: today, courier_earning_minor: "500", tip_minor: "50", currency: "ETB", payment_method: "cash" }],
        rowCount: 1
      };
      if (sql.includes("acceptance_rate")) return { rows: [{ rating_average: "4.9", acceptance_rate: 1 }], rowCount: 1 };
      if (sql.includes("daily_rows")) return {
        rows: [{ day: today, earnings_minor: "550", deliveries: 1 }],
        rowCount: 1
      };
      if (sql.includes("FROM cod_collections")) return {
        rows: [{ amount_minor: "1250", currency: "ETB", order_number: "ORD-1", collected_at: today }],
        rowCount: 1
      };
      throw new Error(`Unexpected query: ${sql}`);
    }
  } as unknown as DatabaseService;
  const service = new CourierService(database, {} as OrdersService, {} as SupportService, {} as LatestLocationService, { getJson: async () => null, setJson: async () => true } as never, {} as never);
  const earnings = await service.earnings("courier-1");
  assert.equal(earnings.todayEarningsMinor, 550);
  assert.equal(earnings.todayDeliveries, 1);
  assert.equal(earnings.weeklyEarnings.length, 7);
  assert.equal(earnings.weeklyEarnings[6]?.date, todayKey);
  assert.equal(earnings.weeklyEarnings[6]?.earningsMinor, 550);
  assert.equal(earnings.weeklyEarnings[0]?.earningsMinor, 0);
  assert.equal(earnings.cashOnHand.amountMinor, 1250);
  assert.equal(earnings.cashOnHand.items[0]?.orderNumber, "ORD-1");
  assert.deepEqual(earnings.recentDeliveries[0]?.breakdown, {
    baseDistanceMinor: 500,
    tipMinor: 50,
    bonusMinor: 0,
    deductionsMinor: null
  });
});

test("courier earnings disputes reject payouts belonging to another courier", async () => {
  const database = {
    query: async (sql: string, values?: readonly unknown[]) => {
      if (sql.includes("FROM courier_payouts")) {
        assert.deepEqual(values, ["payout-other", "courier-1"]);
        return { rows: [], rowCount: 0 };
      }
      throw new Error(`Unexpected query: ${sql}`);
    }
  } as unknown as DatabaseService;
  const service = new CourierService(database, {} as OrdersService, {} as SupportService, {} as LatestLocationService, { getJson: async () => null, setJson: async () => true } as never, {} as never);
  await assert.rejects(
    () => service.createEarningsDispute("courier-1", { subject: "Missing payout", message: "Payout missing", payoutId: "payout-other" }),
    /Payout not found/
  );
});


