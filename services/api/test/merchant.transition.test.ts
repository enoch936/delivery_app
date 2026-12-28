import assert from "node:assert/strict";
import test from "node:test";
import { BadRequestException, ForbiddenException } from "@nestjs/common";
import type { AuditService } from "../src/common/audit.service.js";
import type { DatabaseService } from "../src/database/database.service.js";
import { MerchantService } from "../src/modules/merchant/merchant.service.js";
import type { NotificationsService } from "../src/modules/notifications/notifications.service.js";
import type { OrdersService } from "../src/modules/orders/orders.service.js";
import { PromotionsService } from "../src/modules/promotions/promotions.service.js";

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
    {} as NotificationsService,
    {} as import("../src/modules/promotions/promotions.service.js").PromotionsService,
    {} as import("../src/modules/support/support.service.js").SupportService
  );

  await assert.rejects(
    service.transition("staff-1", "order-1", "collected", undefined, null, "123456"),
    ForbiddenException
  );
  assert.equal(queries, 1, "order ownership lookup must not run without the order permission");
});

test("merchant profile image fields can be explicitly cleared", async () => {
  let updateSql = "";
  let updateValues: readonly unknown[] = [];
  const database = {
    query: async (sql: string, values: readonly unknown[] = []) => {
      if (sql.includes("FROM merchant_members")) {
        return { rows: [{ merchant_id: "merchant-1", role: "owner", permissions: [], is_active: true, display_name: "Example Merchant", commission_bps: 500 }], rowCount: 1 };
      }
      if (sql.startsWith("UPDATE merchants SET")) {
        updateSql = sql;
        updateValues = values;
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("SELECT logo_url, cover_image_url FROM merchants")) return { rows: [{ logo_url: null, cover_image_url: null }], rowCount: 1 };
      if (sql.startsWith("DELETE FROM merchant_profile_images")) return { rows: [], rowCount: 0 };
      if (sql.includes("SELECT * FROM merchants")) return { rows: [{ id: "merchant-1", display_name: "Example Merchant", status: "active" }], rowCount: 1 };
      if (sql.includes("FROM merchant_locations")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM product_categories")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM orders WHERE merchant_id")) return { rows: [{ today_orders: 0, pending_orders: 0, revenue_today: "0" }], rowCount: 1 };
      throw new Error(`Unexpected query: ${sql}`);
    }
  } as unknown as DatabaseService;
  const audit = { record: async () => undefined } as unknown as AuditService;
  const service = new MerchantService(database, {} as OrdersService, audit, {} as NotificationsService, {} as PromotionsService, {} as import("../src/modules/support/support.service.js").SupportService);

  await service.updateMerchant("owner-1", { logoUrl: null, coverImageUrl: null });

  assert.match(updateSql, /logo_url = CASE WHEN \$25::boolean THEN \$4::text ELSE logo_url END/);
  assert.match(updateSql, /cover_image_url = CASE WHEN \$26::boolean THEN \$5::text ELSE cover_image_url END/);
  assert.equal(updateValues[3], null);
  assert.equal(updateValues[4], null);
  assert.equal(updateValues[24], true);
  assert.equal(updateValues[25], true);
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
  const service = new MerchantService(database, {} as OrdersService, audit, {} as NotificationsService, {} as import("../src/modules/promotions/promotions.service.js").PromotionsService, {} as import("../src/modules/support/support.service.js").SupportService);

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

test("merchant category updates reject descendant parent cycles before writing", async () => {
  let updateAttempted = false;
  const database = {
    query: async (sql: string) => {
      if (sql.includes("FROM merchant_members")) {
        return { rows: [{ merchant_id: "merchant-1", role: "owner", permissions: [], is_active: true, display_name: "Example Merchant", commission_bps: 500 }], rowCount: 1 };
      }
      if (sql.includes("FROM product_categories WHERE id = $1 AND merchant_id = $2 AND archived_at IS NULL")) {
        return { rows: [{ exists: 1 }], rowCount: 1 };
      }
      if (sql.includes("WITH RECURSIVE category_ancestors")) return { rows: [{ exists: 1 }], rowCount: 1 };
      if (sql.startsWith("UPDATE product_categories SET")) {
        updateAttempted = true;
        return { rows: [{ id: "category-1" }], rowCount: 1 };
      }
      throw new Error(`Unexpected query: ${sql}`);
    }
  } as unknown as DatabaseService;
  const service = new MerchantService(database, {} as OrdersService, {} as AuditService, {} as NotificationsService, {} as import("../src/modules/promotions/promotions.service.js").PromotionsService, {} as import("../src/modules/support/support.service.js").SupportService);

  await assert.rejects(
    service.updateCategory("owner-1", "category-1", { parentId: "descendant-1" }, null),
    BadRequestException
  );
  assert.equal(updateAttempted, false);
});

test("merchant product creation rejects missing required category attributes before insert", async () => {
  let productInsertAttempted = false;
  const membershipRow = {
    merchant_id: "merchant-1",
    role: "owner",
    permissions: [],
    is_active: true,
    display_name: "Example Merchant",
    commission_bps: 500
  };
  const database = {
    query: async (sql: string) => {
      if (sql.includes("FROM merchant_members")) return { rows: [membershipRow], rowCount: 1 };
      throw new Error(`Unexpected non-transaction query: ${sql}`);
    },
    withTransaction: async (work: (client: never) => Promise<unknown>) => work({
      query: async (sql: string) => {
        if (sql.startsWith("SELECT 1 FROM product_categories")) return { rows: [{ exists: 1 }], rowCount: 1 };
        if (sql.includes("WITH RECURSIVE category_chain")) {
          return { rows: [{ key: "model", label: "Model", field_type: "text", options: [], is_required: true }], rowCount: 1 };
        }
        if (sql.startsWith("INSERT INTO products")) productInsertAttempted = true;
        throw new Error(`Unexpected transaction query: ${sql}`);
      }
    } as never)
  } as unknown as DatabaseService;
  const service = new MerchantService(database, {} as OrdersService, {} as AuditService, {} as NotificationsService, {} as import("../src/modules/promotions/promotions.service.js").PromotionsService, {} as import("../src/modules/support/support.service.js").SupportService);

  await assert.rejects(service.createProduct("owner-1", {
    categoryId: "phone-category",
    displayName: "Phone",
    basePriceMinor: 100,
    currency: "ETB"
  }), BadRequestException);
  assert.equal(productInsertAttempted, false);
});

test("campaign management is blocked for staff without catalog permission", async () => {
  let campaignReads = 0;
  const database = {
    query: async () => ({ rows: [{
      merchant_id: "merchant-1", role: "staff", permissions: ["communication:manage"], is_active: true,
      display_name: "Example Merchant", commission_bps: 500
    }], rowCount: 1 })
  } as unknown as DatabaseService;
  const promotions = { listMerchant: async () => { campaignReads += 1; return { items: [] }; } };
  const service = new MerchantService(database, {} as OrdersService, {} as AuditService, {} as NotificationsService, promotions as never, {} as import("../src/modules/support/support.service.js").SupportService);
  await assert.rejects(service.merchantPromotions("staff-1"), ForbiddenException);
  assert.equal(campaignReads, 0);
});

test("campaign percentage validation runs before promotion creation", async () => {
  let creates = 0;
  const database = {
    query: async () => ({ rows: [{
      merchant_id: "merchant-1", role: "owner", permissions: [], is_active: true,
      display_name: "Example Merchant", commission_bps: 500
    }], rowCount: 1 })
  } as unknown as DatabaseService;
  const promotions = { create: async () => { creates += 1; return { id: "promotion-1" }; } };
  const service = new MerchantService(database, {} as OrdersService, {} as AuditService, {} as NotificationsService, promotions as never, {} as import("../src/modules/support/support.service.js").SupportService);
  await assert.rejects(service.createMerchantPromotion("owner-1", {
    code: "SAVE101", displayName: "Invalid discount", kind: "PERCENT", value: 101, currency: "ETB",
    minimumOrderMinor: 0, maximumDiscountMinor: null, usageLimit: null, perUserLimit: 1, startsAt: null, endsAt: null
  }, null), BadRequestException);
  assert.equal(creates, 0);
});

test("campaign update is tenant scoped in SQL", async () => {
  let statement = "";
  let parameters: readonly unknown[] = [];
  const database = {
    query: async (sql: string, values: readonly unknown[] = []) => {
      statement = sql;
      parameters = values;
      return { rows: [], rowCount: 0 };
    }
  } as unknown as DatabaseService;
  const promotions = new PromotionsService(database);
  await assert.rejects(promotions.updateMerchant("merchant-a", "promotion-b", { isActive: false }));
  assert.match(statement, /WHERE id = \$1 AND merchant_id = \$2/);
  assert.deepEqual(parameters.slice(0, 2), ["promotion-b", "merchant-a"]);
});
