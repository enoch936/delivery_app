import assert from "node:assert/strict";
import test from "node:test";
import { BadRequestException } from "@nestjs/common";
import type { AuditService } from "../src/common/audit.service.js";
import type { DatabaseService } from "../src/database/database.service.js";
import { AdminService } from "../src/modules/admin/admin.service.js";
import { OperatorService } from "../src/modules/operator/operator.service.js";
import { PayoutsService } from "../src/modules/payouts/payouts.service.js";
import { PaymentsService } from "../src/modules/payments/payments.service.js";

type QueryHandler = (sql: string, values?: readonly unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;

const ACTOR = "11111111-1111-4111-8111-111111111111";
const TARGET = "22222222-2222-4222-8222-222222222222";

function database(handler: QueryHandler): DatabaseService {
  return {
    query: handler,
    withTransaction: async (fn: Parameters<DatabaseService["withTransaction"]>[0]) => fn({
      query: handler,
      release: () => undefined
    } as never)
  } as unknown as DatabaseService;
}

function auditRecorder(): { service: AuditService; entries: { action: string; metadata?: Record<string, unknown> }[] } {
  const entries: { action: string; metadata?: Record<string, unknown> }[] = [];
  const record = async (input: { action: string; metadata?: Record<string, unknown> }) => {
    entries.push(input);
  };
  return { service: { record } as unknown as AuditService, entries };
}

function noopNotifications() {
  return { create: async () => undefined } as never;
}

function noopStorage() {
  return { read: async () => Buffer.from(""), put: async () => ({ storageKey: "k", provider: "local_private", contentType: "application/octet-stream", sizeBytes: 0, checksumSha256: "", fileName: "f" }) } as never;
}

test("merchant status changes require a non-blank reason and audit the normalized value", async () => {
  const queries: { sql: string; values?: readonly unknown[] | undefined }[] = [];
  const { service: audit, entries } = auditRecorder();
  const db = database(async (sql, values) => {
    queries.push({ sql, values });
    return { rows: [{ id: TARGET, business_kind: "restaurant" }], rowCount: 1 };
  });
  const admin = new AdminService(db, audit, noopNotifications(), noopStorage());

  await assert.rejects(
    () => admin.setMerchantStatus(ACTOR, TARGET, "closed", "   ", null),
    BadRequestException
  );
  await assert.rejects(
    () => admin.setMerchantStatus(ACTOR, TARGET, "suspended", null, null),
    BadRequestException
  );
  assert.equal(queries.length, 0);
  assert.equal(entries.length, 0);

  const result = await admin.setMerchantStatus(ACTOR, TARGET, "suspended", "  Repeated late orders  ", "req-1");
  assert.equal(result.suspensionReason, "Repeated late orders");
  assert.match(queries[0]!.sql, /UPDATE merchants/);
  assert.equal(queries[0]!.values?.[2], "Repeated late orders");
  assert.deepEqual(entries[0]!.metadata, { reason: "Repeated late orders" });
});

test("document and courier rejections or suspensions require a reason", async () => {
  const queries: { sql: string; values?: readonly unknown[] | undefined }[] = [];
  const { service: audit, entries } = auditRecorder();
  const db = database(async (sql, values) => {
    queries.push({ sql, values });
    if (sql.includes("FROM courier_profiles")) return { rows: [{ status: "pending" }], rowCount: 1 };
    return { rows: [{ merchant_id: TARGET, courier_user_id: TARGET, document_type: "license" }], rowCount: 1 };
  });
  const admin = new AdminService(db, audit, noopNotifications(), noopStorage());

  await assert.rejects(() => admin.reviewMerchantDocument(ACTOR, TARGET, "rejected", "  ", null), BadRequestException);
  await assert.rejects(() => admin.reviewDocument(ACTOR, TARGET, "rejected", "", null), BadRequestException);
  await assert.rejects(() => admin.reviewCourier(ACTOR, TARGET, "reject", " \t ", null), BadRequestException);
  await assert.rejects(() => admin.reviewCourier(ACTOR, TARGET, "suspend", null, null), BadRequestException);
  assert.equal(queries.length, 0);

  await admin.reviewMerchantDocument(ACTOR, TARGET, "rejected", "  Blurry scan  ", null);
  assert.equal(queries[0]!.values?.[2], "Blurry scan");
  assert.deepEqual(entries[0]!.metadata?.notes, "Blurry scan");

  await admin.reviewCourier(ACTOR, TARGET, "suspend", "  Safety concern  ", null);
  const courierUpdate = queries.find((entry) => entry.sql.includes("UPDATE courier_profiles"));
  assert.equal(courierUpdate?.values?.[3], "Safety concern");
  assert.equal(entries.at(-1)?.metadata?.reason, "Safety concern");
});

test("operator cancellation requires and records a trimmed reason", async () => {
  const queries: { sql: string; values?: readonly unknown[] | undefined }[] = [];
  const { service: audit, entries } = auditRecorder();
  const db = database(async (sql, values) => {
    queries.push({ sql, values });
    return { rows: [{ id: TARGET, status: "PENDING", user_id: ACTOR }], rowCount: 1 };
  });
  const operator = new OperatorService(db, audit);

  await assert.rejects(() => operator.cancelOrder(ACTOR, TARGET, "   ", null), BadRequestException);
  assert.equal(queries.length, 0);

  await operator.cancelOrder(ACTOR, TARGET, "  Courier unavailable  ", null);
  assert.equal(queries.find((entry) => entry.sql.includes("UPDATE orders"))?.values?.[1], "Courier unavailable");
  assert.equal(entries[0]!.metadata?.reason, "Courier unavailable");
});

test("failed payout items and refund rejections require an auditable reason", async () => {
  const { service: audit } = auditRecorder();
  const payouts = new PayoutsService(database(async () => ({ rows: [], rowCount: 0 })), {} as never, audit);

  await assert.rejects(
    () => payouts.completeBatchItem({ batchId: TARGET, itemId: TARGET, status: "failed", failureReason: "  ", actorUserId: ACTOR, requestId: null }),
    BadRequestException
  );

  const payments = new PaymentsService(
    database(async () => ({ rows: [], rowCount: 0 })),
    {} as never,
    {} as never,
    noopNotifications(),
    audit
  );
  await assert.rejects(
    () => payments.reviewRefund({ refundId: TARGET, actorUserId: ACTOR, decision: "reject", note: " ", requestId: null }),
    BadRequestException
  );
});
