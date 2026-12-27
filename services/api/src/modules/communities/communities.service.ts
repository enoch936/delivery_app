import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from "@nestjs/common";
import type { PoolClient, QueryResult, QueryResultRow } from "pg";
import { AuditService } from "../../common/audit.service.js";
import { DatabaseService } from "../../database/database.service.js";
import { RedisService } from "../../redis/redis.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { hasMerchantPermission } from "../merchant/merchant.permissions.js";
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

@Injectable()
export class CommunitiesService {
  constructor(
    private readonly database: DatabaseService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    @Optional() private readonly redis: RedisService | null = null
  ) {}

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
              owner_user_id,owner_merchant_id,owner_business_account_id
       FROM social_communities WHERE id=$1`, [communityId]
    );
    const community = communityResult.rows[0];
    if (!community) throw new NotFoundException("Community not found.");

    let channel: ChannelRow | null = null;
    if (channelId) {
      const channelResult = await executor<ChannelRow>(
        `SELECT id,community_id,slug,name,description,owner_user_id,visibility,boost_count,created_at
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
      permissions: [...auth.capabilities],
      channelPermissions,
      pendingRequestCount: pendingCount,
      channels
    };
  }

  async updateCommunity(
    userId: string,
    communityId: string,
    input: Readonly<{ name?: string; description?: string; rules?: string | null; joinRequiresApproval?: boolean; visibility?: "public" | "private" }>,
    requestId: string | null
  ) {
    const settingsChanged = input.joinRequiresApproval !== undefined || input.visibility !== undefined;
    await this.assertPermission(userId, communityId, settingsChanged ? "manage_settings" : "edit_info");
    const name = input.name === undefined ? undefined : clean(input.name) ?? undefined;
    const description = input.description === undefined ? undefined : clean(input.description) ?? undefined;
    if (name !== undefined && (name.length < 2 || name.length > 80)) throw new BadRequestException("Community name must be 2–80 characters.");
    if (description !== undefined && (description.length < 1 || description.length > 1200)) throw new BadRequestException("Community description must be 1–1,200 characters.");
    if (input.rules !== undefined && input.rules !== null && input.rules.length > 2000) throw new BadRequestException("Community rules must be at most 2,000 characters.");

    await this.transaction(async (query, emit) => {
      await query(
        `UPDATE social_communities
         SET name=coalesce($2,name), description=coalesce($3,description),
             rules=CASE WHEN $4::boolean THEN $5::text ELSE rules END,
             join_requires_approval=coalesce($6,join_requires_approval),
             visibility=coalesce($7,visibility)
         WHERE id=$1`,
        [communityId,name ?? null,description ?? null,input.rules !== undefined,input.rules ?? null,
          input.joinRequiresApproval ?? null,input.visibility ?? null]
      );
      await emit("community.info.updated", { communityId, actorUserId: userId, changes: Object.keys(input) });
    });
    await this.audit.record({ actorUserId: userId, action: "community.info.updated", entityType: "social_community", entityId: communityId, requestId, metadata: { fields: Object.keys(input) } });
    return this.getCommunity(userId, communityId);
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
      admins: row.admins ?? [],
      createdAt: row.created_at.toISOString()
    }));
  }

  async createChannel(
    userId: string,
    communityId: string,
    input: Readonly<{ slug: string; name: string; description?: string; visibility?: "public" | "private" }>,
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
        `INSERT INTO community_channels (community_id,slug,name,description,owner_user_id,visibility)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [communityId,slug,name,description,userId,input.visibility ?? "public"]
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
    input: Readonly<{ name?: string; description?: string; visibility?: "public" | "private" }>,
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
        `UPDATE community_channels SET name=coalesce($3,name),description=coalesce($4,description),visibility=coalesce($5,visibility)
         WHERE id=$1 AND community_id=$2`,
        [channelId,communityId,name ?? null,description ?? null,input.visibility ?? null]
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
    input: Readonly<{ channelId?: string | null; body: string; mediaUrls?: readonly string[] }>,
    requestId: string | null
  ) {
    const channelId = input.channelId ?? null;
    const auth = await this.assertMember(userId, communityId);
    if (channelId) {
      const channelAuth = await this.authority(userId, communityId, "channel", channelId);
      if (!channelAuth.isScopeOwner && !auth.isOwner && !channelAuth.capabilities.has("edit_channel") && !channelAuth.capabilities.has("boost_channel")) {
        throw new ForbiddenException("Only channel owners and editors can post to this channel.");
      }
    }
    const body = input.body.trim();
    const mediaUrls = (input.mediaUrls ?? []).filter((url) => typeof url === "string" && /^https:\/\//.test(url)).slice(0, 5);
    if (body.length < 1 || body.length > 4000) throw new BadRequestException("Message must be 1–4,000 characters.");
    const message = await this.transaction(async (query, emit) => {
      const inserted = await query<{ id: string; seq: string; created_at: Date }>(
        `INSERT INTO community_messages (community_id,channel_id,sender_user_id,body,media_urls)
         VALUES ($1,$2,$3,$4,$5::jsonb) RETURNING id,seq,created_at`,
        [communityId,channelId,userId,body,JSON.stringify(mediaUrls)]
      );
      const row = inserted.rows[0]!;
      const messageId = row.id;
      await emit(channelId ? "channel.message.created" : "group.message.created", {
        communityId, actorUserId: userId, channelId, messageId, body, mediaUrls, seq: Number(row.seq)
      }, channelId);
      return { id: messageId, seq: Number(row.seq), createdAt: row.created_at.toISOString() };
    });
    if (requestId) await this.audit.record({ actorUserId: userId, action: "community.message.posted", entityType: "community_message", entityId: message.id, requestId, metadata: { communityId, channelId } });
    return { ...message, body, mediaUrls, senderUserId: userId, pinned: false };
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
      display_name: string | null;
    }>(
      `SELECT m.id,m.seq,m.channel_id,m.sender_user_id,m.body,m.media_urls,m.pinned,m.deleted_at,m.created_at,m.edited_at,u.display_name
       FROM community_messages m JOIN users u ON u.id=m.sender_user_id
       WHERE m.community_id=$1 AND m.channel_id IS NOT DISTINCT FROM $2
         AND m.deleted_at IS NULL AND ($3::bigint IS NULL OR m.seq < $3)
       ORDER BY m.seq DESC LIMIT $4`,
      [communityId,channelId,beforeSeq ?? null,Math.min(Math.max(limit,1),100)]
    );
    return {
      items: rows.rows.reverse().map((row) => ({
        id: row.id, seq: Number(row.seq), channelId: row.channel_id, senderUserId: row.sender_user_id,
        senderName: row.display_name, body: row.deleted_at ? "[deleted]" : row.body,
        mediaUrls: row.deleted_at ? [] : (row.media_urls ?? []), pinned: row.pinned,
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

  /** Used by SocialService join-request approval to enforce the approve_requests capability. */
  async assertJoinApprover(userId: string, communityId: string): Promise<void> {
    const auth = await this.authority(userId, communityId);
    if (auth.isOwner) return;
    if (canPerform("approve_requests", auth)) return;
    throw new ForbiddenException("Only the owner or admins with the approve requests permission can review join requests.");
  }
}

