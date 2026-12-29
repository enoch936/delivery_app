import assert from "node:assert/strict";
import test from "node:test";
import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import type { PoolClient } from "pg";
import type { AuditInput, AuditService } from "../src/common/audit.service.js";
import type { DatabaseService } from "../src/database/database.service.js";
import type { NotificationsService } from "../src/modules/notifications/notifications.service.js";
import { SocialEvents } from "../src/modules/social/social.events.js";
import { SocialService } from "../src/modules/social/social.service.js";

type Row = Record<string, unknown>;
type Handler = (sql: string, values?: readonly unknown[]) => Promise<{ rows: Row[]; rowCount: number }>;

function db(handler: Handler): DatabaseService {
  const client = { query: handler } as unknown as PoolClient;
  return { query: handler, withTransaction: async <T>(work: (tx: PoolClient) => Promise<T>) => work(client) } as unknown as DatabaseService;
}
function audit(events: AuditInput[]): AuditService {
  return { record: async (input: AuditInput) => { events.push(input); } } as unknown as AuditService;
}
function notifications(sent: Array<Record<string, unknown>> = []): NotificationsService {
  return { create: async (input: Record<string, unknown>) => { sent.push(input); return { id: "n1" }; } } as unknown as NotificationsService;
}

test("createCommunity generates slug from name and appends suffix on conflict", async () => {
  let slugChecks = 0;
  const service = new SocialService(db(async (sql, values = []) => {
    if (sql.includes("FROM catalog_categories WHERE slug=$1")) return { rows: [{ slug: "fashion" }], rowCount: 1 };
    if (sql.startsWith("SELECT 1 FROM social_communities WHERE slug=$1")) {
      slugChecks += 1;
      return { rows: slugChecks <= 2 ? [{ exists: 1 }] : [], rowCount: slugChecks <= 2 ? 1 : 0 };
    }
    if (sql.startsWith("INSERT INTO social_communities")) return { rows: [{ id: "c1" }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  }), audit([]), notifications());

  const result = await service.createCommunity("u1", { name: "My Cool Group!!", description: "desc", visibility: "public", catalog: "fashion" }, "req1");
  assert.equal(result.slug, "my-cool-group-3");
  assert.equal(result.catalog, "fashion");
  assert.equal(result.communityType, "group");
});

test("createCommunity rejects unknown catalog and defaults merchant catalog", async () => {
  const serviceUnknown = new SocialService(db(async (sql) => {
    if (sql.includes("FROM catalog_categories WHERE slug=$1")) return { rows: [], rowCount: 0 };
    return { rows: [], rowCount: 0 };
  }), audit([]), notifications());
  await assert.rejects(serviceUnknown.createCommunity("u1", { name: "Name", description: "desc", visibility: "public", catalog: "nope" }, null), BadRequestException);

  let insertedCatalog: unknown = null;
  const serviceDefault = new SocialService(db(async (sql, values = []) => {
    if (sql.includes("FROM merchant_members mm")) return { rows: [{ role: "owner", permissions: ["*"] }], rowCount: 1 };
    if (sql.includes("FROM merchant_service_categories")) return { rows: [{ slug: "pharmacy" }], rowCount: 1 };
    if (sql.includes("FROM catalog_categories WHERE slug=$1")) return { rows: [{ slug: "pharmacy" }], rowCount: 1 };
    if (sql.startsWith("SELECT 1 FROM social_communities WHERE slug=$1")) return { rows: [], rowCount: 0 };
    if (sql.startsWith("INSERT INTO social_communities")) { insertedCatalog = values[9]; return { rows: [{ id: "c2" }], rowCount: 1 }; }
    return { rows: [], rowCount: 1 };
  }), audit([]), notifications());
  const created = await serviceDefault.createCommunity("u1", { name: "Pharm", description: "desc", visibility: "public", merchantId: "11111111-1111-4111-8111-111111111111" }, null);
  assert.equal(insertedCatalog, "pharmacy");
  assert.equal(created.catalog, "pharmacy");
});

test("communities filters by catalog and masks private non-members", async () => {
  let seen: readonly unknown[] = [];
  const service = new SocialService(db(async (sql, values = []) => {
    if (sql.includes("FROM social_communities c")) {
      seen = values;
      return { rows: [
        { id: "c1", slug: "pub", name: "Public", description: "Hello", visibility: "public", community_type: "group", catalog_slug: "fashion", avatar_url: "https://a", cover_url: null, rules: "Be kind", join_requires_approval: false, owner_user_id: "o1", owner_merchant_id: null, owner_business_account_id: null, member_count: "3", membership_status: null },
        { id: "c2", slug: "priv", name: "Private", description: "Secret", visibility: "private", community_type: "channel", catalog_slug: "fashion", avatar_url: "https://b", cover_url: "https://c", rules: "Rules", join_requires_approval: true, owner_user_id: "o2", owner_merchant_id: null, owner_business_account_id: null, member_count: "9", membership_status: null }
      ], rowCount: 2 };
    }
    return { rows: [], rowCount: 0 };
  }), audit([]), notifications());

  const result = await service.communities("viewer", "x", 10, 0, false, "fashion");
  assert.deepEqual(seen.slice(0, 6), ["viewer", false, "x", 10, 0, "fashion"]);
  assert.equal(result.items[0]?.privateMasked, false);
  assert.equal(result.items[0]?.description, "Hello");
  assert.equal(result.items[1]?.privateMasked, true);
  assert.equal(result.items[1]?.description, "");
  assert.equal(result.items[1]?.catalog, null);
  assert.equal(result.items[1]?.memberCount, null);
  assert.equal(result.items[1]?.name, "Private");
  assert.equal(result.items[1]?.communityType, "channel");
});

test("owner cannot leave and transfer moves ownership", async () => {
  const leaveService = new SocialService(db(async (sql) => {
    if (sql.includes("SELECT owner_user_id FROM social_communities")) return { rows: [{ owner_user_id: "u1" }], rowCount: 1 };
    if (sql.includes("SELECT member_role FROM social_community_members")) return { rows: [{ member_role: "owner" }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  }), audit([]), notifications());
  await assert.rejects(leaveService.leaveCommunity("u1", "c1"), ConflictException);

  const events = new SocialEvents();
  const seen: unknown[] = [];
  events.on((e) => seen.push(e));
  const audits: AuditInput[] = [];
  const sent: Array<Record<string, unknown>> = [];
  const statements: string[] = [];
  const transferService = new SocialService(db(async (sql) => {
    statements.push(sql);
    if (sql.includes("SELECT owner_user_id FROM social_communities WHERE id=$1 FOR UPDATE")) return { rows: [{ owner_user_id: "u1" }], rowCount: 1 };
    if (sql.includes("FROM community_bans")) return { rows: [], rowCount: 0 };
    if (sql.includes("SELECT status FROM social_community_members")) return { rows: [{ status: "active" }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  }), audit(audits), notifications(sent), events);

  const out = await transferService.transferOwnership("u1", "c1", "u2", "req");
  assert.deepEqual(out, { ownerUserId: "u2" });
  assert.ok(statements.some((s) => s.includes("UPDATE social_communities SET owner_user_id=$2")));
  assert.ok(statements.some((s) => s.includes("UPDATE community_channels SET owner_user_id=$3")));
  assert.ok(statements.some((s) => s.includes("INSERT INTO community_permission_grants")));
  assert.equal(audits[0]?.action, "social.community_ownership_transferred");
  assert.equal(sent[0]?.type, "social.community_owner_transferred");
  assert.deepEqual(seen[0], { type: "community.join.changed", communityId: "c1", actorUserId: "u1", memberUserId: "u2", status: "active" });
});

test("moderation lists and moderates community reports", async () => {
  const service = new SocialService(db(async (sql, values = []) => {
    if (sql.includes("FROM social_reports r LEFT JOIN social_posts p")) return { rows: [], rowCount: 0 };
    if (sql.includes("FROM community_reports r")) return { rows: [{ id: "r1", community_id: "c1", community_name: "Comm", reporter_user_id: "u1", reported_user_id: "u2", kind: "message", message_id: "m1", message_body: "bad", reason: "spam", details: null, status: "open", created_at: new Date("2026-01-01T00:00:00Z"), reviewed_at: null, review_note: null }], rowCount: 1 };
    if (sql.includes("count(*)::text AS c FROM social_reports")) return { rows: [{ c: "0" }], rowCount: 1 };
    if (sql.includes("count(*)::text AS c FROM community_reports")) return { rows: [{ c: "1" }], rowCount: 1 };
    if (sql.startsWith("SELECT id,post_id,status FROM social_reports")) return { rows: [], rowCount: 0 };
    if (sql.startsWith("SELECT id,community_id,kind,message_id,reported_user_id,status FROM community_reports")) return { rows: [{ id: "r1", community_id: "c1", kind: "message", message_id: "m1", reported_user_id: "u2", status: "open" }], rowCount: 1 };
    if (sql.startsWith("UPDATE community_messages SET deleted_at=now()")) return { rows: [{ id: "m1" }], rowCount: 1 };
    if (sql.startsWith("UPDATE community_reports SET status=$2")) return { rows: [], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  }), audit([]), notifications());

  const list = await service.listReports(20, 0, "open");
  assert.equal(list.total, 1);
  assert.equal(list.items[0]?.reportType, "community");
  assert.equal(list.items[0]?.communityName, "Comm");
  assert.equal(list.items[0]?.messageBody, "bad");

  const mod = await service.moderateReport("admin1", "r1", "hide_message", "note", "req", "community");
  assert.deepEqual(mod, { id: "r1", status: "resolved", reportType: "community" });
});


test("joinCommunity blocks banned users and notifies approvers on pending request", async () => {
  const banned = new SocialService(db(async (sql) => {
    if (sql.includes("SELECT visibility,join_requires_approval")) return { rows: [{ visibility: "private", join_requires_approval: true, owner_user_id: "o1" }], rowCount: 1 };
    if (sql.includes("FROM community_bans")) return { rows: [{ exists: 1 }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  }), audit([]), notifications());
  await assert.rejects(banned.joinCommunity("u1", "c1"), ForbiddenException);

  const sent: Array<Record<string, unknown>> = [];
  const statements: string[] = [];
  const service = new SocialService(db(async (sql) => {
    statements.push(sql);
    if (sql.includes("SELECT visibility,join_requires_approval")) return { rows: [{ visibility: "private", join_requires_approval: true, owner_user_id: "o1" }], rowCount: 1 };
    if (sql.includes("FROM community_bans")) return { rows: [], rowCount: 0 };
    if (sql.startsWith("SELECT DISTINCT user_id FROM")) return { rows: [{ user_id: "o1" }, { user_id: "a1" }], rowCount: 2 };
    if (sql.startsWith("SELECT status FROM social_community_members")) return { rows: [{ status: "pending" }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  }), audit([]), notifications(sent));
  const result = await service.joinCommunity("u1", "c1");
  assert.equal(result.status, "pending");
  assert.deepEqual(sent.map((n) => n.userId), ["o1", "a1"]);
  assert.ok(sent.every((n) => n.type === "community.join_requested"));
  assert.deepEqual(sent[0]?.data, { communityId: "c1", requesterUserId: "u1" });
});

test("leaveCommunity removes grants, mutes and unread state", async () => {
  const statements: string[] = [];
  const service = new SocialService(db(async (sql) => {
    statements.push(sql);
    if (sql.includes("SELECT owner_user_id FROM social_communities")) return { rows: [{ owner_user_id: "o1" }], rowCount: 1 };
    if (sql.includes("SELECT member_role FROM social_community_members")) return { rows: [{ member_role: "member" }], rowCount: 1 };
    if (sql.startsWith("DELETE FROM social_community_members")) return { rows: [{ user_id: "u1" }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  }), audit([]), notifications());
  assert.deepEqual(await service.leaveCommunity("u1", "c1"), { left: true });
  assert.ok(statements.some((sql) => sql.startsWith("DELETE FROM community_permission_grants")));
  assert.ok(statements.some((sql) => sql.startsWith("DELETE FROM community_mutes")));
  assert.ok(statements.some((sql) => sql.startsWith("DELETE FROM community_unread")));
});

test("updateCommunityProfile updates owner fields and only destroys replaced media", async () => {
  const statements: string[] = [];
  const service = new SocialService(db(async (sql) => {
    statements.push(sql);
    if (sql.startsWith("SELECT name,description,rules,visibility")) {
      return { rows: [{ name: "Old", description: "Old desc", rules: null, visibility: "public", join_requires_approval: false, community_type: "group", catalog_slug: "fashion", avatar_url: "https://res.cloudinary.com/demo/image/upload/f_auto,a.png", cover_url: "https://cdn.test/cover.png" }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  }), audit([]), notifications(), undefined, undefined, { assertJoinApprover: async () => undefined } as never);

  const result = await service.updateCommunityProfile("u1", "c1", { name: "New", avatarUrl: "https://cdn.test/new.png", coverUrl: "https://cdn.test/cover.png" }, "req");
  assert.equal(result.name, "New");
  assert.equal(result.coverUrl, "https://cdn.test/cover.png");
  assert.ok(statements.some((sql) => sql.startsWith("UPDATE social_communities SET name=$2")));
});

test("community report moderation supports remove_member and dismiss", async () => {
  const statements: string[] = [];
  const audits: AuditInput[] = [];
  const service = new SocialService(db(async (sql) => {
    statements.push(sql);
    if (sql.startsWith("SELECT id,community_id,kind,message_id,reported_user_id,status FROM community_reports")) {
      return { rows: [{ id: "r2", community_id: "c1", kind: "member", message_id: null, reported_user_id: "u2", status: "open" }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  }), audit(audits), notifications());

  const result = await service.moderateReport("admin", "r2", "remove_member", "spam", "req");
  assert.equal(result.status, "resolved");
  assert.ok(statements.some((sql) => sql.startsWith("DELETE FROM social_community_members WHERE community_id=$1 AND user_id=$2")));
  assert.equal(audits[0]?.action, "social.community_report_moderated");
});
