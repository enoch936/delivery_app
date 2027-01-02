import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from "@nestjs/common";
import type { PoolClient, QueryResult, QueryResultRow } from "pg";
import { AuditService } from "../../common/audit.service.js";
import { decodeKeysetCursor, encodeKeysetCursor } from "../../common/cursor.js";
import { DatabaseService } from "../../database/database.service.js";
import { RedisService } from "../../redis/redis.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import type { CommunitiesService } from "../communities/communities.service.js";
import { SocialEvents, type SocialRealtimeEvent } from "./social.events.js";
import { hasMerchantPermission } from "../merchant/merchant.permissions.js";
import { deriveCloudinaryMediaVariants, destroyCloudinaryAssetByUrl } from "./cloudinary-media.js";

type Query = <T extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]) => Promise<QueryResult<T>>;
type SocialFeedResult = Readonly<{ items: readonly Record<string, unknown>[]; nextCursor: string | null }>;
type Actor = Readonly<{ userId?: string; merchantId?: string; businessAccountId?: string }>;
type PublishInput = Readonly<{
  body?: string | null; visibility?: "public" | "followers" | "private"; merchantId?: string | null;
  businessAccountId?: string | null; productId?: string | null; promotionId?: string | null;
  communityId?: string | null; repostOfPostId?: string | null; mediaUploadIds?: readonly string[];
}>;
type ConversationTarget = Readonly<{ userId?: string | null; merchantId?: string | null; businessAccountId?: string | null }>;

const asQuery = (executor: Pick<PoolClient, "query">): Query => executor.query.bind(executor) as Query;
const clean = (value: string | null | undefined) => value?.trim() || null;
const normalizeCatalogSlug = (value: string | null | undefined) => {
  const slug = clean(value);
  return slug && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ? slug : null;
};
const uniqueIds = (values: readonly string[] | undefined) => [...new Set(values ?? [])];
const READ_CACHE_TTL_SECONDS = 15;

@Injectable()
export class SocialService {
  private readonly events: SocialEvents;
  constructor(
    private readonly database: DatabaseService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    @Optional() events?: SocialEvents,
    @Optional() private readonly redis: RedisService | null = null,
    @Optional() private readonly communityService?: CommunitiesService
  ) {
    this.events = events ?? new SocialEvents();
  }

  private async feedVersion(): Promise<string> {
    if (!this.redis) return "1";
    return (await this.redis.getJson<string>("social:feed:version")) ?? "1";
  }
  private async invalidateFeedCache(): Promise<void> {
    if (this.redis) await this.redis.setJson("social:feed:version", String(Date.now()), 3600);
  }
  private publishRealtime(event: SocialRealtimeEvent): void {
    this.events.emitLocal(event);
    if (this.redis) void this.redis.publish("social:events", { ...event, origin: this.events.origin });
  }

  async upsertProfile(userId: string, input: Readonly<{
    handle?: string | null; bio?: string | null; avatarUrl?: string | null; visibility?: "public" | "private";
  }>) {
    const handle = input.handle === undefined ? undefined : clean(input.handle)?.toLowerCase() ?? null;
    const bio = input.bio === undefined ? undefined : clean(input.bio);
    const avatarUrl = input.avatarUrl === undefined ? undefined : clean(input.avatarUrl);
    if (handle && !/^[a-z0-9_]{3,30}$/.test(handle)) throw new BadRequestException("Handle must be 3–30 chars: lowercase letters, numbers, underscore.");
    if (bio && bio.length > 500) throw new BadRequestException("Profile bio must be at most 500 characters.");
    if (avatarUrl && !this.isSafePublicUrl(avatarUrl)) throw new BadRequestException("Avatar must use a valid HTTPS URL.");
    await this.database.query(
      `INSERT INTO social_profiles (user_id, handle, bio, avatar_url, visibility)
       VALUES ($1,$2,$3,$4,COALESCE($5,'public'))
       ON CONFLICT (user_id) DO UPDATE SET
         handle = CASE WHEN $6::boolean THEN EXCLUDED.handle ELSE social_profiles.handle END,
         bio = CASE WHEN $7::boolean THEN EXCLUDED.bio ELSE social_profiles.bio END,
         avatar_url = CASE WHEN $8::boolean THEN EXCLUDED.avatar_url ELSE social_profiles.avatar_url END,
         visibility = COALESCE($5, social_profiles.visibility), updated_at = now()`,
      [userId, handle ?? null, bio ?? null, avatarUrl ?? null, input.visibility ?? null,
        input.handle !== undefined, input.bio !== undefined, input.avatarUrl !== undefined]
    );
    return this.userProfile(userId, userId);
  }

  async profileOverview(viewerId: string, userId: string) {
    const [profile, feed] = await Promise.all([
      this.userProfile(viewerId, userId),
      this.feed(viewerId, 30, 0, undefined, undefined, false, userId),
    ]);
    return { ...profile, posts: feed.items, postsNextCursor: feed.nextCursor };
  }

