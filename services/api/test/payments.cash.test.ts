import assert from "node:assert/strict";
import test from "node:test";
import type { AuditService } from "../src/common/audit.service.js";
import type { DatabaseService } from "../src/database/database.service.js";
import type { LedgerService } from "../src/modules/ledger/ledger.service.js";
import type { NotificationsService } from "../src/modules/notifications/notifications.service.js";
import type { OrdersService } from "../src/modules/orders/orders.service.js";
import { PaymentsService } from "../src/modules/payments/payments.service.js";

test("cash-on-delivery confirms the order as unpaid so the existing courier flow can dispatch it", async () => {
  const statements: Array<{ sql: string; values: readonly unknown[] }> = [];
  const client = {
    query: async (sql: string, values: readonly unknown[] = []) => {
      statements.push({ sql, values });
      if (sql.startsWith("SELECT o.id, o.user_id")) return {
        rows: [{ id: "order-1", user_id: "buyer-1", status: "AWAITING_PAYMENT", payment_status: "PENDING", total_minor: "500", currency: "ETB", order_number: "D-1" }], rowCount: 1
      };
      if (sql.startsWith("SELECT id FROM payments WHERE order_id = $1 AND provider = 'cash'")) return { rows: [], rowCount: 0 };
      if (sql.startsWith("INSERT INTO payments")) return { rows: [{ id: "cash-payment-1" }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    }
  };
  const database = { withTransaction: async <T>(work: (connection: typeof client) => Promise<T>) => work(client) } as unknown as DatabaseService;
  const service = new PaymentsService(database, {} as OrdersService, {} as LedgerService, {} as NotificationsService, {} as AuditService);

  const payment = await service.initiate({ userId: "buyer-1", orderId: "order-1", method: "cash", idempotencyKey: null, requestId: null });
  assert.equal("paymentId" in payment ? payment.paymentId : null, "cash-payment-1");
  assert.ok(statements.some(({ sql }) => sql.includes("payment_status = 'UNPAID'")));
  assert.ok(statements.some(({ sql }) => sql.includes("status = 'CONFIRMED'")));
});
