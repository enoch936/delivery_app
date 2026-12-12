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