  async userProfile(viewerId: string, userId: string) {
    const result = await this.database.query<{
      user_id: string; display_name: string | null; handle: string | null; bio: string | null; avatar_url: string | null;
      visibility: string; follower_count: string; following_count: string; is_following: boolean; follow_status: string | null;
      post_count: string; blocked: boolean;
    }>(
      `SELECT u.id AS user_id, u.display_name, sp.handle, sp.bio, COALESCE(sp.avatar_url,u.avatar_url) AS avatar_url, COALESCE(sp.visibility,'public') AS visibility,
         (SELECT count(*)::text FROM social_follows sf WHERE sf.following_user_id = u.id AND sf.status = 'accepted') AS follower_count,
         ((SELECT count(*) FROM social_follows sf WHERE sf.follower_user_id = u.id AND sf.status = 'accepted') +
          (SELECT count(*) FROM social_entity_follows ef WHERE ef.follower_user_id = u.id AND ef.status = 'accepted'))::text AS following_count,
         EXISTS (SELECT 1 FROM social_follows sf WHERE sf.follower_user_id = $1 AND sf.following_user_id = u.id AND sf.status = 'accepted') AS is_following,
         (SELECT sf.status FROM social_follows sf WHERE sf.follower_user_id = $1 AND sf.following_user_id = u.id) AS follow_status,
         (SELECT count(*)::text FROM social_posts p WHERE p.author_user_id = u.id AND p.author_merchant_id IS NULL AND p.author_business_account_id IS NULL AND p.is_hidden = false AND p.visibility <> 'private') AS post_count,
         EXISTS (SELECT 1 FROM social_blocks b WHERE (b.blocker_user_id = $1 AND b.blocked_user_id = u.id) OR (b.blocker_user_id = u.id AND b.blocked_user_id = $1)) AS blocked
       FROM users u LEFT JOIN social_profiles sp ON sp.user_id = u.id WHERE u.id = $2`, [viewerId, userId]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Profile not found.");
    const isSelf = viewerId === userId;
    const canView = isSelf || (row.visibility === "public" && !row.blocked) || (row.is_following && !row.blocked);
    return {
      userId: row.user_id, displayName: row.display_name, handle: row.handle,
      bio: canView ? row.bio : null, avatarUrl: row.avatar_url, visibility: row.visibility,
      followerCount: Number(row.follower_count), followingCount: Number(row.following_count),
      postCount: canView ? Number(row.post_count) : 0, isFollowing: row.is_following,
      followStatus: row.follow_status, isSelf, isBlocked: row.blocked, canViewContent: canView
    };
  }

  async managedActors(userId: string) {
    const [merchants, businesses] = await Promise.all([
      this.database.query<{ id: string; display_name: string; role: string; permissions: string[] }>(
        `SELECT m.id, m.display_name, mm.role, mm.permissions FROM merchant_members mm JOIN merchants m ON m.id = mm.merchant_id
         WHERE mm.user_id = $1 AND mm.is_active = true AND m.status = 'active' ORDER BY m.display_name`, [userId]
      ),
      this.database.query<{ id: string; display_name: string; member_role: string }>(
        `SELECT ba.id, ba.display_name, bm.member_role FROM business_members bm JOIN business_accounts ba ON ba.id = bm.business_account_id
         WHERE bm.user_id = $1 AND bm.member_role IN ('owner','admin') AND ba.status = 'active' ORDER BY ba.display_name`, [userId]
      )
    ]);
    return {
      user: { id: userId, displayName: null },
      merchants: merchants.rows.filter((row) => hasMerchantPermission(row.role, row.permissions, "social:manage")).map((row) => ({ id: row.id, name: row.display_name, role: row.role })),
      businesses: businesses.rows.map((row) => ({ id: row.id, name: row.display_name, role: row.member_role }))
    };
  }

  async discover(userId: string, q: string | undefined, limit: number, offset: number, catalog?: string | undefined) {
    const search = clean(q);
    if (search && search.length > 120) throw new BadRequestException("Search must be at most 120 characters.");
    const pattern = search ? `%${search.replace(/[\\%_]/g, "\\$&")}%` : "%";
    const take = Math.min(Math.max(limit, 1), 30);
    const skip = Math.max(offset, 0);
    const catalogRequested = clean(catalog) !== null;
    const catalogSlug = normalizeCatalogSlug(catalog);
    type UserRow = { id: string; display_name: string | null; handle: string | null; bio: string | null; avatar_url: string | null; follower_count: string; is_following: boolean; follow_status: string | null };
    const usersQuery: Promise<{ rows: UserRow[] }> = catalogRequested
      ? Promise.resolve({ rows: [] })
      : this.database.query<UserRow>(
        `SELECT u.id,u.display_name,sp.handle,sp.bio,COALESCE(sp.avatar_url,u.avatar_url) AS avatar_url,
           (SELECT count(*)::text FROM social_follows f WHERE f.following_user_id=u.id AND f.status='accepted') AS follower_count,
           EXISTS (SELECT 1 FROM social_follows f WHERE f.follower_user_id=$1 AND f.following_user_id=u.id AND f.status='accepted') AS is_following,
           (SELECT f.status FROM social_follows f WHERE f.follower_user_id=$1 AND f.following_user_id=u.id) AS follow_status
         FROM users u JOIN social_profiles sp ON sp.user_id=u.id
         WHERE u.id<>$1 AND sp.visibility='public'
           AND (u.display_name ILIKE $2 OR sp.handle ILIKE $2 OR sp.bio ILIKE $2)
           AND NOT EXISTS (SELECT 1 FROM social_blocks b WHERE (b.blocker_user_id=$1 AND b.blocked_user_id=u.id) OR (b.blocker_user_id=u.id AND b.blocked_user_id=$1))
         ORDER BY follower_count DESC,u.display_name NULLS LAST LIMIT $3 OFFSET $4`, [userId,pattern,take,skip]
      );
    const [users, merchants, businesses] = await Promise.all([
      usersQuery,
      this.database.query<{ id: string; display_name: string; description: string | null; logo_url: string | null; handle: string | null; bio: string | null; follower_count: string; is_following: boolean; follow_status: string | null }>(
        `SELECT m.id,m.display_name,m.description,m.logo_url,sp.handle,sp.bio,
           (SELECT count(*)::text FROM social_entity_follows f WHERE f.merchant_id=m.id AND f.status='accepted') AS follower_count,
           EXISTS (SELECT 1 FROM social_entity_follows f WHERE f.follower_user_id=$1 AND f.merchant_id=m.id AND f.status='accepted') AS is_following,
           (SELECT f.status FROM social_entity_follows f WHERE f.follower_user_id=$1 AND f.merchant_id=m.id) AS follow_status
         FROM merchants m LEFT JOIN social_merchant_profiles sp ON sp.merchant_id=m.id
         WHERE m.status='active' AND m.storefront_enabled=true AND COALESCE(sp.visibility,'public')='public'
           AND (NOT $6::boolean OR EXISTS (
             SELECT 1 FROM product_categories pc
             JOIN catalog_categories cc ON cc.id = pc.catalog_category_id AND cc.slug = $5::text AND cc.is_active = true
             JOIN products p ON p.category_id = pc.id AND p.merchant_id = m.id AND p.is_available = true AND p.archived_at IS NULL
           ))
           AND (m.display_name ILIKE $2 OR m.description ILIKE $2 OR sp.handle ILIKE $2 OR sp.bio ILIKE $2)
         ORDER BY follower_count DESC,m.display_name LIMIT $3 OFFSET $4`, [userId,pattern,take,skip,catalogSlug,catalogRequested]
      ),
      this.database.query<{ id: string; display_name: string; public_description: string | null; handle: string | null; bio: string | null; follower_count: string; is_following: boolean; follow_status: string | null }>(
        `SELECT ba.id,ba.display_name,ba.public_description,sp.handle,sp.bio,
           (SELECT count(*)::text FROM social_entity_follows f WHERE f.business_account_id=ba.id AND f.status='accepted') AS follower_count,
           EXISTS (SELECT 1 FROM social_entity_follows f WHERE f.follower_user_id=$1 AND f.business_account_id=ba.id AND f.status='accepted') AS is_following,
           (SELECT f.status FROM social_entity_follows f WHERE f.follower_user_id=$1 AND f.business_account_id=ba.id) AS follow_status
         FROM business_accounts ba LEFT JOIN social_business_profiles sp ON sp.business_account_id=ba.id
         WHERE ba.status='active' AND ba.is_discoverable=true AND COALESCE(sp.visibility,'public')='public'
           AND (ba.display_name ILIKE $2 OR ba.public_description ILIKE $2 OR sp.handle ILIKE $2 OR sp.bio ILIKE $2)
         ORDER BY follower_count DESC,ba.display_name LIMIT $3 OFFSET $4`, [userId,pattern,take,skip]
      )
    ]);
    return {
      users: users.rows.map((row) => ({ id: row.id, type: "user", name: row.display_name, handle: row.handle, bio: row.bio, avatarUrl: row.avatar_url, followerCount: Number(row.follower_count), isFollowing: row.is_following, followStatus: row.follow_status })),
      merchants: merchants.rows.map((row) => ({ id: row.id, type: "merchant", name: row.display_name, handle: row.handle, bio: row.bio ?? row.description, avatarUrl: row.logo_url, followerCount: Number(row.follower_count), isFollowing: row.is_following, followStatus: row.follow_status })),
      businesses: businesses.rows.map((row) => ({ id: row.id, type: "business", name: row.display_name, handle: row.handle, bio: row.bio ?? row.public_description, followerCount: Number(row.follower_count), isFollowing: row.is_following, followStatus: row.follow_status }))
    };
  }

  async merchantProfile(viewerId: string, merchantId: string, manage = false) {
    if (manage) await this.requireMerchantManager(viewerId, merchantId);
    const result = await this.database.query<{
      id: string; display_name: string; description: string | null; logo_url: string | null; status: string;
      handle: string | null; bio: string | null; visibility: string; follower_count: string; post_count: string; is_following: boolean; follow_status: string | null;
    }>(
      `SELECT m.id, m.display_name, m.description, m.logo_url, m.status, sp.handle, sp.bio, COALESCE(sp.visibility,'public') AS visibility,
         (SELECT count(*)::text FROM social_entity_follows f WHERE f.merchant_id = m.id AND f.status = 'accepted') AS follower_count,
         (SELECT count(*)::text FROM social_posts p WHERE p.author_merchant_id = m.id AND p.is_hidden = false) AS post_count,
         EXISTS (SELECT 1 FROM social_entity_follows f WHERE f.follower_user_id = $1 AND f.merchant_id = m.id AND f.status = 'accepted') AS is_following,
         (SELECT f.status FROM social_entity_follows f WHERE f.follower_user_id = $1 AND f.merchant_id = m.id) AS follow_status
       FROM merchants m LEFT JOIN social_merchant_profiles sp ON sp.merchant_id = m.id WHERE m.id = $2 AND m.status = 'active'`,
      [viewerId, merchantId]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Merchant profile not found.");
    return { entityType: "merchant", id: row.id, displayName: row.display_name, description: row.description,
      avatarUrl: row.logo_url, handle: row.handle, bio: manage || row.visibility === "public" || row.is_following ? row.bio : null, visibility: row.visibility,
      followerCount: Number(row.follower_count), postCount: Number(row.post_count), isFollowing: row.is_following, followStatus: row.follow_status };
  }

  async merchantProfileOverview(viewerId: string, merchantId: string) {
    const [profile, shop, merchantDetails, feed] = await Promise.all([
      this.merchantProfile(viewerId, merchantId),
      this.merchantShopSummary(merchantId),
      this.merchantPublicDetails(merchantId),
      this.feed(viewerId, 30, 0, undefined, { merchantId }, false),
    ]);
    return {
      ...profile,
      shop,
      merchantDetails,
      posts: feed.items,
      postsNextCursor: feed.nextCursor,
    };
  }

  async businessProfile(viewerId: string, businessAccountId: string, manage = false) {
    if (manage) await this.requireBusinessAdministrator(viewerId, businessAccountId);
    const result = await this.database.query<{
      id: string; display_name: string; public_description: string | null; status: string; handle: string | null;
      bio: string | null; visibility: string; follower_count: string; post_count: string; is_following: boolean; follow_status: string | null;
    }>(
      `SELECT ba.id, ba.display_name, ba.public_description, ba.status, sp.handle, sp.bio, COALESCE(sp.visibility,'public') AS visibility,
         (SELECT count(*)::text FROM social_entity_follows f WHERE f.business_account_id = ba.id AND f.status = 'accepted') AS follower_count,
         (SELECT count(*)::text FROM social_posts p WHERE p.author_business_account_id = ba.id AND p.is_hidden = false) AS post_count,
         EXISTS (SELECT 1 FROM social_entity_follows f WHERE f.follower_user_id = $1 AND f.business_account_id = ba.id AND f.status = 'accepted') AS is_following,
         (SELECT f.status FROM social_entity_follows f WHERE f.follower_user_id = $1 AND f.business_account_id = ba.id) AS follow_status
       FROM business_accounts ba LEFT JOIN social_business_profiles sp ON sp.business_account_id = ba.id WHERE ba.id = $2 AND ba.status = 'active'`,
      [viewerId, businessAccountId]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Business profile not found.");
    return { entityType: "business", id: row.id, displayName: row.display_name, description: row.public_description,
      handle: row.handle, bio: manage || row.visibility === "public" || row.is_following ? row.bio : null, visibility: row.visibility, followerCount: Number(row.follower_count),
      postCount: Number(row.post_count), isFollowing: row.is_following, followStatus: row.follow_status };
  }

  async businessProfileOverview(viewerId: string, businessAccountId: string) {
    const [profile, feed] = await Promise.all([
      this.businessProfile(viewerId, businessAccountId),
      this.feed(viewerId, 30, 0, undefined, { businessAccountId }, false),
    ]);
    return { ...profile, posts: feed.items, postsNextCursor: feed.nextCursor };
  }

  private async merchantShopSummary(merchantId: string) {
    const result = await this.database.query<{
      categories: unknown;
      top_products: unknown;
      product_count: string;
    }>(
      `SELECT
         COALESCE((SELECT jsonb_agg(jsonb_build_object(
           'id',c.id,'displayName',c.display_name,'parentId',c.parent_id,'sortOrder',c.sort_order
         ) ORDER BY c.sort_order,c.display_name)
           FROM product_categories c WHERE c.merchant_id=$1 AND c.archived_at IS NULL),'[]'::jsonb) AS categories,
         COALESCE((SELECT jsonb_agg(jsonb_build_object(
           'id',p.id,'merchantId',p.merchant_id,'displayName',p.display_name,'description',p.description,
           'imageUrl',p.image_url,'basePriceMinor',p.base_price_minor,'currency',p.currency,'categoryId',p.category_id
         ) ORDER BY p.created_at DESC)
           FROM (SELECT id,merchant_id,display_name,description,image_url,base_price_minor,currency,category_id,created_at
                 FROM products WHERE merchant_id=$1 AND is_available=true AND archived_at IS NULL
                 ORDER BY created_at DESC,id LIMIT 8) p),'[]'::jsonb) AS top_products,
         (SELECT count(*)::text FROM products p WHERE p.merchant_id=$1 AND p.is_available=true AND p.archived_at IS NULL) AS product_count`,
      [merchantId],
    );
    const row = result.rows[0];
    return {
      categories: row?.categories ?? [],
      topProducts: row?.top_products ?? [],
      productCount: Number(row?.product_count ?? 0),
    };
  }

  private async merchantPublicDetails(merchantId: string) {
    const result = await this.database.query<{
      description: string | null;
      logo_url: string | null;
      rating: number | string | null;
      rating_count: number | string | null;
      is_verified: boolean;
      business_phone: string | null;
      business_email: string | null;
      website_url: string | null;
      location_name: string | null;
      address_line: string | null;
      latitude: number | string | null;
      longitude: number | string | null;
      opening_hours: Record<string, unknown> | null;
    }>(
      `SELECT m.description,m.logo_url,m.rating,m.rating_count,
              EXISTS (SELECT 1 FROM merchant_documents d WHERE d.merchant_id = m.id AND d.status = 'approved') AS is_verified,
              m.business_phone,m.business_email,m.website_url,
              ml.name AS location_name,ml.address_line,
              ST_Y(ml.location::geometry) AS latitude,ST_X(ml.location::geometry) AS longitude,ml.opening_hours
       FROM merchants m
       LEFT JOIN LATERAL (
         SELECT name,address_line,location,opening_hours FROM merchant_locations
         WHERE merchant_id=m.id AND is_active=true
         ORDER BY created_at ASC NULLS LAST LIMIT 1
       ) ml ON true
       WHERE m.id=$1 AND m.status='active'`,
      [merchantId],
    );
    const row = result.rows[0];
    if (!row) return null;
    const rawHours = row.opening_hours;
    const openingHours = typeof rawHours === "object" && rawHours !== null ? (rawHours as Record<string, unknown>) : {};
    const days = [["monday", "Mon"], ["tuesday", "Tue"], ["wednesday", "Wed"], ["thursday", "Thu"], ["friday", "Fri"], ["saturday", "Sat"], ["sunday", "Sun"]] as const;
    return {
      description: row.description,
      logoUrl: row.logo_url,
      rating: row.rating === null ? null : Number(row.rating),
      ratingCount: row.rating_count === null ? 0 : Number(row.rating_count),
      isVerified: row.is_verified === true,
      businessPhone: row.business_phone,
      businessEmail: row.business_email,
      websiteUrl: row.website_url,
      primaryLocationName: row.location_name,
      addressLine: row.address_line,
      latitude: row.latitude === null ? null : Number(row.latitude),
      longitude: row.longitude === null ? null : Number(row.longitude),
      openingHours,
      weeklyHours: days.map(([day, label]) => {
        const hours = (openingHours[day] ?? openingHours.default) as Record<string, unknown> | undefined;
        return {
          day,
          label,
          open: typeof hours?.open === "string" ? hours.open.slice(0, 5) : null,
          close: typeof hours?.close === "string" ? hours.close.slice(0, 5) : null,
          closed: hours?.closed === true,
        };
      }),
    };
  }

  async upsertEntityProfile(userId: string, input: Readonly<{
    merchantId?: string | null; businessAccountId?: string | null; handle?: string | null; bio?: string | null;
    visibility?: "public" | "private";
  }>) {
    if (Number(Boolean(input.merchantId)) + Number(Boolean(input.businessAccountId)) !== 1) throw new BadRequestException("Choose one business profile.");
    const handle = clean(input.handle)?.toLowerCase() ?? null;
    const bio = clean(input.bio);
    if (handle && !/^[a-z0-9_]{3,30}$/.test(handle)) throw new BadRequestException("Handle must be 3–30 chars: lowercase letters, numbers, underscore.");
    if (bio && bio.length > 500) throw new BadRequestException("Profile bio must be at most 500 characters.");
    if (input.merchantId) {
      await this.requireMerchantManager(userId, input.merchantId);
      await this.database.query(
        `INSERT INTO social_merchant_profiles (merchant_id,handle,bio,visibility) VALUES ($1,$2,$3,COALESCE($4,'public'))
         ON CONFLICT (merchant_id) DO UPDATE SET handle=EXCLUDED.handle,bio=EXCLUDED.bio,visibility=COALESCE($4,social_merchant_profiles.visibility),updated_at=now()`,
        [input.merchantId, handle, bio, input.visibility ?? null]
      );
      return this.merchantProfile(userId, input.merchantId, true);
    }
    const businessId = input.businessAccountId!;
    await this.requireBusinessAdministrator(userId, businessId);
    await this.database.query(
      `INSERT INTO social_business_profiles (business_account_id,handle,bio,visibility) VALUES ($1,$2,$3,COALESCE($4,'public'))
       ON CONFLICT (business_account_id) DO UPDATE SET handle=EXCLUDED.handle,bio=EXCLUDED.bio,visibility=COALESCE($4,social_business_profiles.visibility),updated_at=now()`,
      [businessId, handle, bio, input.visibility ?? null]
    );
    return this.businessProfile(userId, businessId, true);
  }

  async follow(followerId: string, followingId: string) {
    if (followerId === followingId) throw new BadRequestException("You cannot follow yourself.");
    const result = await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      await this.lockPair(client, followerId, followingId);
      const target = await query<{ id: string; visibility: string }>(
        "SELECT u.id, COALESCE(sp.visibility,'public') AS visibility FROM users u LEFT JOIN social_profiles sp ON sp.user_id=u.id WHERE u.id=$1",
        [followingId]
      );
      const row = target.rows[0];
      if (!row) throw new NotFoundException("User not found.");
      const blocked = await query("SELECT 1 FROM social_blocks WHERE (blocker_user_id=$1 AND blocked_user_id=$2) OR (blocker_user_id=$2 AND blocked_user_id=$1) LIMIT 1", [followerId, followingId]);
      if (blocked.rows[0]) throw new ConflictException("You cannot follow an account connected to a block.");
      const status = row.visibility === "private" ? "pending" : "accepted";
      const inserted = await query<{ status: string }>(
        `INSERT INTO social_follows (follower_user_id,following_user_id,status,responded_at)
         VALUES ($1,$2,$3,CASE WHEN $3='accepted' THEN now() ELSE NULL END)
         ON CONFLICT (follower_user_id,following_user_id) DO UPDATE SET status=EXCLUDED.status,created_at=now(),updated_at=now(),responded_at=EXCLUDED.responded_at
         WHERE social_follows.status='declined' RETURNING status`, [followerId, followingId, status]
      );
      if (inserted.rows[0]) return { status: inserted.rows[0].status, created: true };
      const existing = await query<{ status: string }>("SELECT status FROM social_follows WHERE follower_user_id=$1 AND following_user_id=$2", [followerId, followingId]);
      return { status: existing.rows[0]?.status ?? status, created: false };
    });
    if (result.created) {
      await this.invalidateFeedCache();
      await this.notifyUser(followingId, result.status === "pending" ? "social.follow_request" : "social.followed", result.status === "pending" ? "New follow request" : "New follower", result.status === "pending" ? "Someone requested to follow your private profile." : "Someone followed your profile.", { userId: followerId });
    }
    const snapshot = await this.followSnapshot(followerId, "user", followingId);
    if (result.created) this.publishRealtime({ type: "follow.changed", actorUserId: followerId, accountType: "user", accountId: followingId, following: result.status === "accepted", status: result.status as "pending" | "accepted", ...snapshot });
    return { status: result.status, following: result.status === "accepted", requested: result.status === "pending", ...snapshot };
  }

  async respondFollow(userId: string, followerId: string, decision: "accept" | "decline", requestId: string | null) {
    const result = await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      await this.lockPair(client, followerId, userId);
      const updated = await query<{ status: string }>(
        `UPDATE social_follows SET status=$3,responded_at=now(),updated_at=now()
         WHERE follower_user_id=$1 AND following_user_id=$2 AND status='pending' RETURNING status`,
        [followerId, userId, decision === "accept" ? "accepted" : "declined"]
      );
      if (!updated.rows[0]) throw new ConflictException("This follow request is no longer pending.");
      await this.audit.record({ actorUserId: userId, action: `social.follow_request_${decision === "accept" ? "accepted" : "declined"}`, entityType: "social_follow", entityId: null, requestId, metadata: { followerId } }, client);
      return updated.rows[0].status;
    });
    const accepted = decision === "accept";
    await this.invalidateFeedCache();
    await this.notifyUser(followerId, `social.follow_request_${accepted ? "accepted" : "declined"}`, accepted ? "Follow request accepted" : "Follow request declined", accepted ? "Your request was accepted." : "Your request was declined.", { userId });
    const snapshot = await this.followSnapshot(followerId, "user", userId);
    this.publishRealtime({ type: "follow.changed", actorUserId: followerId, accountType: "user", accountId: userId, following: accepted, status: result as "accepted" | "declined", ...snapshot });
    return { status: result };
  }

  async connectionList(viewerId: string, accountType: "user" | "merchant" | "business", accountId: string, kind: "followers" | "following", limit: number, rawCursor?: string) {
    if (kind === "following" && accountType !== "user") throw new BadRequestException("Following lists are available for user profiles.");
    if (accountType === "user") {
      const profile = await this.userProfile(viewerId, accountId);
      if (!profile.canViewContent) throw new ForbiddenException("This account's connections are private.");
    } else if (accountType === "merchant") {
      await this.merchantProfile(viewerId, accountId);
    } else {
      await this.businessProfile(viewerId, accountId);
    }

    const branches: string[] = [];
    const params: unknown[] = [viewerId, accountId];
    if (kind === "followers" && accountType === "user") branches.push(
      `SELECT u.id,'user'::text AS type,u.display_name,COALESCE(sp.avatar_url,u.avatar_url) AS avatar_url,sp.handle,COALESCE(sp.visibility,'public') AS visibility,
        (SELECT count(*)::text FROM social_follows fs WHERE fs.following_user_id=u.id AND fs.status='accepted') AS follower_count,
        EXISTS (SELECT 1 FROM social_follows fv WHERE fv.follower_user_id=$1 AND fv.following_user_id=u.id AND fv.status='accepted') AS is_following,
        (SELECT fv.status FROM social_follows fv WHERE fv.follower_user_id=$1 AND fv.following_user_id=u.id) AS follow_status,f.created_at
       FROM social_follows f JOIN users u ON u.id=f.follower_user_id LEFT JOIN social_profiles sp ON sp.user_id=u.id
       WHERE f.following_user_id=$2 AND f.status='accepted'
        AND NOT EXISTS (SELECT 1 FROM social_blocks b WHERE (b.blocker_user_id=$1 AND b.blocked_user_id=u.id) OR (b.blocker_user_id=u.id AND b.blocked_user_id=$1))`
    );
    if (kind === "following") {
      branches.push(
        `SELECT u.id,'user'::text AS type,u.display_name,COALESCE(sp.avatar_url,u.avatar_url) AS avatar_url,sp.handle,COALESCE(sp.visibility,'public') AS visibility,
          (SELECT count(*)::text FROM social_follows fs WHERE fs.following_user_id=u.id AND fs.status='accepted') AS follower_count,
          EXISTS (SELECT 1 FROM social_follows fv WHERE fv.follower_user_id=$1 AND fv.following_user_id=u.id AND fv.status='accepted') AS is_following,
          (SELECT fv.status FROM social_follows fv WHERE fv.follower_user_id=$1 AND fv.following_user_id=u.id) AS follow_status,f.created_at
         FROM social_follows f JOIN users u ON u.id=f.following_user_id LEFT JOIN social_profiles sp ON sp.user_id=u.id
         WHERE f.follower_user_id=$2 AND f.status='accepted' AND NOT EXISTS (
           SELECT 1 FROM social_blocks b WHERE (b.blocker_user_id=$1 AND b.blocked_user_id=u.id) OR (b.blocker_user_id=u.id AND b.blocked_user_id=$1))`,
        `SELECT m.id,'merchant'::text AS type,m.display_name,m.logo_url AS avatar_url,sp.handle,COALESCE(sp.visibility,'public') AS visibility,
          (SELECT count(*)::text FROM social_entity_follows fs WHERE fs.merchant_id=m.id AND fs.status='accepted') AS follower_count,
          EXISTS (SELECT 1 FROM social_entity_follows fv WHERE fv.follower_user_id=$1 AND fv.merchant_id=m.id AND fv.status='accepted') AS is_following,
          (SELECT fv.status FROM social_entity_follows fv WHERE fv.follower_user_id=$1 AND fv.merchant_id=m.id) AS follow_status,f.created_at
         FROM social_entity_follows f JOIN merchants m ON m.id=f.merchant_id LEFT JOIN social_merchant_profiles sp ON sp.merchant_id=m.id
         WHERE f.follower_user_id=$2 AND f.merchant_id IS NOT NULL AND f.status='accepted' AND m.status='active'
         UNION ALL
         SELECT ba.id,'business'::text AS type,ba.display_name,NULL::text AS avatar_url,sp.handle,COALESCE(sp.visibility,'public') AS visibility,
          (SELECT count(*)::text FROM social_entity_follows fs WHERE fs.business_account_id=ba.id AND fs.status='accepted') AS follower_count,
          EXISTS (SELECT 1 FROM social_entity_follows fv WHERE fv.follower_user_id=$1 AND fv.business_account_id=ba.id AND fv.status='accepted') AS is_following,
          (SELECT fv.status FROM social_entity_follows fv WHERE fv.follower_user_id=$1 AND fv.business_account_id=ba.id) AS follow_status,f.created_at
         FROM social_entity_follows f JOIN business_accounts ba ON ba.id=f.business_account_id LEFT JOIN social_business_profiles sp ON sp.business_account_id=ba.id
         WHERE f.follower_user_id=$2 AND f.business_account_id IS NOT NULL AND f.status='accepted' AND ba.status='active'`
      );
    }
    if (kind === "followers" && accountType === "merchant") branches.push(
      `SELECT u.id,'user'::text AS type,u.display_name,COALESCE(sp.avatar_url,u.avatar_url) AS avatar_url,sp.handle,COALESCE(sp.visibility,'public') AS visibility,
        (SELECT count(*)::text FROM social_follows fs WHERE fs.following_user_id=u.id AND fs.status='accepted') AS follower_count,
        EXISTS (SELECT 1 FROM social_follows fv WHERE fv.follower_user_id=$1 AND fv.following_user_id=u.id AND fv.status='accepted') AS is_following,
        (SELECT fv.status FROM social_follows fv WHERE fv.follower_user_id=$1 AND fv.following_user_id=u.id) AS follow_status,f.created_at
       FROM social_entity_follows f JOIN users u ON u.id=f.follower_user_id LEFT JOIN social_profiles sp ON sp.user_id=u.id
       WHERE f.merchant_id=$2 AND f.status='accepted'
        AND NOT EXISTS (SELECT 1 FROM social_blocks b WHERE (b.blocker_user_id=$1 AND b.blocked_user_id=u.id) OR (b.blocker_user_id=u.id AND b.blocked_user_id=$1))`
    );
    if (kind === "followers" && accountType === "business") branches.push(
      `SELECT u.id,'user'::text AS type,u.display_name,COALESCE(sp.avatar_url,u.avatar_url) AS avatar_url,sp.handle,COALESCE(sp.visibility,'public') AS visibility,
        (SELECT count(*)::text FROM social_follows fs WHERE fs.following_user_id=u.id AND fs.status='accepted') AS follower_count,
        EXISTS (SELECT 1 FROM social_follows fv WHERE fv.follower_user_id=$1 AND fv.following_user_id=u.id AND fv.status='accepted') AS is_following,
        (SELECT fv.status FROM social_follows fv WHERE fv.follower_user_id=$1 AND fv.following_user_id=u.id) AS follow_status,f.created_at
       FROM social_entity_follows f JOIN users u ON u.id=f.follower_user_id LEFT JOIN social_profiles sp ON sp.user_id=u.id
       WHERE f.business_account_id=$2 AND f.status='accepted'
        AND NOT EXISTS (SELECT 1 FROM social_blocks b WHERE (b.blocker_user_id=$1 AND b.blocked_user_id=u.id) OR (b.blocker_user_id=u.id AND b.blocked_user_id=$1))`
    );
    const cursor = decodeKeysetCursor(rawCursor);
    let cursorClause = "";
    if (cursor) {
      params.push(cursor.createdAt, cursor.id);
      cursorClause = ` WHERE (connections.created_at,connections.id) < ($${params.length - 1}::timestamptz,$${params.length}::uuid)`;
    }
    const take = Math.min(Math.max(limit, 1), 50);
    params.push(take + 1);
    const result = await this.database.query<Record<string, unknown>>(
      `WITH connections AS (${branches.join(" UNION ALL ")})
       SELECT * FROM connections${cursorClause} ORDER BY created_at DESC,id DESC LIMIT $${params.length}`,
      params,
    );
    const hasMore = result.rows.length > take;
    const rows = result.rows.slice(0, take);
    const last = rows[rows.length - 1];
    return {
      items: rows.map((row) => ({ id: row.id, type: row.type, displayName: row.display_name, avatarUrl: row.avatar_url, handle: row.handle, visibility: row.visibility,
        followerCount: Number(row.follower_count), isFollowing: Boolean(row.is_following), followStatus: row.follow_status, createdAt: (row.created_at as Date).toISOString() })),
      nextCursor: hasMore && last ? encodeKeysetCursor(last) : null,
    };
  }

  async followRequests(userId: string, limit: number, offset: number) {
    const result = await this.database.query<{ follower_user_id: string; display_name: string | null; handle: string | null; created_at: Date }>(
      `SELECT f.follower_user_id,u.display_name,sp.handle,f.created_at FROM social_follows f
       JOIN users u ON u.id=f.follower_user_id LEFT JOIN social_profiles sp ON sp.user_id=u.id
       WHERE f.following_user_id=$1 AND f.status='pending' ORDER BY f.created_at DESC LIMIT $2 OFFSET $3`, [userId, limit, offset]
    );
    return { items: result.rows.map((row) => ({ userId: row.follower_user_id, displayName: row.display_name, handle: row.handle, createdAt: row.created_at.toISOString() })) };
  }

  async followEntity(userId: string, target: Readonly<{ merchantId?: string; businessAccountId?: string }>) {
    if (Number(Boolean(target.merchantId)) + Number(Boolean(target.businessAccountId)) !== 1) throw new BadRequestException("Choose one business profile to follow.");
    const isMerchant = Boolean(target.merchantId);
    const id = target.merchantId ?? target.businessAccountId!;
    const kind = isMerchant ? "merchant" : "business";
    const result = await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      const targetResult = isMerchant
        ? await query<{ visibility: string }>("SELECT COALESCE(sp.visibility,'public') AS visibility FROM merchants m LEFT JOIN social_merchant_profiles sp ON sp.merchant_id=m.id WHERE m.id=$1 AND m.status='active'", [id])
        : await query<{ visibility: string }>("SELECT COALESCE(sp.visibility,'public') AS visibility FROM business_accounts b LEFT JOIN social_business_profiles sp ON sp.business_account_id=b.id WHERE b.id=$1 AND b.status='active'", [id]);
      const row = targetResult.rows[0];
      if (!row) throw new NotFoundException("Business profile not found.");
      const status = row.visibility === "private" ? "pending" : "accepted";
      const column = isMerchant ? "merchant_id" : "business_account_id";
      await query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`social-entity-follow:${userId}:${kind}:${id}`]);
      const existing = await query<{ id: string; status: string }>(`SELECT id,status FROM social_entity_follows WHERE follower_user_id=$1 AND ${column}=$2 FOR UPDATE`, [userId, id]);
      if (existing.rows[0]) {
        if (existing.rows[0].status === "declined") {
          const updated = await query<{ status: string }>("UPDATE social_entity_follows SET status=$2,created_at=now(),responded_at=CASE WHEN $2='accepted' THEN now() ELSE NULL END WHERE id=$1 RETURNING status", [existing.rows[0].id,status]);
          return { status: updated.rows[0]?.status ?? status, created: true };
        }
        return { status: existing.rows[0].status, created: false };
      }
      const inserted = await query<{ status: string }>(
        `INSERT INTO social_entity_follows (follower_user_id,${column},status,responded_at)
         VALUES ($1,$2,$3,CASE WHEN $3='accepted' THEN now() ELSE NULL END) RETURNING status`, [userId,id,status]
      );
      return { status: inserted.rows[0]?.status ?? status, created: true };
    });
    if (result.created) {
      await this.invalidateFeedCache();
      await this.notifyEntityManagers(isMerchant ? "merchant" : "business",id,result.status === "pending" ? "social.follow_request" : "social.followed",result.status === "pending" ? "New follow request" : "New follower",result.status === "pending" ? "A user requested to follow your private business profile." : "A user followed your business profile.");
    }
    const snapshot = await this.followSnapshot(userId, kind, id);
    if (result.created) this.publishRealtime({ type: "follow.changed", actorUserId: userId, accountType: kind, accountId: id, following: result.status === "accepted", status: result.status as "pending" | "accepted", ...snapshot });
    return { status: result.status, following: result.status === "accepted", requested: result.status === "pending", ...snapshot };
  }

  async entityFollowRequests(userId: string, kind: "merchant" | "business", entityId: string, limit: number, offset: number) {
    await this.requireEntityManager(userId, kind, entityId);
    const column = kind === "merchant" ? "merchant_id" : "business_account_id";
    const result = await this.database.query<{ follower_user_id: string; display_name: string | null; handle: string | null; created_at: Date }>(
      `SELECT f.follower_user_id,u.display_name,sp.handle,f.created_at FROM social_entity_follows f
       JOIN users u ON u.id=f.follower_user_id LEFT JOIN social_profiles sp ON sp.user_id=u.id
       WHERE f.${column}=$1 AND f.status='pending' ORDER BY f.created_at DESC LIMIT $2 OFFSET $3`, [entityId, limit, offset]
    );
    return { items: result.rows.map((row) => ({ userId: row.follower_user_id, displayName: row.display_name, handle: row.handle, createdAt: row.created_at.toISOString() })) };
  }

  async respondEntityFollow(userId: string, kind: "merchant" | "business", entityId: string, followerId: string, decision: "accept" | "decline", requestId: string | null) {
    await this.requireEntityManager(userId, kind, entityId);
    const column = kind === "merchant" ? "merchant_id" : "business_account_id";
    const result = await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      const updated = await query(
        `UPDATE social_entity_follows SET status=$3,responded_at=now()
         WHERE ${column}=$1 AND follower_user_id=$2 AND status='pending' RETURNING id`,
        [entityId,followerId,decision === "accept" ? "accepted" : "declined"]
      );
      if (!updated.rows[0]) throw new ConflictException("This follow request is no longer pending.");
      await this.audit.record({ actorUserId: userId, action: `social.${kind}_follow_request_${decision}`, entityType: "social_entity_follow", entityId: updated.rows[0].id as string, requestId, metadata: { followerId, entityId } }, client);
      return updated.rows[0].id as string;
    });
    const accepted = decision === "accept";
    await this.invalidateFeedCache();
    await this.notifyUser(followerId, `social.${kind}_follow_${decision}`, accepted ? "Business follow request accepted" : "Business follow request declined", accepted ? "Your request was accepted." : "Your request was declined.", { entityId });
    const snapshot = await this.followSnapshot(followerId, kind, entityId);
    this.publishRealtime({ type: "follow.changed", actorUserId: followerId, accountType: kind, accountId: entityId, following: accepted, status: accepted ? "accepted" : "declined", ...snapshot });
    return { id: result, status: decision === "accept" ? "accepted" : "declined" };
  }

  async unfollow(userId: string, target: Readonly<{ userId?: string; merchantId?: string; businessAccountId?: string }>) {
    let accountType: "user" | "merchant" | "business";
    let accountId: string;
    let removed: boolean;
    if (target.userId) {
      accountType = "user"; accountId = target.userId;
      removed = ((await this.database.query("DELETE FROM social_follows WHERE follower_user_id=$1 AND following_user_id=$2 RETURNING status", [userId, accountId])).rowCount ?? 0) > 0;
    } else if (target.merchantId) {
      accountType = "merchant"; accountId = target.merchantId;
      removed = ((await this.database.query("DELETE FROM social_entity_follows WHERE follower_user_id=$1 AND merchant_id=$2 RETURNING status", [userId, accountId])).rowCount ?? 0) > 0;
    } else if (target.businessAccountId) {
      accountType = "business"; accountId = target.businessAccountId;
      removed = ((await this.database.query("DELETE FROM social_entity_follows WHERE follower_user_id=$1 AND business_account_id=$2 RETURNING status", [userId, accountId])).rowCount ?? 0) > 0;
    } else throw new BadRequestException("Choose an account to unfollow.");
    if (removed) await this.invalidateFeedCache();
    const snapshot = await this.followSnapshot(userId, accountType, accountId);
    if (removed) this.publishRealtime({ type: "follow.changed", actorUserId: userId, accountType, accountId, following: false, status: null, ...snapshot });
    return { following: false, status: null, ...snapshot };
  }

  private async followSnapshot(actorUserId: string, accountType: "user" | "merchant" | "business", accountId: string) {
    const column = accountType === "user" ? "following_user_id" : accountType === "merchant" ? "merchant_id" : "business_account_id";
    const table = accountType === "user" ? "social_follows" : "social_entity_follows";
    const [followers, following] = await Promise.all([
      this.database.query<{ count: string }>(`SELECT count(*)::text AS count FROM ${table} WHERE ${column}=$1 AND status='accepted'`, [accountId]),
      this.database.query<{ count: string }>(
        `SELECT ((SELECT count(*) FROM social_follows WHERE follower_user_id=$1 AND status='accepted') +
          (SELECT count(*) FROM social_entity_follows WHERE follower_user_id=$1 AND status='accepted'))::text AS count`, [actorUserId]
      ),
    ]);
    return { followerCount: Number(followers.rows[0]?.count ?? 0), followingCount: Number(following.rows[0]?.count ?? 0) };
  }

  async block(blockerId: string, blockedId: string) {
    if (blockerId === blockedId) throw new BadRequestException("You cannot block yourself.");
    await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      await this.lockPair(client, blockerId, blockedId);
      const exists = await query("SELECT 1 FROM users WHERE id=$1", [blockedId]);
      if (!exists.rows[0]) throw new NotFoundException("User not found.");
      await query("INSERT INTO social_blocks (blocker_user_id,blocked_user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [blockerId, blockedId]);
      await query(
        `DELETE FROM social_follows WHERE (follower_user_id=$1 AND following_user_id=$2) OR (follower_user_id=$2 AND following_user_id=$1)`, [blockerId, blockedId]
      );
      await query(
        `UPDATE social_conversations c SET status='blocked',updated_at=now() WHERE c.status IN ('pending','active') AND EXISTS (
           SELECT 1 FROM social_conversation_participants a JOIN social_conversation_participants b ON b.conversation_id=a.conversation_id
           WHERE a.conversation_id=c.id AND a.user_id=$1 AND b.user_id=$2)`, [blockerId, blockedId]
      );
    });
    return { blocked: true };
  }

  async deletePost(userId: string, postId: string, requestId: string | null) {
    await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      const result = await query<{ author_user_id: string; author_merchant_id: string | null; author_business_account_id: string | null; is_hidden: boolean }>(
        "SELECT author_user_id,author_merchant_id,author_business_account_id,is_hidden FROM social_posts WHERE id=$1 FOR UPDATE", [postId]
      );
      const post = result.rows[0];
      if (!post) throw new NotFoundException("Post not found.");
      if (post.author_merchant_id) await this.requireMerchantManager(userId,post.author_merchant_id,query);
      else if (post.author_business_account_id) await this.requireBusinessAdministrator(userId,post.author_business_account_id,query);
      else if (post.author_user_id !== userId) throw new ForbiddenException("Only the person who published this post can delete it.");
      if (post.is_hidden) return;
      await query("UPDATE social_posts SET is_hidden=true,hidden_reason='Deleted by author',updated_at=now() WHERE id=$1", [postId]);
      await this.audit.record({ actorUserId: userId, action: "social.post_deleted", entityType: "social_post", entityId: postId, requestId,
        metadata: { merchantId: post.author_merchant_id, businessAccountId: post.author_business_account_id } }, client);
    });
    await this.invalidateFeedCache();
    this.publishRealtime({ type: "post.deleted", postId, actorUserId: userId });
    return { deleted: true };
  }

  async deleteEntityPost(userId: string, kind: "merchant" | "business", entityId: string, postId: string, requestId: string | null) {
    await this.requireEntityManager(userId,kind,entityId);
    await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      const column = kind === "merchant" ? "author_merchant_id" : "author_business_account_id";
      const found = await query<{ id: string; is_hidden: boolean }>(`SELECT id,is_hidden FROM social_posts WHERE id=$1 AND ${column}=$2 FOR UPDATE`, [postId,entityId]);
      const post = found.rows[0];
      if (!post) throw new NotFoundException("Business post not found.");
      if (post.is_hidden) return;
      await query("UPDATE social_posts SET is_hidden=true,hidden_reason='Removed by business manager',updated_at=now() WHERE id=$1", [postId]);
      await this.audit.record({ actorUserId: userId, action: "social.business_post_deleted", entityType: "social_post", entityId: postId, requestId, metadata: { kind, businessId: entityId } }, client);
    });
    await this.invalidateFeedCache();
    this.publishRealtime({ type: "post.deleted", postId, actorUserId: userId });
    return { deleted: true };
  }

  async unblock(blockerId: string, blockedId: string) {
    await this.database.query("DELETE FROM social_blocks WHERE blocker_user_id=$1 AND blocked_user_id=$2", [blockerId, blockedId]);
    return { blocked: false };
  }

  async blockedUsers(userId: string) {
    const result = await this.database.query<{ user_id: string; display_name: string | null; handle: string | null; created_at: Date }>(
      `SELECT b.blocked_user_id AS user_id,u.display_name,sp.handle,b.created_at
       FROM social_blocks b JOIN users u ON u.id=b.blocked_user_id LEFT JOIN social_profiles sp ON sp.user_id=u.id
       WHERE b.blocker_user_id=$1 ORDER BY b.created_at DESC LIMIT 200`, [userId]
    );
    return { items: result.rows.map((row) => ({ userId: row.user_id, displayName: row.display_name, handle: row.handle, createdAt: row.created_at.toISOString() })) };
  }

  async createPost(userId: string, input: PublishInput, requestId: string | null = null) {
    const body = clean(input.body);
    const mediaIds = uniqueIds(input.mediaUploadIds);
    if (body && body.length > 2000) throw new BadRequestException("Post text must be at most 2,000 characters.");
    if (mediaIds.length > 5 || (input.mediaUploadIds?.length ?? 0) !== mediaIds.length) throw new BadRequestException("A post can include up to five unique media files.");
    if (Number(Boolean(input.merchantId)) + Number(Boolean(input.businessAccountId)) > 1) throw new BadRequestException("Choose one publishing identity.");
    if (!body && mediaIds.length === 0 && !input.productId && !input.promotionId && !input.repostOfPostId) throw new BadRequestException("Add text, media, a product, promotion, or repost.");
    const visibility = input.visibility ?? "public";
    const result = await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      if (input.merchantId) await this.requireMerchantManager(userId, input.merchantId, query);
      if (input.businessAccountId) await this.requireBusinessAdministrator(userId, input.businessAccountId, query);
      if (input.communityId) await this.requireCommunityMember(userId, input.communityId, query);
      let linkedMerchantId: string | null = input.merchantId ?? null;
      let repostOfPostId: string | null = input.repostOfPostId ?? null;
      if (repostOfPostId) {
        const repost = await this.requirePostVisible(userId, repostOfPostId, query);
        if (repost.id === repostOfPostId) repostOfPostId = repost.id;
        // prevent duplicate plain reposts for the same user identity
        if (!body && mediaIds.length === 0 && !input.productId && !input.promotionId && !input.merchantId && !input.businessAccountId) {
          const existing = await query<{ id: string }>(
            "SELECT id FROM social_posts WHERE author_user_id=$1 AND repost_of_post_id=$2 AND COALESCE(body,'')='' AND author_merchant_id IS NULL AND author_business_account_id IS NULL AND is_hidden=false LIMIT 1",
            [userId, repostOfPostId]
          );
          if (existing.rows[0]) return { id: existing.rows[0].id, createdAt: new Date().toISOString(), body, visibility, mediaCount: 0, alreadyReposted: true };
        }
      }
      if (input.productId) {
        const product = await query<{ merchant_id: string }>("SELECT merchant_id FROM products WHERE id=$1 AND is_available=true AND archived_at IS NULL", [input.productId]);
        const merchantId = product.rows[0]?.merchant_id;
        if (!merchantId) throw new NotFoundException("The linked product is not currently available.");
        if (linkedMerchantId && linkedMerchantId !== merchantId) throw new ForbiddenException("The product does not belong to this merchant.");
        linkedMerchantId = merchantId;
      }
      if (input.promotionId) {
        const promotion = await query<{ merchant_id: string }>("SELECT merchant_id FROM promotions WHERE id=$1 AND is_active=true AND starts_at<=now() AND (ends_at IS NULL OR ends_at>now())", [input.promotionId]);
        const merchantId = promotion.rows[0]?.merchant_id;
        if (!merchantId) throw new NotFoundException("The linked promotion is no longer active.");
        if (linkedMerchantId && linkedMerchantId !== merchantId) throw new ForbiddenException("The promotion does not belong to this merchant.");
        linkedMerchantId = merchantId;
      }
      if (input.communityId && !body && mediaIds.length === 0 && !repostOfPostId) throw new BadRequestException("Community posts need text, media, or a repost.");
      let media: Array<{ id: string; content_type: string }> = [];
      if (mediaIds.length) {
        const uploads = await query<{ id: string; content_type: string }>(
          "SELECT id,content_type FROM social_media_uploads WHERE id=ANY($1::uuid[]) AND owner_user_id=$2 AND status='ready' AND expires_at>now() FOR UPDATE",
          [mediaIds, userId]
        );
        if (uploads.rows.length !== mediaIds.length) throw new ForbiddenException("One or more media uploads are invalid or expired.");
        const videos = uploads.rows.filter((row) => row.content_type.startsWith("video/")).length;
        if (videos > 1) throw new BadRequestException("A post can include one video.");
        media = uploads.rows;
      }
      const inserted = await query<{ id: string; created_at: Date }>(
        `INSERT INTO social_posts (author_user_id,author_merchant_id,author_business_account_id,body,visibility,product_id,promotion_id,community_id,repost_of_post_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,created_at`,
        [userId, input.merchantId ?? null, input.businessAccountId ?? null, body, visibility, input.productId ?? null, input.promotionId ?? null, input.communityId ?? null, repostOfPostId]
      );
      const post = inserted.rows[0];
      if (!post) throw new Error("Post could not be created.");
      for (const [sortOrder, mediaRow] of media.entries()) {
        await query("INSERT INTO social_post_media (post_id,upload_id,sort_order) VALUES ($1,$2,$3)", [post.id, mediaRow.id, sortOrder]);
        await query("UPDATE social_media_uploads SET status='attached' WHERE id=$1 AND owner_user_id=$2 AND status='ready'", [mediaRow.id, userId]);
      }
      await this.audit.record({ actorUserId: userId, action: "social.post_created", entityType: "social_post", entityId: post.id, requestId,
        metadata: { visibility, merchantId: input.merchantId ?? null, businessAccountId: input.businessAccountId ?? null, productId: input.productId ?? null, promotionId: input.promotionId ?? null, communityId: input.communityId ?? null, repostOfPostId, mediaCount: media.length } }, client);
      if (repostOfPostId) {
        const original = await query<{ author_user_id: string }>("SELECT author_user_id FROM social_posts WHERE id=$1", [repostOfPostId]);
        const originalAuthor = original.rows[0]?.author_user_id;
        if (originalAuthor && originalAuthor !== userId) await this.notifyUser(originalAuthor, "social.repost", "Post reposted", "Someone reposted your post.", { postId: repostOfPostId, repostPostId: post.id }, client);
      }
      return { id: post.id, createdAt: post.created_at.toISOString(), body, visibility, mediaCount: media.length, repostOfPostId, authorUserId: userId };
    });
    await this.invalidateFeedCache();
    this.publishRealtime({ type: "post.created", postId: result.id, actorUserId: result.authorUserId ?? userId });
    const { authorUserId: _a, ...created } = result;
    return created;
  }

  async feed(userId: string, limit: number, offset: number, communityId?: string, entity?: Readonly<{ merchantId?: string; businessAccountId?: string }>, manageEntity = false, authorUserId?: string, cursorValue?: string, search?: string, trending = false) {
    const lim = Math.min(Math.max(limit, 1), 50);
    const cursor = trending ? null : decodeKeysetCursor(cursorValue);
    const off = cursor ? 0 : Math.max(offset, 0);
    const q = clean(search)?.replace(/[%_\\]+/g, " ").trim().toLowerCase() || null;
    if (communityId) await this.requireCommunityReadable(userId, communityId);
    const version = await this.feedVersion();
    const cacheKey = !communityId && !entity && !manageEntity && !authorUserId && !q && !trending
      ? `social:feed:v${version}:${cacheKeyPart({ userId, lim, off, cursor: cursorValue ?? null })}`
      : null;
    if (cacheKey && this.redis) {
      const cached = await this.redis.getJson<SocialFeedResult>(cacheKey);
      if (cached !== null) return cached;
    }
    const params: unknown[] = [userId, communityId ?? null, lim, off, entity?.merchantId ?? null, entity?.businessAccountId ?? null, manageEntity, authorUserId ?? null];
    let cursorFilter = "";
    if (cursor) {
      const timeParam = params.length + 1;
      const idParam = params.length + 2;
      params.push(cursor.createdAt, cursor.id);
      cursorFilter = ` AND (p.created_at < $${timeParam}::timestamptz OR (p.created_at = $${timeParam}::timestamptz AND p.id < $${idParam}::uuid))`;
    }
    let searchFilter = "";
    if (q) {
      const qParam = params.length + 1;
      params.push(`%${q}%`);
      searchFilter = ` AND (p.body ILIKE $${qParam} OR COALESCE(c.name,'') ILIKE $${qParam} OR COALESCE(pr.display_name,'') ILIKE $${qParam} OR COALESCE(m.display_name,ba.display_name,u.display_name) ILIKE $${qParam})`;
    }
    const trendingFilter = trending ? " AND p.created_at>=now()-interval '30 days'" : "";
    const engagement = `((SELECT count(*) FROM social_post_likes l WHERE l.post_id=p.id)*3 + (SELECT count(*) FROM social_post_comments co WHERE co.post_id=p.id AND co.deleted_at IS NULL AND co.is_hidden=false)*2 + (SELECT count(DISTINCT sh.user_id) FROM social_post_shares sh WHERE sh.post_id=p.id) + (SELECT count(*) FROM social_posts rp WHERE rp.repost_of_post_id=p.id AND rp.is_hidden=false))`;
    const result = await this.database.query<Record<string, unknown>>(
      `SELECT p.id,p.author_user_id,
         ((p.author_merchant_id IS NULL AND p.author_business_account_id IS NULL AND p.author_user_id=$1)
          OR (p.author_merchant_id IS NOT NULL AND EXISTS (SELECT 1 FROM merchant_members mm WHERE mm.user_id=$1 AND mm.merchant_id=p.author_merchant_id AND mm.is_active=true AND (mm.role='owner' OR mm.permissions @> ARRAY['social:manage']::text[])))
          OR (p.author_business_account_id IS NOT NULL AND EXISTS (SELECT 1 FROM business_members bm WHERE bm.user_id=$1 AND bm.business_account_id=p.author_business_account_id AND bm.member_role IN ('owner','admin')))) AS can_delete,
         p.body,p.visibility,p.created_at,p.edited_at,p.repost_of_post_id,
         COALESCE(m.display_name,ba.display_name,u.display_name) AS author_name,
         COALESCE(mp.handle,bp.handle,sp.handle) AS handle,
         CASE WHEN p.author_merchant_id IS NOT NULL THEN 'merchant' WHEN p.author_business_account_id IS NOT NULL THEN 'business' ELSE 'user' END AS author_type,
         COALESCE(p.author_merchant_id,p.author_business_account_id,p.author_user_id) AS author_entity_id,
         CASE WHEN p.author_merchant_id IS NOT NULL THEN m.logo_url WHEN p.author_business_account_id IS NOT NULL THEN NULL ELSE COALESCE(sp.avatar_url,u.avatar_url) END AS author_avatar_url,
         CASE WHEN p.author_merchant_id IS NOT NULL THEN COALESCE(mp.visibility,'public') WHEN p.author_business_account_id IS NOT NULL THEN COALESCE(bp.visibility,'public') ELSE COALESCE(sp.visibility,'public') END AS author_visibility,
         CASE WHEN p.author_merchant_id IS NOT NULL THEN (SELECT count(*)::text FROM social_entity_follows af WHERE af.merchant_id=p.author_merchant_id AND af.status='accepted')
              WHEN p.author_business_account_id IS NOT NULL THEN (SELECT count(*)::text FROM social_entity_follows af WHERE af.business_account_id=p.author_business_account_id AND af.status='accepted')
              ELSE (SELECT count(*)::text FROM social_follows af WHERE af.following_user_id=p.author_user_id AND af.status='accepted') END AS author_follower_count,
         CASE WHEN p.author_merchant_id IS NOT NULL THEN EXISTS (SELECT 1 FROM social_entity_follows af WHERE af.follower_user_id=$1 AND af.merchant_id=p.author_merchant_id AND af.status='accepted')
              WHEN p.author_business_account_id IS NOT NULL THEN EXISTS (SELECT 1 FROM social_entity_follows af WHERE af.follower_user_id=$1 AND af.business_account_id=p.author_business_account_id AND af.status='accepted')
              ELSE EXISTS (SELECT 1 FROM social_follows af WHERE af.follower_user_id=$1 AND af.following_user_id=p.author_user_id AND af.status='accepted') END AS author_is_following,
         CASE WHEN p.author_merchant_id IS NOT NULL THEN (SELECT af.status FROM social_entity_follows af WHERE af.follower_user_id=$1 AND af.merchant_id=p.author_merchant_id)
              WHEN p.author_business_account_id IS NOT NULL THEN (SELECT af.status FROM social_entity_follows af WHERE af.follower_user_id=$1 AND af.business_account_id=p.author_business_account_id)
              ELSE (SELECT af.status FROM social_follows af WHERE af.follower_user_id=$1 AND af.following_user_id=p.author_user_id) END AS author_follow_status,
         p.product_id,pr.display_name AS product_name,pr.base_price_minor::text AS product_price_minor,pr.currency,
         COALESCE((SELECT pi.image_url FROM product_images pi WHERE pi.product_id=pr.id ORDER BY pi.is_primary DESC,pi.sort_order,pi.created_at LIMIT 1),pr.image_url) AS product_image_url,
         COALESCE(p.author_merchant_id,pr.merchant_id) AS merchant_id,COALESCE(m.display_name,pm.display_name) AS merchant_name,
         COALESCE(m.cover_image_url,pm.cover_image_url) AS merchant_cover_image_url,
         p.promotion_id,promo.display_name AS promotion_name,promo.code AS promotion_code,
         p.community_id,c.name AS community_name,
         (SELECT count(*)::text FROM social_post_likes l WHERE l.post_id=p.id) AS like_count,
         (SELECT count(*)::text FROM social_post_comments co WHERE co.post_id=p.id AND co.deleted_at IS NULL AND co.is_hidden=false) AS comment_count,
         (SELECT count(DISTINCT sh.user_id)::text FROM social_post_shares sh WHERE sh.post_id=p.id) AS share_count,
         (SELECT count(*)::text FROM social_posts rp WHERE rp.repost_of_post_id=p.id AND rp.is_hidden=false) AS repost_count,
         EXISTS (SELECT 1 FROM social_post_likes l WHERE l.post_id=p.id AND l.user_id=$1) AS viewer_liked,
         EXISTS (SELECT 1 FROM social_post_bookmarks b WHERE b.post_id=p.id AND b.user_id=$1) AS viewer_bookmarked,
         EXISTS (SELECT 1 FROM social_posts rp WHERE rp.repost_of_post_id=p.id AND rp.author_user_id=$1 AND rp.author_merchant_id IS NULL AND rp.author_business_account_id IS NULL AND rp.is_hidden=false) AS viewer_reposted,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('id',mu.id,'contentType',mu.content_type,'url',COALESCE(mu.media_url,'/v1/social/media/'||mu.id),'sizeBytes',mu.size_bytes,'width',mu.width,'height',mu.height,'thumbnailUrl',mu.thumbnail_url,'hlsUrl',mu.hls_url) ORDER BY pm.sort_order)
                   FROM social_post_media pm JOIN social_media_uploads mu ON mu.id=pm.upload_id WHERE pm.post_id=p.id),'[]'::jsonb) AS media,
         op.id AS original_id, op.body AS original_body, op.created_at AS original_created_at,
         op.author_user_id AS original_author_user_id, COALESCE(op.author_merchant_id,op.author_business_account_id,op.author_user_id) AS original_author_entity_id,
         COALESCE(om.display_name,oba.display_name,ou.display_name) AS original_author_name,
         CASE WHEN op.author_merchant_id IS NOT NULL THEN om.logo_url WHEN op.author_business_account_id IS NOT NULL THEN NULL ELSE COALESCE(osp.avatar_url,ou.avatar_url) END AS original_author_avatar_url,
         COALESCE(omp.handle,obp.handle,osp.handle) AS original_handle,
         CASE WHEN op.author_merchant_id IS NOT NULL THEN 'merchant' WHEN op.author_business_account_id IS NOT NULL THEN 'business' ELSE 'user' END AS original_author_type,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('id',omu.id,'contentType',omu.content_type,'url',COALESCE(omu.media_url,'/v1/social/media/'||omu.id),'sizeBytes',omu.size_bytes,'width',omu.width,'height',omu.height,'thumbnailUrl',omu.thumbnail_url,'hlsUrl',omu.hls_url) ORDER BY opm.sort_order)
                   FROM social_post_media opm JOIN social_media_uploads omu ON omu.id=opm.upload_id WHERE opm.post_id=op.id),'[]'::jsonb) AS original_media
       FROM social_posts p JOIN users u ON u.id=p.author_user_id
       LEFT JOIN social_profiles sp ON sp.user_id=p.author_user_id
       LEFT JOIN merchants m ON m.id=p.author_merchant_id
       LEFT JOIN social_merchant_profiles mp ON mp.merchant_id=p.author_merchant_id
       LEFT JOIN business_accounts ba ON ba.id=p.author_business_account_id
       LEFT JOIN social_business_profiles bp ON bp.business_account_id=p.author_business_account_id
       LEFT JOIN products pr ON pr.id=p.product_id
       LEFT JOIN merchants pm ON pm.id=pr.merchant_id
       LEFT JOIN promotions promo ON promo.id=p.promotion_id
       LEFT JOIN social_communities c ON c.id=p.community_id
       LEFT JOIN social_posts op ON op.id=p.repost_of_post_id AND op.is_hidden=false
       LEFT JOIN users ou ON ou.id=op.author_user_id
       LEFT JOIN social_profiles osp ON osp.user_id=op.author_user_id
       LEFT JOIN merchants om ON om.id=op.author_merchant_id
       LEFT JOIN social_merchant_profiles omp ON omp.merchant_id=op.author_merchant_id
       LEFT JOIN business_accounts oba ON oba.id=op.author_business_account_id
       LEFT JOIN social_business_profiles obp ON obp.business_account_id=op.author_business_account_id
       WHERE p.is_hidden=false AND ($2::uuid IS NULL OR p.community_id=$2)
         AND ($5::uuid IS NULL OR p.author_merchant_id=$5) AND ($6::uuid IS NULL OR p.author_business_account_id=$6)
         AND ($8::uuid IS NULL OR (p.author_user_id=$8 AND p.author_merchant_id IS NULL AND p.author_business_account_id IS NULL))
         AND ((p.author_user_id=$1 AND p.author_merchant_id IS NULL AND p.author_business_account_id IS NULL) OR p.visibility<>'private' OR $7::boolean)
         AND (p.author_user_id=$1 OR $7::boolean OR p.author_merchant_id IS NOT NULL OR p.author_business_account_id IS NOT NULL OR COALESCE(sp.visibility,'public')='public' OR EXISTS (
           SELECT 1 FROM social_follows f WHERE f.follower_user_id=$1 AND f.following_user_id=p.author_user_id AND f.status='accepted'))
         AND (p.author_user_id=$1 OR p.visibility='public' OR $7::boolean OR
           (p.author_merchant_id IS NOT NULL AND EXISTS (SELECT 1 FROM social_entity_follows f WHERE f.follower_user_id=$1 AND f.merchant_id=p.author_merchant_id AND f.status='accepted')) OR
           (p.author_business_account_id IS NOT NULL AND EXISTS (SELECT 1 FROM social_entity_follows f WHERE f.follower_user_id=$1 AND f.business_account_id=p.author_business_account_id AND f.status='accepted')) OR
           (p.author_merchant_id IS NULL AND p.author_business_account_id IS NULL AND EXISTS (SELECT 1 FROM social_follows f WHERE f.follower_user_id=$1 AND f.following_user_id=p.author_user_id AND f.status='accepted')))
         AND (p.author_merchant_id IS NULL OR $7::boolean OR COALESCE(mp.visibility,'public')='public' OR EXISTS (
           SELECT 1 FROM social_entity_follows f WHERE f.follower_user_id=$1 AND f.merchant_id=p.author_merchant_id AND f.status='accepted'))
         AND (p.author_business_account_id IS NULL OR $7::boolean OR COALESCE(bp.visibility,'public')='public' OR EXISTS (
           SELECT 1 FROM social_entity_follows f WHERE f.follower_user_id=$1 AND f.business_account_id=p.author_business_account_id AND f.status='accepted'))
         AND (p.community_id IS NULL OR c.visibility='public' OR EXISTS (
           SELECT 1 FROM social_community_members cm WHERE cm.community_id=p.community_id AND cm.user_id=$1 AND cm.status='active'))
          AND NOT EXISTS (SELECT 1 FROM social_blocks b WHERE (b.blocker_user_id=p.author_user_id AND b.blocked_user_id=$1) OR (b.blocker_user_id=$1 AND b.blocked_user_id=p.author_user_id))
                  ${cursorFilter}${searchFilter}${trendingFilter}
         ORDER BY ${trending ? `${engagement} DESC,` : ''}p.created_at DESC,p.id DESC LIMIT $3 OFFSET $4`, params
    );
    const lastRow = result.rows[result.rows.length - 1];
    const value: SocialFeedResult = {
      items: result.rows.map((row) => this.mapPostRow(row)),
      nextCursor: lastRow ? encodeKeysetCursor(lastRow) : null
    };
    if (cacheKey && this.redis) void this.redis.setJson(cacheKey, value, READ_CACHE_TTL_SECONDS);
    return value;
  }

  async entityFeed(userId: string, entity: Readonly<{ merchantId?: string; businessAccountId?: string }>, limit: number, offset: number, cursor?: string) {
    if (Number(Boolean(entity.merchantId)) + Number(Boolean(entity.businessAccountId)) !== 1) throw new BadRequestException("Choose one business profile.");
    if (entity.merchantId) await this.requireMerchantManager(userId,entity.merchantId);
    if (entity.businessAccountId) await this.requireBusinessAdministrator(userId,entity.businessAccountId);
    return this.feed(userId,limit,offset,undefined,entity,true,undefined,cursor);
  }

  async publicEntityFeed(userId: string, entity: Readonly<{ merchantId?: string; businessAccountId?: string }>, limit: number, offset: number, cursor?: string) {
    if (Number(Boolean(entity.merchantId)) + Number(Boolean(entity.businessAccountId)) !== 1) throw new BadRequestException("Choose one business profile.");
    return this.feed(userId,limit,offset,undefined,entity,false,undefined,cursor);
  }

  async publicMerchantStorefrontFeed(merchantId: string, limit: number, offset: number, cursorValue?: string) {
    const version = await this.feedVersion();
    const cacheKey = `social:public-merchant:v${version}:${cacheKeyPart({ merchantId, limit, offset, cursor: cursorValue ?? null })}`;
    if (this.redis) {
      const cached = await this.redis.getJson<SocialFeedResult>(cacheKey);
      if (cached !== null) return cached;
    }
    const cursor = decodeKeysetCursor(cursorValue);
    const params: unknown[] = [merchantId];
    let cursorFilter = "";
    if (cursor) {
      const timeParam = params.length + 1;
      const idParam = params.length + 2;
      params.push(cursor.createdAt, cursor.id);
      cursorFilter = ` AND (p.created_at < $${timeParam}::timestamptz OR (p.created_at = $${timeParam}::timestamptz AND p.id < $${idParam}::uuid))`;
    }
    params.push(Math.min(Math.max(limit, 1), 30), cursor ? 0 : Math.max(offset, 0));
    const limitParam = cursor ? 4 : 2;
    const offsetParam = cursor ? 5 : 3;
    const result = await this.database.query<Record<string, unknown>>(
      `SELECT p.id,p.body,p.created_at,p.edited_at,m.display_name AS merchant_name,m.logo_url,m.cover_image_url,
         (SELECT count(*)::text FROM social_post_likes l WHERE l.post_id=p.id) AS like_count,
         (SELECT count(*)::text FROM social_post_comments c WHERE c.post_id=p.id AND c.deleted_at IS NULL AND c.is_hidden=false) AS comment_count,
         (SELECT count(DISTINCT s.user_id)::text FROM social_post_shares s WHERE s.post_id=p.id) AS share_count,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('id',u.id,'contentType',u.content_type,'url',COALESCE(u.media_url,'/v1/social/public/media/'||u.id),'width',u.width,'height',u.height,'thumbnailUrl',u.thumbnail_url,'hlsUrl',u.hls_url) ORDER BY pm.sort_order)
           FROM social_post_media pm JOIN social_media_uploads u ON u.id=pm.upload_id AND u.status='attached' WHERE pm.post_id=p.id),'[]'::jsonb) AS media,
         p.product_id,pr.display_name AS product_name,pr.base_price_minor::text AS product_price_minor,pr.currency,pr.merchant_id AS product_merchant_id,
         COALESCE((SELECT pi.image_url FROM product_images pi WHERE pi.product_id=pr.id ORDER BY pi.is_primary DESC,pi.sort_order,pi.created_at LIMIT 1),pr.image_url) AS product_image_url,
         p.promotion_id,promo.display_name AS promotion_name,promo.code AS promotion_code
       FROM social_posts p
       JOIN merchants m ON m.id=p.author_merchant_id AND m.status='active' AND m.storefront_enabled=true
       LEFT JOIN products pr ON pr.id=p.product_id
       LEFT JOIN promotions promo ON promo.id=p.promotion_id
       WHERE p.author_merchant_id=$1 AND p.visibility='public' AND p.is_hidden=false ${cursorFilter}
       ORDER BY p.created_at DESC,p.id DESC LIMIT $${limitParam} OFFSET $${offsetParam}`,
      params
    );
    const lastRow = result.rows[result.rows.length - 1];
    const value: SocialFeedResult = { items: result.rows.map((row) => ({
      id: row.id,
      body: row.body,
      createdAt: (row.created_at as Date).toISOString(),
      editedAt: row.edited_at ? (row.edited_at as Date).toISOString() : null,
      authorName: row.merchant_name,
      authorType: "merchant",
      authorAvatarUrl: row.logo_url,
      likeCount: Number(row.like_count ?? 0),
      commentCount: Number(row.comment_count ?? 0),
      shareCount: Number(row.share_count ?? 0),
      media: enrichMediaList(row.media),
      product: row.product_id ? { id: row.product_id, name: row.product_name, imageUrl: row.product_image_url, priceMinor: Number(row.product_price_minor), currency: row.currency, merchantId: row.product_merchant_id, merchantName: row.merchant_name } : null,
      promotion: row.promotion_id ? { id: row.promotion_id, name: row.promotion_name, code: row.promotion_code, imageUrl: row.cover_image_url, merchantName: row.merchant_name } : null
    })), nextCursor: lastRow ? encodeKeysetCursor(lastRow) : null };
    if (this.redis) void this.redis.setJson(cacheKey, value, READ_CACHE_TTL_SECONDS);
    return value;
  }

  async publicPost(postId: string): Promise<Record<string, unknown>> {
    const result = await this.database.query<Record<string, unknown>>(
      `SELECT p.id,p.author_user_id,p.body,p.visibility,p.created_at,p.edited_at,p.repost_of_post_id,
         COALESCE(m.display_name,ba.display_name,u.display_name) AS author_name,
         COALESCE(mp.handle,bp.handle,sp.handle) AS handle,
         CASE WHEN p.author_merchant_id IS NOT NULL THEN 'merchant' WHEN p.author_business_account_id IS NOT NULL THEN 'business' ELSE 'user' END AS author_type,
         COALESCE(p.author_merchant_id,p.author_business_account_id,p.author_user_id) AS author_entity_id,
         CASE WHEN p.author_merchant_id IS NOT NULL THEN m.logo_url WHEN p.author_business_account_id IS NOT NULL THEN NULL ELSE COALESCE(sp.avatar_url,u.avatar_url) END AS author_avatar_url,
         CASE WHEN p.author_merchant_id IS NOT NULL THEN COALESCE(mp.visibility,'public') WHEN p.author_business_account_id IS NOT NULL THEN COALESCE(bp.visibility,'public') ELSE COALESCE(sp.visibility,'public') END AS author_visibility,
         CASE WHEN p.author_merchant_id IS NOT NULL THEN (SELECT count(*)::text FROM social_entity_follows af WHERE af.merchant_id=p.author_merchant_id AND af.status='accepted')
              WHEN p.author_business_account_id IS NOT NULL THEN (SELECT count(*)::text FROM social_entity_follows af WHERE af.business_account_id=p.author_business_account_id AND af.status='accepted')
              ELSE (SELECT count(*)::text FROM social_follows af WHERE af.following_user_id=p.author_user_id AND af.status='accepted') END AS author_follower_count,
         false AS can_delete,false AS author_is_following,NULL::text AS author_follow_status,
         p.product_id,pr.display_name AS product_name,pr.base_price_minor::text AS product_price_minor,pr.currency,
         COALESCE((SELECT pi.image_url FROM product_images pi WHERE pi.product_id=pr.id ORDER BY pi.is_primary DESC,pi.sort_order,pi.created_at LIMIT 1),pr.image_url) AS product_image_url,
         COALESCE(p.author_merchant_id,pr.merchant_id) AS merchant_id,COALESCE(m.display_name,pm.display_name) AS merchant_name,
         COALESCE(m.cover_image_url,pm.cover_image_url) AS merchant_cover_image_url,
         p.promotion_id,promo.display_name AS promotion_name,promo.code AS promotion_code,
         p.community_id,c.name AS community_name,
         (SELECT count(*)::text FROM social_post_likes l WHERE l.post_id=p.id) AS like_count,
         (SELECT count(*)::text FROM social_post_comments co WHERE co.post_id=p.id AND co.deleted_at IS NULL AND co.is_hidden=false) AS comment_count,
         (SELECT count(DISTINCT sh.user_id)::text FROM social_post_shares sh WHERE sh.post_id=p.id) AS share_count,
         (SELECT count(*)::text FROM social_posts rp WHERE rp.repost_of_post_id=p.id AND rp.is_hidden=false) AS repost_count,
         false AS viewer_liked,false AS viewer_bookmarked,false AS viewer_reposted,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('id',mu.id,'contentType',mu.content_type,'url',COALESCE(mu.media_url,'/v1/social/public/media/'||mu.id),'sizeBytes',mu.size_bytes,'width',mu.width,'height',mu.height,'thumbnailUrl',mu.thumbnail_url,'hlsUrl',mu.hls_url) ORDER BY pm.sort_order)
                   FROM social_post_media pm JOIN social_media_uploads mu ON mu.id=pm.upload_id WHERE pm.post_id=p.id),'[]'::jsonb) AS media
       FROM social_posts p JOIN users u ON u.id=p.author_user_id
       LEFT JOIN social_profiles sp ON sp.user_id=p.author_user_id
       LEFT JOIN merchants m ON m.id=p.author_merchant_id
       LEFT JOIN social_merchant_profiles mp ON mp.merchant_id=p.author_merchant_id
       LEFT JOIN business_accounts ba ON ba.id=p.author_business_account_id
       LEFT JOIN social_business_profiles bp ON bp.business_account_id=p.author_business_account_id
       LEFT JOIN products pr ON pr.id=p.product_id
       LEFT JOIN merchants pm ON pm.id=pr.merchant_id
       LEFT JOIN promotions promo ON promo.id=p.promotion_id
       LEFT JOIN social_communities c ON c.id=p.community_id
       WHERE p.id=$1 AND p.is_hidden=false AND p.visibility='public'
         AND (p.author_merchant_id IS NULL OR (m.status='active' AND COALESCE(mp.visibility,'public')='public'))
         AND (p.author_business_account_id IS NULL OR (ba.status='active' AND COALESCE(bp.visibility,'public')='public'))
         AND (p.author_merchant_id IS NOT NULL OR p.author_business_account_id IS NOT NULL OR COALESCE(sp.visibility,'public')='public')
         AND (p.community_id IS NULL OR c.visibility='public')`, [postId]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Post not found.");
    const post = this.mapPostRow(row);
    const originalId = typeof row.repost_of_post_id === "string" ? row.repost_of_post_id : null;
    if (!originalId) return post;
    const original = await this.publicPostOriginal(originalId);
    return { ...post, repostOf: original };
  }

  private async publicPostOriginal(postId: string) {
    const result = await this.database.query<Record<string, unknown>>(
      `SELECT op.id,op.body,op.created_at,op.author_user_id,
         COALESCE(op.author_merchant_id,op.author_business_account_id,op.author_user_id) AS author_entity_id,
         COALESCE(om.display_name,oba.display_name,ou.display_name) AS author_name,
         CASE WHEN op.author_merchant_id IS NOT NULL THEN om.logo_url WHEN op.author_business_account_id IS NOT NULL THEN NULL ELSE COALESCE(osp.avatar_url,ou.avatar_url) END AS author_avatar_url,
         COALESCE(omp.handle,obp.handle,osp.handle) AS handle,
         CASE WHEN op.author_merchant_id IS NOT NULL THEN 'merchant' WHEN op.author_business_account_id IS NOT NULL THEN 'business' ELSE 'user' END AS author_type,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('id',omu.id,'contentType',omu.content_type,'url',COALESCE(omu.media_url,'/v1/social/public/media/'||omu.id),'sizeBytes',omu.size_bytes,'width',omu.width,'height',omu.height,'thumbnailUrl',omu.thumbnail_url,'hlsUrl',omu.hls_url) ORDER BY opm.sort_order)
                   FROM social_post_media opm JOIN social_media_uploads omu ON omu.id=opm.upload_id WHERE opm.post_id=op.id),'[]'::jsonb) AS media
       FROM social_posts op JOIN users ou ON ou.id=op.author_user_id
       LEFT JOIN social_profiles osp ON osp.user_id=op.author_user_id
       LEFT JOIN merchants om ON om.id=op.author_merchant_id
       LEFT JOIN social_merchant_profiles omp ON omp.merchant_id=op.author_merchant_id
       LEFT JOIN business_accounts oba ON oba.id=op.author_business_account_id
       LEFT JOIN social_business_profiles obp ON obp.business_account_id=op.author_business_account_id
       LEFT JOIN social_communities oc ON oc.id=op.community_id
       WHERE op.id=$1 AND op.is_hidden=false AND op.visibility='public'
         AND (op.author_merchant_id IS NULL OR (om.status='active' AND COALESCE(omp.visibility,'public')='public'))
         AND (op.author_business_account_id IS NULL OR (oba.status='active' AND COALESCE(obp.visibility,'public')='public'))
         AND (op.author_merchant_id IS NOT NULL OR op.author_business_account_id IS NOT NULL OR COALESCE(osp.visibility,'public')='public')
         AND (op.community_id IS NULL OR oc.visibility='public')`, [postId]
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      body: row.body,
      createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at ?? ""),
      authorUserId: row.author_user_id,
      authorEntityId: row.author_entity_id,
      authorAvatarUrl: row.author_avatar_url,
      authorName: row.author_name,
      authorHandle: row.handle,
      authorType: row.author_type,
      media: enrichMediaList(row.media)
    };
  }

  async userProfileFeed(viewerId: string, authorUserId: string, limit: number, offset: number, cursor?: string) {
    await this.userProfile(viewerId,authorUserId);
    return this.feed(viewerId,limit,offset,undefined,undefined,false,authorUserId,cursor);
  }

  async like(userId: string, postId: string, liked: boolean) {
    const result = await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      const post = await this.requirePostVisible(userId, postId, query);
      let changed = false;
      if (liked) {
        const inserted = await query("INSERT INTO social_post_likes (post_id,user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING post_id", [postId, userId]);
        changed = (inserted.rowCount ?? 0) > 0;
        if (changed && post.author_user_id !== userId) await this.notifyUser(post.author_user_id, "social.like", "Post liked", "Someone liked your post.", { postId }, client);
      } else {
        const deleted = await query("DELETE FROM social_post_likes WHERE post_id=$1 AND user_id=$2 RETURNING post_id", [postId, userId]);
        changed = (deleted.rowCount ?? 0) > 0;
      }
      const count = await query<{ c: string }>("SELECT count(*)::text c FROM social_post_likes WHERE post_id=$1", [postId]);
      const viewer = await query<{ liked: boolean }>("SELECT EXISTS(SELECT 1 FROM social_post_likes WHERE post_id=$1 AND user_id=$2) AS liked", [postId, userId]);
      return { changed, likeCount: Number(count.rows[0]?.c ?? 0), viewerLiked: Boolean(viewer.rows[0]?.liked) };
    });
    if (result.changed) {
      await this.invalidateFeedCache();
      this.publishRealtime({ type: "post.stats", postId, actorUserId: userId, likeCount: result.likeCount });
    }
    return { liked: result.viewerLiked, likeCount: result.likeCount };
  }

  async editPost(userId: string, postId: string, input: Readonly<{ body?: string | null; visibility?: "public" | "followers" | "private" }>, requestId: string | null) {
    const body = clean(input.body);
    if (body && body.length > 2000) throw new BadRequestException("Post text must be at most 2,000 characters.");
    const result = await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      const existing = await query<{ author_user_id: string; author_merchant_id: string | null; author_business_account_id: string | null; is_hidden: boolean }>(
        "SELECT author_user_id,author_merchant_id,author_business_account_id,is_hidden FROM social_posts WHERE id=$1 FOR UPDATE", [postId]
      );
      const post = existing.rows[0];
      if (!post || post.is_hidden) throw new NotFoundException("Post not found.");
      if (post.author_merchant_id) await this.requireMerchantManager(userId, post.author_merchant_id, query);
      else if (post.author_business_account_id) await this.requireBusinessAdministrator(userId, post.author_business_account_id, query);
      else if (post.author_user_id !== userId) throw new ForbiddenException("Only the person who published this post can edit it.");
      const updated = await query<{ id: string; body: string | null; visibility: string; edited_at: Date | null }>(
        `UPDATE social_posts SET body=CASE WHEN $2::boolean THEN $3 ELSE body END,
           visibility=COALESCE($4,visibility), edited_at=now(), updated_at=now() WHERE id=$1
         RETURNING id,body,visibility,edited_at`,
        [postId, input.body !== undefined, body, input.visibility ?? null]
      );
      const row = updated.rows[0];
      if (!row) throw new NotFoundException("Post not found.");
      await this.audit.record({ actorUserId: userId, action: "social.post_edited", entityType: "social_post", entityId: postId, requestId, metadata: { visibility: row.visibility } }, client);
      return { id: row.id, body: row.body, visibility: row.visibility, editedAt: row.edited_at?.toISOString() ?? null };
    });
    await this.invalidateFeedCache();
    this.publishRealtime({ type: "post.updated", postId, actorUserId: userId });
    return result;
  }

  async bookmark(userId: string, postId: string, bookmarked: boolean) {
    const changed = await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      await this.requirePostVisible(userId, postId, query);
      if (bookmarked) {
        const r = await query("INSERT INTO social_post_bookmarks (post_id,user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING post_id", [postId,userId]);
        return (r.rowCount ?? 0) > 0;
      }
      const r = await query("DELETE FROM social_post_bookmarks WHERE post_id=$1 AND user_id=$2 RETURNING post_id", [postId,userId]);
      return (r.rowCount ?? 0) > 0;
    });
    if (changed) {
      await this.invalidateFeedCache();
      this.publishRealtime({ type: "post.stats", postId, actorUserId: userId });
    }
    return { bookmarked };
  }

  async bookmarks(userId: string, limit: number, offset: number) {
    const lim = Math.min(Math.max(limit,1),50); const off = Math.max(offset,0);
    const ids = await this.database.query<{ post_id: string }>(
      `SELECT b.post_id FROM social_post_bookmarks b
       JOIN social_posts p ON p.id=b.post_id AND p.is_hidden=false
       WHERE b.user_id=$1 ORDER BY b.created_at DESC LIMIT $2 OFFSET $3`, [userId,lim,off]
    );
    return this.feedByIds(userId, ids.rows.map((row) => row.post_id));
  }

  async getPost(userId: string, postId: string): Promise<Record<string, unknown>> {
    const feed = await this.feedByIds(userId, [postId]);
    const post = feed.items[0];
    if (!post) throw new NotFoundException("Post not found.");
    return post;
  }

  private async feedByIds(userId: string, ids: string[]) {
    if (ids.length === 0) return { items: [] as Record<string, unknown>[] };
    const result = await this.database.query<Record<string, unknown>>(
      `SELECT p.id,p.author_user_id,
         ((p.author_merchant_id IS NULL AND p.author_business_account_id IS NULL AND p.author_user_id=$1)
          OR (p.author_merchant_id IS NOT NULL AND EXISTS (SELECT 1 FROM merchant_members mm WHERE mm.user_id=$1 AND mm.merchant_id=p.author_merchant_id AND mm.is_active=true AND (mm.role='owner' OR mm.permissions @> ARRAY['social:manage']::text[])))
          OR (p.author_business_account_id IS NOT NULL AND EXISTS (SELECT 1 FROM business_members bm WHERE bm.user_id=$1 AND bm.business_account_id=p.author_business_account_id AND bm.member_role IN ('owner','admin')))) AS can_delete,
         p.body,p.visibility,p.created_at,p.edited_at,p.repost_of_post_id,
         COALESCE(m.display_name,ba.display_name,u.display_name) AS author_name,
         COALESCE(mp.handle,bp.handle,sp.handle) AS handle,
         CASE WHEN p.author_merchant_id IS NOT NULL THEN 'merchant' WHEN p.author_business_account_id IS NOT NULL THEN 'business' ELSE 'user' END AS author_type,
         COALESCE(p.author_merchant_id,p.author_business_account_id,p.author_user_id) AS author_entity_id,
         CASE WHEN p.author_merchant_id IS NOT NULL THEN m.logo_url WHEN p.author_business_account_id IS NOT NULL THEN NULL ELSE COALESCE(sp.avatar_url,u.avatar_url) END AS author_avatar_url,
         CASE WHEN p.author_merchant_id IS NOT NULL THEN COALESCE(mp.visibility,'public') WHEN p.author_business_account_id IS NOT NULL THEN COALESCE(bp.visibility,'public') ELSE COALESCE(sp.visibility,'public') END AS author_visibility,
         CASE WHEN p.author_merchant_id IS NOT NULL THEN (SELECT count(*)::text FROM social_entity_follows af WHERE af.merchant_id=p.author_merchant_id AND af.status='accepted')
              WHEN p.author_business_account_id IS NOT NULL THEN (SELECT count(*)::text FROM social_entity_follows af WHERE af.business_account_id=p.author_business_account_id AND af.status='accepted')
              ELSE (SELECT count(*)::text FROM social_follows af WHERE af.following_user_id=p.author_user_id AND af.status='accepted') END AS author_follower_count,
         CASE WHEN p.author_merchant_id IS NOT NULL THEN EXISTS (SELECT 1 FROM social_entity_follows af WHERE af.follower_user_id=$1 AND af.merchant_id=p.author_merchant_id AND af.status='accepted')
              WHEN p.author_business_account_id IS NOT NULL THEN EXISTS (SELECT 1 FROM social_entity_follows af WHERE af.follower_user_id=$1 AND af.business_account_id=p.author_business_account_id AND af.status='accepted')
              ELSE EXISTS (SELECT 1 FROM social_follows af WHERE af.follower_user_id=$1 AND af.following_user_id=p.author_user_id AND af.status='accepted') END AS author_is_following,
         CASE WHEN p.author_merchant_id IS NOT NULL THEN (SELECT af.status FROM social_entity_follows af WHERE af.follower_user_id=$1 AND af.merchant_id=p.author_merchant_id)
              WHEN p.author_business_account_id IS NOT NULL THEN (SELECT af.status FROM social_entity_follows af WHERE af.follower_user_id=$1 AND af.business_account_id=p.author_business_account_id)
              ELSE (SELECT af.status FROM social_follows af WHERE af.follower_user_id=$1 AND af.following_user_id=p.author_user_id) END AS author_follow_status,
         p.product_id,pr.display_name AS product_name,pr.base_price_minor::text AS product_price_minor,pr.currency,
         COALESCE((SELECT pi.image_url FROM product_images pi WHERE pi.product_id=pr.id ORDER BY pi.is_primary DESC,pi.sort_order,pi.created_at LIMIT 1),pr.image_url) AS product_image_url,
         COALESCE(p.author_merchant_id,pr.merchant_id) AS merchant_id,COALESCE(m.display_name,pm.display_name) AS merchant_name,
         COALESCE(m.cover_image_url,pm.cover_image_url) AS merchant_cover_image_url,
         p.promotion_id,promo.display_name AS promotion_name,promo.code AS promotion_code,
         p.community_id,c.name AS community_name,
         (SELECT count(*)::text FROM social_post_likes l WHERE l.post_id=p.id) AS like_count,
         (SELECT count(*)::text FROM social_post_comments co WHERE co.post_id=p.id AND co.deleted_at IS NULL AND co.is_hidden=false) AS comment_count,
         (SELECT count(DISTINCT sh.user_id)::text FROM social_post_shares sh WHERE sh.post_id=p.id) AS share_count,
         (SELECT count(*)::text FROM social_posts rp WHERE rp.repost_of_post_id=p.id AND rp.is_hidden=false) AS repost_count,
         EXISTS (SELECT 1 FROM social_post_likes l WHERE l.post_id=p.id AND l.user_id=$1) AS viewer_liked,
         EXISTS (SELECT 1 FROM social_post_bookmarks b WHERE b.post_id=p.id AND b.user_id=$1) AS viewer_bookmarked,
         EXISTS (SELECT 1 FROM social_posts rp WHERE rp.repost_of_post_id=p.id AND rp.author_user_id=$1 AND rp.author_merchant_id IS NULL AND rp.author_business_account_id IS NULL AND rp.is_hidden=false) AS viewer_reposted,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('id',mu.id,'contentType',mu.content_type,'url',COALESCE(mu.media_url,'/v1/social/media/'||mu.id),'sizeBytes',mu.size_bytes,'width',mu.width,'height',mu.height,'thumbnailUrl',mu.thumbnail_url,'hlsUrl',mu.hls_url) ORDER BY pm.sort_order)
                   FROM social_post_media pm JOIN social_media_uploads mu ON mu.id=pm.upload_id WHERE pm.post_id=p.id),'[]'::jsonb) AS media,
         op.id AS original_id, op.body AS original_body, op.created_at AS original_created_at,
         op.author_user_id AS original_author_user_id, COALESCE(op.author_merchant_id,op.author_business_account_id,op.author_user_id) AS original_author_entity_id,
         COALESCE(om.display_name,oba.display_name,ou.display_name) AS original_author_name,
         CASE WHEN op.author_merchant_id IS NOT NULL THEN om.logo_url WHEN op.author_business_account_id IS NOT NULL THEN NULL ELSE COALESCE(osp.avatar_url,ou.avatar_url) END AS original_author_avatar_url,
         COALESCE(omp.handle,obp.handle,osp.handle) AS original_handle,
         CASE WHEN op.author_merchant_id IS NOT NULL THEN 'merchant' WHEN op.author_business_account_id IS NOT NULL THEN 'business' ELSE 'user' END AS original_author_type,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('id',omu.id,'contentType',omu.content_type,'url',COALESCE(omu.media_url,'/v1/social/media/'||omu.id),'sizeBytes',omu.size_bytes,'width',omu.width,'height',omu.height,'thumbnailUrl',omu.thumbnail_url,'hlsUrl',omu.hls_url) ORDER BY opm.sort_order)
                   FROM social_post_media opm JOIN social_media_uploads omu ON omu.id=opm.upload_id WHERE opm.post_id=op.id),'[]'::jsonb) AS original_media
       FROM social_posts p JOIN users u ON u.id=p.author_user_id
       LEFT JOIN social_profiles sp ON sp.user_id=p.author_user_id
       LEFT JOIN merchants m ON m.id=p.author_merchant_id
       LEFT JOIN social_merchant_profiles mp ON mp.merchant_id=p.author_merchant_id
       LEFT JOIN business_accounts ba ON ba.id=p.author_business_account_id
       LEFT JOIN social_business_profiles bp ON bp.business_account_id=p.author_business_account_id
       LEFT JOIN products pr ON pr.id=p.product_id
       LEFT JOIN merchants pm ON pm.id=pr.merchant_id
       LEFT JOIN promotions promo ON promo.id=p.promotion_id
       LEFT JOIN social_communities c ON c.id=p.community_id
       LEFT JOIN social_posts op ON op.id=p.repost_of_post_id AND op.is_hidden=false
       LEFT JOIN users ou ON ou.id=op.author_user_id
       LEFT JOIN social_profiles osp ON osp.user_id=op.author_user_id
       LEFT JOIN merchants om ON om.id=op.author_merchant_id
       LEFT JOIN social_merchant_profiles omp ON omp.merchant_id=op.author_merchant_id
       LEFT JOIN business_accounts oba ON oba.id=op.author_business_account_id
       LEFT JOIN social_business_profiles obp ON obp.business_account_id=op.author_business_account_id
       WHERE p.id = ANY($2::uuid[]) AND p.is_hidden=false
         AND (p.author_user_id=$1 OR p.author_merchant_id IS NOT NULL OR p.author_business_account_id IS NOT NULL OR COALESCE(sp.visibility,'public')='public' OR EXISTS (SELECT 1 FROM social_follows f WHERE f.follower_user_id=$1 AND f.following_user_id=p.author_user_id AND f.status='accepted'))
         AND (p.author_user_id=$1 OR p.visibility='public' OR (p.author_merchant_id IS NOT NULL AND EXISTS (SELECT 1 FROM social_entity_follows f WHERE f.follower_user_id=$1 AND f.merchant_id=p.author_merchant_id AND f.status='accepted')) OR (p.author_business_account_id IS NOT NULL AND EXISTS (SELECT 1 FROM social_entity_follows f WHERE f.follower_user_id=$1 AND f.business_account_id=p.author_business_account_id AND f.status='accepted')) OR (p.author_merchant_id IS NULL AND p.author_business_account_id IS NULL AND EXISTS (SELECT 1 FROM social_follows f WHERE f.follower_user_id=$1 AND f.following_user_id=p.author_user_id AND f.status='accepted')))
         AND (p.author_merchant_id IS NULL OR COALESCE(mp.visibility,'public')='public' OR EXISTS (SELECT 1 FROM social_entity_follows f WHERE f.follower_user_id=$1 AND f.merchant_id=p.author_merchant_id AND f.status='accepted'))
         AND (p.author_business_account_id IS NULL OR COALESCE(bp.visibility,'public')='public' OR EXISTS (SELECT 1 FROM social_entity_follows f WHERE f.follower_user_id=$1 AND f.business_account_id=p.author_business_account_id AND f.status='accepted'))
         AND (p.community_id IS NULL OR c.visibility='public' OR EXISTS (SELECT 1 FROM social_community_members cm WHERE cm.community_id=p.community_id AND cm.user_id=$1 AND cm.status='active'))
         AND NOT EXISTS (SELECT 1 FROM social_blocks b WHERE (b.blocker_user_id=p.author_user_id AND b.blocked_user_id=$1) OR (b.blocker_user_id=$1 AND b.blocked_user_id=p.author_user_id))
       ORDER BY array_position($2::uuid[], p.id)`,
      [userId, ids]
    );
    return { items: result.rows.map((row) => this.mapPostRow(row)) };
  }

  private mapPostRow(row: Record<string, unknown>) {
    const toIso = (value: unknown): string | null => {
      if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
      if (typeof value === "string" || typeof value === "number") {
        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? null : date.toISOString();
      }
      return null;
    };
    const createdAt = toIso(row.created_at) ?? new Date().toISOString();
    return {
      id: row.id, authorUserId: row.author_user_id, canDelete: Boolean(row.can_delete), authorType: row.author_type, authorEntityId: row.author_entity_id,
      authorName: row.author_name, authorHandle: row.handle, authorAvatarUrl: row.author_avatar_url, authorVisibility: row.author_visibility,
      authorFollowerCount: Number(row.author_follower_count ?? 0), authorIsFollowing: Boolean(row.author_is_following), authorFollowStatus: row.author_follow_status,
      body: row.body, visibility: row.visibility,
      createdAt, editedAt: toIso(row.edited_at),
      likeCount: Number(row.like_count ?? 0), commentCount: Number(row.comment_count ?? 0), shareCount: Number(row.share_count ?? 0), repostCount: Number(row.repost_count ?? 0),
      viewerLiked: Boolean(row.viewer_liked), viewerBookmarked: Boolean(row.viewer_bookmarked), viewerReposted: Boolean(row.viewer_reposted), media: enrichMediaList(row.media),
      product: row.product_id ? { id: row.product_id, name: row.product_name, imageUrl: row.product_image_url, priceMinor: Number(row.product_price_minor ?? 0), currency: row.currency, merchantId: row.merchant_id, merchantName: row.merchant_name } : null,
      promotion: row.promotion_id ? { id: row.promotion_id, name: row.promotion_name, code: row.promotion_code, imageUrl: row.merchant_cover_image_url, merchantName: row.merchant_name } : null,
      community: row.community_id ? { id: row.community_id, name: row.community_name } : null,
      repostOf: row.original_id ? { id: row.original_id, body: row.original_body, createdAt: toIso(row.original_created_at), authorUserId: row.original_author_user_id, authorEntityId: row.original_author_entity_id, authorAvatarUrl: row.original_author_avatar_url, authorName: row.original_author_name, authorHandle: row.original_handle, authorType: row.original_author_type, media: enrichMediaList(row.original_media) } : null
    };
  }

  async repost(userId: string, postId: string, caption: string | undefined, requestId: string | null) {
    const created = await this.createPost(userId, { body: clean(caption), repostOfPostId: postId, visibility: "public" }, requestId);
    const count = await this.database.query<{ c: string }>("SELECT count(*)::text c FROM social_posts WHERE repost_of_post_id=$1 AND is_hidden=false", [postId]);
    const repostCount = Number(count.rows[0]?.c ?? 0);
    this.publishRealtime({ type: "post.stats", postId, actorUserId: userId, repostCount, viewerReposted: true });
    return { ...created, reposted: true, repostCount };
  }

  async unrepost(userId: string, postId: string) {
    const result = await this.database.query(
      `UPDATE social_posts SET is_hidden=true, hidden_reason='Repost removed by author', updated_at=now()
       WHERE repost_of_post_id=$1 AND author_user_id=$2 AND author_merchant_id IS NULL AND author_business_account_id IS NULL AND is_hidden=false
       RETURNING id`, [postId, userId]
    );
    if (result.rowCount === 0) throw new NotFoundException("Repost not found.");
    await this.invalidateFeedCache();
    const count = await this.database.query<{ c: string }>("SELECT count(*)::text c FROM social_posts WHERE repost_of_post_id=$1 AND is_hidden=false", [postId]);
    const repostCount = Number(count.rows[0]?.c ?? 0);
    this.publishRealtime({ type: "post.stats", postId, actorUserId: userId, repostCount, viewerReposted: false });
    return { reposted: false, repostCount };
  }

  async comments(userId: string, postId: string, limit: number, offset: number) {
    await this.requirePostVisible(userId, postId);
    const lim = Math.min(Math.max(limit, 1), 100); const off = Math.max(offset, 0);
    const result = await this.database.query<Record<string, unknown>>(
      `SELECT c.id,c.author_user_id,c.parent_comment_id,c.body,c.created_at,c.edited_at,u.display_name,sp.handle,COALESCE(sp.avatar_url,u.avatar_url) AS avatar_url,
          (SELECT json_agg(json_build_object('id',mu.id,'contentType',mu.content_type,'url',COALESCE(mu.media_url,'/v1/social/media/'||mu.id),'sizeBytes',mu.size_bytes,'fileName',mu.file_name) ORDER BY cm.sort_order)
             FROM social_comment_media cm JOIN social_media_uploads mu ON mu.id=cm.upload_id WHERE cm.comment_id=c.id) AS media,
          (SELECT count(*)::text FROM social_comment_reactions r WHERE r.comment_id=c.id) AS reaction_count,
          EXISTS (SELECT 1 FROM social_comment_reactions r WHERE r.comment_id=c.id AND r.user_id=$2) AS viewer_reacted
       FROM social_post_comments c
       JOIN users u ON u.id=c.author_user_id LEFT JOIN social_profiles sp ON sp.user_id=u.id
       WHERE c.post_id=$1 AND c.deleted_at IS NULL AND c.is_hidden=false
         AND NOT EXISTS (SELECT 1 FROM social_blocks b WHERE (b.blocker_user_id=$2 AND b.blocked_user_id=c.author_user_id) OR (b.blocker_user_id=c.author_user_id AND b.blocked_user_id=$2))
       ORDER BY COALESCE(c.parent_comment_id,c.id), c.created_at ASC,c.id ASC LIMIT $3 OFFSET $4`, [postId,userId,lim,off]
    );
    return { items: result.rows.map((row) => ({ id: row.id, postId, authorUserId: row.author_user_id, authorName: row.display_name, authorHandle: row.handle, authorAvatarUrl: row.avatar_url, body: row.body, parentCommentId: row.parent_comment_id, createdAt: new Date(row.created_at as string | Date).toISOString(), editedAt: row.edited_at ? new Date(row.edited_at as string | Date).toISOString() : null, reactionCount: Number(row.reaction_count), viewerReacted: Boolean(row.viewer_reacted), media: row.media ?? [] })) };
  }

  async comment(userId: string, postId: string, body: string, parentCommentId: string | null, requestId: string | null, mediaUploadIds: string[] = []) {
    const text = body.trim();
    const mediaIds = Array.from(new Set((mediaUploadIds ?? []).filter(Boolean)));
    if (text.length > 2000) throw new BadRequestException("Comment must be 1?2,000 characters.");
    if (text.length < 1 && mediaIds.length === 0) throw new BadRequestException("Comment must include text or a voice/media attachment.");
    if (mediaIds.length > 1) throw new BadRequestException("A comment can include one attachment.");
    const result = await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      const post = await this.requirePostVisible(userId, postId, query);
      let parentId = parentCommentId;
      if (parentId) {
        const parent = await query<{ id: string; post_id: string; parent_comment_id: string | null }>("SELECT id,post_id,parent_comment_id FROM social_post_comments WHERE id=$1 AND deleted_at IS NULL AND is_hidden=false", [parentId]);
        const parentRow = parent.rows[0];
        if (!parentRow || parentRow.post_id !== postId) throw new NotFoundException("Parent comment not found.");
        if (parentRow.parent_comment_id) parentId = parentRow.parent_comment_id;
      }
      let media: Array<{ id: string; contentType: string; url: string; sizeBytes: number; fileName: string }> = [];
      if (mediaIds.length) {
        const uploads = await query<{ id: string; content_type: string; size_bytes: number; file_name: string; media_url: string | null }>(
          "SELECT id,content_type,size_bytes,file_name,media_url FROM social_media_uploads WHERE id=ANY($1::uuid[]) AND owner_user_id=$2 AND status='ready' AND expires_at>now() FOR UPDATE",
          [mediaIds, userId]
        );
        if (uploads.rows.length !== mediaIds.length) throw new ForbiddenException("One or more media uploads are invalid or expired.");
        media = uploads.rows.map((row) => ({
          id: row.id,
          contentType: row.content_type,
          url: row.media_url ?? `/v1/social/media/${row.id}`,
          sizeBytes: Number(row.size_bytes),
          fileName: row.file_name
        }));
      }
      const inserted = await query<{ id: string; created_at: Date }>("INSERT INTO social_post_comments (post_id,author_user_id,parent_comment_id,body) VALUES ($1,$2,$3,$4) RETURNING id,created_at", [postId, userId, parentId, text]);
      const row = inserted.rows[0];
      if (!row) throw new Error("Comment could not be created.");
      for (const [sortOrder, mediaRow] of media.entries()) {
        await query("INSERT INTO social_comment_media (comment_id,upload_id,sort_order) VALUES ($1,$2,$3)", [row.id, mediaRow.id, sortOrder]);
        await query("UPDATE social_media_uploads SET status='attached' WHERE id=$1 AND owner_user_id=$2 AND status='ready'", [mediaRow.id, userId]);
      }
      if (post.author_user_id !== userId) await this.notifyUser(post.author_user_id, "social.comment", "New comment", "Someone commented on your post.", { postId, commentId: row.id }, client);
      await this.audit.record({ actorUserId: userId, action: "social.comment_created", entityType: "social_post_comment", entityId: row.id, requestId, metadata: { postId, parentCommentId: parentId, mediaCount: media.length } }, client);
      const author = await query<{ display_name: string | null; handle: string | null; avatar_url: string | null }>("SELECT u.display_name, sp.handle, COALESCE(sp.avatar_url,u.avatar_url) AS avatar_url FROM users u LEFT JOIN social_profiles sp ON sp.user_id=u.id WHERE u.id=$1", [userId]);
      const a = author.rows[0];
      const count = await query<{ c: string }>("SELECT count(*)::text c FROM social_post_comments WHERE post_id=$1 AND deleted_at IS NULL AND is_hidden=false", [postId]);
      return { id: row.id, createdAt: row.created_at.toISOString(), parentCommentId: parentId, commentCount: Number(count.rows[0]?.c ?? 0), authorName: a?.display_name ?? null, authorHandle: a?.handle ?? null, authorAvatarUrl: a?.avatar_url ?? null, body: text, media };
    });
    await this.invalidateFeedCache();
    this.publishRealtime({ type: "comment.created", postId, actorUserId: userId, comment: { id: result.id, postId, authorUserId: userId, authorName: result.authorName, authorHandle: result.authorHandle, authorAvatarUrl: result.authorAvatarUrl, body: result.body, parentCommentId: result.parentCommentId, createdAt: result.createdAt, editedAt: null, reactionCount: 0, viewerReacted: false, media: result.media } });
    this.publishRealtime({ type: "post.stats", postId, actorUserId: userId, commentCount: result.commentCount });
    return { id: result.id, createdAt: result.createdAt, parentCommentId: result.parentCommentId, media: result.media };
  }

  async editComment(userId: string, commentId: string, body: string, requestId: string | null) {
    const text = body.trim();
    if (text.length < 1 || text.length > 2000) throw new BadRequestException("Comment must be 1?2,000 characters.");
    const result = await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      const updated = await query<{ id: string; post_id: string; edited_at: Date | null }>(
        "UPDATE social_post_comments SET body=$3, edited_at=now(), updated_at=now() WHERE id=$1 AND author_user_id=$2 AND deleted_at IS NULL AND is_hidden=false RETURNING id,post_id,edited_at",
        [commentId, userId, text]
      );
      const row = updated.rows[0];
      if (!row) throw new NotFoundException("Comment not found.");
      await this.audit.record({ actorUserId: userId, action: "social.comment_edited", entityType: "social_post_comment", entityId: commentId, requestId, metadata: {} }, client);
      return { id: row.id, postId: row.post_id, body: text, editedAt: row.edited_at?.toISOString() ?? null };
    });
    this.publishRealtime({ type: "comment.updated", postId: result.postId, actorUserId: userId, commentId: result.id, body: result.body, editedAt: result.editedAt ?? new Date().toISOString() });
    return { id: result.id, body: result.body, editedAt: result.editedAt };
  }

  async reactToComment(userId: string, commentId: string, reaction: "like" | "love" | "care" | "celebrate", liked: boolean) {
    const result = await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      const comment = await query<{ post_id: string }>("SELECT post_id FROM social_post_comments WHERE id=$1 AND deleted_at IS NULL AND is_hidden=false", [commentId]);
      const row = comment.rows[0];
      if (!row) throw new NotFoundException("Comment not found.");
      await this.requirePostVisible(userId, row.post_id, query);
      if (liked) await query("INSERT INTO social_comment_reactions (comment_id,user_id,reaction) VALUES ($1,$2,$3) ON CONFLICT (comment_id,user_id) DO UPDATE SET reaction=EXCLUDED.reaction", [commentId,userId,reaction]);
      else await query("DELETE FROM social_comment_reactions WHERE comment_id=$1 AND user_id=$2", [commentId,userId]);
      const count = await query<{ c: string }>("SELECT count(*)::text c FROM social_comment_reactions WHERE comment_id=$1", [commentId]);
      return { postId: row.post_id, reactionCount: Number(count.rows[0]?.c ?? 0) };
    });
    this.publishRealtime({ type: "comment.reaction", postId: result.postId, actorUserId: userId, commentId, reactionCount: result.reactionCount });
    return { reacted: liked, reaction };
  }

  async deleteComment(userId: string, commentId: string) {
    const result = await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      const deleted = await query<{ id: string; post_id: string }>("UPDATE social_post_comments SET deleted_at=now(),body='[deleted]',updated_at=now() WHERE id=$1 AND author_user_id=$2 AND deleted_at IS NULL RETURNING id,post_id", [commentId, userId]);
      const row = deleted.rows[0];
      if (!row) throw new NotFoundException("Comment not found.");
      await query("DELETE FROM social_comment_media WHERE comment_id=$1", [commentId]);
      const count = await query<{ c: string }>("SELECT count(*)::text c FROM social_post_comments WHERE post_id=$1 AND deleted_at IS NULL AND is_hidden=false", [row.post_id]);
      return { postId: row.post_id, commentCount: Number(count.rows[0]?.c ?? 0) };
    });
    await this.invalidateFeedCache();
    this.publishRealtime({ type: "comment.deleted", postId: result.postId, actorUserId: userId, commentId });
    this.publishRealtime({ type: "post.stats", postId: result.postId, actorUserId: userId, commentCount: result.commentCount });
    return { deleted: true };
  }

  async share(userId: string, postId: string, caption: string | undefined, channel: "in_app" | "copy_link" | "external", requestId: string | null) {
    const text = clean(caption);
    if (text && text.length > 500) throw new BadRequestException("Share message must be at most 500 characters.");
    const result = await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      const post = await this.requirePostVisible(userId, postId, query);
      const inserted = await query<{ id: string; created_at: Date }>(
        `INSERT INTO social_post_shares (post_id,user_id,caption,channel) VALUES ($1,$2,$3,$4)
         ON CONFLICT (post_id,user_id,channel) DO UPDATE SET caption=EXCLUDED.caption,updated_at=now() RETURNING id,created_at`, [postId, userId, text, channel]
      );
      const row = inserted.rows[0];
      if (!row) throw new Error("Share could not be saved.");
      if (post.author_user_id !== userId && channel !== "copy_link") await this.notifyUser(post.author_user_id, "social.share", "Post shared", "Someone shared your post.", { postId, channel }, client);
      await this.audit.record({ actorUserId: userId, action: "social.post_shared", entityType: "social_post_share", entityId: row.id, requestId, metadata: { postId, channel } }, client);
      const count = await query<{ c: string }>("SELECT count(DISTINCT user_id)::text c FROM social_post_shares WHERE post_id=$1", [postId]);
      return { id: row.id, createdAt: row.created_at.toISOString(), channel, shareCount: Number(count.rows[0]?.c ?? 0) };
    });
    await this.invalidateFeedCache();
    this.publishRealtime({ type: "post.stats", postId, actorUserId: userId, shareCount: result.shareCount });
    return { id: result.id, createdAt: result.createdAt, channel: result.channel, shareCount: result.shareCount };
  }

  async reportPost(reporterId: string, postId: string, reason: string, details?: string) {
    const normalizedReason = reason.trim(); const normalizedDetails = clean(details);
    if (!new Set(["spam", "harassment", "hate", "misinformation", "unsafe", "other"]).has(normalizedReason)) throw new BadRequestException("Choose a valid report reason.");
    if (normalizedDetails && normalizedDetails.length > 500) throw new BadRequestException("Report details must be at most 500 characters.");
    return this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      const post = await this.requirePostVisible(reporterId,postId,query);
      if (post.author_user_id === reporterId) throw new BadRequestException("You cannot report your own post.");
      const inserted = await query<{ id: string }>(
        `INSERT INTO social_reports (reporter_user_id,post_id,reported_user_id,reason,details) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (reporter_user_id,post_id) DO NOTHING RETURNING id`, [reporterId, postId, post.author_user_id, normalizedReason, normalizedDetails]
      );
      return { submitted: Boolean(inserted.rows[0]), alreadyReported: !inserted.rows[0] };
    });
  }

  async listReports(limit: number, offset: number, status: "open" | "resolved" | "dismissed" = "open") {
    const lim = Math.min(Math.max(limit, 1), 100); const off = Math.max(offset, 0);
    const post = await this.database.query<{ id: string; post_id: string; reported_user_id: string; reporter_user_id: string; reason: string; details: string | null; status: string; created_at: Date; reviewed_at: Date | null; review_note: string | null; post_body: string | null }>(
      `SELECT r.id,r.post_id,r.reported_user_id,r.reporter_user_id,r.reason,r.details,r.status,r.created_at,r.reviewed_at,r.review_note,p.body AS post_body
       FROM social_reports r LEFT JOIN social_posts p ON p.id=r.post_id WHERE r.status=$1 ORDER BY r.created_at ASC LIMIT $2 OFFSET $3`, [status, lim, off]
    );
    const community = await this.database.query<{ id: string; community_id: string; community_name: string | null; reporter_user_id: string; reported_user_id: string | null; kind: string; message_id: string | null; message_body: string | null; reason: string; details: string | null; status: string; created_at: Date; reviewed_at: Date | null; review_note: string | null }>(
      `SELECT r.id,r.community_id,c.name AS community_name,r.reporter_user_id,r.reported_user_id,r.kind,r.message_id,m.body AS message_body,r.reason,r.details,r.status,r.created_at,r.reviewed_at,r.review_note
       FROM community_reports r
       LEFT JOIN social_communities c ON c.id=r.community_id
       LEFT JOIN community_messages m ON m.id=r.message_id
       WHERE r.status=$1 ORDER BY r.created_at ASC LIMIT $2 OFFSET $3`, [status, lim, off]
    );
    const postTotal = await this.database.query<{ c: string }>("SELECT count(*)::text AS c FROM social_reports WHERE status=$1", [status]);
    const communityTotal = await this.database.query<{ c: string }>("SELECT count(*)::text AS c FROM community_reports WHERE status=$1", [status]);
    const items = [
      ...post.rows.map((row) => ({
        id: row.id,
        reportType: "post" as const,
        kind: "post",
        communityId: null as string | null,
        communityName: null as string | null,
        messageId: null as string | null,
        messageBody: null as string | null,
        postId: row.post_id,
        reportedUserId: row.reported_user_id,
        reporterUserId: row.reporter_user_id,
        reason: row.reason,
        details: row.details,
        status: row.status,
        reviewNote: row.review_note,
        postBody: row.post_body,
        createdAt: row.created_at.toISOString(),
        reviewedAt: row.reviewed_at?.toISOString() ?? null
      })),
      ...community.rows.map((row) => ({
        id: row.id,
        reportType: "community" as const,
        kind: row.kind,
        communityId: row.community_id,
        communityName: row.community_name,
        messageId: row.message_id,
        messageBody: row.message_body ? row.message_body.slice(0, 300) : null,
        postId: null as string | null,
        reportedUserId: row.reported_user_id,
        reporterUserId: row.reporter_user_id,
        reason: row.reason,
        details: row.details,
        status: row.status,
        reviewNote: row.review_note,
        postBody: null as string | null,
        createdAt: row.created_at.toISOString(),
        reviewedAt: row.reviewed_at?.toISOString() ?? null
      }))
    ].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(0, lim);
    return { items, total: Number(postTotal.rows[0]?.c ?? 0) + Number(communityTotal.rows[0]?.c ?? 0) };
  }

  async moderateReport(moderatorId: string, reportId: string, decision: "hide_post" | "dismiss" | "dismissed" | "resolve" | "resolved" | "hide_message" | "remove_member", note: string | undefined, requestId: string | null, reportType?: "post" | "community") {
    const normalizedNote = clean(note);
    if (normalizedNote && normalizedNote.length > 500) throw new BadRequestException("Moderation notes must be at most 500 characters.");
    const normalizedDecision = decision === "dismissed" ? "dismiss" : decision === "resolved" ? "resolve" : decision;
    const result = await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      let targetType = reportType ?? null;
      let postReport: { id: string; post_id: string; status: string } | null = null;
      let communityReport: { id: string; community_id: string; kind: string; message_id: string | null; reported_user_id: string | null; status: string } | null = null;
      if (targetType !== "community") {
        const found = await query<{ id: string; post_id: string; status: string }>("SELECT id,post_id,status FROM social_reports WHERE id=$1 FOR UPDATE", [reportId]);
        postReport = found.rows[0] ?? null;
        if (postReport) targetType = "post";
      }
      if (!postReport && targetType !== "post") {
        const found = await query<{ id: string; community_id: string; kind: string; message_id: string | null; reported_user_id: string | null; status: string }>(
          "SELECT id,community_id,kind,message_id,reported_user_id,status FROM community_reports WHERE id=$1 FOR UPDATE",
          [reportId]
        );
        communityReport = found.rows[0] ?? null;
        if (communityReport) targetType = "community";
      }
      if (targetType === "post") {
        const report = postReport;
        if (!report) throw new NotFoundException("Report not found.");
        if (report.status !== "open") throw new ConflictException("This report has already been reviewed.");
        if (normalizedDecision !== "hide_post" && normalizedDecision !== "dismiss") throw new BadRequestException("Unsupported moderation action for post reports.");
        if (normalizedDecision === "hide_post") {
          const hidden = await query("UPDATE social_posts SET is_hidden=true,hidden_reason=$2,updated_at=now() WHERE id=$1 RETURNING id", [report.post_id, normalizedNote ?? "Removed by moderation"]);
          if (!hidden.rows[0]) throw new NotFoundException("Reported post not found.");
          await query("UPDATE social_post_comments SET is_hidden=true,updated_at=now() WHERE post_id=$1", [report.post_id]);
        }
        const status = normalizedDecision === "hide_post" ? "resolved" : "dismissed";
        await query("UPDATE social_reports SET status=$2,reviewed_by=$3,review_note=$4,reviewed_at=now(),updated_at=now() WHERE id=$1", [report.id, status, moderatorId, normalizedNote]);
        await this.audit.record({ actorUserId: moderatorId, action: normalizedDecision === "hide_post" ? "social.report_post_hidden" : "social.report_dismissed", entityType: "social_report", entityId: report.id, requestId, metadata: { postId: report.post_id, decision: normalizedDecision, note: normalizedNote } }, client);
        return { id: reportId, status, hiddenPost: normalizedDecision === "hide_post" };
      }

      const report = communityReport;
      if (!report) throw new NotFoundException("Report not found.");
      if (report.status !== "open") throw new ConflictException("This report has already been reviewed.");
      if (normalizedDecision === "hide_message") {
        if (!report.message_id) throw new BadRequestException("This report has no message to hide.");
        const hidden = await query("UPDATE community_messages SET deleted_at=now() WHERE id=$1 RETURNING id", [report.message_id]);
        if (!hidden.rows[0]) throw new NotFoundException("Reported message not found.");
      } else if (normalizedDecision === "remove_member") {
        if (!report.reported_user_id) throw new BadRequestException("This report has no member to remove.");
        await query("DELETE FROM social_community_members WHERE community_id=$1 AND user_id=$2", [report.community_id, report.reported_user_id]);
        await query("DELETE FROM community_permission_grants WHERE community_id=$1 AND user_id=$2", [report.community_id, report.reported_user_id]);
        await query("DELETE FROM community_mutes WHERE community_id=$1 AND user_id=$2", [report.community_id, report.reported_user_id]);
        await query("DELETE FROM community_unread WHERE community_id=$1 AND user_id=$2", [report.community_id, report.reported_user_id]);
      } else if (normalizedDecision !== "dismiss" && normalizedDecision !== "resolve") {
        throw new BadRequestException("Unsupported moderation action for community reports.");
      }
      const status = normalizedDecision === "dismiss" ? "dismissed" : "resolved";
      await query("UPDATE community_reports SET status=$2,reviewed_by=$3,review_note=$4,reviewed_at=now(),updated_at=now() WHERE id=$1", [report.id, status, moderatorId, normalizedNote]);
      await this.audit.record({ actorUserId: moderatorId, action: "social.community_report_moderated", entityType: "community_report", entityId: report.id, requestId, metadata: { communityId: report.community_id, decision: normalizedDecision, note: normalizedNote, messageId: report.message_id, reportedUserId: report.reported_user_id } }, client);
      return { id: reportId, status, reportType: "community" as const, hiddenPost: false };
    });
    if (result.hiddenPost) await this.invalidateFeedCache();
    return result.reportType === "community" ? { id: result.id, status: result.status, reportType: result.reportType } : { id: result.id, status: result.status };
  }

  async trending(userId: string, limit: number) {
    const lim = Math.min(Math.max(limit, 1), 50);
    const version = await this.feedVersion();
    const cacheKey = `social:trending:v${version}:${cacheKeyPart({ userId, lim })}`;
    const cached = this.redis ? await this.redis.getJson<{ items: readonly unknown[] }>(cacheKey) : null;
    if (cached !== null) return cached;
    const result = await this.database.query<{ id: string; display_name: string; merchant_id: string; merchant_name: string; base_price_minor: string; currency: string; category_slug: string | null; engagement: number }>(
      `WITH public_posts AS (
         SELECT sp.id,sp.product_id FROM social_posts sp
         LEFT JOIN social_profiles usp ON usp.user_id=sp.author_user_id
         LEFT JOIN social_merchant_profiles ump ON ump.merchant_id=sp.author_merchant_id
         LEFT JOIN social_business_profiles ubp ON ubp.business_account_id=sp.author_business_account_id
         WHERE sp.product_id IS NOT NULL AND sp.is_hidden=false AND sp.visibility='public' AND sp.created_at>=now()-interval '30 days'
           AND COALESCE(usp.visibility,'public')='public' AND COALESCE(ump.visibility,'public')='public' AND COALESCE(ubp.visibility,'public')='public'
           AND (sp.community_id IS NULL OR EXISTS (SELECT 1 FROM social_communities c WHERE c.id=sp.community_id AND c.visibility='public'))
           AND NOT EXISTS (SELECT 1 FROM social_blocks b WHERE (b.blocker_user_id=sp.author_user_id AND b.blocked_user_id=$1) OR (b.blocker_user_id=$1 AND b.blocked_user_id=sp.author_user_id))
       ), engagement AS (
         SELECT products.product_id,
           COALESCE(likes.score,0)*3 + COALESCE(comments.score,0)*2 + COALESCE(shares.score,0) AS score
         FROM (SELECT DISTINCT product_id FROM public_posts) products
         LEFT JOIN (
           SELECT pp.product_id,count(*)::int AS score FROM public_posts pp JOIN social_post_likes l ON l.post_id=pp.id
           WHERE l.created_at>=now()-interval '7 days' GROUP BY pp.product_id
         ) likes ON likes.product_id=products.product_id
         LEFT JOIN (
           SELECT pp.product_id,count(*)::int AS score FROM public_posts pp JOIN social_post_comments cm ON cm.post_id=pp.id
           WHERE cm.created_at>=now()-interval '7 days' AND cm.is_hidden=false AND cm.deleted_at IS NULL GROUP BY pp.product_id
         ) comments ON comments.product_id=products.product_id
         LEFT JOIN (
           SELECT pp.product_id,count(*)::int AS score FROM public_posts pp JOIN social_post_shares sh ON sh.post_id=pp.id
           WHERE sh.created_at>=now()-interval '7 days' GROUP BY pp.product_id
         ) shares ON shares.product_id=products.product_id
       )
       SELECT p.id,p.display_name,p.merchant_id,m.display_name AS merchant_name,p.base_price_minor::text,p.currency,c.slug AS category_slug,e.score AS engagement
       FROM engagement e JOIN products p ON p.id=e.product_id JOIN merchants m ON m.id=p.merchant_id LEFT JOIN product_categories c ON c.id=p.category_id
       WHERE p.is_available=true AND p.archived_at IS NULL AND m.status='active' AND m.storefront_enabled=true
        ORDER BY e.score DESC,p.display_name LIMIT $2`, [userId, lim]
    );
    const value = { items: result.rows.map((row) => ({ id: row.id, name: row.display_name, merchantId: row.merchant_id, merchantName: row.merchant_name, priceMinor: Number(row.base_price_minor), currency: row.currency, categorySlug: row.category_slug, engagement: row.engagement })) };
    if (this.redis) void this.redis.setJson(cacheKey, value, READ_CACHE_TTL_SECONDS);
    return value;
  }

  async trendingPosts(userId: string, limit: number) {
    const result = await this.feed(userId, limit, 0, undefined, undefined, false, undefined, undefined, undefined, true);
    return { items: result.items };
  }

  private slugifyCommunityName(value: string) {
    const slug = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").replace(/-{2,}/g, "-").slice(0, 60);
    return slug.length >= 3 ? slug : "community";
  }

  private validateCommunityCatalogSlug(raw: string | null | undefined) {
    const catalog = clean(raw)?.toLowerCase();
    if (!catalog) return null;
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(catalog)) throw new BadRequestException("Choose a valid catalog.");
    return catalog;
  }

  private async resolveCommunityCatalog(input: Readonly<{ catalog?: string | null; merchantId?: string | null; businessAccountId?: string | null }>, executor: Query) {
    const requested = this.validateCommunityCatalogSlug(input.catalog);
    if (requested) {
      const found = await executor<{ slug: string }>("SELECT slug FROM catalog_categories WHERE slug=$1 AND is_active=true", [requested]);
      if (!found.rows[0]) throw new BadRequestException("Catalog not found.");
      return found.rows[0].slug;
    }
    if (input.merchantId) {
      const byMerchant = await executor<{ slug: string }>(
        `SELECT sc.slug FROM merchant_service_categories msc
         JOIN service_categories sc ON sc.id=msc.service_category_id AND sc.is_active=true
         WHERE msc.merchant_id=$1 ORDER BY sc.sort_order ASC, sc.slug ASC LIMIT 1`, [input.merchantId]
      );
      if (byMerchant.rows[0]?.slug) return byMerchant.rows[0].slug;
    }
    if (input.businessAccountId) {
      const byBusiness = await executor<{ slug: string }>(
        `SELECT cc.slug
         FROM business_accounts ba
         JOIN catalog_categories cc ON cc.is_active=true AND (cc.slug=ba.business_kind OR ba.business_kind = ANY(cc.business_kinds))
         WHERE ba.id=$1 ORDER BY cc.sort_order ASC, cc.slug ASC LIMIT 1`, [input.businessAccountId]
      );
      if (byBusiness.rows[0]?.slug) return byBusiness.rows[0].slug;
    }
    const fallback = await executor<{ slug: string }>("SELECT slug FROM catalog_categories WHERE is_active=true ORDER BY sort_order ASC, slug ASC LIMIT 1");
    return fallback.rows[0]?.slug ?? null;
  }

  async createCommunity(userId: string, input: Readonly<{
    name: string; slug?: string | null; description: string; visibility: "public" | "private";
    communityType?: "group" | "channel" | null; catalog?: string | null; rules?: string | null;
    joinRequiresApproval?: boolean | null; avatarUrl?: string | null; coverUrl?: string | null;
    merchantId?: string | null; businessAccountId?: string | null;
  }>, requestId: string | null) {
    const name = input.name.trim();
    const description = input.description.trim();
    const rules = clean(input.rules);
    const avatarUrl = clean(input.avatarUrl);
    const coverUrl = clean(input.coverUrl);
    const communityType = input.communityType === "channel" ? "channel" : "group";
    if (name.length < 2 || name.length > 80 || description.length < 1 || description.length > 1200) throw new BadRequestException("Community name or description is outside the allowed length.");
    if (rules && rules.length > 2000) throw new BadRequestException("Community rules must be at most 2,000 characters.");
    if (avatarUrl && (!this.isSafePublicUrl(avatarUrl) || avatarUrl.length > 2048)) throw new BadRequestException("Avatar URL is invalid.");
    if (coverUrl && (!this.isSafePublicUrl(coverUrl) || coverUrl.length > 2048)) throw new BadRequestException("Cover URL is invalid.");
    if (Number(Boolean(input.merchantId)) + Number(Boolean(input.businessAccountId)) > 1) throw new BadRequestException("Choose one community owner.");
    const result = await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      if (input.merchantId) await this.requireMerchantManager(userId, input.merchantId, query);
      if (input.businessAccountId) await this.requireBusinessAdministrator(userId, input.businessAccountId, query);
      const catalog = await this.resolveCommunityCatalog(input, query);
      const explicit = clean(input.slug)?.toLowerCase() ?? null;
      let slug = explicit;
      if (slug) {
        if (!/^[a-z0-9][a-z0-9-]{2,59}$/.test(slug)) throw new BadRequestException("Community URL must use 3–60 lowercase letters, numbers, and hyphens.");
        const taken = await query("SELECT 1 FROM social_communities WHERE slug=$1", [slug]);
        if (taken.rows[0]) throw new ConflictException("That community URL is already in use.");
      } else {
        const base = this.slugifyCommunityName(name);
        slug = base;
        let n = 2;
        while ((await query("SELECT 1 FROM social_communities WHERE slug=$1", [slug])).rows[0]) {
          const suffix = `-${n++}`;
          slug = `${base.slice(0, Math.max(3, 60 - suffix.length))}${suffix}`;
        }
      }
      const joinRequiresApproval = input.joinRequiresApproval ?? (input.visibility === "private");
      const inserted = await query<{ id: string }>(
        `INSERT INTO social_communities (slug,name,description,visibility,join_requires_approval,owner_user_id,owner_merchant_id,owner_business_account_id,community_type,catalog_slug,avatar_url,cover_url,rules)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [slug,name,description,input.visibility,joinRequiresApproval,userId,input.merchantId ?? null,input.businessAccountId ?? null,communityType,catalog,avatarUrl,coverUrl,rules]
      );
      const id = inserted.rows[0]?.id;
      if (!id) throw new Error("Community could not be created.");
      await query("INSERT INTO social_community_members (community_id,user_id,member_role,status,responded_at) VALUES ($1,$2,'owner','active',now())", [id,userId]);
      await this.audit.record({ actorUserId: userId, action: "social.community_created", entityType: "social_community", entityId: id, requestId, metadata: { slug, visibility: input.visibility, communityType, catalog, merchantId: input.merchantId ?? null, businessAccountId: input.businessAccountId ?? null } }, client);
      return { id, slug, name, description, visibility: input.visibility, communityType, catalog, rules, joinRequiresApproval, avatarUrl, coverUrl };
    });
    return result;
  }

  async communities(userId: string, q: string | undefined, limit: number, offset: number, mine = false, catalog?: string) {
    const search = clean(q);
    const catalogSlug = this.validateCommunityCatalogSlug(catalog);
    if (catalog && !catalogSlug) throw new BadRequestException("Choose a valid catalog.");
    const limitValue = Math.min(Math.max(limit, 1), 50);
    const offsetValue = Math.max(offset, 0);
    const mapRows = (rows: Array<{ id: string; slug: string; name: string; description: string; visibility: string; community_type?: string | null; catalog_slug?: string | null; avatar_url?: string | null; cover_url?: string | null; rules?: string | null; join_requires_approval?: boolean | null; owner_user_id: string; owner_merchant_id?: string | null; owner_business_account_id?: string | null; member_count: string; membership_status: string | null }>) => ({
      items: rows.map((row) => {
        const membershipStatus = row.membership_status;
        const isMember = membershipStatus === "active" || row.owner_user_id === userId;
        const masked = !mine && row.visibility === "private" && !isMember;
        return {
          id: row.id,
          slug: row.slug,
          name: row.name,
          description: masked ? "" : row.description,
          visibility: row.visibility,
          communityType: row.community_type ?? "group",
          catalog: masked ? null : (row.catalog_slug ?? null),
          avatarUrl: masked ? null : (row.avatar_url ?? null),
          coverUrl: masked ? null : (row.cover_url ?? null),
          rules: masked ? null : (row.rules ?? null),
          joinRequiresApproval: masked ? null : (row.join_requires_approval ?? row.visibility === "private"),
          ownerUserId: masked ? null : row.owner_user_id,
          ownerMerchantId: masked ? null : (row.owner_merchant_id ?? null),
          ownerBusinessAccountId: masked ? null : (row.owner_business_account_id ?? null),
          memberCount: masked ? null : Number(row.member_count),
          membershipStatus,
          privateMasked: masked
        };
      })
    });
    try {
      const result = await this.database.query<{ id: string; slug: string; name: string; description: string; visibility: string; community_type: string; catalog_slug: string | null; avatar_url: string | null; cover_url: string | null; rules: string | null; join_requires_approval: boolean; owner_user_id: string; owner_merchant_id: string | null; owner_business_account_id: string | null; member_count: string; membership_status: string | null }>(
        `SELECT c.id,c.slug,c.name,c.description,c.visibility,c.community_type,c.catalog_slug,c.avatar_url,c.cover_url,c.rules,c.join_requires_approval,c.owner_user_id,c.owner_merchant_id,c.owner_business_account_id,
           (SELECT count(*)::text FROM social_community_members cm WHERE cm.community_id=c.id AND cm.status='active') AS member_count,
           mine.status AS membership_status FROM social_communities c
         LEFT JOIN social_community_members mine ON mine.community_id=c.id AND mine.user_id=$1
         WHERE ($2::boolean=false OR (mine.status='active' OR c.owner_user_id=$1))
           AND ($3::text IS NULL OR c.name ILIKE '%'||$3||'%' OR c.description ILIKE '%'||$3||'%')
           AND ($6::text IS NULL OR c.catalog_slug=$6)
         ORDER BY CASE WHEN mine.status='active' OR c.owner_user_id=$1 THEN 0 ELSE 1 END,c.created_at DESC LIMIT $4 OFFSET $5`,
        [userId, mine, search, limitValue, offsetValue, catalogSlug]
      );
      return mapRows(result.rows);
    } catch (cause) {
      if (cause instanceof BadRequestException) throw cause;
      const message = cause instanceof Error ? cause.message : String(cause);
      const schemaMissing = /column .* does not exist|relation .* does not exist|undefined_column|undefined_table/i.test(message);
      if (catalogSlug && !schemaMissing) throw cause;
      try {
        const legacy = await this.database.query<{ id: string; slug: string; name: string; description: string; visibility: string; owner_user_id: string; member_count: string; membership_status: string | null }>(
          `SELECT c.id,c.slug,c.name,c.description,c.visibility,c.owner_user_id,
             (SELECT count(*)::text FROM social_community_members cm WHERE cm.community_id=c.id AND cm.status='active') AS member_count,
             mine.status AS membership_status FROM social_communities c
           LEFT JOIN social_community_members mine ON mine.community_id=c.id AND mine.user_id=$1
           WHERE ($2::boolean=false OR (mine.status='active' OR c.owner_user_id=$1))
             AND ($3::text IS NULL OR c.name ILIKE '%'||$3||'%' OR c.description ILIKE '%'||$3||'%')
           ORDER BY CASE WHEN mine.status='active' OR c.owner_user_id=$1 THEN 0 ELSE 1 END,c.created_at DESC LIMIT $4 OFFSET $5`,
          [userId, mine, search, limitValue, offsetValue]
        );
        return mapRows(legacy.rows);
      } catch (legacyCause) {
        if (legacyCause instanceof BadRequestException) throw legacyCause;
        const legacyMessage = legacyCause instanceof Error ? legacyCause.message : String(legacyCause);
        if (/relation .* does not exist|undefined_table|column .* does not exist|undefined_column/i.test(legacyMessage)) {
          return { items: [] };
        }
        // Degrade safely for read-only list: avoid hard 500 on partially migrated DBs.
        return { items: [] };
      }
    }
  }

  async joinCommunity(userId: string, communityId: string) {
    const result = await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      const community = await query<{ visibility: string; join_requires_approval: boolean; owner_user_id: string }>("SELECT visibility,join_requires_approval,owner_user_id FROM social_communities WHERE id=$1 FOR SHARE", [communityId]);
      const row = community.rows[0];
      if (!row) throw new NotFoundException("Community not found.");
      const banned = await query("SELECT 1 FROM community_bans WHERE community_id=$1 AND user_id=$2", [communityId, userId]);
      if (banned.rows[0]) throw new ForbiddenException("You are banned from this community.");
      const desired = row.visibility === "public" && !row.join_requires_approval ? "active" : "pending";
      await query(
        `INSERT INTO social_community_members (community_id,user_id,status,responded_at) VALUES ($1,$2,$3,CASE WHEN $3='active' THEN now() ELSE NULL END)
         ON CONFLICT (community_id,user_id) DO UPDATE SET status=EXCLUDED.status,created_at=now(),responded_at=EXCLUDED.responded_at
         WHERE social_community_members.status='declined'`, [communityId,userId,desired]
      );
      const current = await query<{ status: string }>("SELECT status FROM social_community_members WHERE community_id=$1 AND user_id=$2", [communityId,userId]);
      const status = current.rows[0]?.status ?? desired;
      if (status === "pending") {
        const approvers = await query<{ user_id: string }>(
          `SELECT DISTINCT user_id FROM (
             SELECT owner_user_id AS user_id FROM social_communities WHERE id=$1
             UNION
             SELECT cpg.user_id FROM community_permission_grants cpg
             WHERE cpg.community_id=$1 AND cpg.scope_type='group' AND cpg.capability='approve_requests'
           ) approvers WHERE user_id IS NOT NULL AND user_id<>$2`,
          [communityId, userId]
        );
        for (const approver of approvers.rows) {
          await this.notifyUser(approver.user_id, "community.join_requested", "Join request", "Someone requested to join your community.", { communityId, requesterUserId: userId }, client);
        }
      }
      return { status, changed: status === desired };
    });
    if (result.changed || result.status === "pending" || result.status === "active") {
      const status = result.status === "active" ? "active" : result.status === "pending" ? "pending" : result.status === "declined" ? "declined" : "left";
      this.publishRealtime({ type: "community.join.changed", communityId, actorUserId: userId, memberUserId: userId, status });
    }
    return { status: result.status };
  }

  async leaveCommunity(userId: string, communityId: string) {
    const result = await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      const community = await query<{ owner_user_id: string }>("SELECT owner_user_id FROM social_communities WHERE id=$1", [communityId]);
      const row = community.rows[0];
      if (!row) throw new NotFoundException("Community not found.");
      const member = await query<{ member_role: string }>("SELECT member_role FROM social_community_members WHERE community_id=$1 AND user_id=$2", [communityId, userId]);
      if (row.owner_user_id === userId || member.rows[0]?.member_role === "owner") throw new ConflictException("Transfer ownership before leaving the community.");
      const deleted = await query<{ user_id: string }>(
        "DELETE FROM social_community_members WHERE community_id=$1 AND user_id=$2 AND member_role<>'owner' RETURNING user_id",
        [communityId, userId]
      );
      if (deleted.rows[0]) {
        await query("DELETE FROM community_permission_grants WHERE community_id=$1 AND user_id=$2", [communityId, userId]);
        await query("DELETE FROM community_mutes WHERE community_id=$1 AND user_id=$2", [communityId, userId]);
        await query("DELETE FROM community_unread WHERE community_id=$1 AND user_id=$2", [communityId, userId]);
      }
      return { left: Boolean(deleted.rows[0]) };
    });
    if (result.left) {
      this.publishRealtime({ type: "community.join.changed", communityId, actorUserId: userId, memberUserId: userId, status: "left" });
    }
    return result;
  }

  async communityRequests(userId: string, communityId: string, limit: number, offset: number) {
    await this.requireCommunityManager(userId, communityId);
    const result = await this.database.query<{ user_id: string; display_name: string | null; handle: string | null; created_at: Date }>(
      `SELECT cm.user_id,u.display_name,sp.handle,cm.created_at FROM social_community_members cm JOIN users u ON u.id=cm.user_id
       LEFT JOIN social_profiles sp ON sp.user_id=u.id WHERE cm.community_id=$1 AND cm.status='pending' ORDER BY cm.created_at LIMIT $2 OFFSET $3`,
      [communityId,Math.min(Math.max(limit,1),100),Math.max(offset,0)]
    );
    return { items: result.rows.map((row) => ({ userId: row.user_id, displayName: row.display_name, handle: row.handle, createdAt: row.created_at.toISOString() })) };
  }

  async respondCommunityRequest(userId: string, communityId: string, memberUserId: string, decision: "accept" | "decline", requestId: string | null) {
    if (this.communityService) await this.communityService.assertJoinApprover(userId, communityId);
    else await this.requireCommunityManager(userId, communityId);
    const result = await this.database.query(
      "UPDATE social_community_members SET status=$3,responded_at=now() WHERE community_id=$1 AND user_id=$2 AND status='pending' RETURNING user_id",
      [communityId,memberUserId,decision === "accept" ? "active" : "declined"]
    );
    if (!result.rows[0]) throw new ConflictException("This community request is no longer pending.");
    await this.audit.record({ actorUserId: userId, action: `social.community_member_${decision}`, entityType: "social_community", entityId: communityId, requestId, metadata: { memberUserId } });
    await this.notifyUser(memberUserId, `social.community_${decision}`, decision === "accept" ? "Community request accepted" : "Community request declined", decision === "accept" ? "Your request to join was accepted." : "Your request to join was declined.", { communityId });
    this.publishRealtime({ type: "community.join.changed", communityId, actorUserId: userId, memberUserId, status: decision === "accept" ? "active" : "declined" });
    return { status: decision === "accept" ? "active" : "declined" };
  }

  async transferOwnership(userId: string, communityId: string, targetUserId: string, requestId: string | null) {
    if (userId === targetUserId) throw new BadRequestException("Choose a different member.");
    const result = await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      const community = await query<{ owner_user_id: string }>("SELECT owner_user_id FROM social_communities WHERE id=$1 FOR UPDATE", [communityId]);
      const row = community.rows[0];
      if (!row) throw new NotFoundException("Community not found.");
      if (row.owner_user_id !== userId) throw new ForbiddenException("Only the community owner can transfer ownership.");
      const banned = await query("SELECT 1 FROM community_bans WHERE community_id=$1 AND user_id=$2", [communityId, targetUserId]);
      if (banned.rows[0]) throw new ConflictException("This member is banned from the community.");
      const target = await query<{ status: string }>("SELECT status FROM social_community_members WHERE community_id=$1 AND user_id=$2 FOR UPDATE", [communityId, targetUserId]);
      if (target.rows[0]?.status !== "active") throw new ConflictException("Ownership can only be transferred to an active member.");
      await query("UPDATE social_communities SET owner_user_id=$2, updated_at=now() WHERE id=$1", [communityId, targetUserId]);
      await query("UPDATE social_community_members SET member_role='admin' WHERE community_id=$1 AND user_id=$2", [communityId, userId]);
      await query(
        `INSERT INTO social_community_members (community_id,user_id,member_role,status,responded_at)
         VALUES ($1,$2,'owner','active',now())
         ON CONFLICT (community_id,user_id) DO UPDATE SET member_role='owner', status='active', responded_at=COALESCE(social_community_members.responded_at, now())`,
        [communityId, targetUserId]
      );
      await query("UPDATE community_channels SET owner_user_id=$3 WHERE community_id=$1 AND owner_user_id=$2", [communityId, userId, targetUserId]);
      await query(
        `INSERT INTO community_permission_grants (community_id,user_id,scope_type,capability,granted_by_user_id)
         SELECT $1,$2,'group',cap,$2 FROM (VALUES ('edit_info'),('add_members'),('remove_members'),('approve_requests'),('delete_messages'),('pin_messages'),('manage_channels'),('manage_settings'),('manage_permissions')) AS caps(cap)
         ON CONFLICT DO NOTHING`,
        [communityId, targetUserId]
      );
      await this.audit.record({ actorUserId: userId, action: "social.community_ownership_transferred", entityType: "social_community", entityId: communityId, requestId, metadata: { fromUserId: userId, toUserId: targetUserId } }, client);
      await this.notifyUser(targetUserId, "social.community_owner_transferred", "Community ownership transferred", "You are now the owner of this community.", { communityId, fromUserId: userId }, client);
      return { ownerUserId: targetUserId };
    });
    this.publishRealtime({ type: "community.join.changed", communityId, actorUserId: userId, memberUserId: targetUserId, status: "active" });
    return result;
  }

  async updateCommunityProfile(userId: string, communityId: string, input: Readonly<{
    name?: string; description?: string; rules?: string | null; visibility?: "public" | "private";
    joinRequiresApproval?: boolean | null; communityType?: "group" | "channel"; catalog?: string | null;
    avatarUrl?: string | null; coverUrl?: string | null;
  }>, requestId: string | null) {
    const result = await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      await this.requireCommunityManager(userId, communityId);
      const current = await query<{ name: string; description: string; rules: string | null; visibility: string; join_requires_approval: boolean; community_type: string; catalog_slug: string | null; avatar_url: string | null; cover_url: string | null }>(
        "SELECT name,description,rules,visibility,join_requires_approval,community_type,catalog_slug,avatar_url,cover_url FROM social_communities WHERE id=$1 FOR UPDATE",
        [communityId]
      );
      const row = current.rows[0];
      if (!row) throw new NotFoundException("Community not found.");
      const name = input.name !== undefined ? input.name.trim() : row.name;
      const description = input.description !== undefined ? input.description.trim() : row.description;
      const rules = input.rules !== undefined ? clean(input.rules) : row.rules;
      const visibility = input.visibility ?? (row.visibility === "private" ? "private" : "public");
      const joinRequiresApproval = input.joinRequiresApproval ?? row.join_requires_approval;
      const communityType = input.communityType ?? (row.community_type === "channel" ? "channel" : "group");
      let catalog = row.catalog_slug;
      if (input.catalog !== undefined) {
        catalog = await this.resolveCommunityCatalog({ catalog: input.catalog }, query);
      }
      const avatarUrl = input.avatarUrl !== undefined ? clean(input.avatarUrl) : row.avatar_url;
      const coverUrl = input.coverUrl !== undefined ? clean(input.coverUrl) : row.cover_url;
      if (name.length < 2 || name.length > 80 || description.length < 1 || description.length > 1200) throw new BadRequestException("Community name or description is outside the allowed length.");
      if (rules && rules.length > 2000) throw new BadRequestException("Community rules must be at most 2,000 characters.");
      if (avatarUrl && (!this.isSafePublicUrl(avatarUrl) || avatarUrl.length > 2048)) throw new BadRequestException("Avatar URL is invalid.");
      if (coverUrl && (!this.isSafePublicUrl(coverUrl) || coverUrl.length > 2048)) throw new BadRequestException("Cover URL is invalid.");
      await query(
        `UPDATE social_communities SET name=$2,description=$3,rules=$4,visibility=$5,join_requires_approval=$6,community_type=$7,catalog_slug=$8,avatar_url=$9,cover_url=$10,updated_at=now() WHERE id=$1`,
        [communityId, name, description, rules, visibility, joinRequiresApproval, communityType, catalog, avatarUrl, coverUrl]
      );
      await this.audit.record({ actorUserId: userId, action: "social.community_updated", entityType: "social_community", entityId: communityId, requestId, metadata: { name, visibility, communityType, catalog } }, client);
      return { id: communityId, name, description, rules, visibility, joinRequiresApproval, communityType, catalog, avatarUrl, coverUrl, oldAvatarUrl: row.avatar_url, oldCoverUrl: row.cover_url };
    });
    await this.deleteReplacedCommunityMedia(result.oldAvatarUrl, result.avatarUrl);
    await this.deleteReplacedCommunityMedia(result.oldCoverUrl, result.coverUrl);
    const { oldAvatarUrl: _a, oldCoverUrl: _c, ...payload } = result;
    return payload;
  }

  async createConversation(userId: string, target: ConversationTarget, body: string, requestId: string | null) {
    const text = body.trim();
    if (text.length < 1 || text.length > 4000) throw new BadRequestException("Message must be 1–4,000 characters.");
    const count = Number(Boolean(target.userId)) + Number(Boolean(target.merchantId)) + Number(Boolean(target.businessAccountId));
    if (count !== 1) throw new BadRequestException("Choose one message recipient.");
    if (target.userId === userId) throw new BadRequestException("You cannot message yourself.");
    const from: Actor = { userId };
    const to: Actor = target.userId ? { userId: target.userId } : target.merchantId ? { merchantId: target.merchantId } : { businessAccountId: target.businessAccountId! };
    const directKey = this.conversationKey(from, to);
    const result = await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      if (target.merchantId) await this.requireActiveMerchant(target.merchantId, query);
      if (target.businessAccountId) await this.requireActiveBusiness(target.businessAccountId, query);
      if (target.userId) {
        const receiver = await query("SELECT id FROM users WHERE id=$1", [target.userId]);
        if (!receiver.rows[0]) throw new NotFoundException("Message recipient not found.");
        const blocked = await query("SELECT 1 FROM social_blocks WHERE (blocker_user_id=$1 AND blocked_user_id=$2) OR (blocker_user_id=$2 AND blocked_user_id=$1)", [userId,target.userId]);
        if (blocked.rows[0]) throw new ForbiddenException("Messages are unavailable for this account.");
      }
      let conversation = await query<{ id: string; status: string; created_by_user_id: string }>(
        "INSERT INTO social_conversations (direct_key,created_by_user_id) VALUES ($1,$2) ON CONFLICT (direct_key) DO NOTHING RETURNING id,status,created_by_user_id", [directKey,userId]
      );
      let row = conversation.rows[0];
      const created = Boolean(row);
      if (!row) {
        conversation = await query("SELECT id,status,created_by_user_id FROM social_conversations WHERE direct_key=$1 FOR UPDATE", [directKey]);
        row = conversation.rows[0];
      }
      if (!row) throw new Error("Conversation could not be created.");
      if (row.status === "declined" || row.status === "blocked") throw new ConflictException("This conversation is closed.");
      await this.ensureParticipant(query, row.id, from);
      await this.ensureParticipant(query, row.id, to);
      if (row.status === "pending" && row.created_by_user_id !== userId) throw new ConflictException("The recipient must accept this message request first.");
      if (row.status === "pending") {
        const sent = await query<{ count: string }>("SELECT count(*)::text AS count FROM social_messages WHERE conversation_id=$1 AND sender_user_id=$2", [row.id,userId]);
        if (Number(sent.rows[0]?.count ?? 0) >= 3) throw new ConflictException("Wait for the recipient to accept before sending more messages.");
      }
      const message = await this.insertMessage(query,row.id,userId,null,null,text);
      await query("UPDATE social_conversations SET last_message_at=now() WHERE id=$1", [row.id]);
      const recipient = target.userId ? target.userId : null;
      if (recipient) await this.notifyUser(recipient,"social.message_request","New message request","You have a new private message request.",{ conversationId: row.id },client);
      await this.audit.record({ actorUserId: userId, action: "social.direct_message_sent", entityType: "social_conversation", entityId: row.id, requestId, metadata: { target: target.userId ? "user" : target.merchantId ? "merchant" : "business" } }, client);
      return { id: row.id, status: row.status, messageId: message.id, created };
    });
    if (result.created && target.merchantId) await this.notifyEntityManagers("merchant",target.merchantId,"social.message_request","New direct message","A customer sent your business a direct message request.");
    if (result.created && target.businessAccountId) await this.notifyEntityManagers("business",target.businessAccountId,"social.message_request","New direct message","A user sent your business a direct message request.");
    return { id: result.id, status: result.status, messageId: result.messageId };
  }

  async conversations(userId: string, actor: Actor, limit: number, offset: number) {
    await this.assertActor(actor, userId);
    const where = actor.userId ? "cp.user_id=$1" : actor.merchantId ? "cp.merchant_id=$1" : "cp.business_account_id=$1";
    const actorId = actor.userId ?? actor.merchantId ?? actor.businessAccountId!;
    try {
      const result = await this.database.query<{ id: string; status: string; last_message_at: Date | null; created_at: Date; created_by_user_id: string; latest_body: string | null; counterpart_name: string | null; counterpart_type: string }>(
        `SELECT c.id,c.status,c.last_message_at,c.created_at,c.created_by_user_id,
           (SELECT body FROM social_messages m WHERE m.conversation_id=c.id ORDER BY m.created_at DESC LIMIT 1) AS latest_body,
           COALESCE(other_m.display_name,other_b.display_name,other_u.display_name) AS counterpart_name,
           CASE WHEN other_cp.merchant_id IS NOT NULL THEN 'merchant' WHEN other_cp.business_account_id IS NOT NULL THEN 'business' ELSE 'user' END AS counterpart_type
         FROM social_conversation_participants cp JOIN social_conversations c ON c.id=cp.conversation_id
         JOIN social_conversation_participants other_cp ON other_cp.conversation_id=c.id AND other_cp.id<>cp.id
         LEFT JOIN merchants other_m ON other_m.id=other_cp.merchant_id
         LEFT JOIN business_accounts other_b ON other_b.id=other_cp.business_account_id
         LEFT JOIN users other_u ON other_u.id=other_cp.user_id
         WHERE ${where} AND c.status<>'blocked' ORDER BY c.last_message_at DESC NULLS LAST,c.created_at DESC LIMIT $2 OFFSET $3`,
        [actorId,Math.min(Math.max(limit,1),50),Math.max(offset,0)]
      );
      return { items: result.rows.map((row) => ({ id: row.id, status: row.status, createdByMe: actor.userId === userId && row.created_by_user_id === userId, lastMessageAt: row.last_message_at?.toISOString() ?? null, createdAt: row.created_at.toISOString(), latestMessage: row.latest_body, counterpartName: row.counterpart_name, counterpartType: row.counterpart_type })) };
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (/relation .* does not exist|undefined_table|undefined_column|column .* does not exist/i.test(message)) {
        return { items: [] };
      }
      throw cause;
    }
  }

  async messages(userId: string, conversationId: string, actor: Actor, limit: number, offset: number, cursorValue?: string) {
    try {
      await this.assertConversationParticipant(userId, conversationId, actor);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (/relation .* does not exist|undefined_table|undefined_column|column .* does not exist/i.test(message)) return { items: [], nextCursor: null };
      throw cause;
    }
    const cursor = decodeKeysetCursor(cursorValue);
    const off = cursor ? 0 : Math.max(offset, 0);
    const lim = Math.min(Math.max(limit, 1), 50);
    const params: unknown[] = [conversationId, lim, off];
    let cursorFilter = "";
    if (cursor) {
      const timeParam = params.length + 1;
      const idParam = params.length + 2;
      params.push(cursor.createdAt, cursor.id);
      cursorFilter = ` AND (m.created_at < $${timeParam}::timestamptz OR (m.created_at = $${timeParam}::timestamptz AND m.id < $${idParam}::uuid))`;
    }
    const limitParam = cursor ? 2 : 2;
    const offsetParam = cursor ? 0 : 3;
    try {
      const result = await this.database.query<{ id: string; sender_user_id: string; sender_merchant_id: string | null; sender_business_account_id: string | null; body: string; created_at: Date; sender_name: string | null }>(
        `SELECT m.id,m.sender_user_id,m.sender_merchant_id,m.sender_business_account_id,m.body,m.created_at,
           COALESCE(sm.display_name,sb.display_name,u.display_name) AS sender_name
         FROM social_messages m LEFT JOIN merchants sm ON sm.id=m.sender_merchant_id LEFT JOIN business_accounts sb ON sb.id=m.sender_business_account_id
         JOIN users u ON u.id=m.sender_user_id WHERE m.conversation_id=$1${cursorFilter} ORDER BY m.created_at DESC,m.id DESC LIMIT $2${cursor ? "" : " OFFSET $3"}`,
        cursor ? [conversationId, lim, cursor.createdAt, cursor.id] : [conversationId, lim, off]
      );
      await this.markConversationRead(userId,conversationId,actor);
      const rows = result.rows;
      const items = rows.map((row) => ({ id: row.id, senderUserId: row.sender_user_id, senderMerchantId: row.sender_merchant_id, senderBusinessAccountId: row.sender_business_account_id, senderName: row.sender_name, body: row.body, createdAt: row.created_at.toISOString() })).reverse();
      const oldest = rows[rows.length - 1];
      const nextCursor = rows.length >= lim && oldest ? encodeKeysetCursor(oldest) : null;
      return { items, nextCursor };
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (/relation .* does not exist|undefined_table|undefined_column|column .* does not exist/i.test(message)) return { items: [], nextCursor: null };
      throw cause;
    }
  }

  async sendMessage(userId: string, conversationId: string, body: string, senderActor: Actor, requestId: string | null) {
    const text = body.trim();
    if (text.length < 1 || text.length > 4000) throw new BadRequestException("Message must be 1–4,000 characters.");
    const result = await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      const conversation = await query<{ status: string; created_by_user_id: string }>("SELECT status,created_by_user_id FROM social_conversations WHERE id=$1 FOR UPDATE", [conversationId]);
      const row = conversation.rows[0];
      if (!row || row.status === "declined" || row.status === "blocked") throw new NotFoundException("Conversation not found.");
      await this.assertConversationParticipant(userId,conversationId,senderActor,query);
      if (row.status === "pending") {
        if (row.created_by_user_id !== userId) throw new ForbiddenException("Accept the message request before replying.");
        const sent = await query<{ count: string }>("SELECT count(*)::text AS count FROM social_messages WHERE conversation_id=$1 AND sender_user_id=$2", [conversationId,userId]);
        if (Number(sent.rows[0]?.count ?? 0) >= 3) throw new ConflictException("Wait for the recipient to accept before sending more messages.");
      }
      const message = await this.insertMessage(query,conversationId,userId,senderActor.merchantId ?? null,senderActor.businessAccountId ?? null,text);
      await query("UPDATE social_conversations SET last_message_at=now() WHERE id=$1", [conversationId]);
      await this.notifyConversationOthers(query,conversationId,userId,"social.message","New message","You have a new social message.",client);
      await this.audit.record({ actorUserId: userId, action: "social.message_sent", entityType: "social_conversation", entityId: conversationId, requestId, metadata: { senderType: senderActor.merchantId ? "merchant" : senderActor.businessAccountId ? "business" : "user" } }, client);
      return { id: message.id, createdAt: message.createdAt };
    });
    const entities = await this.database.query<{ merchant_id: string | null; business_account_id: string | null }>(
      "SELECT merchant_id,business_account_id FROM social_conversation_participants WHERE conversation_id=$1 AND (merchant_id IS NOT NULL OR business_account_id IS NOT NULL)", [conversationId]
    );
    for (const participant of entities.rows) {
      if (participant.merchant_id && participant.merchant_id !== senderActor.merchantId) {
        await this.notifyEntityManagers("merchant",participant.merchant_id,"social.message","New business message","A participant sent a message to your business.");
      }
      if (participant.business_account_id && participant.business_account_id !== senderActor.businessAccountId) {
        await this.notifyEntityManagers("business",participant.business_account_id,"social.message","New business message","A participant sent a message to your business.");
      }
    }
    return result;
  }

  async respondConversation(userId: string, conversationId: string, actor: Actor, decision: "accept" | "decline", requestId: string | null) {
    const result = await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      const conversation = await query<{ status: string }>("SELECT status FROM social_conversations WHERE id=$1 FOR UPDATE", [conversationId]);
      if (!conversation.rows[0] || conversation.rows[0].status !== "pending") throw new ConflictException("This message request is no longer pending.");
      await this.assertConversationParticipant(userId,conversationId,actor,query);
      const participant = await query<{ user_id: string | null; merchant_id: string | null; business_account_id: string | null }>(
        `SELECT user_id,merchant_id,business_account_id FROM social_conversation_participants
         WHERE conversation_id=$1 AND NOT (${actor.userId ? "user_id=$2" : actor.merchantId ? "merchant_id=$2" : "business_account_id=$2"})`, [conversationId,actor.userId ?? actor.merchantId ?? actor.businessAccountId]
      );
      if (!participant.rows[0]) throw new ConflictException("This account is not the message request recipient.");
      const status = decision === "accept" ? "active" : "declined";
      await query("UPDATE social_conversations SET status=$2 WHERE id=$1", [conversationId,status]);
      await this.audit.record({ actorUserId: userId, action: `social.message_request_${decision}ed`, entityType: "social_conversation", entityId: conversationId, requestId, metadata: { actor: actor.merchantId ? "merchant" : actor.businessAccountId ? "business" : "user" } }, client);
      await this.notifyConversationOthers(query,conversationId,userId,`social.message_request_${decision}`,`Message request ${decision}d`,decision === "accept" ? "Your message request was accepted." : "Your message request was declined.",client);
      return { id: conversationId, status };
    });
    return result;
  }

  async createMessageRequest(userId: string, target: ConversationTarget, requestId: string | null) {
    return this.createConversation(userId,target,"Hello!",requestId);
  }

  async privateConversationRequest(userId: string, conversationId: string, decision: "accept" | "decline", requestId: string | null) {
    return this.respondConversation(userId,conversationId,{ userId },decision,requestId);
  }

  async assertPostVisible(userId: string, postId: string) { await this.requirePostVisible(userId,postId); }

  private async requirePostVisible(userId: string, postId: string, executor: Query = this.database.query.bind(this.database) as Query) {
    const result = await executor<{ id: string; author_user_id: string; visible: boolean }>(
      `SELECT p.id,p.author_user_id,
         p.is_hidden=false AND (p.author_user_id=$1 OR (p.visibility<>'private'
          AND (p.author_merchant_id IS NOT NULL OR p.author_business_account_id IS NOT NULL OR COALESCE(sp.visibility,'public')='public' OR EXISTS (SELECT 1 FROM social_follows f WHERE f.follower_user_id=$1 AND f.following_user_id=p.author_user_id AND f.status='accepted'))
          AND (p.visibility='public' OR (p.author_merchant_id IS NOT NULL AND EXISTS (SELECT 1 FROM social_entity_follows ef WHERE ef.follower_user_id=$1 AND ef.merchant_id=p.author_merchant_id AND ef.status='accepted'))
            OR (p.author_business_account_id IS NOT NULL AND EXISTS (SELECT 1 FROM social_entity_follows ef WHERE ef.follower_user_id=$1 AND ef.business_account_id=p.author_business_account_id AND ef.status='accepted'))
            OR (p.author_merchant_id IS NULL AND p.author_business_account_id IS NULL AND EXISTS (SELECT 1 FROM social_follows f WHERE f.follower_user_id=$1 AND f.following_user_id=p.author_user_id AND f.status='accepted')))
          AND (p.author_merchant_id IS NULL OR COALESCE(mp.visibility,'public')='public' OR EXISTS (SELECT 1 FROM social_entity_follows ef WHERE ef.follower_user_id=$1 AND ef.merchant_id=p.author_merchant_id AND ef.status='accepted'))
          AND (p.author_business_account_id IS NULL OR COALESCE(bp.visibility,'public')='public' OR EXISTS (SELECT 1 FROM social_entity_follows ef WHERE ef.follower_user_id=$1 AND ef.business_account_id=p.author_business_account_id AND ef.status='accepted'))
          AND (p.community_id IS NULL OR c.visibility='public' OR EXISTS (SELECT 1 FROM social_community_members cm WHERE cm.community_id=p.community_id AND cm.user_id=$1 AND cm.status='active'))
          AND NOT EXISTS (SELECT 1 FROM social_blocks b WHERE (b.blocker_user_id=p.author_user_id AND b.blocked_user_id=$1) OR (b.blocker_user_id=$1 AND b.blocked_user_id=p.author_user_id)))) AS visible
       FROM social_posts p LEFT JOIN social_profiles sp ON sp.user_id=p.author_user_id
       LEFT JOIN social_merchant_profiles mp ON mp.merchant_id=p.author_merchant_id
       LEFT JOIN social_business_profiles bp ON bp.business_account_id=p.author_business_account_id
       LEFT JOIN social_communities c ON c.id=p.community_id WHERE p.id=$2`, [userId,postId]
    );
    const row = result.rows[0];
    if (!row || !row.visible) throw new NotFoundException("Post not found.");
    return row;
  }

  private async requireCommunityReadable(userId: string, communityId: string) {
    const result = await this.database.query("SELECT 1 FROM social_communities c WHERE c.id=$1 AND (c.visibility='public' OR EXISTS (SELECT 1 FROM social_community_members cm WHERE cm.community_id=c.id AND cm.user_id=$2 AND cm.status='active'))", [communityId,userId]);
    if (!result.rows[0]) throw new NotFoundException("Community not found.");
  }

  private async requireCommunityMember(userId: string, communityId: string, executor: Query = this.database.query.bind(this.database) as Query) {
    const result = await executor("SELECT 1 FROM social_community_members WHERE community_id=$1 AND user_id=$2 AND status='active'", [communityId,userId]);
    if (!result.rows[0]) throw new ForbiddenException("Join this community before posting.");
  }

  private async requireCommunityManager(userId: string, communityId: string) {
    if (this.communityService) return this.communityService.assertJoinApprover(userId, communityId);
    const result = await this.database.query<{ owner_user_id: string; owner_merchant_id: string | null; owner_business_account_id: string | null; member_role: string | null }>(
      `SELECT c.owner_user_id,c.owner_merchant_id,c.owner_business_account_id,cm.member_role FROM social_communities c
       LEFT JOIN social_community_members cm ON cm.community_id=c.id AND cm.user_id=$2 AND cm.status='active' WHERE c.id=$1`, [communityId,userId]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Community not found.");
    if (row.owner_user_id === userId || row.member_role === "moderator" || row.member_role === "owner") return;
    if (row.owner_merchant_id) { await this.requireMerchantManager(userId,row.owner_merchant_id); return; }
    if (row.owner_business_account_id) { await this.requireBusinessAdministrator(userId,row.owner_business_account_id); return; }
    throw new ForbiddenException("Only community owners and moderators can manage join requests.");
  }

  private async requireEntityManager(userId: string, kind: "merchant" | "business", id: string) {
    if (kind === "merchant") await this.requireMerchantManager(userId,id);
    else await this.requireBusinessAdministrator(userId,id);
  }

  private async requireMerchantManager(userId: string, merchantId: string, executor: Query = this.database.query.bind(this.database) as Query) {
    const result = await executor<{ role: string; permissions: string[] }>(
      `SELECT mm.role,mm.permissions FROM merchant_members mm JOIN merchants m ON m.id=mm.merchant_id
       WHERE mm.user_id=$1 AND mm.merchant_id=$2 AND mm.is_active=true AND m.status='active'`, [userId,merchantId]
    );
    const row = result.rows[0];
    if (!row || !hasMerchantPermission(row.role,row.permissions,"social:manage")) throw new ForbiddenException("Your merchant role does not include social publishing.");
    return row;
  }

  private async requireBusinessAdministrator(userId: string, businessAccountId: string, executor: Query = this.database.query.bind(this.database) as Query) {
    const result = await executor<{ member_role: string }>(
      `SELECT bm.member_role FROM business_members bm JOIN business_accounts ba ON ba.id=bm.business_account_id
       WHERE bm.user_id=$1 AND bm.business_account_id=$2 AND bm.member_role IN ('owner','admin') AND ba.status='active'`, [userId,businessAccountId]
    );
    if (!result.rows[0]) throw new ForbiddenException("An active business owner or admin role is required.");
  }

  private async requireActiveMerchant(merchantId: string, executor: Query) {
    const result = await executor("SELECT id FROM merchants WHERE id=$1 AND status='active' AND storefront_enabled=true", [merchantId]);
    if (!result.rows[0]) throw new NotFoundException("Merchant is not available.");
  }

  private async requireActiveBusiness(businessAccountId: string, executor: Query) {
    const result = await executor("SELECT id FROM business_accounts WHERE id=$1 AND status='active'", [businessAccountId]);
    if (!result.rows[0]) throw new NotFoundException("Business is not available.");
  }

  private async assertActor(actor: Actor, userId: string) {
    if (actor.userId && actor.userId !== userId) throw new ForbiddenException("This account cannot access the conversation.");
    if (actor.merchantId) await this.requireMerchantManager(userId,actor.merchantId);
    if (actor.businessAccountId) await this.requireBusinessAdministrator(userId,actor.businessAccountId);
    if (Number(Boolean(actor.userId)) + Number(Boolean(actor.merchantId)) + Number(Boolean(actor.businessAccountId)) !== 1) throw new BadRequestException("Choose one conversation identity.");
  }

  private async assertConversationParticipant(userId: string, conversationId: string, actor: Actor, executor: Query = this.database.query.bind(this.database) as Query) {
    await this.assertActor(actor,userId);
    const clause = actor.userId ? "user_id=$2" : actor.merchantId ? "merchant_id=$2" : "business_account_id=$2";
    const result = await executor(`SELECT 1 FROM social_conversation_participants WHERE conversation_id=$1 AND ${clause}`, [conversationId,actor.userId ?? actor.merchantId ?? actor.businessAccountId]);
    if (!result.rows[0]) throw new NotFoundException("Conversation not found.");
  }

  private async markConversationRead(userId: string, conversationId: string, actor: Actor) {
    const actorId = actor.userId ?? actor.merchantId ?? actor.businessAccountId;
    const clause = actor.userId ? "user_id=$3" : actor.merchantId ? "merchant_id=$3" : "business_account_id=$3";
    try {
      await this.database.query(`UPDATE social_conversation_participants SET last_read_at=now() WHERE conversation_id=$1 AND ${clause}`, [conversationId,userId,actorId]);
      await this.database.query(
        `UPDATE notifications SET read_at=COALESCE(read_at,now())
         WHERE user_id=$1 AND notification_type LIKE 'social.message%'
           AND data->>'conversationId'=$2 AND read_at IS NULL`,
        [userId,conversationId]
      );
    } catch {
      // Message loading should not fail because a read-receipt side effect failed.
    }
    if (this.redis) void this.redis.publish("app:realtime", { userId, type: "message.read", data: { conversationId } });
  }

  private async ensureParticipant(executor: Query, conversationId: string, actor: Actor) {
    const column = actor.userId ? "user_id" : actor.merchantId ? "merchant_id" : "business_account_id";
    const id = actor.userId ?? actor.merchantId ?? actor.businessAccountId;
    await executor(`INSERT INTO social_conversation_participants (conversation_id,${column}) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [conversationId,id]);
  }

  private conversationKey(first: Actor, second: Actor) {
    const keyOf = (actor: Actor) => actor.userId ? `u:${actor.userId}` : actor.merchantId ? `m:${actor.merchantId}` : `b:${actor.businessAccountId}`;
    return [keyOf(first),keyOf(second)].sort().join("|");
  }

  private async insertMessage(executor: Query, conversationId: string, senderUserId: string, merchantId: string | null, businessAccountId: string | null, body: string) {
    const inserted = await executor<{ id: string; created_at: Date }>(
      "INSERT INTO social_messages (conversation_id,sender_user_id,sender_merchant_id,sender_business_account_id,body) VALUES ($1,$2,$3,$4,$5) RETURNING id,created_at",
      [conversationId,senderUserId,merchantId,businessAccountId,body]
    );
    const row = inserted.rows[0];
    if (!row) throw new Error("Message could not be created.");
    return { id: row.id, createdAt: row.created_at.toISOString() };
  }

  private async notifyConversationOthers(executor: Query, conversationId: string, senderUserId: string, type: string, title: string, body: string, client: PoolClient) {
    const recipients = await executor<{ user_id: string }>(
      `SELECT DISTINCT cp.user_id FROM social_conversation_participants cp
       WHERE cp.conversation_id=$1 AND cp.user_id IS NOT NULL AND cp.user_id<>$2`, [conversationId,senderUserId]
    );
    for (const recipient of recipients.rows) await this.notifyUser(recipient.user_id,type,title,body,{ conversationId },client);
  }

  private async notifyUser(userId: string, type: string, title: string, body: string, data: Record<string, unknown>, client?: PoolClient) {
    await this.notifications.create({ userId,type,title,body,data },client);
  }

  private async notifyEntityManagers(kind: "merchant" | "business", entityId: string, type: string, title: string, body: string) {
    const recipients = kind === "merchant"
      ? await this.database.query<{ user_id: string }>(
          `SELECT DISTINCT mm.user_id FROM merchant_members mm WHERE mm.merchant_id=$1 AND mm.is_active=true
             AND (mm.role='owner' OR mm.permissions @> ARRAY['social:manage']::text[])`, [entityId]
        )
      : await this.database.query<{ user_id: string }>(
          "SELECT user_id FROM business_members WHERE business_account_id=$1 AND member_role IN ('owner','admin')", [entityId]
        );
    for (const recipient of recipients.rows) await this.notifyUser(recipient.user_id,type,title,body,{ entityType: kind,entityId });
  }

  private isSafePublicUrl(value: string) {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password && url.hostname.length > 0;
    } catch { return false; }
  }

  private async deleteReplacedCommunityMedia(previous: string | null | undefined, next: string | null | undefined) {
    const oldUrl = clean(previous);
    const nextUrl = clean(next);
    if (!oldUrl || oldUrl === nextUrl) return;
    try {
      await destroyCloudinaryAssetByUrl(oldUrl);
    } catch {
      return;
    }
  }

  private async lockPair(client: PoolClient, firstUserId: string, secondUserId: string) {
    const pair = [firstUserId,secondUserId].sort().join(":");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`social-pair:${pair}`]);
  }
}

