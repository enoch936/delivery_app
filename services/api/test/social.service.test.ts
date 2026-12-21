import assert from "node:assert/strict";
import test from "node:test";
import type { PoolClient } from "pg";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import type { AuditInput } from "../src/common/audit.service.js";
import type { AuditService } from "../src/common/audit.service.js";
import type { DatabaseService } from "../src/database/database.service.js";
import type { NotificationsService } from "../src/modules/notifications/notifications.service.js";
import { SocialEvents } from "../src/modules/social/social.events.js";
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
        id: "11111111-1111-4111-8111-111111111111",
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

  assert.match(queryText, /COALESCE\(sp\.visibility,'public'\)='public'/);
  assert.match(queryText, /NOT EXISTS \([\s\S]*FROM social_blocks/);
  assert.deepEqual(queryValues, ["viewer-1", null, 20, 0, null, null, false, null]);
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

test("private profile follows create a pending approval and notify only the profile owner", async () => {
  const statements: string[] = [];
  let insertValues: readonly unknown[] = [];
  const noticeTargets: string[] = [];
  const events = new SocialEvents();
  const realtime: unknown[] = [];
  events.on((event) => realtime.push(event));
  const service = new SocialService(database(async (sql, values = []) => {
    statements.push(sql);
    if (sql.includes("SELECT u.id, COALESCE(sp.visibility")) return { rows: [{ id: "target-1", visibility: "private" }], rowCount: 1 };
    if (sql.includes("INSERT INTO social_follows")) { insertValues = values; return { rows: [{ status: "pending" }], rowCount: 1 }; }
    if (sql.includes("SELECT count(*)::text AS count FROM social_follows")) return { rows: [{ count: "3" }], rowCount: 1 };
    if (sql.startsWith("SELECT ((SELECT count(*) FROM social_follows")) return { rows: [{ count: "7" }], rowCount: 1 };
    if (sql.includes("FROM social_follows WHERE follower_user_id")) return { rows: [], rowCount: 0 };
    if (sql.startsWith("SELECT 1 FROM social_blocks")) return { rows: [], rowCount: 0 };
    return { rows: [], rowCount: 1 };
  }), audit([]), { create: async (input: { userId: string }) => { noticeTargets.push(input.userId); return { id: "n" }; } } as unknown as NotificationsService, events);

  assert.deepEqual(await service.follow("viewer-1", "target-1"), { status: "pending", following: false, requested: true, followerCount: 3, followingCount: 7 });
  assert.ok(statements.some((sql) => sql.includes("INSERT INTO social_follows")));
  assert.equal(insertValues[2], "pending");
  assert.deepEqual(noticeTargets, ["target-1"]);
  assert.deepEqual(realtime, [{ type: "follow.changed", actorUserId: "viewer-1", accountType: "user", accountId: "target-1", following: false, status: "pending", followerCount: 3, followingCount: 7 }]);
});

test("following connections include user, merchant and business accounts with viewer state and keyset paging", async () => {
  const statements: string[] = [];
  const service = new SocialService(database(async (sql) => {
    statements.push(sql);
    if (sql.includes("AS user_id")) return { rows: [{
      user_id: "viewer-1", display_name: "Viewer", handle: "viewer", bio: null, avatar_url: null,
      visibility: "public", follower_count: "0", following_count: "3", is_following: false,
      follow_status: null, post_count: "0", blocked: false,
    }], rowCount: 1 };
    return { rows: [
      { id: "11111111-1111-4111-8111-111111111111", type: "merchant", display_name: "Store", avatar_url: null, handle: "store", visibility: "public", follower_count: "4", is_following: true, follow_status: "accepted", created_at: new Date("2026-12-12T12:00:00Z") },
      { id: "22222222-2222-4222-8222-222222222222", type: "business", display_name: "Group", avatar_url: null, handle: "group", visibility: "public", follower_count: "2", is_following: false, follow_status: null, created_at: new Date("2026-12-11T12:00:00Z") },
    ], rowCount: 2 };
  }), audit([]), notifications());

  const result = await service.connectionList("viewer-1", "user", "viewer-1", "following", 1);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0]?.type, "merchant");
  assert.equal(result.items[0]?.isFollowing, true);
  assert.ok(result.nextCursor);
  assert.match(statements[1] ?? "", /UNION ALL/);
  assert.match(statements[1] ?? "", /created_at DESC,id DESC LIMIT \$3/);
});

