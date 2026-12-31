import assert from "node:assert/strict";
import test from "node:test";
import type { PoolClient } from "pg";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validateSync } from "class-validator";
import { CommunityDto, CommunityListQuery, DiscoverQuery, ModerateReportDto } from "../src/modules/social/social.controller.js";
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
        handle: "author",
        media: [{
          id: "media-1",
          contentType: "image/webp",
          url: "https://res.cloudinary.com/demo-cloud/image/upload/f_auto,q_auto/v1/delivery-media/photo.webp",
          width: 1200,
          height: 900
        }]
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
  const media = result.items[0]?.media as Array<Record<string, unknown>>;
  assert.equal(media[0]?.mediaType, "image");
  assert.equal(media[0]?.width, 1200);
  assert.equal(media[0]?.height, 900);
  assert.equal(media[0]?.cardUrl, "https://res.cloudinary.com/demo-cloud/image/upload/f_auto,q_auto,w_720,c_limit/v1/delivery-media/photo.webp");
  assert.equal(media[0]?.fullUrl, "https://res.cloudinary.com/demo-cloud/image/upload/f_auto,q_auto,w_1440,c_limit/v1/delivery-media/photo.webp");
  assert.ok(String(media[0]?.blurPlaceholderUrl ?? "").includes("e_blur:600"));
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
    if (sql.startsWith("SELECT count(DISTINCT user_id)")) return { rows: [{ c: "1" }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  }), audit([]), { create: async (input: Record<string, unknown>) => { notices.push(input); return { id: "n1" }; } } as unknown as NotificationsService);
  const result = await service.share("viewer-1", "post-1", undefined, "copy_link", "req-1");
  assert.equal(result.channel, "copy_link");
  assert.equal(result.shareCount, 1);
  assert.equal(notices.length, 0);
});

test("repeat copy-link shares return the authoritative distinct-user count", async () => {
  let countSql = "";
  const events: Array<Record<string, unknown>> = [];
  const socialEvents = new SocialEvents();
  socialEvents.on((event) => events.push(event as unknown as Record<string, unknown>));
  const service = new SocialService(database(async (sql) => {
    if (sql.includes("FROM social_posts p LEFT JOIN social_profiles")) return { rows: [{ id: "post-1", author_user_id: "viewer-1", visible: true }], rowCount: 1 };
    if (sql.startsWith("INSERT INTO social_post_shares")) return { rows: [{ id: "share-1", created_at: new Date("2026-12-19T10:00:00Z") }], rowCount: 1 };
    if (sql.startsWith("SELECT count(DISTINCT user_id)")) { countSql = sql; return { rows: [{ c: "1" }], rowCount: 1 }; }
    return { rows: [], rowCount: 1 };
  }), audit([]), notifications(), socialEvents);

  const first = await service.share("viewer-1", "post-1", undefined, "copy_link", "req-1");
  const second = await service.share("viewer-1", "post-1", undefined, "copy_link", "req-2");

  assert.equal(first.shareCount, 1);
  assert.equal(second.shareCount, 1);
  assert.match(countSql, /count\(DISTINCT user_id\)/);
  const stats = events.filter((event) => event.type === "post.stats");
  assert.equal(stats.length, 2);
  assert.equal(stats.every((event) => event.shareCount === 1), true);
});

