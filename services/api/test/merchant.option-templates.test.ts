import assert from "node:assert/strict";
import test from "node:test";
import type { PoolClient } from "pg";
import type { AuditService } from "../src/common/audit.service.js";
import type { DatabaseService } from "../src/database/database.service.js";
import type { NotificationsService } from "../src/modules/notifications/notifications.service.js";
import type { OrdersService } from "../src/modules/orders/orders.service.js";
import type { PromotionsService } from "../src/modules/promotions/promotions.service.js";
import type { SupportService } from "../src/modules/support/support.service.js";
import { MerchantService } from "../src/modules/merchant/merchant.service.js";

const membership = {
  merchant_id: "merchant-1", role: "owner", permissions: [], is_active: true,
  display_name: "Example merchant", commission_bps: 500
};

function service(database: DatabaseService, audit: AuditService): MerchantService {
  return new MerchantService(
    database, {} as OrdersService, audit, {} as NotificationsService,
    {} as PromotionsService, {} as SupportService
  );
}

test("option templates save tenant identity, descriptions, and reusable extras", async () => {
  const writes: Array<{ sql: string; values: readonly unknown[] }> = [];
  const database = {
    query: async (sql: string, values: readonly unknown[] = []) => {
      if (sql.includes("FROM merchant_members")) return { rows: [membership], rowCount: 1 };
      writes.push({ sql, values });
      return { rows: [{ id: "template-1" }], rowCount: 1 };
    }
  } as unknown as DatabaseService;
  const auditEvents: Array<Record<string, unknown>> = [];
  const audit = { record: async (event: Record<string, unknown>) => { auditEvents.push(event); } } as unknown as AuditService;

  const result = await service(database, audit).createOptionTemplate("user-1", {
    displayName: "Coffee add-ons",
    description: "Reusable drinks extras",
    groups: [{
      displayName: "Milk",
      description: "Choose a milk",
      selectionType: "single",
      isRequired: false,
      minSelections: 0,
      maxSelections: 1,
      options: [{ displayName: "Oat", priceDeltaMinor: 1500 }]
    }]
  }, "request-1");

  assert.deepEqual(result, { id: "template-1", displayName: "Coffee add-ons" });
  assert.match(writes[0]?.sql ?? "", /merchant_id,display_name,description,groups,created_by/);
  assert.equal(writes[0]?.values[0], "merchant-1");
  const groups = JSON.parse(String(writes[0]?.values[3])) as Array<{ description: string; options: Array<{ priceDeltaMinor: number }> }>;
  assert.equal(groups[0]?.description, "Choose a milk");
  assert.equal(groups[0]?.options[0]?.priceDeltaMinor, 1500);
  assert.equal(auditEvents[0]?.action, "merchant.option_template_create");
});

test("applying a template scopes both product and template to the active merchant", async () => {
  const statements: Array<{ sql: string; values: readonly unknown[] }> = [];
  const handler = async (sql: string, values: readonly unknown[] = []) => {
    statements.push({ sql, values });
    if (sql.includes("FROM merchant_members")) return { rows: [membership], rowCount: 1 };
    if (sql.startsWith("SELECT id FROM products")) return { rows: [{ id: "product-1" }], rowCount: 1 };
    if (sql.startsWith("SELECT display_name,groups")) return { rows: [{ display_name: "Coffee add-ons", groups: [{ displayName: "Milk", description: "Choose a milk", selectionType: "single", isRequired: false, minSelections: 0, maxSelections: 1, options: [{ displayName: "Oat", priceDeltaMinor: 1500, isDefault: false }] }] }], rowCount: 1 };
    if (sql.includes("INSERT INTO product_option_groups")) return { rows: [{ id: "group-1" }], rowCount: 1 };
    if (sql.includes("INSERT INTO product_options")) return { rows: [], rowCount: 1 };
    throw new Error(`Unexpected SQL: ${sql}`);
  };
  const client = { query: handler } as unknown as PoolClient;
  const database = {
    query: handler,
    withTransaction: async <T>(work: (tx: PoolClient) => Promise<T>) => work(client)
  } as unknown as DatabaseService;
  const audit = { record: async () => undefined } as unknown as AuditService;

  const result = await service(database, audit).applyOptionTemplate("user-1", "product-1", "template-1", "request-2");

  assert.deepEqual(result, { productId: "product-1", groupIds: ["group-1"], templateName: "Coffee add-ons" });
  const productQuery = statements.find((entry) => entry.sql.startsWith("SELECT id FROM products"));
  const templateQuery = statements.find((entry) => entry.sql.startsWith("SELECT display_name,groups"));
  assert.match(productQuery?.sql ?? "", /id=\$1 AND merchant_id=\$2/);
  assert.deepEqual(productQuery?.values, ["product-1", "merchant-1"]);
  assert.match(templateQuery?.sql ?? "", /id=\$1 AND merchant_id=\$2/);
  assert.deepEqual(templateQuery?.values, ["template-1", "merchant-1"]);
  const optionInsert = statements.find((entry) => entry.sql.includes("INSERT INTO product_options"));
  assert.deepEqual(optionInsert?.values.slice(0, 6), ["group-1", "Oat", null, true, 1500, false]);
});
