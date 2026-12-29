import { randomBytes, randomUUID } from "node:crypto";
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, Optional } from "@nestjs/common";
import type { PoolClient, QueryResult, QueryResultRow } from "pg";
import { AuditService } from "../../common/audit.service.js";
import { DatabaseService } from "../../database/database.service.js";
import { RedisService } from "../../redis/redis.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { hasMerchantPermission } from "../merchant/merchant.permissions.js";
import { CloudinaryMediaClient, destroyCloudinaryAssetByUrl, extractCloudinaryPublicId, readCloudinaryConfig } from "../social/cloudinary-media.js";
import { inspectRasterImage } from "../users/avatar-image.js";
import { canDelegate, canPerform, CHANNEL_CAPABILITIES, type Capability, type PermissionScope } from "./community-permissions.js";

type Query = <T extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]) => Promise<QueryResult<T>>;
type EmitEvent = (eventType: string, payload: Record<string, unknown>, channelId?: string | null) => Promise<void>;
export type CommunityRealtimeEvent = Readonly<{
  seq: number;
  communityId: string;
  channelId: string | null;
  eventType: string;
  actorUserId: string;
  payload: Record<string, unknown>;
  createdAt: string;
}>;

type CommunityRow = Readonly<{
  id: string;
  slug: string;
  name: string;
  description: string;
  visibility: "public" | "private";
  join_requires_approval: boolean;
  rules: string | null;
  owner_user_id: string;
  owner_merchant_id: string | null;
  owner_business_account_id: string | null;
  community_type: "group" | "channel";
  catalog_slug: string | null;
  avatar_url: string | null;
  cover_url: string | null;
}>;

type ChannelRow = Readonly<{
  id: string;
  community_id: string;
  slug: string;
  name: string;
  description: string;
  owner_user_id: string;
  visibility: "public" | "private";
  boost_count: number;
  created_at: Date;
  read_only: boolean;
  is_announcement: boolean;
}>;

export type CommunityAuthority = Readonly<{
  community: CommunityRow;
  channel: ChannelRow | null;
  isOwner: boolean;
  isScopeOwner: boolean;
  membershipStatus: string | null;
  memberRole: string | null;
  capabilities: ReadonlySet<string>;
}>;

const asQuery = (executor: Pick<PoolClient, "query">): Query => executor.query.bind(executor) as Query;
const clean = (value: string | null | undefined) => value?.trim() || null;
export const COMMUNITY_REACTIONS = ["like", "love", "care", "celebrate"] as const;
export type CommunityReactionKind = (typeof COMMUNITY_REACTIONS)[number];
export const COMMUNITY_REPORT_KINDS = ["message", "community", "member"] as const;
export const COMMUNITY_REPORT_REASONS = ["spam", "harassment", "hate", "misinformation", "unsafe", "other"] as const;
const CATALOG_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const isCommunityRoleManager = (auth: CommunityAuthority): boolean =>
  auth.isOwner || auth.memberRole === "owner" || auth.memberRole === "admin" || auth.memberRole === "moderator";

const validateMediaUrl = (value: string | null | undefined, label: string): string | null | undefined => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  if (!trimmed.startsWith("https://") || trimmed.length <= 8 || trimmed.length > 2048 || /\s/.test(trimmed)) {
    throw new BadRequestException(`${label} must be an HTTPS URL of at most 2,048 characters.`);
  }
  return trimmed;
};

const normalizeMentionIds = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
    } catch {
      return [];
    }
  }
  return [];
};

const normalizeReactionMap = (value: unknown): Record<string, number> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: Record<string, number> = {};
  for (const [key, count] of Object.entries(value as Record<string, unknown>)) {
    result[key] = Number(count) || 0;
  }
  return result;
};

const toIsoOrNull = (value: Date | string | null | undefined): string | null => {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
};

@Injectable()
export class CommunitiesService {
  private readonly cloudinary: CloudinaryMediaClient | null;

  constructor(
    private readonly database: DatabaseService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    @Optional() private readonly redis: RedisService | null = null,
    @Optional() @Inject("CLOUDINARY_MEDIA_CLIENT") cloudinary?: CloudinaryMediaClient | null
  ) {
    const config = readCloudinaryConfig();
    this.cloudinary = cloudinary === undefined ? (config ? new CloudinaryMediaClient(config) : null) : cloudinary;
  }

  /** Authoritative server-side permission check for group and channel capabilities. */
  async authority(
    userId: string,
    communityId: string,
    scope: PermissionScope = "group",
    channelId: string | null = null,
    executor: Query = this.database.query.bind(this.database) as Query
  ): Promise<CommunityAuthority> {
    const communityResult = await executor<CommunityRow>(
      `SELECT id,slug,name,description,visibility,join_requires_approval,rules,
              owner_user_id,owner_merchant_id,owner_business_account_id,
              community_type,catalog_slug,avatar_url,cover_url
       FROM social_communities WHERE id=$1`, [communityId]
    );
    const community = communityResult.rows[0];
    if (!community) throw new NotFoundException("Community not found.");

    let channel: ChannelRow | null = null;
    if (channelId) {
      const channelResult = await executor<ChannelRow>(
        `SELECT id,community_id,slug,name,description,owner_user_id,visibility,boost_count,created_at,read_only,is_announcement
         FROM community_channels WHERE id=$1 AND community_id=$2`, [channelId,communityId]
      );
      channel = channelResult.rows[0] ?? null;
      if (!channel) throw new NotFoundException("Channel not found in this community.");
    }
    if (scope === "channel" && !channel) throw new BadRequestException("A channel is required for channel permissions.");

    const memberResult = await executor<{ status: string; member_role: string }>(
      "SELECT status,member_role FROM social_community_members WHERE community_id=$1 AND user_id=$2",
      [communityId,userId]
    );
    const membership = memberResult.rows[0];
    const isOwner = await this.isOwner(userId, community, executor);
    const grants = await executor<{ capability: string }>(
      `SELECT capability FROM community_permission_grants
       WHERE community_id=$1 AND user_id=$2 AND scope_type=$3 AND scope_key=$4`,
      [communityId,userId,scope,scope === "channel" ? channelId : "group"]
    );
    return {
      community,
      channel,
      isOwner,
      isScopeOwner: scope === "channel" && channel?.owner_user_id === userId,
      membershipStatus: membership?.status ?? null,
      memberRole: membership?.member_role ?? null,
      capabilities: new Set(grants.rows.map((row) => row.capability))
    };
  }

  private async isOwner(userId: string, community: CommunityRow, executor: Query): Promise<boolean> {
    if (community.owner_user_id === userId) return true;
    if (community.owner_merchant_id) {
      const result = await executor<{ role: string; permissions: string[] }>(
        `SELECT mm.role,mm.permissions FROM merchant_members mm JOIN merchants m ON m.id=mm.merchant_id
         WHERE mm.user_id=$1 AND mm.merchant_id=$2 AND mm.is_active=true AND m.status='active'`,
        [userId,community.owner_merchant_id]
      );
      const row = result.rows[0];
      if (row && hasMerchantPermission(row.role,row.permissions,"social:manage")) return true;
    }
    if (community.owner_business_account_id) {
      const result = await executor<{ member_role: string }>(
        `SELECT bm.member_role FROM business_members bm JOIN business_accounts ba ON ba.id=bm.business_account_id
         WHERE bm.user_id=$1 AND bm.business_account_id=$2 AND bm.member_role IN ('owner','admin') AND ba.status='active'`,
        [userId,community.owner_business_account_id]
      );
      if (result.rows[0]) return true;
    }
    return false;
  }

  async assertPermission(
    userId: string,
    communityId: string,
    capability: Capability,
    channelId: string | null = null
  ): Promise<CommunityAuthority> {
    const scope: PermissionScope = channelId ? "channel" : "group";
    const auth = await this.authority(userId, communityId, scope, channelId);
    if (!canPerform(capability, auth)) {
      throw new ForbiddenException(`You do not have permission to ${capability.replaceAll("_", " ")} in this ${scope}.`);
    }
    return auth;
  }

  async assertMember(userId: string, communityId: string): Promise<CommunityAuthority> {
    const auth = await this.authority(userId, communityId);
    const banned = await this.database.query<{ user_id: string }>(
      "SELECT user_id FROM community_bans WHERE community_id=$1 AND user_id=$2",
      [communityId, userId]
    );
    if (banned.rows[0]) throw new ForbiddenException("You are banned from this community.");
    if (!auth.isOwner && auth.membershipStatus !== "active") {
      throw new ForbiddenException("Join this community before participating.");
    }
    return auth;
  }

