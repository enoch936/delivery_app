import assert from "node:assert/strict";
import test from "node:test";
import type { PoolClient } from "pg";
import type { AuditService } from "../src/common/audit.service.js";
import type { DatabaseService } from "../src/database/database.service.js";
import type { LedgerService } from "../src/modules/ledger/ledger.service.js";
import type { NotificationsService } from "../src/modules/notifications/notifications.service.js";
import type { OrdersService } from "../src/modules/orders/orders.service.js";
import { PaymentsService } from "../src/modules/payments/payments.service.js";

type QueryResult = { rows: Record<string, unknown>[]; rowCount: number | null };
type Query = (sql: string, values?: readonly unknown[]) => Promise<QueryResult>;

const payment = {
  id: "payment-1", order_id: null, parcel_request_id: "parcel-1", user_id: "customer-1", provider: "stripe",
  provider_reference: "provider-payment-1", amount_minor: "1000", currency: "ETB", status: "PENDING",
  checkout_url: null, expires_at: null, paid_at: null, parcel_commission_bps: 1500
};

function service(query: Query, withTransaction: (work: (client: PoolClient) => Promise<unknown>) => Promise<unknown>) {
  const database = { query, withTransaction } as unknown as DatabaseService;
  const ledgerCalls: Array<{ referenceType: string; referenceId: string }> = [];
  const ledger = { post: async (entry: { referenceType: string; referenceId: string }) => { ledgerCalls.push(entry); return { transactionId: "ledger-1", replayed: false }; } } as unknown as LedgerService;
  const notifications = { create: async () => ({ id: "notification-1" }) } as unknown as NotificationsService;
  const audit = { record: async () => undefined } as unknown as AuditService;
  const payments = new PaymentsService(database, {} as OrdersService, ledger, notifications, audit);
  return { payments, ledgerCalls };
}

test("parcel refund is not started before request is terminal", async () => {
  let providerCalled = false;
  const query: Query = async (sql) => {
    if (sql.includes("FROM parcel_requests WHERE id = $1 FOR UPDATE")) {
      return { rows: [{ id: "parcel-1", status: "requested", payment_status: "PAID", assigned_courier_user_id: null }], rowCount: 1 };
    }
    throw new Error(`Unexpected query: ${sql}`);
  };
  const { payments } = service(query, async (work) => work({ query } as unknown as PoolClient));
  (payments as unknown as { providerFor: () => { refund: () => Promise<never> } }).providerFor = () => ({
    refund: async () => { providerCalled = true; throw new Error("must not call provider"); }
  });
  const outcome = await payments.refundParcelIfUnassigned("parcel-1", "test cancellation");
  assert.equal(outcome.status, "not_required");
  assert.equal(outcome.reason, "parcel_not_terminal");
  assert.equal(providerCalled, false);
});

