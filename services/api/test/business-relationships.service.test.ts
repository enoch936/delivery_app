import assert from "node:assert/strict";
import test from "node:test";
import { ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import type { AuditInput, AuditService } from "../src/common/audit.service.js";
import type { DatabaseService } from "../src/database/database.service.js";
import { BusinessRelationshipsService } from "../src/modules/business/business-relationships.service.js";
import type { NotificationsService } from "../src/modules/notifications/notifications.service.js";

type QueryResultLike = Readonly<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
type QueryHandler = (sql: string, values?: readonly unknown[]) => Promise<QueryResultLike>;

function makeService(handler: QueryHandler) {
  const client = { query: handler } as unknown as PoolClient;
  const database = {
    query: handler,
    withTransaction: async <T>(work: (connection: PoolClient) => Promise<T>) => work(client)
  } as unknown as DatabaseService;
  const auditEvents: AuditInput[] = [];
  const sentNotifications: unknown[] = [];
  const audit = { record: async (input: AuditInput) => { auditEvents.push(input); } } as unknown as AuditService;
  const notifications = {
    create: async (input: unknown) => { sentNotifications.push(input); return { id: "notification-1" }; }
  } as unknown as NotificationsService;
  return {
    service: new BusinessRelationshipsService(database, audit, notifications),
    auditEvents,
    sentNotifications
  };
}

test("business relationship requests reject self-links before database access", async () => {
  let queried = false;
  const { service } = makeService(async () => {
    queried = true;
    return { rows: [], rowCount: 0 };
  });

  await assert.rejects(service.request("user-1", "account-1", "account-1", null));
  assert.equal(queried, false);
});

test("only business owners and admins may request a relationship", async () => {
  let statements = 0;
  const { service } = makeService(async (sql) => {
    statements += 1;
    assert.match(sql, /FROM business_members/);
    return { rows: [{ member_role: "member", status: "active" }], rowCount: 1 };
  });

  await assert.rejects(
    service.request("member-user", "account-a", "account-b", null),
    ForbiddenException
  );
  assert.equal(statements, 1);
});

test("creates a tenant-scoped pending relationship and notifies the recipient admins", async () => {
  const sql: string[] = [];
  const at = new Date("2026-12-13T00:00:00Z");
  const row = {
    id: "relationship-1",
    requester_account_id: "account-a",
    responder_account_id: "account-b",
    status: "pending",
    initiated_by_user_id: "owner-a",
    created_at: at,
    updated_at: at
  };
  const { service, auditEvents, sentNotifications } = makeService(async (statement) => {
    sql.push(statement);
    if (statement.includes("FROM business_members bm JOIN business_accounts")) {
      return { rows: [{ member_role: "owner", status: "active" }], rowCount: 1 };
    }
    if (statement.startsWith("SELECT id, status FROM business_accounts")) {
      return { rows: [{ id: "account-a", status: "active" }, { id: "account-b", status: "active" }], rowCount: 2 };
    }
    if (statement.includes("FROM business_relationships") && statement.startsWith("SELECT")) {
      return { rows: [], rowCount: 0 };
    }
    if (statement.startsWith("INSERT INTO business_relationships")) {
      return { rows: [row], rowCount: 1 };
    }
    if (statement.includes("SELECT user_id FROM business_members")) {
      return { rows: [{ user_id: "owner-b" }, { user_id: "admin-b" }], rowCount: 2 };
    }
    throw new Error(`Unexpected SQL: ${statement}`);
  });

  const result = await service.request("owner-a", "account-a", "account-b", "request-1");
  assert.equal(result.id, "relationship-1");
  assert.equal(result.status, "pending");
  assert.equal(result.direction, "outbound");
  assert.ok(sql.findIndex((statement) => statement.includes("SELECT id, status FROM business_accounts")) <
    sql.findIndex((statement) => statement.includes("FROM business_relationships")), "account rows are locked before pair lookup");
  assert.equal(auditEvents[0]?.action, "business.relationship_requested");
  assert.equal(auditEvents[0]?.requestId, "request-1");
  assert.equal(sentNotifications.length, 2);
});

test("incoming pending requests cannot be duplicated in the reverse direction", async () => {
  const at = new Date("2026-12-13T00:00:00Z");
  const { service } = makeService(async (statement) => {
    if (statement.includes("FROM business_members bm JOIN business_accounts")) {
      return { rows: [{ member_role: "owner", status: "active" }], rowCount: 1 };
    }
    if (statement.startsWith("SELECT id, status FROM business_accounts")) {
      return { rows: [{ id: "account-a", status: "active" }, { id: "account-b", status: "active" }], rowCount: 2 };
    }
    if (statement.includes("FROM business_relationships") && statement.startsWith("SELECT")) {
      return {
        rows: [{
          id: "relationship-1", requester_account_id: "account-b", responder_account_id: "account-a",
          status: "pending", initiated_by_user_id: "owner-b", created_at: at, updated_at: at
        }],
        rowCount: 1
      };
    }
    throw new Error(`Unexpected SQL after an incoming pending request: ${statement}`);
  });

  await assert.rejects(
    service.request("owner-a", "account-a", "account-b", null),
    (error: unknown) => error instanceof ConflictException && /already sent you a request/.test(error.message)
  );
});

test("only the responder account can accept or decline its pending request", async () => {
  let statements = 0;
  const { service } = makeService(async (statement) => {
    statements += 1;
    if (statement.includes("FROM business_relationships") && statement.startsWith("SELECT")) return { rows: [], rowCount: 0 };
    throw new Error(`Unexpected query after out-of-scope response: ${statement}`);
  });

  await assert.rejects(
    service.respond("owner-a", "account-a", "relationship-1", "accept", null),
    NotFoundException
  );
  assert.equal(statements, 1);
});

test("accept and decline update only a pending incoming relationship and audit the decision", async () => {
  const at = new Date("2026-12-13T00:00:00Z");
  for (const action of ["accept", "decline"] as const) {
    const auditEvents: AuditInput[] = [];
    const sentNotifications: unknown[] = [];
    const pending = {
      id: "relationship-1", requester_account_id: "account-a", responder_account_id: "account-b",
      status: "pending", initiated_by_user_id: "owner-a", created_at: at, updated_at: at
    };
    const database = {
      withTransaction: async <T>(work: (client: PoolClient) => Promise<T>) => work({
        query: async (statement: string) => {
          if (statement.startsWith("SELECT requester_account_id, responder_account_id")) {
            return { rows: [{ requester_account_id: "account-a", responder_account_id: "account-b" }], rowCount: 1 };
          }
          if (statement.startsWith("SELECT id, status FROM business_accounts")) {
            return { rows: [{ id: "account-a", status: "active" }, { id: "account-b", status: "active" }], rowCount: 2 };
          }
          if (statement.startsWith("SELECT member_role FROM business_members")) {
            return { rows: [{ member_role: "admin" }], rowCount: 1 };
          }
          if (statement.includes("FROM business_relationships") && statement.startsWith("SELECT")) {
            return { rows: [pending], rowCount: 1 };
          }
          if (statement.startsWith("UPDATE business_relationships")) {
            return { rows: [{ ...pending, status: action === "accept" ? "active" : "declined" }], rowCount: 1 };
          }
          if (statement.includes("SELECT user_id FROM business_members")) {
            return { rows: [{ user_id: "owner-a" }], rowCount: 1 };
          }
          throw new Error(`Unexpected SQL: ${statement}`);
        }
      } as unknown as PoolClient)
    } as unknown as DatabaseService;
    const service = new BusinessRelationshipsService(
      database,
      { record: async (input: AuditInput) => { auditEvents.push(input); } } as unknown as AuditService,
      { create: async (input: unknown) => { sentNotifications.push(input); return { id: "notification-1" }; } } as unknown as NotificationsService
    );

    const result = await service.respond("admin-b", "account-b", "relationship-1", action, "decision-request");
    assert.equal(result.status, action === "accept" ? "active" : "declined");
    assert.equal(result.direction, "inbound");
    assert.equal(auditEvents[0]?.action, action === "accept" ? "business.relationship_accepted" : "business.relationship_declined");
    assert.equal(auditEvents[0]?.requestId, "decision-request");
    assert.equal(sentNotifications.length, 1);
  }
});

test("business members can see active relationships but pending requests stay private to admins", async () => {
  const itemQueries: Array<readonly unknown[] | undefined> = [];
  const { service } = makeService(async (statement, values) => {
    if (statement.includes("FROM business_members bm JOIN business_accounts")) {
      return { rows: [{ member_role: "member", status: "active" }], rowCount: 1 };
    }
    if (statement.includes("FROM business_relationships r")) {
      itemQueries.push(values);
      return { rows: [], rowCount: 0 };
    }
    if (statement.includes("SELECT count(*)::text AS count FROM business_relationships")) {
      itemQueries.push(values);
      return { rows: [{ count: "0" }], rowCount: 1 };
    }
    throw new Error(`Unexpected SQL: ${statement}`);
  });

  await service.list("member-1", "business-1", undefined, 20, 0);

  assert.equal(itemQueries.length, 2);
  assert.ok(itemQueries.every((values) => values?.[1] === "active"));
});

test("business drivers cannot read relationship records", async () => {
  let relationshipQueryReached = false;
  const { service } = makeService(async (statement) => {
    if (statement.includes("FROM business_members bm JOIN business_accounts")) {
      return { rows: [{ member_role: "driver", status: "active" }], rowCount: 1 };
    }
    relationshipQueryReached = true;
    return { rows: [], rowCount: 0 };
  });

  await assert.rejects(service.list("driver-1", "business-1", undefined, 20, 0), ForbiddenException);
  assert.equal(relationshipQueryReached, false);
});

test("supplier relationships require an active public supplier listing", async () => {
  const statements: Array<{ sql: string; values?: readonly unknown[] }> = [];
  const database = {
    withTransaction: async <T>(work: (client: PoolClient) => Promise<T>) => work({
      query: async (sql: string, values?: readonly unknown[]) => {
        statements.push(values === undefined ? { sql } : { sql, values });
        if (sql.includes("FROM business_members bm JOIN business_accounts")) return { rows: [{ member_role: "owner", status: "active" }], rowCount: 1 };
        if (sql.startsWith("SELECT id, status FROM business_accounts")) return { rows: [{ id: "buyer-1", status: "active" }, { id: "supplier-1", status: "active" }], rowCount: 2 };
        if (sql.startsWith("SELECT ba.business_kind")) return { rows: [{ business_kind: "retail", can_supply: false, can_buy: true }], rowCount: 1 };
        throw new Error(`Unexpected SQL: ${sql}`);
      }
    } as unknown as PoolClient)
  } as unknown as DatabaseService;
  const service = new BusinessRelationshipsService(
    database,
    { record: async () => undefined } as unknown as AuditService,
    { create: async () => ({ id: "notification-1" }) } as unknown as NotificationsService
  );

  await assert.rejects(service.request("buyer-owner", "buyer-1", "supplier-1", null, "supplier"), ConflictException);
  assert.equal(statements.length, 3);
  assert.match(statements[2]?.sql ?? "", /bam\.is_public = true/);
  assert.match(statements[2]?.sql ?? "", /m\.storefront_enabled = true/);
});
