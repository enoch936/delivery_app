import assert from "node:assert/strict";
import test from "node:test";
import { ForbiddenException } from "@nestjs/common";
import type { AuditService } from "../src/common/audit.service.js";
import type { DatabaseService } from "../src/database/database.service.js";
import type { LedgerService } from "../src/modules/ledger/ledger.service.js";
import type { NotificationsService } from "../src/modules/notifications/notifications.service.js";
import { OrdersService } from "../src/modules/orders/orders.service.js";

test("regular checkout cannot consume a business purchase quote outside procurement", async () => {
  const statements: string[] = [];
  const client = {
    query: async (sql: string) => {
      statements.push(sql);
      if (sql.includes("FROM idempotency_records")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM checkout_quotes")) return {
        rows: [{
          id: "quote-1", user_id: "buyer-admin", merchant_id: "supplier-merchant", business_account_id: "buyer-account",
          business_location_id: "location-1", business_purchase_order_id: "purchase-order-1", consumed_at: null,
          expires_at: new Date(Date.now() + 60_000)
        }], rowCount: 1
      };
      return { rows: [], rowCount: 0 };
    }
  };
  const database = { withTransaction: async <T>(work: (connection: typeof client) => Promise<T>) => work(client) } as unknown as DatabaseService;
  const service = new OrdersService(database, {} as AuditService, {} as NotificationsService, {} as LedgerService);

  await assert.rejects(service.create({
    userId: "buyer-admin", quoteId: "quote-1", idempotencyKey: "regular-order-key-1234", requestId: null, ipHash: null
  }), ForbiddenException);
  assert.equal(statements.length, 3);
  assert.ok(!statements.some((sql) => sql.startsWith("UPDATE inventory")));
});