  private async transaction<T>(work: (query: Query, emit: EmitEvent) => Promise<T>): Promise<T> {
    const pending: CommunityRealtimeEvent[] = [];
    const result = await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      const emit: EmitEvent = async (eventType, payload, channelId = null) => {
        const inserted = await query<{ seq: string; created_at: Date }>(
          `INSERT INTO community_events (community_id,channel_id,event_type,actor_user_id,payload)
           VALUES ($1,$2,$3,$4,$5::jsonb) RETURNING seq,created_at`,
          [payload.communityId,channelId,eventType,payload.actorUserId ?? null,JSON.stringify(payload)]
        );
        const row = inserted.rows[0]!;
        pending.push({
          seq: Number(row.seq),
          communityId: String(payload.communityId),
          channelId: channelId ?? null,
          eventType,
          actorUserId: String(payload.actorUserId ?? ""),
          payload,
          createdAt: row.created_at.toISOString()
        });
      };
      return work(query, emit);
    });
    for (const event of pending) {
      if (this.redis) void this.redis.publish("community:events", event).catch(() => undefined);
    }
    return result;
  }

  async getCommunity(userId: string, communityId: string) {
    const auth = await this.authority(userId, communityId);
    const channels = await this.listChannels(userId, communityId, auth);
    const pendingCount = canPerform("approve_requests", auth)
      ? Number((await this.database.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM social_community_members WHERE community_id=$1 AND status='pending'",
          [communityId]
        )).rows[0]?.count ?? 0)
      : 0;
    const channelGrants = await this.database.query<{ channel_id: string; capability: string }>(
      `SELECT channel_id,capability FROM community_permission_grants
       WHERE community_id=$1 AND user_id=$2 AND scope_type='channel'`,
      [communityId,userId]
    );
    const channelPermissions: Record<string, string[]> = {};
    for (const row of channelGrants.rows) {
      (channelPermissions[row.channel_id] ??= []).push(row.capability);
    }
    for (const channel of channels) {
      if (channel.ownerUserId === userId) {
        channelPermissions[channel.id] = [...CHANNEL_CAPABILITIES];
      }
    }
    const [memberCountResult, unreadRows, muteRows] = await Promise.all([
      this.database.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM social_community_members WHERE community_id=$1 AND status='active'",
        [communityId]
      ),
      this.database.query<{ scope_key: string; unread_count: number }>(
        "SELECT scope_key,unread_count FROM community_unread WHERE community_id=$1 AND user_id=$2",
        [communityId,userId]
      ),
      this.database.query<{ scope_key: string; muted: boolean }>(
        "SELECT scope_key,muted FROM community_mutes WHERE community_id=$1 AND user_id=$2",
        [communityId,userId]
      )
    ]);
    const unread: Record<string, number> = {};
    for (const row of unreadRows.rows) unread[row.scope_key] = Number(row.unread_count) || 0;
    const communityType = auth.community.community_type ?? "group";
    const isActive = auth.isOwner || auth.membershipStatus === "active";
    const groupManager = isCommunityRoleManager(auth);
    const canManage = auth.isOwner || groupManager || canPerform("edit_info", auth) || canPerform("manage_settings", auth);
    const canPost = isActive && (communityType === "group" || groupManager || auth.capabilities.has("send_messages"));
    return {
      id: auth.community.id,
      slug: auth.community.slug,
      name: auth.community.name,
      description: auth.community.description,
      visibility: auth.community.visibility,
      joinRequiresApproval: auth.community.join_requires_approval,
      rules: auth.community.rules,
      ownerUserId: auth.community.owner_user_id,
      membershipStatus: auth.membershipStatus,
      memberRole: auth.memberRole,
      isOwner: auth.isOwner,
      communityType,
      catalog: auth.community.catalog_slug ?? null,
      avatarUrl: auth.community.avatar_url ?? null,
      coverUrl: auth.community.cover_url ?? null,
      memberCount: Number(memberCountResult.rows[0]?.count ?? 0),
      muted: muteRows.rows.some((row) => row.scope_key === "group" && row.muted),
      unread,
      canPost,
      canManage,
      permissions: [...auth.capabilities],
      channelPermissions,
      pendingRequestCount: pendingCount,
      channels
    };
  }

  async updateCommunity(
    userId: string,
    communityId: string,
    input: Readonly<{
      name?: string; description?: string; rules?: string | null; joinRequiresApproval?: boolean; visibility?: "public" | "private";
      communityType?: "group" | "channel"; catalog?: string | null; avatarUrl?: string | null; coverUrl?: string | null;
    }>,
    requestId: string | null
  ) {
    const settingsChanged = input.joinRequiresApproval !== undefined || input.visibility !== undefined || input.communityType !== undefined;
    const auth = await this.assertPermission(userId, communityId, settingsChanged ? "manage_settings" : "edit_info");
    const name = input.name === undefined ? undefined : clean(input.name) ?? undefined;
    const description = input.description === undefined ? undefined : clean(input.description) ?? undefined;
    if (name !== undefined && (name.length < 2 || name.length > 80)) throw new BadRequestException("Community name must be 2–80 characters.");
    if (description !== undefined && (description.length < 1 || description.length > 1200)) throw new BadRequestException("Community description must be 1–1,200 characters.");
    if (input.rules !== undefined && input.rules !== null && input.rules.length > 2000) throw new BadRequestException("Community rules must be at most 2,000 characters.");
    if (input.communityType !== undefined && input.communityType !== "group" && input.communityType !== "channel") {
      throw new BadRequestException("Community type must be group or channel.");
    }
    const catalog = input.catalog === undefined || input.catalog === null ? input.catalog : clean(input.catalog);
    if (catalog !== undefined && catalog !== null) {
      if (catalog.length > 120 || !CATALOG_SLUG_PATTERN.test(catalog)) throw new BadRequestException("Catalog category slug is invalid.");
      const activeCategory = await this.database.query<{ slug: string }>(
        "SELECT slug FROM catalog_categories WHERE slug=$1 AND is_active=true",
        [catalog]
      );
      if (!activeCategory.rows[0]) throw new BadRequestException("Catalog category is invalid or inactive.");
    }
    const avatarUrl = validateMediaUrl(input.avatarUrl, "Avatar URL");
    const coverUrl = validateMediaUrl(input.coverUrl, "Cover URL");

    await this.transaction(async (query, emit) => {
      await query(
        `UPDATE social_communities
         SET name=coalesce($2,name), description=coalesce($3,description),
             rules=CASE WHEN $4::boolean THEN $5::text ELSE rules END,
             join_requires_approval=coalesce($6,join_requires_approval),
             visibility=coalesce($7,visibility),
             community_type=coalesce($8,community_type),
             catalog_slug=CASE WHEN $9::boolean THEN $10::text ELSE catalog_slug END,
             avatar_url=CASE WHEN $11::boolean THEN $12::text ELSE avatar_url END,
             cover_url=CASE WHEN $13::boolean THEN $14::text ELSE cover_url END
         WHERE id=$1`,
        [communityId,name ?? null,description ?? null,input.rules !== undefined,input.rules ?? null,
          input.joinRequiresApproval ?? null,input.visibility ?? null,input.communityType ?? null,
          catalog !== undefined,catalog ?? null,avatarUrl !== undefined,avatarUrl ?? null,coverUrl !== undefined,coverUrl ?? null]
      );
      await emit("community.info.updated", { communityId, actorUserId: userId, changes: Object.keys(input) });
    });
    await Promise.all([
      this.destroyReplacedImage(auth.community.avatar_url ?? null, avatarUrl),
      this.destroyReplacedImage(auth.community.cover_url ?? null, coverUrl)
    ]);
    await this.audit.record({ actorUserId: userId, action: "community.info.updated", entityType: "social_community", entityId: communityId, requestId, metadata: { fields: Object.keys(input) } });
    return this.getCommunity(userId, communityId);
  }

  private async destroyReplacedImage(previousUrl: string | null, nextUrl: string | null | undefined): Promise<void> {
    if (!this.cloudinary || previousUrl === null || nextUrl === undefined || previousUrl === nextUrl) return;
    const config = this.cloudinary.settings;
    const publicId = extractCloudinaryPublicId(previousUrl, config);
    if (!publicId) return;
    if (nextUrl && extractCloudinaryPublicId(nextUrl, config) === publicId) return;
    await destroyCloudinaryAssetByUrl(previousUrl, config).catch(() => undefined);
  }

  async listMembers(userId: string, communityId: string, limit = 50, offset = 0) {
    const auth = await this.authority(userId, communityId);
    if (!auth.isOwner && auth.membershipStatus !== "active") {
      throw new ForbiddenException("Join this community to view its members.");
    }
    const members = await this.database.query<{
      user_id: string; display_name: string | null; handle: string | null; member_role: string; status: string; capabilities: string[] | null; created_at: Date;
    }>(
      `SELECT cm.user_id,u.display_name,sp.handle,cm.member_role,cm.status,
              coalesce(array_agg(cpg.capability) FILTER (WHERE cpg.scope_type='group'),'{}') AS capabilities,cm.created_at
       FROM social_community_members cm
       JOIN users u ON u.id=cm.user_id
       LEFT JOIN social_profiles sp ON sp.user_id=u.id
       LEFT JOIN community_permission_grants cpg ON cpg.community_id=cm.community_id AND cpg.user_id=cm.user_id AND cpg.scope_type='group'
       WHERE cm.community_id=$1 AND cm.status='active'
       GROUP BY cm.user_id,u.display_name,sp.handle,cm.member_role,cm.status,cm.created_at
       ORDER BY CASE cm.member_role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, cm.created_at
       LIMIT $2 OFFSET $3`, [communityId,Math.min(Math.max(limit,1),100),Math.max(offset,0)]
    );
    const requests = canPerform("approve_requests", auth)
      ? (await this.database.query<{ user_id: string; display_name: string | null; handle: string | null; created_at: Date }>(
          `SELECT cm.user_id,u.display_name,sp.handle,cm.created_at FROM social_community_members cm
           JOIN users u ON u.id=cm.user_id LEFT JOIN social_profiles sp ON sp.user_id=u.id
           WHERE cm.community_id=$1 AND cm.status='pending' ORDER BY cm.created_at LIMIT 100`, [communityId]
        )).rows.map((row) => ({ userId: row.user_id, displayName: row.display_name, handle: row.handle, requestedAt: row.created_at.toISOString() }))
      : [];
    return {
      members: members.rows.map((row) => ({
        userId: row.user_id, displayName: row.display_name, handle: row.handle,
        role: auth.community.owner_user_id === row.user_id ? "owner" : row.member_role,
        capabilities: auth.community.owner_user_id === row.user_id ? ["*"] : (row.capabilities ?? []),
        joinedAt: row.created_at.toISOString()
      })),
      requests
    };
  }

  async setMembership(
    userId: string,
    communityId: string,
    targetUserId: string,
    action: "add" | "remove",
    requestId: string | null
  ) {
    await this.assertPermission(userId, communityId, action === "add" ? "add_members" : "remove_members");
    const community = (await this.database.query<{ owner_user_id: string }>("SELECT owner_user_id FROM social_communities WHERE id=$1", [communityId])).rows[0];
    if (!community) throw new NotFoundException("Community not found.");
    if (community.owner_user_id === targetUserId || (action === "remove" && targetUserId === userId)) {
      throw new ForbiddenException("The community owner cannot be removed by a manager.");
    }
    if (action === "add") {
      const exists = await this.database.query("SELECT id FROM users WHERE id=$1", [targetUserId]);
      if (!exists.rows[0]) throw new NotFoundException("User not found.");
    }
    await this.transaction(async (query, emit) => {
      if (action === "add") {
        await query(
          `INSERT INTO social_community_members (community_id,user_id,status,responded_at)
           VALUES ($1,$2,'active',now())
           ON CONFLICT (community_id,user_id) DO UPDATE SET status='active',responded_at=now()`,
          [communityId,targetUserId]
        );
      } else {
        await query("DELETE FROM community_permission_grants WHERE community_id=$1 AND user_id=$2", [communityId,targetUserId]);
        await query("DELETE FROM social_community_members WHERE community_id=$1 AND user_id=$2 AND member_role<>'owner'", [communityId,targetUserId]);
        await this.deleteMemberScopeData(query, communityId, targetUserId);
      }
      await emit(`community.member.${action === "add" ? "added" : "removed"}`, { communityId, actorUserId: userId, targetUserId });
    });
    await this.audit.record({ actorUserId: userId, action: `community.member.${action}`, entityType: "social_community", entityId: communityId, requestId, metadata: { targetUserId } });
    if (action === "add") {
      await this.notifications.create({ userId: targetUserId, type: "community.invited", title: "Added to a community", body: "You are now a member of this community.", data: { communityId } });
    }
    return { membership: action === "add" ? "active" : "removed" };
  }

  async grantPermission(
    userId: string,
    communityId: string,
    input: Readonly<{ targetUserId: string; scope: PermissionScope; channelId?: string | null; capability: string }>,
    requestId: string | null
  ) {
    const channelId = input.scope === "channel" ? input.channelId ?? null : null;
    const auth = await this.authority(userId, communityId, input.scope, channelId);
    if (!canDelegate(input.scope, input.capability, auth)) {
      throw new ForbiddenException("You can only grant capabilities you hold yourself, with permission management authority.");
    }
    if (auth.community.owner_user_id === input.targetUserId) throw new ForbiddenException("The owner already holds every capability.");
    if (channelId && auth.channel?.owner_user_id === input.targetUserId) throw new ForbiddenException("The channel owner already holds every channel capability.");
    const target = await this.database.query<{ status: string }>(
      "SELECT status FROM social_community_members WHERE community_id=$1 AND user_id=$2", [communityId,input.targetUserId]
    );
    if (target.rows[0]?.status !== "active") throw new BadRequestException("Only active community members can receive permissions.");

    await this.transaction(async (query, emit) => {
      await query(
        `INSERT INTO community_permission_grants (community_id,user_id,scope_type,channel_id,capability,granted_by_user_id)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
        [communityId,input.targetUserId,input.scope,channelId,input.capability,userId]
      );
      if (input.scope === "group") {
        await query("UPDATE social_community_members SET member_role='admin' WHERE community_id=$1 AND user_id=$2 AND member_role='member'", [communityId,input.targetUserId]);
      }
      await emit("community.permission.granted", { communityId, actorUserId: userId, targetUserId: input.targetUserId, scope: input.scope, channelId, capability: input.capability }, channelId);
    });
    await this.audit.record({ actorUserId: userId, action: "community.permission.granted", entityType: "social_community", entityId: communityId, requestId, metadata: { ...input } });
    await this.notifications.create({ userId: input.targetUserId, type: "community.permission.changed", title: "Community permission granted", body: `You can now ${input.capability.replaceAll("_", " ")}.`, data: { communityId, channelId } });
    return { granted: true, capability: input.capability };
  }

  async revokePermission(
    userId: string,
    communityId: string,
    input: Readonly<{ targetUserId: string; scope: PermissionScope; channelId?: string | null; capability: string }>,
    requestId: string | null
  ) {
    const channelId = input.scope === "channel" ? input.channelId ?? null : null;
    const auth = await this.authority(userId, communityId, input.scope, channelId);
    if (!canDelegate(input.scope, input.capability, auth)) {
      throw new ForbiddenException("You can only revoke capabilities you hold yourself, with permission management authority.");
    }
    if (auth.community.owner_user_id === input.targetUserId) throw new ForbiddenException("The owner's capabilities cannot be revoked.");
    await this.transaction(async (query, emit) => {
      await query(
        `DELETE FROM community_permission_grants
         WHERE community_id=$1 AND user_id=$2 AND scope_type=$3 AND channel_id IS NOT DISTINCT FROM $4 AND capability=$5`,
        [communityId,input.targetUserId,input.scope,channelId,input.capability]
      );
      if (input.scope === "group") {
        await query(
          `UPDATE social_community_members cm SET member_role='member'
           WHERE cm.community_id=$1 AND cm.user_id=$2 AND cm.member_role='admin'
             AND NOT EXISTS (SELECT 1 FROM community_permission_grants g WHERE g.community_id=$1 AND g.user_id=$2 AND g.scope_type='group')`,
          [communityId,input.targetUserId]
        );
      }
      await emit("community.permission.revoked", { communityId, actorUserId: userId, targetUserId: input.targetUserId, scope: input.scope, channelId, capability: input.capability }, channelId);
    });
    await this.audit.record({ actorUserId: userId, action: "community.permission.revoked", entityType: "social_community", entityId: communityId, requestId, metadata: { ...input } });
    await this.notifications.create({ userId: input.targetUserId, type: "community.permission.changed", title: "Community permission revoked", body: `Your ${input.capability.replaceAll("_", " ")} permission was removed.`, data: { communityId, channelId } });
    return { revoked: true, capability: input.capability };
  }

  async listChannels(userId: string, communityId: string, existingAuth?: CommunityAuthority) {
    const auth = existingAuth ?? await this.authority(userId, communityId);
    if (!auth.isOwner && auth.membershipStatus !== "active" && auth.community.visibility === "private") {
      throw new ForbiddenException("Join this community to view its channels.");
    }
    const rows = await this.database.query<ChannelRow & { admins: Array<{ userId: string; capabilities: string[] }> | null }>(
      `SELECT ch.*,
              (SELECT coalesce(jsonb_agg(jsonb_build_object('userId',g.user_id,'capabilities',caps.caps)),'[]'::jsonb)
               FROM (SELECT DISTINCT user_id FROM community_permission_grants WHERE channel_id=ch.id AND scope_type='channel') g
               CROSS JOIN LATERAL (SELECT coalesce(array_agg(capability),'{}') AS caps FROM community_permission_grants WHERE channel_id=ch.id AND user_id=g.user_id) caps) AS admins
       FROM community_channels ch WHERE ch.community_id=$1
         AND (ch.visibility='public' OR $2::boolean OR EXISTS (
           SELECT 1 FROM community_permission_grants g WHERE g.channel_id=ch.id AND g.user_id=$3))
       ORDER BY ch.created_at`, [communityId,auth.isOwner,userId]
    );
    return rows.rows.map((row) => ({
      id: row.id,
      communityId: row.community_id,
      slug: row.slug,
      name: row.name,
      description: row.description,
      ownerUserId: row.owner_user_id,
      visibility: row.visibility,
      boostCount: row.boost_count,
      readOnly: row.read_only ?? false,
      isAnnouncement: row.is_announcement ?? false,
      admins: row.admins ?? [],
      createdAt: row.created_at.toISOString()
    }));
  }

  async createChannel(
    userId: string,
    communityId: string,
    input: Readonly<{ slug: string; name: string; description?: string; visibility?: "public" | "private"; readOnly?: boolean; isAnnouncement?: boolean }>,
    requestId: string | null
  ) {
    await this.assertPermission(userId, communityId, "manage_channels");
    const slug = input.slug.trim().toLowerCase();
    const name = input.name.trim();
    const description = (input.description ?? "").trim();
    if (!/^[a-z0-9][a-z0-9-]{2,59}$/.test(slug)) throw new BadRequestException("Channel URL must use 3–60 lowercase letters, numbers, and hyphens.");
    if (name.length < 2 || name.length > 80 || description.length > 500) throw new BadRequestException("Channel name or description is outside the allowed length.");
    const id = await this.transaction(async (query, emit) => {
      const inserted = await query<{ id: string }>(
        `INSERT INTO community_channels (community_id,slug,name,description,owner_user_id,visibility,read_only,is_announcement)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [communityId,slug,name,description,userId,input.visibility ?? "public",input.readOnly ?? false,input.isAnnouncement ?? false]
      );
      const channelId = inserted.rows[0]!.id;
      await emit("community.channel.created", { communityId, actorUserId: userId, channelId, name }, channelId);
      return channelId;
    });
    await this.audit.record({ actorUserId: userId, action: "community.channel.created", entityType: "community_channel", entityId: id, requestId, metadata: { communityId, slug } });
    return (await this.listChannels(userId, communityId)).find((channel) => channel.id === id)!;
  }

  async updateChannel(
    userId: string,
    communityId: string,
    channelId: string,
    input: Readonly<{ name?: string; description?: string; visibility?: "public" | "private"; readOnly?: boolean; isAnnouncement?: boolean }>,
    requestId: string | null
  ) {
    const auth = await this.authority(userId, communityId, "channel", channelId);
    const allowed = auth.isOwner || auth.isScopeOwner || auth.capabilities.has("edit_channel") || auth.capabilities.has("manage_channels");
    if (!allowed) throw new ForbiddenException("You do not have permission to edit this channel.");
    const name = input.name === undefined ? undefined : clean(input.name) ?? undefined;
    const description = input.description === undefined ? undefined : clean(input.description) ?? undefined;
    if (name !== undefined && (name.length < 2 || name.length > 80)) throw new BadRequestException("Channel name must be 2–80 characters.");
    if (description !== undefined && description.length > 500) throw new BadRequestException("Channel description must be at most 500 characters.");
    await this.transaction(async (query, emit) => {
      await query(
        `UPDATE community_channels SET name=coalesce($3,name),description=coalesce($4,description),visibility=coalesce($5,visibility),
              read_only=coalesce($6,read_only),is_announcement=coalesce($7,is_announcement)
         WHERE id=$1 AND community_id=$2`,
        [channelId,communityId,name ?? null,description ?? null,input.visibility ?? null,input.readOnly ?? null,input.isAnnouncement ?? null]
      );
      await emit("community.channel.updated", { communityId, actorUserId: userId, channelId, changes: Object.keys(input) }, channelId);
    });
    await this.audit.record({ actorUserId: userId, action: "community.channel.updated", entityType: "community_channel", entityId: channelId, requestId, metadata: { communityId, fields: Object.keys(input) } });
    return (await this.listChannels(userId, communityId)).find((channel) => channel.id === channelId)!;
  }

  async boostChannel(userId: string, communityId: string, channelId: string, requestId: string | null) {
    const auth = await this.authority(userId, communityId, "channel", channelId);
    if (!canPerform("boost_channel", auth)) throw new ForbiddenException("You do not have permission to boost this channel.");
    const boostCount = await this.transaction(async (query, emit) => {
      await query("INSERT INTO community_channel_boosts (channel_id,user_id) VALUES ($1,$2)", [channelId,userId]);
      const result = await query<{ boost_count: number }>(
        "UPDATE community_channels SET boost_count=boost_count+1 WHERE id=$1 AND community_id=$2 RETURNING boost_count",
        [channelId,communityId]
      );
      await emit("community.channel.boosted", { communityId, actorUserId: userId, channelId, boostCount: result.rows[0]!.boost_count }, channelId);
      return result.rows[0]!.boost_count;
    });
    await this.audit.record({ actorUserId: userId, action: "community.channel.boosted", entityType: "community_channel", entityId: channelId, requestId, metadata: { communityId, boostCount } });
    return { channelId, boostCount };
  }

  async postMessage(
    userId: string,
    communityId: string,
    input: Readonly<{ channelId?: string | null; body: string; mediaUrls?: readonly string[]; replyToId?: string | null; mentions?: readonly string[] }>,
    requestId: string | null
  ) {
    const channelId = input.channelId ?? null;
    const auth = await this.assertMember(userId, communityId);
    const groupManager = isCommunityRoleManager(auth) || auth.capabilities.has("manage_channels");
    if (channelId) {
      const channelAuth = await this.authority(userId, communityId, "channel", channelId);
      const isChannelManager = groupManager || channelAuth.isScopeOwner || channelAuth.capabilities.has("manage_channels") || channelAuth.capabilities.has("manage_admins");
      const isEditor = isChannelManager || channelAuth.capabilities.has("edit_channel") || channelAuth.capabilities.has("boost_channel");
      const canSend = isEditor || channelAuth.capabilities.has("send_messages");
      if (channelAuth.channel?.read_only || channelAuth.channel?.is_announcement) {
        if (!isChannelManager) throw new ForbiddenException("Only managers can post in a read-only or announcement channel.");
      } else if (!canSend) {
        throw new ForbiddenException("Only channel owners, editors, moderators, or members with send permission can post in this channel.");
      }
    } else if ((auth.community.community_type ?? "group") === "channel" && !groupManager && !auth.capabilities.has("send_messages")) {
      throw new ForbiddenException("Only owners, admins, moderators, or members with send permission can post to this channel.");
    }
    const body = input.body.trim();
    const mediaUrls = (input.mediaUrls ?? []).filter((url) => typeof url === "string" && /^https:\/\//.test(url)).slice(0, 5);
    if (body.length < 1 || body.length > 4000) throw new BadRequestException("Message must be 1–4,000 characters.");
    const replyToId = input.replyToId ?? null;
    if (replyToId) {
      const replyTarget = await this.database.query<{ id: string }>(
        "SELECT id FROM community_messages WHERE id=$1 AND community_id=$2 AND deleted_at IS NULL",
        [replyToId,communityId]
      );
      if (!replyTarget.rows[0]) throw new BadRequestException("Reply target message was not found in this community or has been deleted.");
    }
    const mentions = await this.resolveMentions(communityId, body, input.mentions ?? []);
    const scopeKey = channelId ?? "group";
    const message = await this.transaction(async (query, emit) => {
      const inserted = await query<{ id: string; seq: string; created_at: Date }>(
        `INSERT INTO community_messages (community_id,channel_id,sender_user_id,body,media_urls,reply_to_id,mentions)
         VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7::jsonb) RETURNING id,seq,created_at`,
        [communityId,channelId,userId,body,JSON.stringify(mediaUrls),replyToId,JSON.stringify(mentions)]
      );
      const row = inserted.rows[0]!;
      const messageId = row.id;
      await query(
        `INSERT INTO community_unread (community_id,user_id,scope_key,unread_count,last_read_seq)
         SELECT $1,cm.user_id,$2,1,0 FROM social_community_members cm
         WHERE cm.community_id=$1 AND cm.status='active' AND cm.user_id<>$3
         ON CONFLICT (community_id,user_id,scope_key)
         DO UPDATE SET unread_count=community_unread.unread_count+1`,
        [communityId,scopeKey,userId]
      );
      const recipients = await query<{ user_id: string }>(
        "SELECT cm.user_id FROM social_community_members cm WHERE cm.community_id=$1 AND cm.status='active' AND cm.user_id<>$2",
        [communityId,userId]
      );
      await emit(channelId ? "channel.message.created" : "group.message.created", {
        communityId, actorUserId: userId, channelId, messageId, body, mediaUrls, replyToId, mentions, seq: Number(row.seq)
      }, channelId);
      return {
        id: messageId,
        seq: Number(row.seq),
        createdAt: row.created_at.toISOString(),
        recipientIds: recipients.rows.map((item) => item.user_id)
      };
    });
    if (requestId) await this.audit.record({ actorUserId: userId, action: "community.message.posted", entityType: "community_message", entityId: message.id, requestId, metadata: { communityId, channelId } });
    const createMessageNotification = this.notifications.createCommunityMessageNotification;
    if (typeof createMessageNotification === "function") {
      const mentionedIds = new Set(mentions);
      await Promise.all(message.recipientIds.map(async (recipientId) => {
        if (!recipientId || recipientId === userId) return;
        const isMention = mentionedIds.has(recipientId);
        try {
          await createMessageNotification.call(this.notifications, {
            userId: recipientId,
            type: isMention ? "community.message.mention" : "community.message.new",
            title: isMention ? "You were mentioned in a community" : "New community message",
            body,
            communityId,
            scopeKey,
            isMention,
            data: { communityId, channelId, messageId: message.id, scopeKey, senderUserId: userId }
          });
        } catch {
        }
      }));
    }
    return {
      id: message.id,
      seq: message.seq,
      createdAt: message.createdAt,
      body,
      mediaUrls,
      replyToId,
      mentions,
      senderUserId: userId,
      pinned: false
    };
  }

  private async resolveMentions(communityId: string, body: string, explicitIds: readonly string[]): Promise<string[]> {
    const explicit = [...new Set(explicitIds.filter((id): id is string => typeof id === "string" && id.length > 0))].slice(0, 50);
    const handles = [...new Set(
      [...body.matchAll(/(?:^|[^a-zA-Z0-9_.])@([a-zA-Z0-9_]{3,30})(?![a-zA-Z0-9_])/g)]
        .map((match) => (match[1] ?? "").toLowerCase())
        .filter(Boolean)
    )].slice(0, 50);
    if (explicit.length === 0 && handles.length === 0) return [];
    const resolved = await this.database.query<{ user_id: string; handle: string | null }>(
      `SELECT cm.user_id,sp.handle
       FROM social_community_members cm
       LEFT JOIN social_profiles sp ON sp.user_id=cm.user_id
       WHERE cm.community_id=$1 AND cm.status='active'
         AND (cm.user_id = ANY($2::uuid[]) OR lower(sp.handle) = ANY($3::text[]))`,
      [communityId,explicit,handles]
    );
    const memberIds = new Set(resolved.rows.map((row) => row.user_id));
    const byHandle = new Map<string, string>();
    for (const row of resolved.rows) {
      if (row.handle) byHandle.set(row.handle.toLowerCase(), row.user_id);
    }
    const result: string[] = [];
    const seen = new Set<string>();
    const add = (userId: string | undefined) => {
      if (userId && memberIds.has(userId) && !seen.has(userId)) {
        seen.add(userId);
        result.push(userId);
      }
    };
    for (const id of explicit) add(id);
    for (const handle of handles) add(byHandle.get(handle));
    return result.slice(0, 20);
  }

  async listMessages(userId: string, communityId: string, channelId: string | null, limit = 50, beforeSeq?: number) {
    const auth = await this.assertMember(userId, communityId);
    if (channelId) {
      const channelAuth = await this.authority(userId, communityId, "channel", channelId);
      if (channelAuth.channel?.visibility === "private" && !auth.isOwner && !channelAuth.isScopeOwner && !channelAuth.capabilities.has("edit_channel") && !channelAuth.capabilities.has("boost_channel")) {
        throw new ForbiddenException("This channel is restricted to its editors.");
      }
    }
    const rows = await this.database.query<{
      id: string; seq: string; channel_id: string | null; sender_user_id: string; body: string;
      media_urls: string[]; pinned: boolean; deleted_at: Date | null; created_at: Date; edited_at: Date | null;
      display_name: string | null; sender_handle: string | null; reply_to_id: string | null; mentions: unknown;
      reactions: unknown; my_reactions: unknown;
    }>(
      `SELECT m.id,m.seq,m.channel_id,m.sender_user_id,m.body,m.media_urls,m.pinned,m.deleted_at,m.created_at,m.edited_at,
              u.display_name,sp.handle AS sender_handle,m.reply_to_id,m.mentions,
              COALESCE(rc.counts,'{}'::jsonb) AS reactions,
              COALESCE(mr.mine,'[]'::jsonb) AS my_reactions
       FROM community_messages m
       JOIN users u ON u.id=m.sender_user_id
       LEFT JOIN social_profiles sp ON sp.user_id=m.sender_user_id
       LEFT JOIN LATERAL (
         SELECT jsonb_object_agg(reaction,total) AS counts
         FROM (SELECT reaction,count(*)::int AS total FROM community_message_reactions WHERE message_id=m.id GROUP BY reaction) counts_by_reaction
       ) rc ON true
       LEFT JOIN LATERAL (
         SELECT jsonb_agg(reaction) AS mine FROM community_message_reactions WHERE message_id=m.id AND user_id=$5
       ) mr ON true
       WHERE m.community_id=$1 AND m.channel_id IS NOT DISTINCT FROM $2
         AND m.deleted_at IS NULL AND ($3::bigint IS NULL OR m.seq < $3)
       ORDER BY m.seq DESC LIMIT $4`,
      [communityId,channelId,beforeSeq ?? null,Math.min(Math.max(limit,1),100),userId]
    );
    return {
      items: rows.rows.reverse().map((row) => ({
        id: row.id, seq: Number(row.seq), channelId: row.channel_id, senderUserId: row.sender_user_id,
        senderName: row.display_name, senderHandle: row.sender_handle ?? null, body: row.deleted_at ? "[deleted]" : row.body,
        mediaUrls: row.deleted_at ? [] : (row.media_urls ?? []), pinned: row.pinned,
        replyToId: row.reply_to_id ?? null,
        mentions: row.deleted_at ? [] : normalizeMentionIds(row.mentions),
        reactions: row.deleted_at ? {} : normalizeReactionMap(row.reactions),
        myReactions: !row.deleted_at && Array.isArray(row.my_reactions) ? row.my_reactions.filter((item): item is string => typeof item === "string") : [],
        createdAt: row.created_at.toISOString(), editedAt: row.edited_at?.toISOString() ?? null
      }))
    };
  }

  async moderateMessage(userId: string, communityId: string, messageId: string, action: "pin" | "unpin" | "delete", requestId: string | null) {
    const existing = await this.database.query<{ channel_id: string | null }>(
      "SELECT channel_id FROM community_messages WHERE id=$1 AND community_id=$2 AND deleted_at IS NULL", [messageId,communityId]
    );
    const row = existing.rows[0];
    if (!row) throw new NotFoundException("Message not found.");
    const capability: Capability = action === "delete" ? "delete_messages" : "pin_messages";
    await this.assertPermission(userId, communityId, capability, row.channel_id);
    await this.transaction(async (query, emit) => {
      if (action === "delete") await query("UPDATE community_messages SET deleted_at=now() WHERE id=$1", [messageId]);
      else await query("UPDATE community_messages SET pinned=$2 WHERE id=$1", [messageId,action === "pin"]);
      await emit(`community.message.${action === "delete" ? "deleted" : action === "pin" ? "pinned" : "unpinned"}`, {
        communityId, actorUserId: userId, channelId: row.channel_id, messageId
      }, row.channel_id);
    });
    await this.audit.record({ actorUserId: userId, action: `community.message.${action}`, entityType: "community_message", entityId: messageId, requestId, metadata: { communityId, channelId: row.channel_id } });
    return { messageId, action };
  }

  /**
   * Ordered community-wide event stream after `sinceSeq` used by WebSocket
   * reconnect/resume. Sequence numbers are global per community, so all rooms
   * consume the same contiguous stream and clients filter by `channelId`.
   */
  async eventsSince(userId: string, communityId: string, sinceSeq: number, limit = 100) {
    await this.assertMember(userId, communityId);
    const rows = await this.database.query<{
      seq: string; channel_id: string | null; event_type: string; actor_user_id: string | null; payload: Record<string, unknown>; created_at: Date;
    }>(
      `SELECT seq,channel_id,event_type,actor_user_id,payload,created_at FROM community_events
       WHERE community_id=$1 AND seq > $2
       ORDER BY seq ASC LIMIT $3`,
      [communityId,Math.max(0,Math.floor(sinceSeq)),Math.min(Math.max(limit,1),200)]
    );
    return rows.rows.map((row) => ({
      seq: Number(row.seq), communityId, channelId: row.channel_id, eventType: row.event_type,
      actorUserId: row.actor_user_id ?? "", payload: row.payload, createdAt: row.created_at.toISOString()
    }));
  }

  async listJoinRequests(userId: string, communityId: string) {
    const auth = await this.authority(userId, communityId);
    if (!canPerform("approve_requests", auth)) {
      throw new ForbiddenException("Only the owner or admins with the approve requests permission can review join requests.");
    }
    const rows = await this.database.query<{ user_id: string; display_name: string | null; handle: string | null; created_at: Date }>(
      `SELECT cm.user_id,u.display_name,sp.handle,cm.created_at FROM social_community_members cm
       JOIN users u ON u.id=cm.user_id LEFT JOIN social_profiles sp ON sp.user_id=u.id
       WHERE cm.community_id=$1 AND cm.status='pending' ORDER BY cm.created_at LIMIT 100`, [communityId]
    );
    return { items: rows.rows.map((row) => ({ userId: row.user_id, displayName: row.display_name, handle: row.handle, requestedAt: row.created_at.toISOString() })) };
  }

  async reviewJoinRequest(userId: string, communityId: string, targetUserId: string, action: "approve" | "reject", requestId: string | null) {
    await this.assertJoinApprover(userId, communityId);
    await this.transaction(async (query, emit) => {
      const row = await query<{ status: string }>("SELECT status FROM social_community_members WHERE community_id=$1 AND user_id=$2 FOR UPDATE", [communityId, targetUserId]);
      const current = row.rows[0];
      if (!current || current.status !== "pending") throw new NotFoundException("Join request not found.");
      if (action === "approve") {
        await query("UPDATE social_community_members SET status='active', responded_at=now() WHERE community_id=$1 AND user_id=$2", [communityId, targetUserId]);
      } else {
        await query("DELETE FROM social_community_members WHERE community_id=$1 AND user_id=$2 AND status='pending'", [communityId, targetUserId]);
      }
      await emit(`community.join.${action}d`, { communityId, actorUserId: userId, targetUserId });
    });
    await this.audit.record({ actorUserId: userId, action: `community.join.${action}`, entityType: "social_community", entityId: communityId, requestId, metadata: { targetUserId } });
    if (action === "approve") {
      await this.notifications.create({ userId: targetUserId, type: "community.join_approved", title: "Join request approved", body: "Your request to join the community was approved.", data: { communityId } });
    }
    return { status: action === "approve" ? "active" : "rejected" };
  }

  async toggleReaction(
    userId: string,
    communityId: string,
    messageId: string,
    reaction: string,
    requestId: string | null = null
  ): Promise<{ reaction: string; reacted: boolean; count: number }> {
    await this.assertMember(userId, communityId);
    if (!(COMMUNITY_REACTIONS as readonly string[]).includes(reaction)) {
      throw new BadRequestException("Unsupported message reaction.");
    }
    const messageResult = await this.database.query<{ id: string; channel_id: string | null }>(
      "SELECT id,channel_id FROM community_messages WHERE id=$1 AND community_id=$2 AND deleted_at IS NULL",
      [messageId,communityId]
    );
    const message = messageResult.rows[0];
    if (!message) throw new NotFoundException("Message not found.");
    const result = await this.transaction(async (query, emit) => {
      const existing = await query<{ reaction: string }>(
        "SELECT reaction FROM community_message_reactions WHERE message_id=$1 AND user_id=$2 FOR UPDATE",
        [messageId,userId]
      );
      let reacted: boolean;
      if (existing.rows[0]?.reaction === reaction) {
        await query("DELETE FROM community_message_reactions WHERE message_id=$1 AND user_id=$2", [messageId,userId]);
        reacted = false;
      } else {
        await query(
          `INSERT INTO community_message_reactions (message_id,user_id,reaction)
           VALUES ($1,$2,$3)
           ON CONFLICT (message_id,user_id) DO UPDATE SET reaction=EXCLUDED.reaction,created_at=now()`,
          [messageId,userId,reaction]
        );
        reacted = true;
      }
      const countResult = await query<{ count: string }>(
        "SELECT count(*)::text AS count FROM community_message_reactions WHERE message_id=$1 AND reaction=$2",
        [messageId,reaction]
      );
      const count = Number(countResult.rows[0]?.count ?? 0);
      await emit("community.message.reacted", {
        communityId, actorUserId: userId, channelId: message.channel_id, messageId, userId, reaction, reacted, count
      }, message.channel_id);
      return { reaction, reacted, count };
    });
    if (requestId) await this.audit.record({ actorUserId: userId, action: "community.message.reacted", entityType: "community_message", entityId: messageId, requestId, metadata: { communityId, reaction, reacted: result.reacted } });
    return result;
  }

  async getUnread(userId: string, communityId: string, channelId?: string | null): Promise<Record<string, number>> {
    await this.assertMember(userId, communityId);
    const rows = await this.database.query<{ scope_key: string; unread_count: number | string }>(
      "SELECT scope_key,unread_count FROM community_unread WHERE community_id=$1 AND user_id=$2",
      [communityId,userId]
    );
    const filterScope = channelId !== undefined ? (channelId ?? "group") : null;
    const unread: Record<string, number> = {};
    for (const row of rows.rows) {
      if (filterScope !== null && row.scope_key !== filterScope) continue;
      unread[row.scope_key] = Number(row.unread_count) || 0;
    }
    return unread;
  }

  async markRead(
    userId: string,
    communityId: string,
    input?: string | { channelId?: string | null; lastReadSeq?: number | null } | null,
    lastReadSeqArg?: number | null
  ) {
    const options = typeof input === "object" && input !== null
      ? { channelId: input.channelId ?? null, lastReadSeq: input.lastReadSeq ?? null }
      : { channelId: typeof input === "string" ? input : null, lastReadSeq: lastReadSeqArg ?? null };
    const scopeKey = options.channelId ?? "group";
    await this.assertMember(userId, communityId);
    if (options.channelId) await this.authority(userId, communityId, "channel", options.channelId);
    let lastReadSeq = options.lastReadSeq !== null ? Math.floor(Number(options.lastReadSeq)) : null;
    if (lastReadSeq !== null && !Number.isFinite(lastReadSeq)) throw new BadRequestException("lastReadSeq must be a number.");
    if (lastReadSeq === null) {
      const maxSeq = await this.database.query<{ seq: string | number }>(
        "SELECT COALESCE(max(seq),0)::text AS seq FROM community_messages WHERE community_id=$1 AND channel_id IS NOT DISTINCT FROM $2",
        [communityId,options.channelId]
      );
      lastReadSeq = Number(maxSeq.rows[0]?.seq ?? 0);
    }
    lastReadSeq = Math.max(0, lastReadSeq);
    const upserted = await this.database.query<{ unread_count: number; last_read_seq: string | number }>(
      `INSERT INTO community_unread (community_id,user_id,scope_key,unread_count,last_read_seq)
       VALUES ($1,$2,$3,0,$4)
       ON CONFLICT (community_id,user_id,scope_key) DO UPDATE
       SET unread_count=0,last_read_seq=GREATEST(community_unread.last_read_seq,EXCLUDED.last_read_seq)
       RETURNING unread_count,last_read_seq`,
      [communityId,userId,scopeKey,lastReadSeq]
    );
    const row = upserted.rows[0];
    return {
      scopeKey,
      channelId: options.channelId,
      unreadCount: Number(row?.unread_count ?? 0),
      lastReadSeq: Number(row?.last_read_seq ?? lastReadSeq)
    };
  }

  async setMute(
    userId: string,
    communityId: string,
    input?: string | boolean | { channelId?: string | null; muted?: boolean } | null,
    mutedArg?: boolean
  ) {
    const options = typeof input === "object" && input !== null
      ? { channelId: input.channelId ?? null, muted: input.muted }
      : typeof input === "boolean"
        ? { channelId: null, muted: input }
        : { channelId: typeof input === "string" ? input : null, muted: mutedArg };
    if (typeof options.muted !== "boolean") throw new BadRequestException("muted must be a boolean.");
    const scopeKey = options.channelId ?? "group";
    await this.assertMember(userId, communityId);
    if (options.channelId) await this.authority(userId, communityId, "channel", options.channelId);
    await this.database.query(
      `INSERT INTO community_mutes (community_id,user_id,scope_key,muted)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (community_id,user_id,scope_key) DO UPDATE SET muted=EXCLUDED.muted,updated_at=now()`,
      [communityId,userId,scopeKey,options.muted]
    );
    return { scopeKey, channelId: options.channelId, muted: options.muted };
  }

  async getMutes(userId: string, communityId: string): Promise<Record<string, boolean>> {
    await this.assertMember(userId, communityId);
    const rows = await this.database.query<{ scope_key: string; muted: boolean }>(
      "SELECT scope_key,muted FROM community_mutes WHERE community_id=$1 AND user_id=$2",
      [communityId,userId]
    );
    const mutes: Record<string, boolean> = {};
    for (const row of rows.rows) mutes[row.scope_key] = Boolean(row.muted);
    return mutes;
  }

  async sendTyping(userId: string, communityId: string, channelId: string | null = null) {
    await this.assertMember(userId, communityId);
    const normalizedChannelId = channelId ?? null;
    if (normalizedChannelId) await this.authority(userId, communityId, "channel", normalizedChannelId);
    if (this.redis) {
      await this.redis.publish("community:typing", { communityId, channelId: normalizedChannelId, actorUserId: userId }).catch(() => undefined);
    }
    return { typing: true };
  }

  async setRole(
    userId: string,
    communityId: string,
    targetUserId: string,
    role: "admin" | "moderator" | "member",
    requestId: string | null = null
  ) {
    if (role !== "admin" && role !== "moderator" && role !== "member") {
      throw new BadRequestException("Role must be admin, moderator, or member.");
    }
    const auth = await this.authority(userId, communityId);
    if (!auth.isOwner && !canPerform("manage_roles", auth)) {
      throw new ForbiddenException("Only the community owner or members with manage roles permission can change roles.");
    }
    const targetResult = await this.database.query<{ member_role: string }>(
      "SELECT member_role FROM social_community_members WHERE community_id=$1 AND user_id=$2",
      [communityId,targetUserId]
    );
    const target = targetResult.rows[0];
    if (!target) throw new NotFoundException("Member not found in this community.");
    if (auth.community.owner_user_id === targetUserId || target.member_role === "owner") {
      throw new ForbiddenException("The community owner role cannot be changed.");
    }
    await this.transaction(async (query, emit) => {
      await query("UPDATE social_community_members SET member_role=$3 WHERE community_id=$1 AND user_id=$2", [communityId,targetUserId,role]);
      await emit("community.member.role_changed", { communityId, actorUserId: userId, targetUserId, role });
    });
    await this.audit.record({ actorUserId: userId, action: "community.role.changed", entityType: "social_community", entityId: communityId, requestId, metadata: { targetUserId, role } });
    await this.notifications.create({
      userId: targetUserId,
      type: "community.role.changed",
      title: "Community role updated",
      body: role === "member" ? "Your community role is now member." : `You are now a ${role} in this community.`,
      data: { communityId, role }
    });
    return { role };
  }

  async banUser(
    userId: string,
    communityId: string,
    targetUserId: string,
    reason?: string | null,
    requestId: string | null = null
  ) {
    const auth = await this.authority(userId, communityId);
    if (!auth.isOwner && !canPerform("remove_members", auth) && !canPerform("manage_roles", auth)) {
      throw new ForbiddenException("You do not have permission to ban members in this community.");
    }
    const cleanReason = clean(reason);
    if (cleanReason !== null && cleanReason.length > 500) throw new BadRequestException("Ban reason must be at most 500 characters.");
    if (auth.community.owner_user_id === targetUserId) throw new ForbiddenException("The community owner cannot be banned.");
    const targetResult = await this.database.query<{ member_role: string }>(
      "SELECT member_role FROM social_community_members WHERE community_id=$1 AND user_id=$2",
      [communityId,targetUserId]
    );
    if (targetResult.rows[0]?.member_role === "owner") throw new ForbiddenException("The community owner cannot be banned.");

    await this.transaction(async (query, emit) => {
      await query(
        `INSERT INTO community_bans (community_id,user_id,banned_by_user_id,reason)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (community_id,user_id) DO UPDATE SET banned_by_user_id=EXCLUDED.banned_by_user_id,reason=EXCLUDED.reason`,
        [communityId,targetUserId,userId,cleanReason]
      );
      await query("DELETE FROM community_permission_grants WHERE community_id=$1 AND user_id=$2", [communityId,targetUserId]);
      await query("DELETE FROM social_community_members WHERE community_id=$1 AND user_id=$2", [communityId,targetUserId]);
      await this.deleteMemberScopeData(query, communityId, targetUserId);
      await emit("community.member.banned", { communityId, actorUserId: userId, targetUserId, reason: cleanReason });
    });
    await this.audit.record({ actorUserId: userId, action: "community.member.banned", entityType: "social_community", entityId: communityId, requestId, metadata: { targetUserId, reason: cleanReason } });
    return { banned: true };
  }

  async unbanUser(
    userId: string,
    communityId: string,
    targetUserId: string,
    requestIdOrReason?: string | null,
    requestId?: string | null
  ) {
    const auth = await this.authority(userId, communityId);
    if (!auth.isOwner && !canPerform("remove_members", auth) && !canPerform("manage_roles", auth)) {
      throw new ForbiddenException("You do not have permission to unban members in this community.");
    }
    const effectiveRequestId = requestId !== undefined ? requestId : (requestIdOrReason ?? null);
    await this.transaction(async (query, emit) => {
      await query("DELETE FROM community_bans WHERE community_id=$1 AND user_id=$2", [communityId,targetUserId]);
      await emit("community.member.unbanned", { communityId, actorUserId: userId, targetUserId });
    });
    await this.audit.record({ actorUserId: userId, action: "community.member.unbanned", entityType: "social_community", entityId: communityId, requestId: effectiveRequestId, metadata: { targetUserId } });
    return { banned: false };
  }

  private async deleteMemberScopeData(query: Query, communityId: string, targetUserId: string): Promise<void> {
    await query("DELETE FROM community_mutes WHERE community_id=$1 AND user_id=$2", [communityId,targetUserId]);
    await query("DELETE FROM community_unread WHERE community_id=$1 AND user_id=$2", [communityId,targetUserId]);
    await query(
      `DELETE FROM community_message_reactions WHERE user_id=$2
       AND message_id IN (SELECT id FROM community_messages WHERE community_id=$1)`,
      [communityId,targetUserId]
    );
  }

  async reportContent(
    userId: string,
    communityId: string,
    input: Readonly<{
      kind: "message" | "community" | "member";
      reason: "spam" | "harassment" | "hate" | "misinformation" | "unsafe" | "other";
      messageId?: string | null;
      reportedUserId?: string | null;
      details?: string | null;
    }>,
    requestId: string | null = null
  ): Promise<{ reported: true }> {
    if (!(COMMUNITY_REPORT_KINDS as readonly string[]).includes(input.kind)) throw new BadRequestException("Invalid report kind.");
    if (!(COMMUNITY_REPORT_REASONS as readonly string[]).includes(input.reason)) throw new BadRequestException("Invalid report reason.");
    const messageId = input.messageId ?? null;
    const reportedUserId = input.reportedUserId ?? null;
    const details = clean(input.details);
    if (details !== null && details.length > 500) throw new BadRequestException("Report details must be at most 500 characters.");
    if (input.kind === "message" && (!messageId || reportedUserId)) {
      throw new BadRequestException("Message reports require messageId and cannot include reportedUserId.");
    }
    if (input.kind === "member" && (!reportedUserId || messageId)) {
      throw new BadRequestException("Member reports require reportedUserId and cannot include messageId.");
    }
    if (input.kind === "community" && (messageId || reportedUserId)) {
      throw new BadRequestException("Community reports cannot include messageId or reportedUserId.");
    }
    if (reportedUserId !== null && reportedUserId === userId) {
      throw new BadRequestException("You cannot report yourself.");
    }
    await this.authority(userId, communityId);
    await this.database.query(
      `INSERT INTO community_reports (community_id,reporter_user_id,kind,message_id,reported_user_id,reason,details)
       SELECT $1,$2,$3,$4,$5,$6,$7
       WHERE ($3 <> 'message' OR EXISTS (SELECT 1 FROM community_messages WHERE id=$4 AND community_id=$1))
         AND ($5 IS NULL OR EXISTS (SELECT 1 FROM users WHERE id=$5))
       ON CONFLICT DO NOTHING`,
      [communityId,userId,input.kind,messageId,reportedUserId,input.reason,details]
    );
    await this.audit.record({ actorUserId: userId, action: "community.report.created", entityType: "social_community", entityId: communityId, requestId, metadata: { kind: input.kind, reason: input.reason } });
    return { reported: true };
  }

  async createInvite(
    userId: string,
    communityId: string,
    input?: Readonly<{ maxUses?: number | null; expiresAt?: string | Date | null }> | null,
    requestId: string | null = null
  ) {
    const auth = await this.authority(userId, communityId);
    if (!auth.isOwner && !canPerform("manage_invites", auth)) {
      throw new ForbiddenException("Only the community owner or members with manage invites permission can create invites.");
    }
    const maxUses = input?.maxUses ?? null;
    if (maxUses !== null && (!Number.isInteger(maxUses) || maxUses <= 0 || maxUses > 1_000_000)) {
      throw new BadRequestException("maxUses must be a positive integer.");
    }
    let expiresAt: Date | null = null;
    if (input?.expiresAt !== undefined && input.expiresAt !== null) {
      const parsed = input.expiresAt instanceof Date ? input.expiresAt : new Date(input.expiresAt);
      if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
        throw new BadRequestException("expiresAt must be a valid future date.");
      }
      expiresAt = parsed;
    }
    const token = randomBytes(18).toString("base64url");
    const inserted = await this.database.query<{ id: string }>(
      `INSERT INTO community_invites (community_id,token,created_by,max_uses,expires_at)
       VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [communityId,token,userId,maxUses,expiresAt]
    );
    const id = inserted.rows[0]?.id ?? randomUUID();
    await this.audit.record({ actorUserId: userId, action: "community.invite.created", entityType: "social_community", entityId: communityId, requestId, metadata: { inviteId: id, maxUses } });
    return { id, token, deepLink: `deliveryapp://community/${token}`, path: `/c/${token}` };
  }

  async listInvites(userId: string, communityId: string) {
    const auth = await this.authority(userId, communityId);
    if (!auth.isOwner && !canPerform("manage_invites", auth)) {
      throw new ForbiddenException("Only the community owner or members with manage invites permission can view invites.");
    }
    const rows = await this.database.query<{
      id: string; token: string; max_uses: number | null; use_count: number; expires_at: Date | string | null;
      revoked_at: Date | string | null; created_at: Date | string; created_by: string;
    }>(
      `SELECT id,token,max_uses,use_count,expires_at,revoked_at,created_at,created_by
       FROM community_invites WHERE community_id=$1 ORDER BY created_at DESC LIMIT 100`,
      [communityId]
    );
    return {
      items: rows.rows.map((row) => ({
        id: row.id,
        token: row.token,
        deepLink: `deliveryapp://community/${row.token}`,
        path: `/c/${row.token}`,
        maxUses: row.max_uses,
        useCount: row.use_count,
        expiresAt: toIsoOrNull(row.expires_at),
        revokedAt: toIsoOrNull(row.revoked_at),
        createdAt: toIsoOrNull(row.created_at),
        createdBy: row.created_by
      }))
    };
  }

  async revokeInvite(userId: string, communityId: string, inviteId: string, requestId: string | null = null) {
    const auth = await this.authority(userId, communityId);
    if (!auth.isOwner && !canPerform("manage_invites", auth)) {
      throw new ForbiddenException("Only the community owner or members with manage invites permission can revoke invites.");
    }
    const result = await this.database.query(
      "UPDATE community_invites SET revoked_at=COALESCE(revoked_at,now()) WHERE id=$1 AND community_id=$2",
      [inviteId,communityId]
    );
    if (result.rowCount === 0) throw new NotFoundException("Invite not found.");
    await this.audit.record({ actorUserId: userId, action: "community.invite.revoked", entityType: "social_community", entityId: communityId, requestId, metadata: { inviteId } });
    return { revoked: true };
  }

  async getInviteByToken(token: string) {
    if (typeof token !== "string" || token.length < 12 || token.length > 64) {
      throw new NotFoundException("Invite link is invalid or no longer available.");
    }
    const result = await this.database.query<{
      community_id: string; name: string; community_type: "group" | "channel"; catalog_slug: string | null;
      visibility: "public" | "private"; join_requires_approval: boolean; avatar_url: string | null;
      member_count: string | number; max_uses: number | null; use_count: number;
      expires_at: Date | string | null; revoked_at: Date | string | null;
    }>(
      `SELECT i.community_id,c.name,c.community_type,c.catalog_slug,c.visibility,c.join_requires_approval,c.avatar_url,
              i.max_uses,i.use_count,i.expires_at,i.revoked_at,
              (SELECT count(*)::text FROM social_community_members cm WHERE cm.community_id=c.id AND cm.status='active') AS member_count
       FROM community_invites i JOIN social_communities c ON c.id=i.community_id
       WHERE i.token=$1`,
      [token]
    );
    const row = result.rows[0];
    if (!row || row.revoked_at || (row.expires_at && new Date(row.expires_at).getTime() <= Date.now())) {
      throw new NotFoundException("Invite link is invalid or no longer available.");
    }
    if (row.max_uses !== null && Number(row.use_count) >= Number(row.max_uses)) {
      throw new NotFoundException("Invite link has reached its maximum uses.");
    }
    return {
      communityId: row.community_id,
      name: row.name,
      communityType: row.community_type ?? "group",
      catalog: row.catalog_slug ?? null,
      visibility: row.visibility,
      joinRequiresApproval: Boolean(row.join_requires_approval),
      memberCount: Number(row.member_count ?? 0),
      avatarUrl: row.avatar_url ?? null
    };
  }

  async joinByToken(userId: string, token: string, requestId: string | null = null) {
    if (typeof token !== "string" || token.length < 12 || token.length > 64) {
      throw new NotFoundException("Invite link is invalid or no longer available.");
    }
    const outcome = await this.transaction(async (query, emit) => {
      const inviteResult = await query<{
        id: string; community_id: string; max_uses: number | null; use_count: number;
        expires_at: Date | string | null; revoked_at: Date | string | null;
      }>(
        "SELECT id,community_id,max_uses,use_count,expires_at,revoked_at FROM community_invites WHERE token=$1 FOR UPDATE",
        [token]
      );
      const invite = inviteResult.rows[0];
      if (!invite || invite.revoked_at || (invite.expires_at && new Date(invite.expires_at).getTime() <= Date.now())) {
        throw new NotFoundException("Invite link is invalid or no longer available.");
      }
      const communityId = invite.community_id;
      const banned = await query<{ user_id: string }>(
        "SELECT user_id FROM community_bans WHERE community_id=$1 AND user_id=$2",
        [communityId,userId]
      );
      if (banned.rows[0]) throw new ForbiddenException("You are banned from this community.");

      const communityResult = await query<{ join_requires_approval: boolean; owner_user_id: string }>(
        "SELECT join_requires_approval,owner_user_id FROM social_communities WHERE id=$1",
        [communityId]
      );
      const community = communityResult.rows[0];
      if (!community) throw new NotFoundException("Community not found.");

      const memberResult = await query<{ status: string }>(
        "SELECT status FROM social_community_members WHERE community_id=$1 AND user_id=$2",
        [communityId,userId]
      );
      const existingStatus = memberResult.rows[0]?.status ?? null;
      if (existingStatus === "active" || community.owner_user_id === userId) {
        return { communityId, status: "active", inviteId: invite.id, alreadyMember: true };
      }
      if (invite.max_uses !== null && Number(invite.use_count) >= Number(invite.max_uses)) {
        throw new NotFoundException("Invite link has reached its maximum uses.");
      }
      const status = community.join_requires_approval ? "pending" : "active";
      await query(
        `INSERT INTO social_community_members (community_id,user_id,status,responded_at)
         VALUES ($1,$2,$3,now())
         ON CONFLICT (community_id,user_id) DO UPDATE
         SET status=CASE WHEN social_community_members.status='active' THEN 'active' ELSE EXCLUDED.status END,responded_at=now()`,
        [communityId,userId,status]
      );
      await query("UPDATE community_invites SET use_count=use_count+1 WHERE id=$1", [invite.id]);
      await emit("community.join.changed", { communityId, actorUserId: userId, memberUserId: userId, targetUserId: userId, status, inviteId: invite.id });
      return { communityId, status, inviteId: invite.id, alreadyMember: false };
    });

    await this.audit.record({ actorUserId: userId, action: "community.invite.joined", entityType: "social_community", entityId: outcome.communityId, requestId, metadata: { inviteId: outcome.inviteId, status: outcome.status } });
    if (outcome.status === "pending" && !outcome.alreadyMember) {
      const approvers = await this.database.query<{ user_id: string }>(
        `SELECT DISTINCT approver_id AS user_id FROM (
           SELECT owner_user_id AS approver_id FROM social_communities WHERE id=$1
           UNION
           SELECT user_id AS approver_id FROM community_permission_grants
           WHERE community_id=$1 AND scope_type='group' AND capability='approve_requests'
           UNION
           SELECT cm.user_id AS approver_id FROM social_community_members cm
           WHERE cm.community_id=$1 AND cm.status='active' AND cm.member_role IN ('owner','admin')
         ) pending_approvers WHERE approver_id IS NOT NULL AND approver_id<>$2`,
        [outcome.communityId,userId]
      );
      await Promise.all(approvers.rows.map(async (row) => {
        if (!row.user_id || row.user_id === userId) return;
        try {
          await this.notifications.create({
            userId: row.user_id,
            type: "community.join_requested",
            title: "New join request",
            body: "Someone requested to join your community.",
            data: { communityId: outcome.communityId, userId, inviteId: outcome.inviteId }
          });
        } catch {
        }
      }));
    }
    return { status: outcome.status };
  }

  /** Used by SocialService join-request approval to enforce the approve_requests capability. */
  async assertJoinApprover(userId: string, communityId: string): Promise<void> {
    const auth = await this.authority(userId, communityId);
    if (auth.isOwner) return;
    if (canPerform("approve_requests", auth)) return;
    throw new ForbiddenException("Only the owner or admins with the approve requests permission can review join requests.");
  }

  async uploadMedia(
    userId: string,
    input: Readonly<{ contentType: string; dataBase64: string }>
  ) {
    if (!this.cloudinary) throw new BadRequestException("Media uploads are not configured.");
    const contentType = input.contentType.trim().toLowerCase();
    const data = Buffer.from(input.dataBase64.replace(/\s+/g, ""), "base64");
    if (data.length === 0 || data.length > 8 * 1024 * 1024) {
      throw new BadRequestException("Image must be between 1 byte and 8 MB.");
    }
    const info = inspectRasterImage(data, contentType);
    if (!info || info.width < 64 || info.height < 64 || info.width > 4096 || info.height > 4096) {
      throw new BadRequestException("Upload a valid JPEG, PNG, or WebP image between 64 and 4096 pixels.");
    }
    const uploaded = await this.cloudinary.upload({
      data,
      contentType: info.contentType,
      resourceType: "image",
      publicId: `${this.cloudinary.settings.folder}/communities/${userId}/${Date.now()}`
    });
    return { url: uploaded.url, secureUrl: uploaded.url, publicId: uploaded.publicId };
  }
}

