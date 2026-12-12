import assert from "node:assert/strict";
import test from "node:test";
import { ForbiddenException } from "@nestjs/common";
import type { AuditService } from "../src/common/audit.service.js";
import type { DatabaseService } from "../src/database/database.service.js";
import { MerchantService } from "../src/modules/merchant/merchant.service.js";
import type { NotificationsService } from "../src/modules/notifications/notifications.service.js";
import type { OrdersService } from "../src/modules/orders/orders.service.js";

test("merchant order transitions enforce orders:manage on the server", async () => {
  let queries = 0;
  const database = {
    query: async () => {
      queries += 1;
      return {
        rows: [{
          merchant_id: "merchant-1",
          role: "staff",
          permissions: ["communication:manage"],
          is_active: true,
          display_name: "Example Merchant",
          commission_bps: 500
        }],
        rowCount: 1
      };
    }
  } as unknown as DatabaseService;
  const service = new MerchantService(
    database,
    {} as OrdersService,
    {} as AuditService,
    {} as NotificationsService
  );

  await assert.rejects(
    service.transition("staff-1", "order-1", "collected", undefined, null, "123456"),
    ForbiddenException
  );
  assert.equal(queries, 1, "order ownership lookup must not run without the order permission");
});
