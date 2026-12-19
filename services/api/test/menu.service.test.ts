import assert from "node:assert/strict";
import test from "node:test";
import type { PoolClient } from "pg";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import type { AuditInput } from "../src/common/audit.service.js";
import type { AuditService } from "../src/common/audit.service.js";
import type { DatabaseService } from "../src/database/database.service.js";
import { MenuService } from "../src/modules/menu/menu.service.js";

type QueryResultLike = Readonly<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
type QueryHandler = (sql: string, values?: readonly unknown[]) => Promise<QueryResultLike>;

function database(handler: QueryHandler): DatabaseService {
  const transactionClient = { query: handler } as unknown as PoolClient;
  return {
    query: handler,
    withTransaction: async <T>(work: (client: PoolClient) => Promise<T>) => work(transactionClient)
  } as unknown as DatabaseService;
}

function audit(events: AuditInput[]): AuditService {
  return {
    record: async (input: AuditInput) => { events.push(input); }
  } as unknown as AuditService;
}

test("rejects malformed QR codes before querying storage", async () => {
  let queried = false;
  const service = new MenuService(
    database(async () => {
      queried = true;
      return { rows: [], rowCount: 0 };
    }),
    audit([])
  );

  await assert.rejects(service.resolve("bad code"), BadRequestException);
  assert.equal(queried, false);
});

test("resolves only an active code and returns its merchant context", async () => {
  const service = new MenuService(
    database(async () => ({
      rows: [{
        code: "QR0123456789ABCDEF01234567",
        merchant_id: "merchant-1",
        merchant_slug: "harvest-grocery",
        merchant_name: "Harvest Grocery",
        location_id: "location-1",
        location_name: "Main",
        context: { fulfillmentMode: "table", tableLabel: "A3" }
      }],
      rowCount: 1
    })),
    audit([])
  );

  const result = await service.resolve(" QR0123456789ABCDEF01234567 ");
  assert.equal(result.merchantId, "merchant-1");
  assert.equal(result.merchantSlug, "harvest-grocery");
  assert.equal(result.locationName, "Main");
  assert.equal(result.fulfillmentMode, "table");
  assert.equal(result.tableLabel, "A3");
  assert.equal("context" in result, false);
});

test("returns not found for inactive or unknown QR codes", async () => {
  const service = new MenuService(
    database(async () => ({ rows: [], rowCount: 0 })),
    audit([])
  );

  await assert.rejects(service.resolve("QR0123456789ABCDEF01234567"), NotFoundException);
});

test("creates a merchant QR transactionally and writes an audit event", async () => {
  const events: AuditInput[] = [];
  let transactionQueries = 0;
  let insertedValues: readonly unknown[] | undefined;
  const service = new MenuService(
    database(async (sql, values = []) => {
      transactionQueries += 1;
      if (sql.startsWith("SELECT storefront_enabled") || sql.startsWith("SELECT m.storefront_enabled")) return { rows: [{ storefront_enabled: true, status: "active", public_eligible: true }], rowCount: 1 };
      if (sql.startsWith("SELECT 1 FROM merchant_locations")) {
        return { rows: [{ "?column?": 1 }], rowCount: 1 };
      }
      if (sql.startsWith("INSERT INTO menu_qr_codes")) {
        insertedValues = values;
        return { rows: [{ id: "qr-id", code: values[2] as string }], rowCount: 1 };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    }),
    audit(events)
  );

  const result = await service.createForMerchant(
    "user-1",
    { merchantId: "merchant-1", role: "owner" },
    { label: "Table A3", locationId: "location-1" },
    "request-1"
  );

  assert.match(result.code, /^QR[A-F0-9]{24}$/);
  assert.equal(result.id, "qr-id");
  assert.equal(transactionQueries, 3);
  assert.equal(insertedValues?.[0], "merchant-1");
  assert.equal(insertedValues?.[1], "location-1");
  assert.equal(insertedValues?.[3], "Table A3");
  assert.equal(events.length, 1);
  assert.equal(events[0]?.action, "merchant.menu_qr_created");
  assert.equal(events[0]?.requestId, "request-1");
});

test("rejects a QR location owned by another merchant without inserting", async () => {
  const events: AuditInput[] = [];
  let insertAttempted = false;
  const service = new MenuService(
    database(async (sql) => {
      if (sql.startsWith("SELECT storefront_enabled") || sql.startsWith("SELECT m.storefront_enabled")) return { rows: [{ storefront_enabled: true, status: "active", public_eligible: true }], rowCount: 1 };
      if (sql.startsWith("SELECT 1 FROM merchant_locations")) return { rows: [], rowCount: 0 };
      if (sql.startsWith("INSERT INTO menu_qr_codes")) { insertAttempted = true; return { rows: [{ id: 'x', code: 'x' }], rowCount: 1 }; }
      throw new Error(`Unexpected SQL: ${sql}`);
    }),
    audit(events)
  );

  await assert.rejects(
    service.createForMerchant(
      "user-1",
      { merchantId: "merchant-1", role: "owner" },
      { locationId: "other-merchant-location" },
      null
    ),
    BadRequestException
  );
  assert.equal(insertAttempted, false);
  assert.equal(events.length, 0);
});

test("creates table QR codes with a validated table context", async () => {
  let storedContext: unknown;
  const service = new MenuService(
    database(async (sql, values = []) => {
      if (sql.startsWith("SELECT storefront_enabled") || sql.startsWith("SELECT m.storefront_enabled")) return { rows: [{ storefront_enabled: true, status: "active", public_eligible: true }], rowCount: 1 };
      if (sql.startsWith("SELECT 1 FROM merchant_locations")) return { rows: [{ valid: true }], rowCount: 1 };
      if (sql.startsWith("INSERT INTO menu_qr_codes")) {
        storedContext = JSON.parse(String(values[4]));
        return { rows: [{ id: "table-qr", code: values[2] as string }], rowCount: 1 };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    }),
    audit([])
  );

  await service.createForMerchant("user-1", { merchantId: "merchant-1", role: "owner" }, {
    locationId: "location-1", fulfillmentMode: "table", tableLabel: "  Table A3  "
  }, null);
  assert.deepEqual(storedContext, { fulfillmentMode: "table", tableLabel: "Table A3" });
  await assert.rejects(service.createForMerchant("user-1", { merchantId: "merchant-1", role: "owner" }, {
    locationId: "location-1", fulfillmentMode: "table", tableLabel: "   "
  }, null), BadRequestException);
});

test("merchant can revoke only its own menu QR code and the change is audited", async () => {
  const events: AuditInput[] = [];
  const service = new MenuService(
    database(async (sql) => sql.startsWith("UPDATE menu_qr_codes")
      ? { rows: [{ id: "qr-id", is_active: false }], rowCount: 1 }
      : { rows: [], rowCount: 0 }),
    audit(events)
  );
  assert.deepEqual(await service.setActive("user-1", "merchant-1", "qr-id", false, "request-1"), { id: "qr-id", isActive: false });
  assert.equal(events[0]?.action, "merchant.menu_qr_deactivated");
});
