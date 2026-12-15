import assert from "node:assert/strict";
import test from "node:test";
import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import type { PoolClient } from "pg";
import type { AuditInput, AuditService } from "../src/common/audit.service.js";
import type { DatabaseService } from "../src/database/database.service.js";
import type { MapsService } from "../src/modules/maps/maps.service.js";
import type { NotificationsService } from "../src/modules/notifications/notifications.service.js";
import { courierCanServe, ParcelService } from "../src/modules/parcel/parcel.service.js";

type QueryResultLike = Readonly<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
type QueryHandler = (sql: string, values?: readonly unknown[]) => Promise<QueryResultLike>;

function service(handler: QueryHandler) {
  const query: QueryHandler = async (sql, values) => {
    if (sql.includes("SELECT slug FROM courier_delivery_types WHERE slug = $1 AND is_active = true")) {
      const slug = String(values?.[0] ?? "parcel");
      return { rows: slug === "missing-type" ? [] : [{ slug }], rowCount: 1 };
    }
    return handler(sql, values);
  };
  const client = { query } as unknown as PoolClient;
  const database = {
    query,
    withTransaction: async <T>(work: (tx: PoolClient) => Promise<T>) => work(client)
  } as unknown as DatabaseService;
  const audits: AuditInput[] = [];
  const audit = { record: async (entry: AuditInput) => { audits.push(entry); } } as unknown as AuditService;
  const notifications = { create: async () => ({ id: "notification-1" }) } as unknown as NotificationsService;
  const maps = {
    route: async () => ({ distanceMeters: 3_000, durationSeconds: 600, shape: [], legs: [] })
  } as unknown as MapsService;
  const media = {
    attachToParcel: async (_client: PoolClient, _userId: string, _parcelId: string, ids: readonly string[]) => ids.map((uploadId, sortOrder) => ({ uploadId, sortOrder })),
    listParcelMedia: async () => []
  };
  return { parcel: new ParcelService(database, audit, notifications, maps, media as never), audits };
}

function validInput() {
  return {
    pickupAddressLine: "House 4, Bole",
    pickupLatitude: 9.01,
    pickupLongitude: 38.76,
    dropoffAddressLine: "Office 2, Kazanchis",
    dropoffLatitude: 9.02,
    dropoffLongitude: 38.77,
    recipientName: "Recipient",
    recipientPhoneE164: "+251911123456",
    packageDescription: "Paper documents",
    packageSize: "small"
  };
}

test("requires both pinned coordinates before querying storage", async () => {
  let queried = false;
  const { parcel } = service(async () => {
    queried = true;
    return { rows: [], rowCount: 0 };
  });

  await assert.rejects(
    parcel.create("user-1", { ...validInput(), pickupLatitude: Number.NaN }, "parcel-idempotency-1", null),
    BadRequestException
  );
  assert.equal(queried, false);
});

test("rejects restricted parcels before requesting a quote", async () => {
  let queried = false;
  const { parcel } = service(async () => {
    queried = true;
    return { rows: [], rowCount: 0 };
  });

  await assert.rejects(
    parcel.create("user-1", { ...validInput(), packageDescription: "firearm" }, "parcel-idempotency-2", null),
    BadRequestException
  );
  assert.equal(queried, false);
});

test("rejects invalid scheduled pickup values before writing", async () => {
  let inserted = false;
  const { parcel } = service(async (sql) => {
    if (sql.includes("pricing_rules")) return { rows: [], rowCount: 0 };
    inserted = sql.includes("INSERT INTO parcel_requests");
    return { rows: [], rowCount: 0 };
  });

  await assert.rejects(
    parcel.create("user-1", { ...validInput(), scheduledPickupAt: "not-a-date" }, "parcel-idempotency-3", null),
    BadRequestException
  );
  assert.equal(inserted, false);
});