function cacheKeyPart(value: unknown): string {
  return encodeURIComponent(JSON.stringify(value ?? null));
}

function enrichMediaList(raw: unknown): Record<string, unknown>[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((entry) => {
    const item = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    const contentType = typeof item.contentType === "string" ? item.contentType : "";
    const url = typeof item.url === "string" ? item.url : null;
    const derived = deriveCloudinaryMediaVariants(url, contentType);
    const mediaType = contentType.startsWith("image/")
      ? "image"
      : contentType.startsWith("video/")
        ? "video"
        : contentType.startsWith("audio/")
          ? "audio"
          : "file";
    const width = typeof item.width === "number" && Number.isFinite(item.width) && item.width > 0 ? item.width : null;
    const height = typeof item.height === "number" && Number.isFinite(item.height) && item.height > 0 ? item.height : null;
    const aspectRatio = width && height
      ? width / height
      : typeof item.aspectRatio === "number" && Number.isFinite(item.aspectRatio) && item.aspectRatio > 0
        ? item.aspectRatio
        : null;
    return {
      ...item,
      mediaType,
      width,
      height,
      aspectRatio,
      thumbnailUrl: typeof item.thumbnailUrl === "string" && item.thumbnailUrl ? item.thumbnailUrl : derived.thumbnailUrl,
      blurPlaceholderUrl: derived.blurPlaceholderUrl,
      cardUrl: derived.cardUrl ?? url,
      fullUrl: derived.fullUrl ?? url,
      hlsUrl: typeof item.hlsUrl === "string" && item.hlsUrl ? item.hlsUrl : derived.hlsUrl
    };
  });
}