test("discovery exposes only public user and entity profiles and excludes blocked users", async () => {
  const statements: string[] = [];
  const service = new SocialService(database(async (sql) => { statements.push(sql); return { rows: [], rowCount: 0 }; }), audit([]), notifications());

  assert.deepEqual(await service.discover("viewer-1", "local_", 15, 0), { users: [], merchants: [], businesses: [] });
  assert.equal(statements.length, 3);
  assert.match(statements[0] ?? "", /sp\.visibility='public'/);
  assert.match(statements[0] ?? "", /FROM social_blocks/);
  assert.match(statements[1] ?? "", /COALESCE\(sp\.visibility,'public'\)='public'/);
  assert.match(statements[2] ?? "", /ba\.is_discoverable=true/);
  assert.ok(statements.every((sql) => sql.includes("ILIKE $2")));
});

test("only the authenticated post author can delete their post", async () => {
  const service = new SocialService(database(async (sql) => sql.includes("FROM social_posts WHERE id=$1 FOR UPDATE")
    ? { rows: [{ author_user_id: "other-user", author_merchant_id: null, author_business_account_id: null, is_hidden: false }], rowCount: 1 }
    : { rows: [], rowCount: 1 }), audit([]), notifications());

  await assert.rejects(service.deletePost("viewer-1", "post-1", "request-1"), /Only the person who published/);
});