test("late successful provider payment commits escrow before refund and returns refund success", async () => {
  let paymentStatus = "PENDING";
  let parcelPaymentStatus = "PENDING";
  let refundStatus: string | null = null;
  let commits = 0;
  let providerCalledAfterPaymentCommit = false;
  let refundId = "refund-1";
  const query: Query = async (sql) => {
    if (sql.includes("SELECT * FROM payments WHERE id = $1 FOR UPDATE")) {
      return { rows: [{ ...payment, status: paymentStatus }], rowCount: 1 };
    }
    if (sql.includes("SELECT id, requester_user_id, status, payment_status, assigned_courier_user_id")) {
      return { rows: [{
        id: "parcel-1", requester_user_id: "customer-1", status: "failed", payment_status: parcelPaymentStatus,
        assigned_courier_user_id: null, estimated_price_minor: "1000", currency: "ETB"
      }], rowCount: 1 };
    }
    if (sql.includes("UPDATE payments SET status = 'SUCCEEDED'")) {
      paymentStatus = "SUCCEEDED";
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("UPDATE parcel_requests SET payment_status = 'PAID'")) {
      parcelPaymentStatus = "PAID";
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("FROM parcel_requests WHERE id = $1 FOR UPDATE")) {
      return { rows: [{ id: "parcel-1", status: "failed", payment_status: parcelPaymentStatus, assigned_courier_user_id: null }], rowCount: 1 };
    }
    if (sql.includes("FROM payments WHERE parcel_request_id = $1 AND status IN")) {
      return { rows: [{ ...payment, status: paymentStatus }], rowCount: 1 };
    }
    if (sql.includes("FROM parcel_refunds WHERE parcel_request_id = $1 FOR UPDATE")) {
      return { rows: refundStatus ? [{ id: refundId, status: refundStatus, amount_minor: "1000", currency: "ETB", idempotency_key: "parcel-refund-parcel-1", provider_reference: null, payment_id: "payment-1" }] : [], rowCount: refundStatus ? 1 : 0 };
    }
    if (sql.includes("INSERT INTO parcel_refunds")) {
      refundStatus = "PROCESSING";
      return { rows: [{ id: refundId }], rowCount: 1 };
    }
    if (sql.includes("SELECT id, status FROM parcel_refunds WHERE id = $1 FOR UPDATE")) {
      return { rows: [{ id: refundId, status: refundStatus ?? "PROCESSING" }], rowCount: 1 };
    }
    if (sql.includes("UPDATE parcel_refunds SET status = 'SUCCEEDED'")) {
      refundStatus = "SUCCEEDED";
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("UPDATE payments SET status = 'REFUNDED'")) {
      paymentStatus = "REFUNDED";
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("UPDATE parcel_requests SET payment_status = 'REFUNDED'")) {
      parcelPaymentStatus = "REFUNDED";
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  };
  const client = { query } as unknown as PoolClient;
  const { payments, ledgerCalls } = service(query, async (work) => {
    const result = await work(client);
    commits++;
    return result;
  });
  (payments as unknown as { providerFor: () => { refund: () => Promise<{ status: "succeeded"; providerReference: string }> } }).providerFor = () => ({
    refund: async () => {
      providerCalledAfterPaymentCommit = commits === 2 && paymentStatus === "SUCCEEDED" && parcelPaymentStatus === "PAID";
      return { status: "succeeded", providerReference: "provider-refund-1" };
    }
  });
  const internals = payments as unknown as { markSucceeded: (paymentRow: unknown, requestId: string | null) => Promise<void> };
  await internals.markSucceeded(payment, "request-1");
  assert.equal(providerCalledAfterPaymentCommit, true);
  assert.equal(commits, 3);
  assert.equal(paymentStatus, "REFUNDED");
  assert.equal(parcelPaymentStatus, "REFUNDED");
  assert.equal(refundStatus, "SUCCEEDED");
  assert.deepEqual(ledgerCalls.map(({ referenceType }) => referenceType), ["parcel_payment", "parcel_refund"]);
  const repeated = await payments.refundParcelIfUnassigned("parcel-1", "duplicate invocation");
  assert.equal(repeated.status, "succeeded");
});

test("parcel payment state exposes current refund status and reason", async () => {
  const query: Query = async () => ({ rows: [{
    id: "parcel-1", status: "failed", payment_status: "PAID", latest_payment_id: "payment-1", provider: "stripe",
    payment_state: "SUCCEEDED", checkout_url: null, paid_at: new Date("2026-12-15T00:00:00.000Z"),
    refund_id: "refund-1", refund_state: "FAILED", refund_amount_minor: "1000", refund_currency: "ETB",
    refund_reason: "provider timeout", refund_updated_at: new Date("2026-12-15T00:01:00.000Z")
  }], rowCount: 1 });
  const { payments } = service(query, async (work) => work({ query } as unknown as PoolClient));
  const result = await payments.parcelPaymentState("customer-1", "parcel-1");
  assert.equal(result.refundStatus, "failed");
  assert.equal(result.refund?.reason, "provider timeout");
  assert.equal(result.refund?.amountMinor, 1000);
});
test("quoted parcel payment initiation creates one provider checkout from the server quote", async () => {
  const statements: Array<{ sql: string; values?: readonly unknown[] }> = [];
  const createdPayment = { ...payment, status: "PENDING", checkout_url: null, expires_at: new Date("2026-12-15T00:30:00Z"), paid_at: null };
  const query: Query = async (sql, values) => {
    statements.push(values ? { sql, values } : { sql });
    if (sql.includes("FROM parcel_requests WHERE id = $1 FOR UPDATE")) return { rows: [{
      id: "parcel-1", requester_user_id: "customer-1", status: "quoted", payment_status: "UNPAID",
      estimated_price_minor: "1000", currency: "ETB", delivery_type_slug: "parcel"
    }], rowCount: 1 };
    if (sql.includes("WHERE user_id = $1 AND idempotency_key = $2")) return { rows: [], rowCount: 0 };
    if (sql.includes("WHERE parcel_request_id = $1 AND status = 'PENDING'")) return { rows: [], rowCount: 0 };
    if (sql.includes("FROM pricing_rules")) return { rows: [], rowCount: 0 };
    if (sql.includes("INSERT INTO payments")) return { rows: [createdPayment], rowCount: 1 };
    if (sql.includes("SELECT phone_e164, email FROM users")) return { rows: [{ phone_e164: "+251911123456", email: null }], rowCount: 1 };
    if (sql.includes("UPDATE payments SET provider_reference")) return { rows: [{
      ...createdPayment, provider_reference: "provider-checkout-1", checkout_url: "https://checkout.example/1"
    }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  };
  const client = { query } as unknown as PoolClient;
  const { payments } = service(query, async (work) => work(client));
  (payments as unknown as { config: { paymentsProvider: string; nodeEnv: string; publicApiBaseUrl: string } }).config = {
    paymentsProvider: "sandbox", nodeEnv: "test", publicApiBaseUrl: "https://api.example.test"
  };
  let checkoutInput: unknown;
  (payments as unknown as { providerFor: () => { createCheckout: (input: unknown) => Promise<unknown> } }).providerFor = () => ({
    createCheckout: async (input) => {
      checkoutInput = input;
      return { providerReference: "provider-checkout-1", checkoutUrl: "https://checkout.example/1", expiresAt: new Date("2026-12-15T00:30:00Z") };
    }
  });
  const result = await payments.initiateParcel({
    userId: "customer-1", parcelRequestId: "parcel-1", method: "sandbox", idempotencyKey: "parcel-payment-key-0001", requestId: "req-1"
  });
  assert.equal(result.amountMinor, 1000);
  assert.equal(result.checkoutUrl, "https://checkout.example/1");
  assert.equal((checkoutInput as { amountMinor: number }).amountMinor, 1000);
  assert.ok(statements.some(({ sql, values }) => sql.includes("INSERT INTO payments") && values?.includes(1000)));
});

test("successful payment moves a quoted parcel to requested and records escrow before refund checks", async () => {
  let parcelStatus = "quoted";
  let parcelPaymentStatus = "PENDING";
  let paymentStatus = "PENDING";
  const statements: string[] = [];
  const query: Query = async (sql) => {
    statements.push(sql);
    if (sql.includes("SELECT * FROM payments WHERE id = $1 FOR UPDATE")) return { rows: [{ ...payment, status: paymentStatus }], rowCount: 1 };
    if (sql.includes("SELECT id, requester_user_id, status, payment_status, assigned_courier_user_id")) return { rows: [{
      id: "parcel-1", requester_user_id: "customer-1", status: parcelStatus, payment_status: parcelPaymentStatus,
      assigned_courier_user_id: null, estimated_price_minor: "1000", currency: "ETB"
    }], rowCount: 1 };
    if (sql.includes("UPDATE payments SET status = 'SUCCEEDED'")) { paymentStatus = "SUCCEEDED"; return { rows: [], rowCount: 1 }; }
    if (sql.includes("UPDATE parcel_requests SET payment_status = 'PAID'")) { parcelPaymentStatus = "PAID"; parcelStatus = "requested"; return { rows: [], rowCount: 1 }; }
    if (sql.includes("SELECT id, status, payment_status, assigned_courier_user_id FROM parcel_requests")) return { rows: [{
      id: "parcel-1", status: parcelStatus, payment_status: parcelPaymentStatus, assigned_courier_user_id: null
    }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  };
  const client = { query } as unknown as PoolClient;
  const { payments, ledgerCalls } = service(query, async (work) => work(client));
  const internals = payments as unknown as { markSucceeded: (paymentRow: unknown, requestId: string | null) => Promise<void> };
  await internals.markSucceeded(payment, "req-1");
  assert.equal(paymentStatus, "SUCCEEDED");
  assert.equal(parcelPaymentStatus, "PAID");
  assert.equal(parcelStatus, "requested");
  assert.deepEqual(ledgerCalls.map(({ referenceType }) => referenceType), ["parcel_payment"]);
  assert.ok(statements.some((sql) => sql.includes("parcel.payment_succeeded")));
});

test("provider refund webhook completes a pending parcel refund once", async () => {
  let refundStatus = "PROCESSING";
  let paymentStatus = "SUCCEEDED";
  let parcelPaymentStatus = "PAID";
  const query: Query = async (sql) => {
    if (sql.includes("SELECT r.id, r.provider_reference FROM parcel_refunds")) {
      return { rows: [{ id: "refund-1", provider_reference: "provider-refund-1" }], rowCount: 1 };
    }
    if (sql.includes("SELECT r.id, r.parcel_request_id, r.payment_id, p.user_id")) {
      return { rows: [{ id: "refund-1", parcel_request_id: "parcel-1", payment_id: "payment-1", user_id: "customer-1", amount_minor: "1000", currency: "ETB", status: refundStatus }], rowCount: 1 };
    }
    if (sql.includes("UPDATE parcel_refunds SET status = 'SUCCEEDED'")) { refundStatus = "SUCCEEDED"; return { rows: [], rowCount: 1 }; }
    if (sql.includes("UPDATE payments SET status = 'REFUNDED'")) { paymentStatus = "REFUNDED"; return { rows: [], rowCount: 1 }; }
    if (sql.includes("UPDATE parcel_requests SET payment_status = 'REFUNDED'")) { parcelPaymentStatus = "REFUNDED"; return { rows: [], rowCount: 1 }; }
    return { rows: [], rowCount: 1 };
  };
  const client = { query } as unknown as PoolClient;
  const { payments, ledgerCalls } = service(query, async (work) => work(client));
  const internals = payments as unknown as {
    applyWebhookPayload: (payload: Record<string, unknown>, eventId: string, providerName: string) => Promise<{ received: boolean }>;
  };
  const result = await internals.applyWebhookPayload({ type: "refund.updated", data: { id: "provider-refund-1", status: "succeeded" } }, "event-1", "stripe");
  assert.equal(result.received, true);
  assert.equal(refundStatus, "SUCCEEDED");
  assert.equal(paymentStatus, "REFUNDED");
  assert.equal(parcelPaymentStatus, "REFUNDED");
  assert.deepEqual(ledgerCalls.map(({ referenceType }) => referenceType), ["parcel_refund"]);
});

test("admin can reconcile a processing refund with the same idempotency key", async () => {
  let refundReference: string | undefined;
  const query: Query = async (sql) => {
    if (sql.includes("FROM parcel_refunds r JOIN parcel_requests pr")) return { rows: [{ status: "PROCESSING", parcel_status: "failed", assigned_courier_user_id: null }], rowCount: 1 };
    if (sql.includes("FROM parcel_requests WHERE id = $1 FOR UPDATE")) return { rows: [{ id: "parcel-1", status: "failed", payment_status: "PAID", assigned_courier_user_id: null }], rowCount: 1 };
    if (sql.includes("FROM payments WHERE parcel_request_id = $1 AND status IN")) return { rows: [{ ...payment, status: "SUCCEEDED" }], rowCount: 1 };
    if (sql.includes("FROM parcel_refunds WHERE parcel_request_id = $1 FOR UPDATE")) return { rows: [{
      id: "refund-1", status: "PROCESSING", amount_minor: "1000", currency: "ETB", idempotency_key: "parcel-refund-parcel-1",
      provider_reference: "provider-refund-pending", payment_id: "payment-1"
    }], rowCount: 1 };
    if (sql.includes("SELECT id, status FROM parcel_refunds WHERE id = $1 FOR UPDATE")) return { rows: [{ id: "refund-1", status: "PROCESSING" }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  };
  const client = { query } as unknown as PoolClient;
  const { payments } = service(query, async (work) => work(client));
  (payments as unknown as { providerFor: () => { refund: (input: { idempotencyKey?: string }) => Promise<{ status: "pending"; providerReference: string }> } }).providerFor = () => ({
    refund: async (input) => {
      refundReference = input.idempotencyKey;
      return { status: "pending", providerReference: "provider-refund-pending" };
    }
  });
  const result = await payments.retryParcelRefund({
    parcelRequestId: "parcel-1", actorUserId: "finance-1", requestId: "request-1", reason: "provider status reconciliation"
  });
  assert.equal(result.status, "processing");
  assert.equal(refundReference, "parcel-refund-parcel-1");
});
