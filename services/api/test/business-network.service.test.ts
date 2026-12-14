import assert from "node:assert/strict";
import test from "node:test";
import { ForbiddenException, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import type { AuditInput, AuditService } from "../src/common/audit.service.js";
import type { DatabaseService } from "../src/database/database.service.js";
import { BusinessNetworkService } from "../src/modules/business/business-network.service.js";

type QueryResultLike = Readonly<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
type QueryHandler = (sql: string, values?: readonly unknown[]) => Promise<QueryResultLike>;

function makeService(handler: QueryHandler) {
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
  const audit = {
    record: async (input: AuditInput, connection?: PoolClient) => {
      assert.ok(connection, "network mutations keep their audit event in the same transaction");
      auditEvents.push(input);
    }
  } as unknown as AuditService;
  return { service: new BusinessNetworkService(database, audit), statements, auditEvents };
}

test("business profile writes require an administrator and audit the committed change", async () => {
  const { service, statements, auditEvents } = makeService(async (sql) => {
    if (sql.includes("FOR UPDATE OF bm, ba")) return { rows: [{ member_role: "owner" }], rowCount: 1 };
    if (sql.startsWith("UPDATE business_accounts")) return { rows: [{ id: "business-1" }], rowCount: 1 };
    throw new Error(`Unexpected SQL: ${sql}`);
  });

  const result = await service.updateProfile("owner-1", "business-1", {
    businessKind: "agriculture", publicDescription: "Local produce", websiteUrl: null,
    tags: [" Produce ", "produce"], isDiscoverable: true
  }, "request-1");

  assert.deepEqual(result, { updated: true });
  assert.equal(statements.length, 2);
  assert.deepEqual(statements[1]?.values[4], ["produce"]);
  assert.equal(auditEvents[0]?.action, "business.profile_updated");
  assert.equal(auditEvents[0]?.requestId, "request-1");
});

test("business members cannot change organization profile data", async () => {
  const { service, statements } = makeService(async () => ({ rows: [{ member_role: "member" }], rowCount: 1 }));

  await assert.rejects(service.updateProfile("member-1", "business-1", {
    businessKind: "retail", publicDescription: null, websiteUrl: null, tags: [], isDiscoverable: false
  }, null), ForbiddenException);
  assert.equal(statements.length, 1);
});

test("business messages reject whitespace before database access", async () => {
  let queried = false;
  const { service } = makeService(async () => {
    queried = true;
    return { rows: [], rowCount: 0 };
  });

  await assert.rejects(service.sendMessage("user-1", "business-1", "relationship-1", "   ", null));
  assert.equal(queried, false);
});

test("relationship messages are scoped to active non-driver members", async () => {
  const { service, statements, auditEvents } = makeService(async () => ({ rows: [], rowCount: 0 }));

  await assert.rejects(
    service.sendMessage("outsider", "business-1", "relationship-1", "Can we discuss supply?", null),
    NotFoundException
  );
  assert.equal(statements.length, 1);
  assert.match(statements[0]?.sql ?? "", /bm\.member_role IN \('owner','admin','member'\)/);
  assert.match(statements[0]?.sql ?? "", /r\.status = 'active'/);
  assert.equal(auditEvents.length, 0);
});

test("a sent business message and its audit event share the same transaction", async () => {
  const createdAt = new Date("2026-12-14T00:00:00Z");
  const { service, statements, auditEvents } = makeService(async (sql) => {
    if (sql.startsWith("SELECT r.id")) return { rows: [{ id: "relationship-1" }], rowCount: 1 };
    if (sql.startsWith("INSERT INTO business_relationship_messages")) return { rows: [{ id: "message-1", created_at: createdAt }], rowCount: 1 };
    throw new Error(`Unexpected SQL: ${sql}`);
  });

  const result = await service.sendMessage("member-1", "business-1", "relationship-1", "  Hello supplier  ", "request-2");

  assert.equal(result.id, "message-1");
  assert.equal(statements[1]?.values[3], "Hello supplier");
  assert.equal(auditEvents[0]?.action, "business.relationship_message_sent");
  assert.equal(auditEvents[0]?.requestId, "request-2");
});

test("business directory search binds escaped terms and returns only public listings", async () => {
  const { service, statements } = makeService(async () => ({ rows: [], rowCount: 0 }));

  await service.directory({ q: "farm%_\" OR 1=1 --", limit: 10, offset: 0 });

  assert.equal(statements.length, 2);
  assert.match(statements[0]?.sql ?? "", /bam\.is_public = true/);
  assert.match(statements[0]?.sql ?? "", /ba\.is_discoverable = true/);
  assert.equal(statements[0]?.values[2], "%farm\\%\\_\" OR 1=1 --%");
  assert.doesNotMatch(statements[0]?.sql ?? "", /farm%/);
  assert.doesNotMatch(statements[0]?.sql ?? "", /billing_email|tax_identifier/);
});

test("opportunity creation rejects blank content before writing", async () => {
  let queried = false;
  const { service } = makeService(async () => {
    queried = true;
    return { rows: [], rowCount: 0 };
  });

  await assert.rejects(service.createOpportunity("owner-1", "business-1", {
    type: "supply_offer", title: "  valid title  ", description: "   ", tags: [], locationLabel: null,
    visibility: "public", expiresAt: null
  }, null));
  assert.equal(queried, false);
});