test("repost and unrepost return authoritative counts and viewer state for realtime updates", async () => {
  let unrepostSql = "";
  let countCalls = 0;
  const events: Array<Record<string, unknown>> = [];
  const socialEvents = new SocialEvents();
  socialEvents.on((event) => events.push(event as unknown as Record<string, unknown>));
  const service = new SocialService(database(async (sql) => {
    if (sql.includes("FROM social_posts p LEFT JOIN social_profiles")) return { rows: [{ id: "post-1", author_user_id: "viewer-1", visible: true }], rowCount: 1 };
    if (sql.includes("FROM social_posts WHERE author_user_id=$1 AND repost_of_post_id=$2")) return { rows: [], rowCount: 0 };
    if (sql.startsWith("INSERT INTO social_posts")) return { rows: [{ id: "repost-1", created_at: new Date("2026-12-19T10:00:00Z") }], rowCount: 1 };
    if (sql.startsWith("SELECT count(*)::text c FROM social_posts WHERE repost_of_post_id=$1")) {
      countCalls += 1;
      return { rows: [{ c: countCalls === 1 ? "1" : "0" }], rowCount: 1 };
    }
    if (sql.startsWith("UPDATE social_posts SET is_hidden=true, hidden_reason='Repost removed by author'")) {
      unrepostSql = sql;
      return { rows: [{ id: "repost-1" }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  }), audit([]), notifications(), socialEvents);

  const repost = await service.repost("viewer-1", "post-1", undefined, "req-1");
  assert.equal(repost.reposted, true);
  assert.equal(repost.repostCount, 1);
  const unposted = await service.unrepost("viewer-1", "post-1");
  assert.deepEqual(unposted, { reposted: false, repostCount: 0 });
  assert.doesNotMatch(unrepostSql, /COALESCE\(body,''\)=''/);
  const stats = events.filter((event) => event.type === "post.stats");
  assert.deepEqual(stats.map((event) => [event.repostCount, event.viewerReposted]), [[1, true], [0, false]]);
});

test("public post preview requires public visibility, author profile and community and never exposes a private original", async () => {
  let publicSql = "";
  let originalSql = "";
  const service = new SocialService(database(async (sql) => {
    if (sql.includes("WHERE p.id=$1 AND p.is_hidden=false AND p.visibility='public'")) {
      publicSql = sql;
      return {
        rows: [{
          id: "post-1", author_user_id: "author-1", body: "Public update", visibility: "public",
          created_at: new Date("2026-12-20T10:00:00Z"), edited_at: null, repost_of_post_id: "original-1",
          author_name: "Cafe", handle: "cafe", author_type: "merchant", author_entity_id: "merchant-1",
          author_avatar_url: null, author_visibility: "public", author_follower_count: "4",
          product_id: null, promotion_id: null, community_id: null,
          like_count: "2", comment_count: "1", share_count: "3", repost_count: "1",
          media: [{ id: "media-1", contentType: "image/jpeg", url: "/v1/social/public/media/media-1", width: 100, height: 100 }]
        }],
        rowCount: 1
      };
    }
    if (sql.includes("WHERE op.id=$1 AND op.is_hidden=false AND op.visibility='public'")) {
      originalSql = sql;
      return { rows: [], rowCount: 0 };
    }
    return { rows: [], rowCount: 0 };
  }), audit([]), notifications());

  const post = await service.publicPost("post-1");
  assert.equal(post.id, "post-1");
  assert.equal(post.shareCount, 3);
  assert.equal(post.repostOf, null);
  assert.match(publicSql, /COALESCE\(sp\.visibility,'public'\)='public'/);
  assert.match(publicSql, /c\.visibility='public'/);
  assert.match(publicSql, /m\.status='active' AND COALESCE\(mp\.visibility,'public'\)='public'/);
  assert.match(originalSql, /om\.status='active' AND COALESCE\(omp\.visibility,'public'\)='public'/);
  assert.match(originalSql, /oc\.visibility='public'/);

  const hidden = new SocialService(database(async () => ({ rows: [], rowCount: 0 })), audit([]), notifications());
  await assert.rejects(hidden.publicPost("post-1"), NotFoundException);
});

test("discover catalog filter limits merchants to the catalog and hides people while keeping organizations", async () => {
  const statements: Array<{ sql: string; values: readonly unknown[] }> = [];
  const service = new SocialService(database(async (sql, values = []) => {
    statements.push({ sql, values });
    return {
      rows: sql.includes("FROM business_accounts ba")
        ? [{ id: "business-1", display_name: "Civic Group", public_description: null, handle: null, bio: null, follower_count: "2", is_following: false, follow_status: null }]
        : sql.includes("FROM merchants m")
          ? [{ id: "merchant-1", display_name: "Bole Pharmacy", description: null, logo_url: null, handle: null, bio: null, follower_count: "3", is_following: false, follow_status: null }]
          : [{ id: "user-1", display_name: "Someone", handle: null, bio: null, avatar_url: null, follower_count: "9", is_following: false, follow_status: null }],
      rowCount: 1
    };
  }), audit([]), notifications());

  const result = await service.discover("viewer-1", "pharma", 15, 0, "pharmacy");

  assert.deepEqual(result.users, []);
  assert.deepEqual(result.merchants.map((merchant) => merchant.name), ["Bole Pharmacy"]);
  assert.deepEqual(result.businesses.map((business) => business.name), ["Civic Group"]);
  const [merchantsQuery] = statements;
  assert.equal(statements.length, 2);
  assert.ok(merchantsQuery);
  assert.deepEqual(merchantsQuery.values, ["viewer-1", "%pharma%", 15, 0, "pharmacy", true]);
  assert.match(merchantsQuery.sql, /catalog_categories cc[\s\S]*cc\.slug = \$5::text AND cc\.is_active = true/);
  assert.match(merchantsQuery.sql, /products p ON p\.category_id = pc\.id AND p\.merchant_id = m\.id AND p\.is_available = true AND p\.archived_at IS NULL/);
});

test("discover returns empty lists for an unknown catalog without error", async () => {
  const service = new SocialService(database(async () => ({ rows: [], rowCount: 0 })), audit([]), notifications());

  const result = await service.discover("viewer-1", "", 15, 0, "not-a-real-catalog");

  assert.deepEqual(result, { users: [], merchants: [], businesses: [] });
});

test("discover catalog query validation accepts slugs and rejects malformed values", () => {
  assert.equal(validateSync(plainToInstance(DiscoverQuery, { catalog: "food-and-drink", q: "cafe" })).length, 0);
  assert.equal(validateSync(plainToInstance(DiscoverQuery, {})).length, 0);
  assert.ok(validateSync(plainToInstance(DiscoverQuery, { catalog: "bad catalog" })).length > 0);
  assert.ok(validateSync(plainToInstance(DiscoverQuery, { catalog: "../etc" })).length > 0);
});


test("community DTO allows optional slug and validates catalog, rules and media", () => {
  assert.equal(validateSync(plainToInstance(CommunityDto, { name: "Local Group", description: "About", visibility: "public", communityType: "channel", catalog: "food-and-drink", rules: "Be nice" })).length, 0);
  assert.ok(validateSync(plainToInstance(CommunityDto, { name: "Local Group", description: "About", visibility: "public", catalog: "bad catalog" })).length > 0);
  assert.ok(validateSync(plainToInstance(CommunityDto, { name: "Local Group", description: "About", visibility: "public", rules: "x".repeat(2001) })).length > 0);
  assert.equal(validateSync(plainToInstance(CommunityListQuery, { catalog: "food-and-drink", limit: 10, offset: 0, q: "local" })).length, 0);
  assert.ok(validateSync(plainToInstance(CommunityListQuery, { catalog: "../bad" })).length > 0);
  assert.equal(validateSync(plainToInstance(ModerateReportDto, { decision: "hide_message", reportType: "community" })).length, 0);
});

test("createCommunity generates a unique slug from the name and stores catalog and profile fields", async () => {
  const takenSlugs = new Set(["cafe-lovers"]);
  const auditEvents: AuditInput[] = [];
  let insertedValues: readonly unknown[] = [];
  const service = new SocialService(database(async (sql, values = []) => {
    if (sql.includes("FROM catalog_categories WHERE slug=$1")) return { rows: [{ slug: "food-and-drink" }], rowCount: 1 };
    if (sql.startsWith("SELECT 1 FROM social_communities WHERE slug=$1")) {
      return { rows: takenSlugs.has(String(values?.[0])) ? [{ exists: 1 }] : [], rowCount: takenSlugs.has(String(values?.[0])) ? 1 : 0 };
    }
    if (sql.startsWith("INSERT INTO social_communities")) { insertedValues = values; return { rows: [{ id: "c1" }], rowCount: 1 }; }
    return { rows: [], rowCount: 1 };
  }), audit(auditEvents), notifications());

  const result = await service.createCommunity("u1", { name: "Cafe Lovers!", description: "Coffee", visibility: "private", communityType: "channel", catalog: "food-and-drink", rules: "Be kind", avatarUrl: "https://cdn.test/a.png" }, "req-1");
  assert.equal(result.slug, "cafe-lovers-2");
  assert.equal(result.catalog, "food-and-drink");
  assert.equal(result.communityType, "channel");
  assert.equal(result.joinRequiresApproval, true);
  assert.equal(insertedValues[0], "cafe-lovers-2");
  assert.equal(insertedValues[8], "channel");
  assert.equal(insertedValues[9], "food-and-drink");
  assert.equal(insertedValues[12], "Be kind");
  assert.equal(auditEvents[0]?.metadata?.catalog, "food-and-drink");
  assert.equal(auditEvents[0]?.metadata?.communityType, "channel");
});

test("createCommunity rejects unknown catalog and duplicates explicit slug", async () => {
  const unknown = new SocialService(database(async (sql) => {
    if (sql.includes("FROM catalog_categories WHERE slug=$1")) return { rows: [], rowCount: 0 };
    return { rows: [], rowCount: 0 };
  }), audit([]), notifications());
  await assert.rejects(unknown.createCommunity("u1", { name: "Name", slug: "my-group", description: "desc", visibility: "public", catalog: "unknown-catalog" }, null), BadRequestException);

  const duplicate = new SocialService(database(async (sql) => {
    if (sql.includes("FROM catalog_categories WHERE slug=$1")) return { rows: [{ slug: "food" }], rowCount: 1 };
    if (sql.startsWith("SELECT 1 FROM social_communities WHERE slug=$1")) return { rows: [{ exists: 1 }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  }), audit([]), notifications());
  await assert.rejects(duplicate.createCommunity("u1", { name: "Name", slug: "my-group", description: "desc", visibility: "public" }, null), ConflictException);
});

test("community discovery filters by catalog and masks private non-members", async () => {
  let values: readonly unknown[] = [];
  const service = new SocialService(database(async (sql, v = []) => {
    if (sql.includes("FROM social_communities c")) {
      values = v;
      return { rows: [
        { id: "c1", slug: "pub", name: "Public", description: "Visible", visibility: "public", community_type: "group", catalog_slug: "fashion", avatar_url: "https://x/a", cover_url: null, rules: null, join_requires_approval: false, owner_user_id: "o1", owner_merchant_id: null, owner_business_account_id: null, member_count: "2", membership_status: null },
        { id: "c2", slug: "priv", name: "Private", description: "Hidden", visibility: "private", community_type: "channel", catalog_slug: "fashion", avatar_url: "https://x/b", cover_url: "https://x/c", rules: "Rules", join_requires_approval: true, owner_user_id: "o2", owner_merchant_id: null, owner_business_account_id: null, member_count: "7", membership_status: null }
      ], rowCount: 2 };
    }
    return { rows: [], rowCount: 0 };
  }), audit([]), notifications());

  const result = await service.communities("viewer", "f", 10, 0, false, "fashion");
  assert.deepEqual(values.slice(0, 6), ["viewer", false, "f", 10, 0, "fashion"]);
  assert.equal(result.items[0]?.catalog, "fashion");
  assert.equal(result.items[0]?.privateMasked, false);
  assert.equal(result.items[1]?.privateMasked, true);
  assert.equal(result.items[1]?.description, "");
  assert.equal(result.items[1]?.catalog, null);
  assert.equal(result.items[1]?.avatarUrl, null);
  assert.equal(result.items[1]?.memberCount, null);
  assert.equal(result.items[1]?.name, "Private");
  assert.equal(result.items[1]?.communityType, "channel");
});
