import assert from "node:assert/strict";
import test from "node:test";
import { ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import type { AuditInput, AuditService } from "../src/common/audit.service.js";
import type { DatabaseService } from "../src/database/database.service.js";
import { BusinessProcurementService } from "../src/modules/business/business-procurement.service.js";
import type { NotificationsService } from "../src/modules/notifications/notifications.service.js";

type QueryResultLike = Readonly<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
type QueryHandler = (sql: string, values?: readonly unknown[]) => Promise<QueryResultLike>;

type CreateOrderInput = Readonly<{ userId: string; quoteId: string; idempotencyKey: string; requestId: string | null; ipHash: string | null; businessPurchaseOrderId?: string | null }>;
type OfferOrderInput = Readonly<{ orderId: string; actorUserId: string | null; requestId: string | null; allowExisting?: boolean }>;

function makeService(
  handler: QueryHandler,
  createOrder?: (input: CreateOrderInput) => Promise<unknown>,
  offerOrder?: (input: OfferOrderInput) => Promise<{ assignmentId: string; offersCreated: number; candidatesEvaluated: number }>
) {
  const statements: Array<{ sql: string; values: readonly unknown[] }> = [];
  const client = {
    query: async (sql: string, values: readonly unknown[] = []) => {
      statements.push({ sql, values });
      return handler(sql, values);
    }
  } as unknown as PoolClient;
  const database = {
    query: client.query.bind(client),
    withTransaction: async <T>(work: (connection: PoolClient) => Promise<T>) => work(client)
  } as unknown as DatabaseService;
  const auditEvents: AuditInput[] = [];
  const audit = { record: async (input: AuditInput) => { auditEvents.push(input); } } as unknown as AuditService;
  const notifications = { create: async () => ({ id: "notification-1" }) } as unknown as NotificationsService;
  const orders = { create: createOrder ?? (async () => ({ id: "delivery-order-1", orderNumber: "D-1", status: "AWAITING_PAYMENT", paymentStatus: "PENDING", totals: { totalMinor: 1250 } })) } as never;
  const dispatch = { offerOrder: offerOrder ?? (async () => ({ assignmentId: "assignment-1", offersCreated: 1, candidatesEvaluated: 1 })) } as never;
  return { service: new BusinessProcurementService(database, audit, notifications, orders, dispatch), statements, auditEvents };
}

test("duplicate products are rejected before opening a procurement transaction", async () => {
  let queried = false;
  const { service } = makeService(async () => {
    queried = true;
    return { rows: [], rowCount: 0 };
  });

  await assert.rejects(service.create("owner-1", "buyer-1", {
    supplierAccountId: "supplier-1", supplierMerchantId: "merchant-1", relationshipId: "relationship-1", deliveryLocationId: "location-1",
    items: [{ productId: "product-1", quantity: 1 }, { productId: "product-1", quantity: 2 }], buyerNote: null
  }, null));
  assert.equal(queried, false);
});

test("only business owners and admins may submit purchase orders", async () => {
  const { service, statements, auditEvents } = makeService(async () => ({ rows: [{ member_role: "member" }], rowCount: 1 }));

  await assert.rejects(service.create("member-1", "buyer-1", {
    supplierAccountId: "supplier-1", supplierMerchantId: "merchant-1", relationshipId: "relationship-1", deliveryLocationId: "location-1",
    items: [{ productId: "product-1", quantity: 1 }], buyerNote: null
  }, null), ForbiddenException);
  assert.equal(statements.length, 1);
  assert.equal(auditEvents.length, 0);
});

test("a supplier cannot quote a purchase order owned by another business", async () => {
  const { service, statements } = makeService(async (sql) => {
    if (sql.includes("FOR UPDATE OF bm, ba")) {
      return { rows: [{ member_role: "admin", currency: "ETB", spending_limit_minor: null, monthly_spending_limit_minor: null, monthly_spend_limit_minor: null }], rowCount: 1 };
    }
    if (sql.startsWith("SELECT buyer_account_id, status, currency")) return { rows: [], rowCount: 0 };
    throw new Error(`Unexpected SQL: ${sql}`);
  });

  await assert.rejects(service.quote("supplier-admin", "supplier-1", "foreign-order", {
    items: [{ productId: "product-1", unitPriceMinor: 100 }], deliveryFeeMinor: 0, supplierNote: null, expiresAt: null
  }, null), NotFoundException);
  assert.equal(statements.length, 2);
  assert.equal(statements[1]?.values[1], "supplier-1");
});

test("an expired quote cannot be accepted or written to the audit log", async () => {
  const { service, statements, auditEvents } = makeService(async (sql) => {
    if (sql.includes("FOR UPDATE OF bm, ba")) {
      return { rows: [{ member_role: "owner", currency: "ETB", spending_limit_minor: null, monthly_spending_limit_minor: "1000", monthly_spend_limit_minor: null }], rowCount: 1 };
    }
    if (sql.includes("FROM business_purchase_orders WHERE id = $1 AND buyer_account_id = $2")) {
      return { rows: [{ id: "order-1", status: "quoted", buyer_account_id: "buyer-1", supplier_merchant_id: "merchant-1", currency: "ETB", requested_total_minor: "1000", quoted_total_minor: "1200", quoted_delivery_fee_minor: "0", quote_expires_at: new Date("2020-01-01T00:00:00Z"), delivery_location_id: "location-1", checkout_quote_id: null, delivery_order_id: null }], rowCount: 1 };
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  });

  await assert.rejects(service.acceptQuote("buyer-owner", "buyer-1", "order-1", null), ConflictException);
  assert.equal(statements.length, 2);
  assert.equal(auditEvents.length, 0);
});

test("purchase order acceptance rechecks the account's per-order spend limit", async () => {
  const { service, statements, auditEvents } = makeService(async (sql) => {
    if (sql.includes("FOR UPDATE OF bm, ba")) {
      return { rows: [{ member_role: "admin", currency: "ETB", spending_limit_minor: "1000", monthly_spending_limit_minor: null, monthly_spend_limit_minor: "5000" }], rowCount: 1 };
    }
    if (sql.includes("FROM business_purchase_orders WHERE id = $1 AND buyer_account_id = $2")) {
      return { rows: [{ id: "order-1", status: "quoted", buyer_account_id: "buyer-1", supplier_merchant_id: "merchant-1", currency: "ETB", requested_total_minor: "900", quoted_total_minor: "1200", quoted_delivery_fee_minor: "0", quote_expires_at: null, delivery_location_id: "location-1", checkout_quote_id: null, delivery_order_id: null }], rowCount: 1 };
    }
    if (sql.startsWith("SELECT id FROM business_locations")) return { rows: [{ id: "location-1" }], rowCount: 1 };
    if (sql.startsWith("SELECT ((SELECT COALESCE(sum(COALESCE(quoted_total_minor")) return { rows: [{ amount_minor: "990" }], rowCount: 1 };
    throw new Error(`Unexpected SQL: ${sql}`);
  });

  await assert.rejects(service.acceptQuote("buyer-admin", "buyer-1", "order-1", null), ConflictException);
  assert.equal(statements.length, 3);
  assert.equal(auditEvents.length, 0);
});

test("accepting a B2B quote creates a standard fulfillment order with a stable idempotency key", async () => {
  const orderCalls: CreateOrderInput[] = [];
  const { service, statements, auditEvents } = makeService(async (sql) => {
    if (sql.includes("FOR UPDATE OF bm, ba")) return { rows: [{ member_role: "owner", currency: "ETB", spending_limit_minor: null, monthly_spending_limit_minor: "1000", monthly_spend_limit_minor: null }], rowCount: 1 };
    if (sql.includes("FROM business_purchase_orders WHERE id = $1 AND buyer_account_id = $2")) {
      return { rows: [{ id: "order-1", status: "quoted", buyer_account_id: "buyer-1", supplier_merchant_id: "merchant-1", currency: "ETB", requested_total_minor: "200", quoted_total_minor: "250", quoted_delivery_fee_minor: "50", quote_expires_at: null, delivery_location_id: "location-1", checkout_quote_id: null, delivery_order_id: null }], rowCount: 1 };
    }
    if (sql.startsWith("SELECT id FROM business_locations")) return { rows: [{ id: "location-1" }], rowCount: 1 };
    if (sql.startsWith("SELECT product_id, product_name_snapshot")) return { rows: [{ product_id: "product-1", product_name_snapshot: "Beans", requested_quantity: 2, quoted_unit_price_minor: "100", currency: "ETB" }], rowCount: 1 };
    if (sql.startsWith("INSERT INTO checkout_quotes")) return { rows: [{ id: "quote-1" }], rowCount: 1 };
    if (sql.startsWith("SELECT ((SELECT COALESCE(sum(COALESCE(quoted_total_minor")) return { rows: [{ amount_minor: "990" }], rowCount: 1 };
    if (sql.startsWith("UPDATE business_purchase_orders SET status = 'accepted'")) return { rows: [], rowCount: 1 };
    if (sql.startsWith("UPDATE business_purchase_orders SET delivery_order_id")) return { rows: [{ buyer_account_id: "buyer-1", supplier_account_id: "supplier-1" }], rowCount: 1 };
    if (sql.startsWith("SELECT user_id FROM business_members")) return { rows: [{ user_id: "supplier-admin" }], rowCount: 1 };
    throw new Error(`Unexpected SQL: ${sql}`);
  }, async (input) => {
    orderCalls.push(input);
    return { id: "delivery-order-1", orderNumber: "D-1", status: "AWAITING_PAYMENT", paymentStatus: "PENDING", totals: { totalMinor: 250 } };
  });

  const accepted = await service.acceptQuote("buyer-owner", "buyer-1", "order-1", "request-1");
  assert.equal(accepted.deliveryOrderId, "delivery-order-1");
  assert.equal(accepted.totalMinor, 250);
  assert.equal(orderCalls.length, 1);
  assert.equal(orderCalls[0]?.quoteId, "quote-1");
  assert.equal(orderCalls[0]?.businessPurchaseOrderId, "order-1");
  assert.match(orderCalls[0]?.idempotencyKey ?? "", /^b2b-po-order1$/);
  const checkoutInsert = statements.find((statement) => statement.sql.startsWith("INSERT INTO checkout_quotes"));
  assert.ok(checkoutInsert);
  assert.equal(checkoutInsert.values[3], "200");
  assert.equal(checkoutInsert.values[4], "50");
  assert.ok(statements.some((statement) => statement.sql.includes("COALESCE(quoted_total_minor, requested_total_minor)")));
  assert.equal(auditEvents.at(-1)?.action, "business.purchase_order_accepted");
});

test("supplier dispatch links the standard delivery assignment to its purchase order", async () => {
  const dispatchCalls: OfferOrderInput[] = [];
  const { service, statements, auditEvents } = makeService(async (sql) => {
    if (sql.includes("FOR UPDATE OF bm, ba")) return { rows: [{ member_role: "admin", currency: "ETB", spending_limit_minor: null, monthly_spending_limit_minor: null, monthly_spend_limit_minor: null }], rowCount: 1 };
    if (sql.startsWith("SELECT po.id, po.status, po.delivery_order_id")) {
      return { rows: [{ id: "po-1", status: "accepted", delivery_order_id: "delivery-order-1", delivery_assignment_id: null, order_status: "READY_FOR_PICKUP", payment_status: "PAID", delivery_fee_minor: "50", tip_minor: "0" }], rowCount: 1 };
    }
    if (sql.startsWith("UPDATE business_purchase_orders SET status = 'shipping'")) return { rows: [{ buyer_account_id: "buyer-1" }], rowCount: 1 };
    if (sql.startsWith("SELECT user_id FROM business_members")) return { rows: [{ user_id: "buyer-admin" }], rowCount: 1 };
    throw new Error(`Unexpected SQL: ${sql}`);
  }, undefined, async (input) => {
    dispatchCalls.push(input);
    return { assignmentId: "assignment-1", offersCreated: 2, candidatesEvaluated: 3 };
  });

  const result = await service.fulfill("supplier-admin", "supplier-1", "po-1", "request-2");
  assert.equal(result.status, "shipping");
  assert.equal(result.deliveryAssignmentId, "assignment-1");
  assert.equal(result.offersCreated, 2);
  assert.deepEqual(dispatchCalls, [{ orderId: "delivery-order-1", actorUserId: "supplier-admin", requestId: "request-2", allowExisting: true }]);
  assert.ok(statements.some((statement) => statement.sql.startsWith("UPDATE business_purchase_orders SET status = 'shipping'")));
  assert.equal(auditEvents[0]?.action, "business.purchase_order_dispatch_requested");
});

test("buyers can attach a delivery location to an older unaccepted purchase order", async () => {
  const { service, statements, auditEvents } = makeService(async (sql) => {
    if (sql.includes("FOR UPDATE OF bm, ba")) return { rows: [{ member_role: "owner", currency: "ETB", spending_limit_minor: null, monthly_spending_limit_minor: null, monthly_spend_limit_minor: null }], rowCount: 1 };
    if (sql.startsWith("SELECT status, checkout_quote_id")) return { rows: [{ status: "quoted", checkout_quote_id: null, delivery_order_id: null }], rowCount: 1 };
    if (sql.startsWith("SELECT 1 FROM business_orders")) return { rows: [], rowCount: 0 };
    if (sql.startsWith("SELECT id FROM business_locations")) return { rows: [{ id: "location-2" }], rowCount: 1 };
    if (sql.startsWith("UPDATE business_purchase_orders SET delivery_location_id")) return { rows: [], rowCount: 1 };
    throw new Error(`Unexpected SQL: ${sql}`);
  });

  const result = await service.setDeliveryLocation("buyer-owner", "buyer-1", "po-1", "location-2", "request-3");
  assert.deepEqual(result, { id: "po-1", deliveryLocationId: "location-2" });
  assert.ok(statements.some((statement) => statement.sql.startsWith("UPDATE business_purchase_orders SET delivery_location_id")));
  assert.equal(auditEvents[0]?.action, "business.purchase_order_delivery_location_updated");
});