test("creates a priced, idempotent parcel request and records its first event", async () => {
  const statements: string[] = [];
  const { parcel, audits } = service(async (sql) => {
    statements.push(sql);
    if (sql.includes("FROM pricing_rules")) return { rows: [], rowCount: 0 };
    if (sql.includes("INSERT INTO parcel_requests")) {
      return { rows: [{ id: "parcel-1", status: "requested", created_at: new Date("2026-12-12T12:00:00Z") }], rowCount: 1 };
    }
    if (sql.includes("SELECT request_path, response_status")) return { rows: [], rowCount: 0 };
    if (sql.includes("INSERT INTO idempotency_records")) return { rows: [], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  });

  const response = await parcel.create("user-1", validInput(), "parcel-idempotency-4", "request-1");

  assert.deepEqual(response, {
    id: "parcel-1",
    status: "requested",
    deliveryTypeSlug: "parcel",
    imageCount: 0,
    estimatedPriceMinor: 5_300,
    currency: "ETB",
    createdAt: "2026-12-12T12:00:00.000Z"
  });
  assert.ok(statements.some((sql) => sql.includes("INSERT INTO parcel_status_events")));
  assert.ok(statements.some((sql) => sql.includes("INSERT INTO idempotency_records")));
  assert.equal(audits[0]?.action, "parcel.request_created");
});

test("rejects inactive delivery types before quote creation", async () => {
  const { parcel } = service(async () => ({ rows: [], rowCount: 0 }));
  await assert.rejects(
    parcel.create("user-1", { ...validInput(), deliveryTypeSlug: "missing-type" }, "parcel-idempotency-5", null),
    BadRequestException
  );
});

test("courier service scopes accept legacy general, universal and exact categories", () => {
  assert.equal(courierCanServe(null, "documents"), true);
  assert.equal(courierCanServe("courier", "documents"), true);
  assert.equal(courierCanServe("documents", "documents"), true);
  assert.equal(courierCanServe("retail", "documents"), false);
});

test("commits a failed recipient-code attempt before returning an error", async () => {
  const statements: string[] = [];
  const { parcel } = service(async (sql) => {
    statements.push(sql);
    return {
      rows: [{
        id: "parcel-1",
        requester_user_id: "sender-1",
        status: "in_transit",
        assigned_courier_user_id: "courier-1",
        delivery_code_hash: "0".repeat(64),
        delivery_attempt_count: 0
      }],
      rowCount: 1
    };
  });

  await assert.rejects(
    parcel.transitionAsCourier("courier-1", "parcel-1", "delivered", "123456", null),
    BadRequestException
  );
  assert.ok(statements.some((sql) => sql.includes("delivery_attempt_count = delivery_attempt_count + 1")));
  assert.ok(!statements.some((sql) => sql.includes("SET status = $2")));
});

test("prevents a courier from acting on a parcel assigned to another courier", async () => {
  const { parcel } = service(async () => ({
    rows: [{
      id: "parcel-1",
      requester_user_id: "sender-1",
      status: "assigned",
      assigned_courier_user_id: "courier-2"
    }],
    rowCount: 1
  }));

  await assert.rejects(
    parcel.transitionAsCourier("courier-1", "parcel-1", "picked_up", undefined, null),
    ForbiddenException
  );
});

test("locks recipient-code confirmation after five failed attempts", async () => {
  let verified = false;
  const { parcel } = service(async (sql) => {
    if (sql.includes("SELECT * FROM parcel_requests")) {
      return { rows: [{
        id: "parcel-1",
        requester_user_id: "sender-1",
        status: "in_transit",
        assigned_courier_user_id: "courier-1",
        delivery_code_hash: "0".repeat(64),
        delivery_attempt_count: 5
      }], rowCount: 1 };
    }
    verified = sql.includes("delivery_attempt_count = delivery_attempt_count + 1");
    return { rows: [], rowCount: 0 };
  });

  await assert.rejects(
    parcel.transitionAsCourier("courier-1", "parcel-1", "delivered", "123456", null),
    ConflictException
  );
  assert.equal(verified, false);
});
