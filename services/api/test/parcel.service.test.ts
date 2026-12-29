import assert from "node:assert/strict";
import test from "node:test";
import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import type { PoolClient } from "pg";
import type { AuditInput, AuditService } from "../src/common/audit.service.js";
import type { DatabaseService } from "../src/database/database.service.js";
import type { MapsService } from "../src/modules/maps/maps.service.js";
import type { NotificationsService } from "../src/modules/notifications/notifications.service.js";
import {
  courierCanServe,
  parcelDispatchBackoffSeconds,
  parcelDispatchRadiusMeters,
  ParcelService,
  PARCEL_DISPATCH_MAX_ATTEMPTS
} from "../src/modules/parcel/parcel.service.js";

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
  let inTransaction = false;
  const database = {
    query,
    withTransaction: async <T>(work: (tx: PoolClient) => Promise<T>) => {
      inTransaction = true;
      try { return await work(client); } finally { inTransaction = false; }
    }
  } as unknown as DatabaseService;
  const audits: AuditInput[] = [];
  const audit = { record: async (entry: AuditInput) => { audits.push(entry); } } as unknown as AuditService;
  const notificationEntries: unknown[] = [];
  const notifications = {
    create: async (input: unknown) => {
      notificationEntries.push(input);
      return { id: "notification-1" };
    }
  } as unknown as NotificationsService;
  const maps = {
    route: async () => ({ distanceMeters: 3_000, durationSeconds: 600, shape: [], legs: [] })
  } as unknown as MapsService;
  const media = {
    attachToParcel: async (_client: PoolClient, _userId: string, _parcelId: string, ids: readonly string[]) => ids.map((uploadId, sortOrder) => ({ uploadId, sortOrder })),
    listParcelMedia: async () => []
  };
  const refundCalls: Array<{ parcelId: string; reason: string; inTransaction: boolean }> = [];
  const payments = {
    recordParcelDelivered: async () => undefined,
    refundParcelIfUnassigned: async (parcelId: string, reason: string) => {
      refundCalls.push({ parcelId, reason, inTransaction });
      return { status: "processing" };
    }
  };
  return {
    parcel: new ParcelService(database, audit, notifications, maps, media as never, payments as never),
    audits, notificationEntries, refundCalls
  };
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
  let initialEventValues: readonly unknown[] | undefined;
  const { parcel, audits } = service(async (sql, values) => {
    statements.push(sql);
    if (sql.includes("FROM pricing_rules")) return { rows: [], rowCount: 0 };
    if (sql.includes("INSERT INTO parcel_requests")) {
      return { rows: [{ id: "parcel-1", status: "quoted", created_at: new Date("2026-12-12T12:00:00Z") }], rowCount: 1 };
    }
    if (sql.includes("INSERT INTO parcel_status_events")) initialEventValues = values;
    if (sql.includes("SELECT request_path, response_status")) return { rows: [], rowCount: 0 };
    if (sql.includes("INSERT INTO idempotency_records")) return { rows: [], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  });

  const response = await parcel.create("user-1", validInput(), "parcel-idempotency-4", "request-1");

  assert.deepEqual(response, {
    id: "parcel-1",
    status: "quoted",
    requestMode: "send_package",
    requiresDeliveryCode: true,
    deliveryTypeSlug: "parcel",
    imageCount: 0,
    distanceMeters: 3_000,
    durationSeconds: 600,
    estimatedDurationMinutes: 10,
    distanceIsRoadNetwork: false,
    distanceProvider: "estimate",
    estimatedPriceMinor: 5_300,
    currency: "ETB",
    createdAt: "2026-12-12T12:00:00.000Z"
  });
  assert.ok(statements.some((sql) => sql.includes("INSERT INTO parcel_status_events")));
  assert.equal(initialEventValues?.[2], "quoted");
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

test("returns a server priced parcel estimate without creating a request", async () => {
  const statements: string[] = [];
  const { parcel } = service(async (sql) => {
    statements.push(sql);
    if (sql.includes("FROM pricing_rules")) return { rows: [], rowCount: 0 };
    return { rows: [], rowCount: 0 };
  });

  const quote = await parcel.estimateQuote({
    pickupLatitude: 9.01,
    pickupLongitude: 38.76,
    dropoffLatitude: 9.02,
    dropoffLongitude: 38.77,
    deliveryTypeSlug: "parcel"
  });

  assert.deepEqual(quote, {
    requestMode: "send_package",
    deliveryTypeSlug: "parcel",
    distanceMeters: 3_000,
    durationSeconds: 600,
    estimatedDurationMinutes: 10,
    distanceIsRoadNetwork: false,
    distanceProvider: "estimate",
    estimatedPriceMinor: 5_300,
    currency: "ETB"
  });
  assert.equal(statements.some((sql) => sql.includes("INSERT INTO parcel_requests")), false);
});

test("courier service scopes accept legacy general, universal and exact categories", () => {
  assert.equal(courierCanServe(null, "documents"), true);
  assert.equal(courierCanServe("courier", "documents"), true);
  assert.equal(courierCanServe("documents", "documents"), true);
  assert.equal(courierCanServe("retail", "documents"), false);
});

test("parcel dispatch radius and backoff stay within bounded limits", () => {
  assert.equal(parcelDispatchRadiusMeters(5_000, 1), 5_000);
  assert.equal(parcelDispatchRadiusMeters(5_000, 12), 10_000);
  assert.equal(parcelDispatchBackoffSeconds(1), 5);
  assert.equal(parcelDispatchBackoffSeconds(12), 300);
  assert.equal(PARCEL_DISPATCH_MAX_ATTEMPTS, 12);
});

test("automatic dispatch sends one eligible courier offer transactionally", async () => {
  let claimCount = 0;
  const statements: string[] = [];
  const dispatchParcel = {
    id: "parcel-auto-1", requester_user_id: "sender-1", status: "requested",
    pickup_latitude: 9.01, pickup_longitude: 38.76, delivery_type_slug: "parcel",
    package_size: "small", dispatch_mode: "automatic", dispatch_attempt_count: 0
  } as Record<string, unknown>;
  const { parcel, notificationEntries } = service(async (sql) => {
    statements.push(sql);
    if (sql.includes("SELECT pr.* FROM parcel_requests pr")) {
      claimCount += 1;
      return { rows: claimCount === 1 ? [dispatchParcel] : [], rowCount: claimCount === 1 ? 1 : 0 };
    }
    if (sql.includes("SELECT cp.user_id,")) {
      return { rows: [{ user_id: "courier-1", distance_meters: 700 }], rowCount: 1 };
    }
    if (sql.includes("INSERT INTO parcel_dispatch_offers")) {
      return { rows: [{ id: "offer-1", expires_at: new Date("2026-12-15T12:00:00.000Z") }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  });
  const claimed = await parcel.dispatchPendingParcels(1);
  assert.equal(claimed, 1);
  assert.equal(statements.some((sql) => sql.includes("FOR UPDATE OF pr SKIP LOCKED")), true);
  assert.equal(statements.some((sql) => sql.includes("cp.service_category_slug = pr.delivery_type_slug")), true);
  assert.equal(statements.some((sql) => sql.includes("dispatch_attempt_count = $2")), true);
  assert.deepEqual(notificationEntries, [
    {
      userId: "courier-1", type: "parcel.offer_received", title: "New parcel delivery offer",
      body: "A parcel pickup is available nearby. Accept before the offer expires.",
      data: {
        parcelRequestId: "parcel-auto-1", parcelDispatchOfferId: "offer-1", deliveryTypeSlug: "parcel",
        requestMode: "send_package",
        attemptNo: 1, expiresAt: "2026-12-15T12:00:00.000Z"
      }
    }
  ]);
});

test("automatic dispatch never claims quoted or legacy open requests", async () => {
  let claimSql = "";
  const { parcel } = service(async (sql) => {
    if (sql.includes("SELECT pr.* FROM parcel_requests pr")) claimSql = sql;
    return { rows: [], rowCount: 0 };
  });
  assert.equal(await parcel.dispatchPendingParcels(1), 0);
  assert.match(claimSql, /dispatch_mode = 'automatic'/);
  assert.match(claimSql, /status IN \('requested', 'matching'\)/);
  assert.match(claimSql, /payment_status = 'PAID'/);
  assert.doesNotMatch(claimSql, /'quoted'/);
});

test("automatic dispatch exhaustion requests a refund after the failure transaction commits", async () => {
  let claimCount = 0;
  const exhausted = {
    id: "parcel-paid-1", requester_user_id: "sender-1", status: "matching",
    pickup_latitude: 9.01, pickup_longitude: 38.76, delivery_type_slug: "parcel",
    package_size: "small", dispatch_mode: "automatic", dispatch_attempt_count: 11,
    payment_status: "PAID"
  } as Record<string, unknown>;
  const { parcel, refundCalls } = service(async (sql) => {
    if (sql.includes("SELECT pr.* FROM parcel_requests pr")) {
      claimCount += 1;
      return { rows: claimCount === 1 ? [exhausted] : [], rowCount: claimCount === 1 ? 1 : 0 };
    }
    if (sql.includes("SELECT cp.user_id,")) return { rows: [], rowCount: 0 };
    return { rows: [], rowCount: 1 };
  });
  assert.equal(await parcel.dispatchPendingParcels(1), 1);
  assert.deepEqual(refundCalls, [{
    parcelId: "parcel-paid-1",
    reason: "No courier was found after automatic dispatch attempts.",
    inTransaction: false
  }]);
});

test("cancelling a paid parcel starts its refund only after cancellation commits", async () => {
  const { parcel, refundCalls } = service(async (sql) => {
    if (sql.includes("SELECT * FROM parcel_requests WHERE id = $1 FOR UPDATE")) {
      return {
        rows: [{
          id: "parcel-cancel-1", requester_user_id: "sender-1", status: "requested",
          payment_status: "PAID", assigned_courier_user_id: null
        }],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 1 };
  });

  const result = await parcel.cancel("sender-1", "parcel-cancel-1", "Changed my mind", null);
  assert.deepEqual(result, { id: "parcel-cancel-1", status: "cancelled", refundStatus: "processing" });
  assert.deepEqual(refundCalls, [{
    parcelId: "parcel-cancel-1",
    reason: "Changed my mind",
    inTransaction: false
  }]);
});

test("courier parcel history separates settled earnings from quoted fees", async () => {
  let historySql = "";
  const requestedAt = new Date("2026-12-10T10:00:00.000Z");
  const deliveredAt = new Date("2026-12-10T11:00:00.000Z");
  const { parcel } = service(async (sql) => {
    if (sql.includes("SELECT pr.*, cdt.display_name AS delivery_type_name, pf.courier_earning_minor")) {
      historySql = sql;
      return {
        rows: [
          {
            id: "parcel-earned", status: "delivered", delivery_type_slug: "parcel",
            delivery_type_name: "Parcel", package_description: "Documents", package_size: "small",
            estimated_price_minor: "5300", courier_earning_minor: "4500", currency: "ETB",
            created_at: requestedAt, delivered_at: deliveredAt
          },
          {
            id: "parcel-cancelled", status: "cancelled", delivery_type_slug: "parcel",
            delivery_type_name: "Parcel", package_description: "Books", package_size: "small",
            estimated_price_minor: "2500", courier_earning_minor: null, currency: "ETB",
            created_at: requestedAt, delivered_at: null
          }
        ],
        rowCount: 2
      };
    }
    if (sql.includes("count(*)::text AS total")) return { rows: [{ total: "2" }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });

  const result = await parcel.courierHistory("courier-1", 30, 0);
  assert.match(historySql, /LEFT JOIN parcel_financials pf ON pf\.parcel_request_id = pr\.id/);
  assert.deepEqual(result.items.map((item) => ({
    feeStatus: item.feeStatus,
    quotedFeeMinor: item.quotedFeeMinor,
    courierEarningMinor: item.courierEarningMinor
  })), [
    { feeStatus: "earned", quotedFeeMinor: 5300, courierEarningMinor: 4500 },
    { feeStatus: "quote_only", quotedFeeMinor: 2500, courierEarningMinor: null }
  ]);
});

test("courier can reject only their active parcel offer and trigger immediate retry", async () => {
  const updates: Array<{ sql: string; values: readonly unknown[] | undefined }> = [];
  let claimSql = "";
  const { parcel } = service(async (sql, values) => {
    if (sql.includes("SELECT id FROM parcel_dispatch_offers") && sql.includes("status = 'pending'")) {
      return { rows: [{ id: "offer-1" }], rowCount: 1 };
    }
    if (sql.includes("SELECT id FROM parcel_requests WHERE id = $1 FOR UPDATE")) {
      return { rows: [{ id: "parcel-1" }], rowCount: 1 };
    }
    if (sql.includes("SELECT id, status, expires_at FROM parcel_dispatch_offers")) {
      return { rows: [{ id: "offer-1", status: "pending", expires_at: new Date(Date.now() + 60_000) }], rowCount: 1 };
    }
    if (sql.includes("SELECT pr.* FROM parcel_requests pr")) claimSql = sql;
    if (sql.includes("UPDATE parcel_dispatch_offers SET status = $2") || sql.includes("UPDATE parcel_requests SET dispatch_next_attempt_at = now()")) {
      updates.push({ sql, values });
    }
    return { rows: [], rowCount: 1 };
  });

  const result = await parcel.rejectParcelOffer("courier-1", "parcel-1", "Route is too far", null);
  assert.deepEqual(result, { parcelRequestId: "parcel-1", status: "rejected" });
  assert.equal(updates.some(({ sql, values }) => sql.includes("UPDATE parcel_dispatch_offers") && values?.[1] === "rejected" && values?.[2] === "Route is too far"), true);
  assert.equal(updates.some(({ sql }) => sql.includes("UPDATE parcel_requests SET dispatch_next_attempt_at = now()")), true);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.match(claimSql, /status IN \('requested', 'matching'\)/);
});

test("courier can accept a targeted offer after live eligibility checks", async () => {
  const statements: Array<{ sql: string; values: readonly unknown[] | undefined }> = [];
  const offeredParcel = {
    id: "parcel-accept-1", requester_user_id: "sender-1", status: "matching",
    pickup_latitude: 9.01, pickup_longitude: 38.76, dropoff_latitude: 9.02, dropoff_longitude: 38.77,
    pickup_address_line: "Pickup", dropoff_address_line: "Dropoff", delivery_type_slug: "parcel",
    package_size: "small", package_description: "Documents", declared_value_minor: null,
    estimated_price_minor: "5300", currency: "ETB", notes: null, scheduled_pickup_at: null,
    assigned_courier_user_id: null, delivery_code_hash: null, delivery_attempt_count: 0,
    created_at: new Date(), updated_at: new Date(), assigned_at: null, picked_up_at: null, delivered_at: null,
    dispatch_mode: "automatic"
  } as Record<string, unknown>;
  const { parcel } = service(async (sql, values) => {
    statements.push({ sql, values });
    if (sql.includes("SELECT parcel_request_id FROM parcel_dispatch_offers")) {
      return { rows: [{ parcel_request_id: "parcel-accept-1" }], rowCount: 1 };
    }
    if (sql.includes("SELECT * FROM parcel_requests WHERE id = $1 FOR UPDATE")) {
      const assigned = statements.some((item) => item.sql.includes("SET status = 'assigned'"));
      return { rows: [{ ...offeredParcel, status: assigned ? "assigned" : "matching", assigned_courier_user_id: assigned ? "courier-1" : null }], rowCount: 1 };
    }
    if (sql.includes("SELECT id, attempt_no, status, expires_at FROM parcel_dispatch_offers")) {
      return { rows: [{ id: "offer-accept-1", attempt_no: 2, status: "pending", expires_at: new Date(Date.now() + 60_000) }], rowCount: 1 };
    }
    if (sql.includes("SELECT cp.status, cp.service_category_slug")) {
      return { rows: [{
        status: "approved", service_category_slug: "courier", capacity_units: 2, driver_enabled: false,
        is_online: true, accepting_offers: true, active_order_id: null, courier_latitude: 9.01, courier_longitude: 38.765
      }], rowCount: 1 };
    }
    if (sql.includes("SELECT to_regclass('public.parcel_requests')")) return { rows: [{ available: true }], rowCount: 1 };
    if (sql.includes("SELECT pr.*, u.display_name AS courier_display_name")) {
      return { rows: [{ ...offeredParcel, status: "assigned", assigned_courier_user_id: "courier-1" }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });

  const result = await parcel.acceptDispatchOffer("courier-1", "offer-accept-1", null);
  assert.equal(result.status, "assigned");
  assert.equal(statements.some(({ sql }) => sql.includes("FOR UPDATE OF cp, ca")), true);
  assert.equal(statements.some(({ sql }) => sql.includes("SET status = 'accepted'")), true);
  assert.equal(statements.some(({ sql }) => sql.includes("SET status = 'assigned'")), true);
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

test("creates a driver_request without recipient or description and binds 18 SQL parameters cleanly", async () => {
  let insertSql = "";
  let insertParams: readonly unknown[] | undefined;
  let storedCodeHash: unknown = "unset";
  const { parcel } = service(async (sql, values) => {
    if (sql.includes("FROM pricing_rules")) return { rows: [], rowCount: 0 };
    if (sql.includes("SELECT request_path, response_status")) return { rows: [], rowCount: 0 };
    if (sql.includes("INSERT INTO parcel_requests")) {
      insertSql = sql;
      insertParams = values;
      return { rows: [{ id: "drv-1", status: "quoted", created_at: new Date("2026-12-29T10:00:00Z") }], rowCount: 1 };
    }
    if (sql.includes("UPDATE parcel_requests SET delivery_code_hash")) {
      storedCodeHash = values?.[1];
    }
    return { rows: [], rowCount: 1 };
  });

  const response = await parcel.create("user-1", {
    requestMode: "driver_request",
    pickupAddressLine: "Bole Medhanialem, Addis Ababa",
    pickupLatitude: 9.0005,
    pickupLongitude: 38.786,
    dropoffAddressLine: "Kazanchis, Addis Ababa",
    dropoffLatitude: 9.018,
    dropoffLongitude: 38.765
  }, "driver-req-key-0001", "req-1");

  const placeholders = [...insertSql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
  const maxPlaceholder = Math.max(...placeholders);
  assert.equal(maxPlaceholder, 18);
  assert.equal(insertParams?.length, 18);
  assert.equal(insertParams?.[17], "driver_request");
  assert.equal(storedCodeHash, null);
  assert.equal((response as { requestMode: string }).requestMode, "driver_request");
  assert.equal((response as { requiresDeliveryCode: boolean }).requiresDeliveryCode, false);
});

test("normalizes Ethiopian local phone numbers for send_package and driver_request", async () => {
  const { normalizeParcelPhoneE164 } = await import("../src/modules/parcel/parcel.service.js");
  assert.equal(normalizeParcelPhoneE164("0911234567"), "+251911234567");
  assert.equal(normalizeParcelPhoneE164("07 1123 4567"), "+251711234567");
  assert.equal(normalizeParcelPhoneE164("911234567"), "+251911234567");
  assert.equal(normalizeParcelPhoneE164("251911234567"), "+251911234567");
  assert.equal(normalizeParcelPhoneE164("+251911234567"), "+251911234567");
  assert.equal(normalizeParcelPhoneE164("12345"), null);

  let storedPhone: unknown;
  let storedCodeHash: unknown = null;
  const { parcel } = service(async (sql, values) => {
    if (sql.includes("FROM pricing_rules")) return { rows: [], rowCount: 0 };
    if (sql.includes("SELECT request_path, response_status")) return { rows: [], rowCount: 0 };
    if (sql.includes("INSERT INTO parcel_requests")) {
      storedPhone = values?.[8];
      return { rows: [{ id: "drv-phone", status: "quoted", created_at: new Date("2026-12-29T10:00:00Z") }], rowCount: 1 };
    }
    if (sql.includes("UPDATE parcel_requests SET delivery_code_hash")) storedCodeHash = values?.[1];
    return { rows: [], rowCount: 1 };
  });

  const response = await parcel.create("user-1", {
    requestMode: "driver_request",
    pickupAddressLine: "Bole Road",
    pickupLatitude: 9.01,
    pickupLongitude: 38.76,
    dropoffAddressLine: "Piassa Square",
    dropoffLatitude: 9.03,
    dropoffLongitude: 38.75,
    recipientPhoneE164: "09 1122 3344"
  }, "driver-req-key-0002", null);

  assert.equal(storedPhone, "+251911223344");
  assert.equal(typeof storedCodeHash, "string");
  assert.equal((response as { requiresDeliveryCode: boolean }).requiresDeliveryCode, true);
});

test("rejects send_package missing recipient or description and invalid driver phone", async () => {
  const { parcel } = service(async () => ({ rows: [], rowCount: 0 }));

  await assert.rejects(
    parcel.create("user-1", { ...validInput(), recipientName: "" }, "parcel-val-key-0001", null),
    BadRequestException
  );
  await assert.rejects(
    parcel.create("user-1", { ...validInput(), recipientPhoneE164: "123" }, "parcel-val-key-0002", null),
    BadRequestException
  );
  await assert.rejects(
    parcel.create("user-1", { ...validInput(), packageDescription: "" }, "parcel-val-key-0003", null),
    BadRequestException
  );
  await assert.rejects(
    parcel.create("user-1", {
      requestMode: "driver_request",
      pickupAddressLine: "Bole Road",
      pickupLatitude: 9.01,
      pickupLongitude: 38.76,
      dropoffAddressLine: "Piassa Square",
      dropoffLatitude: 9.03,
      dropoffLongitude: 38.75,
      recipientPhoneE164: "bad-phone"
    }, "parcel-val-key-0004", null),
    BadRequestException
  );
});

test("completes a driver_request without delivery code when none was generated", async () => {
  let updatedToDelivered = false;
  const driverRow = {
    id: "drv-complete-1",
    requester_user_id: "sender-1",
    request_mode: "driver_request",
    status: "in_transit",
    assigned_courier_user_id: "driver-1",
    delivery_code_hash: null,
    delivery_attempt_count: 0,
    pickup_address_line: "Bole",
    pickup_latitude: 9.01,
    pickup_longitude: 38.76,
    dropoff_address_line: "Kazanchis",
    dropoff_latitude: 9.02,
    dropoff_longitude: 38.77,
    recipient_name: null,
    recipient_phone_e164: null,
    package_description: null,
    package_size: "small",
    declared_value_minor: null,
    estimated_price_minor: "5300",
    currency: "ETB",
    notes: "Pick me up near the bank",
    scheduled_pickup_at: null,
    created_at: new Date(),
    updated_at: new Date(),
    assigned_at: new Date(),
    picked_up_at: new Date(),
    delivered_at: null
  };
  const { parcel } = service(async (sql, values) => {
    if (sql.includes("UPDATE parcel_requests SET status = $2") && values?.[1] === "delivered") {
      updatedToDelivered = true;
    }
    if (sql.includes("SELECT * FROM parcel_requests WHERE id = $1 FOR UPDATE")) {
      return { rows: [driverRow], rowCount: 1 };
    }
    if (sql.includes("SELECT pr.*, u.display_name AS courier_display_name")) {
      return { rows: [{ ...driverRow, status: "delivered" }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  });

  const detail = await parcel.transitionAsCourier("driver-1", "drv-complete-1", "delivered", undefined, null);
  assert.equal(updatedToDelivered, true);
  assert.equal(detail.status, "delivered");
  assert.equal(detail.requestMode, "driver_request");
  assert.equal(detail.requiresDeliveryCode, false);
  assert.equal(detail.deliveryCode, null);
});

test("allows driver_request cancellation while quoted and filters automatic dispatch by driver_enabled", async () => {
  let dispatchSql = "";
  const { parcel } = service(async (sql) => {
    if (sql.includes("SELECT * FROM parcel_requests WHERE id = $1 FOR UPDATE")) {
      return {
        rows: [{
          id: "drv-quoted-1", requester_user_id: "sender-1", request_mode: "driver_request",
          status: "quoted", payment_status: "UNPAID", assigned_courier_user_id: null
        }],
        rowCount: 1
      };
    }
    if (sql.includes("SELECT pr.* FROM parcel_requests pr")) {
      dispatchSql = sql;
      return {
        rows: [{
          id: "drv-auto-1", requester_user_id: "sender-1", request_mode: "driver_request",
          status: "requested", pickup_latitude: 9.01, pickup_longitude: 38.76,
          delivery_type_slug: "parcel", package_size: "small", dispatch_mode: "automatic", dispatch_attempt_count: 0
        }],
        rowCount: 1
      };
    }
    if (sql.includes("SELECT cp.user_id,")) {
      dispatchSql = sql;
      return { rows: [], rowCount: 0 };
    }
    return { rows: [], rowCount: 1 };
  });

  const cancelled = await parcel.cancel("sender-1", "drv-quoted-1", "No longer needed", null);
  assert.equal(cancelled.status, "cancelled");

  await parcel.dispatchPendingParcels(1);
  assert.match(dispatchSql, /pr\.request_mode <> 'driver_request' OR cp\.driver_enabled = true/);
});

test("assignParcelToCourier selects cp.driver_enabled and rejects non-driver couriers", async () => {
  let selectedDriverEnabled = false;
  const driverParcel = {
    id: "drv-accept-1", requester_user_id: "sender-1", request_mode: "driver_request",
    status: "matching", pickup_latitude: 9.01, pickup_longitude: 38.76,
    delivery_type_slug: "parcel", package_size: "small", dispatch_mode: "open",
    delivery_code_hash: null
  };
  const { parcel } = service(async (sql) => {
    if (sql.includes("SELECT * FROM parcel_requests WHERE id = $1 FOR UPDATE")) {
      return { rows: [driverParcel], rowCount: 1 };
    }
    if (sql.includes("SELECT cp.status, cp.service_category_slug")) {
      selectedDriverEnabled = sql.includes("cp.driver_enabled");
      return {
        rows: [{
          status: "approved", service_category_slug: "courier", capacity_units: 2, driver_enabled: false,
          is_online: true, accepting_offers: true, active_order_id: null, courier_latitude: 9.01, courier_longitude: 38.765
        }],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 0 };
  });

  await assert.rejects(parcel.accept("courier-1", "drv-accept-1", null), ForbiddenException);
  assert.equal(selectedDriverEnabled, true);
});
