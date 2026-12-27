import assert from "node:assert/strict";
import test from "node:test";
import { BadRequestException } from "@nestjs/common";
import type { AuditService } from "../src/common/audit.service.js";
import type { DatabaseService } from "../src/database/database.service.js";
import type { LedgerService } from "../src/modules/ledger/ledger.service.js";
import type { NotificationsService } from "../src/modules/notifications/notifications.service.js";
import { OrdersService } from "../src/modules/orders/orders.service.js";

test("merchant cannot finalize pickup without the customer's 6-digit code", async () => {
  const statements: string[] = [];
  const database = {
    withTransaction: async <T>(work: (client: { query: (sql: string) => Promise<unknown> }) => Promise<T>) => work({
      query: async (sql: string) => {
        statements.push(sql);
        return {
          rows: [{
            id: "order-1",
            order_number: "D-TEST-1",
            status: "READY_FOR_PICKUP",
            fulfillment_type: "pickup",
            delivery_otp_hash: "0".repeat(64)
          }],
          rowCount: 1
        };
      }
    })
  } as unknown as DatabaseService;
  const service = new OrdersService(
    database,
    {} as AuditService,
    {} as NotificationsService,
    {} as LedgerService
  );

  await assert.rejects(
    service.merchantTransition({
      orderId: "order-1",
      actorUserId: "merchant-1",
      action: "collected",
      pickupCode: "123456",
      requestId: null,
      ipHash: null
    }),
    BadRequestException
  );
  assert.equal(statements.length, 1, "invalid pickup code must stop before the order is changed");
});

test("merchant handoff to courier sets PICKED_UP and updates the assignment", async () => {
  const statements: Array<{ sql: string; values: readonly unknown[] }> = [];
  const database = {
    withTransaction: async <T>(work: (client: { query: (sql: string, values?: readonly unknown[]) => Promise<unknown> }) => Promise<T>) => work({
      query: async (sql: string, values: readonly unknown[] = []) => {
        statements.push({ sql, values });
        if (sql.includes("FOR UPDATE OF o")) {
          return {
            rows: [{
              id: "order-1", order_number: "D-TEST-2", status: "READY_FOR_PICKUP",
              fulfillment_type: "delivery", user_id: "customer-1", items_subtotal_minor: 1000
            }],
            rowCount: 1
          };
        }
        return { rows: [], rowCount: 0 };
      }
    })
  } as unknown as DatabaseService;
  const service = new OrdersService(
    database,
    { record: async () => undefined } as unknown as AuditService,
    { create: async () => undefined } as unknown as NotificationsService,
    {} as LedgerService
  );
  service.detail = async () => ({ id: "order-1" }) as never;

  await service.merchantTransition({
    orderId: "order-1",
    actorUserId: "merchant-1",
    action: "picked_up",
    requestId: null,
    ipHash: null
  });

  const orderUpdate = statements.find((entry) => entry.sql.startsWith("UPDATE orders SET status = $2"));
  assert.equal(orderUpdate?.values[1], "PICKED_UP", "handoff must not cancel or leave the order at READY_FOR_PICKUP");
  assert.ok(
    statements.some((entry) => entry.sql.includes("UPDATE delivery_assignments SET status = 'picked_up'")),
    "the courier assignment must advance to picked_up"
  );
  assert.equal(orderUpdate?.values[2], null, "handoff must not set a cancellation reason");
});
