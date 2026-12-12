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

test("merchant category creation checks parent ownership with bound IDs", async () => {
  const ownershipQuery: { sql?: string; values?: readonly unknown[] } = {};
  const database = {
    query: async (sql: string, values: readonly unknown[] = []) => {
      if (sql.includes("FROM merchant_members")) {
        return { rows: [{ merchant_id: "merchant-1", role: "owner", permissions: [], is_active: true, display_name: "Example Merchant", commission_bps: 500 }], rowCount: 1 };
      }
      if (sql.includes("FROM product_categories WHERE id")) {
        ownershipQuery.sql = sql;
        ownershipQuery.values = values;
        return { rows: [{ exists: 1 }], rowCount: 1 };
      }
      if (sql.startsWith("INSERT INTO product_categories")) return { rows: [{ id: "category-1" }], rowCount: 1 };
      throw new Error(`Unexpected query: ${sql}`);
    }
  } as unknown as DatabaseService;
  const audit = { record: async () => undefined } as unknown as AuditService;
  const service = new MerchantService(database, {} as OrdersService, audit, {} as NotificationsService);

  const result = await service.createCategory("owner-1", {
    slug: "drinks",
    displayName: "Drinks",
    sortOrder: 0,
    parentId: "parent-category-1"
  });

  assert.equal(result.id, "category-1");
  assert.match(ownershipQuery.sql ?? "", /id = \$1 AND merchant_id = \$2/);
  assert.deepEqual(ownershipQuery.values, ["parent-category-1", "merchant-1"]);
});
