import assert from "node:assert/strict";
import test from "node:test";
import type { PoolClient } from "pg";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import type { AuditInput } from "../src/common/audit.service.js";
import type { AuditService } from "../src/common/audit.service.js";
import type { DatabaseService } from "../src/database/database.service.js";
import type { NotificationsService } from "../src/modules/notifications/notifications.service.js";
import { SocialService } from "../src/modules/social/social.service.js";

type QueryResultLike = Readonly<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
type QueryHandler = (sql: string, values?: readonly unknown[]) => Promise<QueryResultLike>;

function database(handler: QueryHandler): DatabaseService {
  const client = { query: handler } as unknown as PoolClient;
  return {
    query: handler,
    withTransaction: async <T>(work: (transaction: PoolClient) => Promise<T>) => work(client)
  } as unknown as DatabaseService;
}

function audit(events: AuditInput[]): AuditService {
  return { record: async (input: AuditInput) => { events.push(input); } } as unknown as AuditService;
}

function notifications(): NotificationsService {
  return { create: async () => ({ id: "notification-1" }) } as unknown as NotificationsService;
}

test("public feed excludes posts from private profiles and either side of a block", async () => {
  let queryText = "";
  let queryValues: readonly unknown[] = [];
  const service = new SocialService(database(async (sql, values = []) => {
    queryText = sql;
    queryValues = values;
    return {
      rows: [{
        id: "post-1",
        author_user_id: "author-1",
        body: "Public update",
        created_at: new Date("2026-12-12T12:00:00Z"),
        display_name: "Author",
        handle: "author"
      }],
      rowCount: 1
    };
  }), audit([]), notifications());

  const result = await service.feed("viewer-1", 20, 0);

  assert.match(queryText, /COALESCE\(sp\.visibility, 'public'\) = 'public'/);
  assert.match(queryText, /NOT EXISTS \([\s\S]*FROM social_blocks/);
  assert.deepEqual(queryValues, [20, 0, "viewer-1"]);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0]?.body, "Public update");
});

test("blocking atomically removes follows in both directions", async () => {
  const statements: string[] = [];
  const service = new SocialService(database(async (sql) => {
    statements.push(sql);
    if (sql.includes("FROM users")) return { rows: [{ id: "target-1" }], rowCount: 1 };
    if (sql.startsWith("INSERT INTO social_blocks")) return { rows: [], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  }), audit([]), notifications());

  assert.deepEqual(await service.block("viewer-1", "target-1"), { blocked: true });
  assert.ok(statements.some((sql) => sql.includes("pg_advisory_xact_lock")));
  assert.ok(statements.some((sql) => sql.startsWith("INSERT INTO social_blocks")));
  assert.ok(statements.some((sql) => sql.startsWith("DELETE FROM social_follows") && sql.includes("OR")));
});

test("follow is rejected while either account has blocked the other", async () => {
  const service = new SocialService(database(async (sql) => {
    if (sql.includes("FROM users")) return { rows: [{ id: "target-1" }], rowCount: 1 };
    if (sql.includes("FROM social_blocks")) return { rows: [{ blocked: 1 }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  }), audit([]), notifications());

  await assert.rejects(service.follow("viewer-1", "target-1"), ConflictException);
});

test("reporting rejects own posts and invalid reasons", async () => {
  const service = new SocialService(database(async () => ({
    rows: [{ author_user_id: "viewer-1", is_hidden: false }],
    rowCount: 1
  })), audit([]), notifications());

  await assert.rejects(service.reportPost("viewer-1", "post-1", "spam"), BadRequestException);
  await assert.rejects(service.reportPost("viewer-1", "post-1", "unknown"), BadRequestException);
});

test("moderating a report hides the post and writes an audit event", async () => {
  const statements: string[] = [];
  const events: AuditInput[] = [];
  const service = new SocialService(database(async (sql) => {
    statements.push(sql);
    if (sql.includes("FROM social_reports") && sql.startsWith("SELECT")) {
      return { rows: [{ id: "report-1", post_id: "post-1", status: "open" }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  }), audit(events), notifications());

  const result = await service.moderateReport("admin-1", "report-1", "hide_post", "Unsafe content", "request-1");

  assert.deepEqual(result, { id: "report-1", status: "resolved" });
  assert.ok(statements.some((sql) => sql.startsWith("UPDATE social_posts SET is_hidden = true")));
  assert.ok(statements.some((sql) => sql.startsWith("UPDATE social_reports")));
  assert.equal(events.length, 1);
  assert.equal(events[0]?.action, "social.report_post_hidden");
  assert.equal(events[0]?.actorUserId, "admin-1");
  assert.equal(events[0]?.requestId, "request-1");
});

test("moderation cannot resolve an unknown or already reviewed report", async () => {
  const missing = new SocialService(database(async () => ({ rows: [], rowCount: 0 })), audit([]), notifications());
  await assert.rejects(missing.moderateReport("admin-1", "report-1", "dismiss", undefined, null), NotFoundException);

  const closed = new SocialService(database(async () => ({
    rows: [{ id: "report-1", post_id: "post-1", status: "resolved" }],
    rowCount: 1
  })), audit([]), notifications());
  await assert.rejects(closed.moderateReport("admin-1", "report-1", "dismiss", undefined, null), ConflictException);
});