test("business profile readers cannot see a publisher's separate personal identity data", async () => {
  const statements: string[] = [];
  const service = new SocialService(database(async (sql) => {
    statements.push(sql);
    if (sql.includes("FROM users u LEFT JOIN social_profiles")) return { rows: [{ user_id: "publisher-1", display_name: "Publisher", handle: null, bio: null, avatar_url: null, visibility: "public", follower_count: "0", following_count: "0", is_following: false, follow_status: null, post_count: "0", blocked: false }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  }), audit([]), notifications());
  await service.userProfileFeed("viewer-1", "publisher-1", 20, 0).catch(() => undefined);
  const feedQuery = statements.find((sql) => sql.startsWith("SELECT p.id,p.author_user_id")) ?? "";
  assert.match(feedQuery, /\$8::uuid IS NULL OR \(p\.author_user_id=\$8 AND p\.author_merchant_id IS NULL AND p\.author_business_account_id IS NULL\)/);
  assert.match(feedQuery, /p\.author_user_id=\$1 AND p\.author_merchant_id IS NULL AND p\.author_business_account_id IS NULL/);
});

test("a former publisher cannot delete an organization post after their publishing role is removed", async () => {
  const service = new SocialService(database(async (sql) => {
    if (sql.includes("FROM social_posts WHERE id=$1 FOR UPDATE")) return { rows: [{ author_user_id: "former-manager", author_merchant_id: "merchant-1", author_business_account_id: null, is_hidden: false }], rowCount: 1 };
    if (sql.includes("FROM merchant_members mm")) return { rows: [], rowCount: 0 };
    return { rows: [], rowCount: 1 };
  }), audit([]), notifications());

  await assert.rejects(service.deletePost("former-manager", "post-1", "request-1"), /merchant role does not include social publishing/);
});

test("reporting rejects own posts and invalid reasons", async () => {
  const service = new SocialService(database(async (sql) => ({
    rows: sql.includes("FROM social_posts p LEFT JOIN") ? [{ id: "post-1", author_user_id: "viewer-1", visible: true }] : [],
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
    if (sql.includes("UPDATE social_posts SET is_hidden")) return { rows: [{ id: "post-1" }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  }), audit(events), notifications());

  const result = await service.moderateReport("admin-1", "report-1", "hide_post", "Unsafe content", "request-1");

  assert.deepEqual(result, { id: "report-1", status: "resolved" });
  assert.ok(statements.some((sql) => sql.startsWith("UPDATE social_posts SET is_hidden=true")));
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

test("comment reply is capped to one nesting level and notifies post author", async () => {
  const statements: string[] = [];
  const notices: Array<Record<string, unknown>> = [];
  const service = new SocialService(database(async (sql, values = []) => {
    statements.push(sql);
    if (sql.includes("FROM social_posts p LEFT JOIN social_profiles")) return { rows: [{ id: "post-1", author_user_id: "author-1", visible: true }], rowCount: 1 };
    if (sql.includes("FROM social_post_comments WHERE id=$1")) return { rows: [{ id: "comment-parent", post_id: "post-1", parent_comment_id: "root-1" }], rowCount: 1 };
    if (sql.startsWith("INSERT INTO social_post_comments")) return { rows: [{ id: "comment-2", created_at: new Date("2026-12-19T10:00:00Z") }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  }), audit([]), { create: async (input: Record<string, unknown>) => { notices.push(input); return { id: "n1" }; } } as unknown as NotificationsService);

  const result = await service.comment("viewer-1", "post-1", "hello", "comment-parent", "req-1");
  assert.equal(result.parentCommentId, "root-1");
  assert.ok(statements.some((sql) => sql.includes("INSERT INTO social_post_comments")));
  assert.equal(notices[0]?.type, "social.comment");
});

test("comment edit is restricted to the comment author", async () => {
  const service = new SocialService(database(async (sql) => {
    if (sql.startsWith("UPDATE social_post_comments SET body=$3")) return { rows: [], rowCount: 0 };
    return { rows: [], rowCount: 0 };
  }), audit([]), notifications());
  await assert.rejects(service.editComment("viewer-1", "comment-1", "edited", "req-1"), NotFoundException);
});

test("repost is deduped for plain reposts by same user", async () => {
  let inserted = false;
  const service = new SocialService(database(async (sql) => {
    if (sql.includes("FROM social_posts p LEFT JOIN social_profiles")) return { rows: [{ id: "post-1", author_user_id: "author-1", visible: true }], rowCount: 1 };
    if (sql.includes("FROM social_posts WHERE author_user_id=$1 AND repost_of_post_id=$2")) return { rows: [{ id: "existing-repost" }], rowCount: 1 };
    if (sql.startsWith("INSERT INTO social_posts")) { inserted = true; return { rows: [{ id: "new" }], rowCount: 1 }; }
    return { rows: [], rowCount: 1 };
  }), audit([]), notifications());
  const result = await service.createPost("viewer-1", { repostOfPostId: "post-1" }, "req-1") as { id: string; alreadyReposted?: boolean };
  assert.equal(result.id, "existing-repost");
  assert.equal(result.alreadyReposted, true);
  assert.equal(inserted, false);
});

test("share records channel and skips self copy-link notification noise", async () => {
  const notices: Array<Record<string, unknown>> = [];
  const service = new SocialService(database(async (sql) => {
    if (sql.includes("FROM social_posts p LEFT JOIN social_profiles")) return { rows: [{ id: "post-1", author_user_id: "viewer-1", visible: true }], rowCount: 1 };
    if (sql.startsWith("INSERT INTO social_post_shares")) return { rows: [{ id: "share-1", created_at: new Date("2026-12-19T10:00:00Z") }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  }), audit([]), { create: async (input: Record<string, unknown>) => { notices.push(input); return { id: "n1" }; } } as unknown as NotificationsService);
  const result = await service.share("viewer-1", "post-1", undefined, "copy_link", "req-1");
  assert.equal(result.channel, "copy_link");
  assert.equal(notices.length, 0);
});
