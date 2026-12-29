import assert from "node:assert/strict";
import test from "node:test";
import { ForbiddenException, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import type { AuditInput, AuditService } from "../src/common/audit.service.js";
import type { DatabaseService } from "../src/database/database.service.js";
import { COMMUNITY_REPORT_REASONS, CommunitiesService, type CommunityRealtimeEvent } from "../src/modules/communities/communities.service.js";
import { GROUP_CAPABILITIES, CHANNEL_CAPABILITIES } from "../src/modules/communities/community-permissions.js";
import { NotificationsService } from "../src/modules/notifications/notifications.service.js";
import { PushService } from "../src/modules/push/push.service.js";
import { communityTypingSocketMessage } from "../src/modules/realtime/community-subscriptions.js";

const COMMUNITY_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CHANNEL_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OWNER_ID = "owner-1";
const ADMIN_ID = "admin-1";
const MODERATOR_ID = "moderator-1";
const MEMBER_ID = "member-1";
const OTHER_ID = "other-1";
const MESSAGE_ID = "11111111-1111-4111-8111-111111111111";
const INVITE_ID = "22222222-2222-4222-8222-222222222222";

type Row = Record<string, unknown>;
type QueryLike = <T extends Row = Row>(text: string, values?: readonly unknown[]) => Promise<{ rows: T[]; rowCount: number }>;

type State = {
  community: Row;
  channels: Row[];
  members: Array<{ user_id: string; status: string; member_role: string }>;
  grants: Array<{ user_id: string; scope_type: string; channel_id: string | null; capability: string }>;
  handles: Record<string, string>;
  bans: Array<{ user_id: string; reason: string | null }>;
  messages: Array<Row & { id: string; seq: number; channel_id: string | null; mentions: string[]; reply_to_id: string | null; deleted_at: Date | null; media_urls: string[] }>;
  reactions: Array<{ message_id: string; user_id: string; reaction: string }>;
  unread: Array<{ community_id: string; user_id: string; scope_key: string; unread_count: number; last_read_seq: number }>;
  mutes: Array<{ community_id: string; user_id: string; scope_key: string; muted: boolean }>;
  invites: Array<Row & { id: string; token: string; use_count: number; max_uses: number | null; revoked_at: Date | null; expires_at: Date | null }>;
  reports: Row[];
  catalogActive: Set<string>;
  notifications: Array<Record<string, unknown>>;
  communityNotifications: Array<Record<string, unknown>>;
  audits: AuditInput[];
  events: CommunityRealtimeEvent[];
  published: Array<Record<string, unknown>>;
  statements: string[];
};

function makeState(): State {
  return {
    community: {
      id: COMMUNITY_ID, slug: "riders", name: "Riders", description: "Riders community",
      visibility: "public", join_requires_approval: false, rules: "Be kind",
      owner_user_id: OWNER_ID, owner_merchant_id: null, owner_business_account_id: null,
      community_type: "group", catalog_slug: "fashion", avatar_url: null, cover_url: null
    },
    channels: [{
      id: CHANNEL_ID, community_id: COMMUNITY_ID, slug: "news", name: "News", description: "Updates",
      owner_user_id: OWNER_ID, visibility: "public", boost_count: 0,
      created_at: new Date("2026-01-01T00:00:00.000Z"), read_only: false, is_announcement: false
    }],
    members: [
      { user_id: OWNER_ID, status: "active", member_role: "owner" },
      { user_id: ADMIN_ID, status: "active", member_role: "admin" },
      { user_id: MODERATOR_ID, status: "active", member_role: "moderator" },
      { user_id: MEMBER_ID, status: "active", member_role: "member" },
      { user_id: OTHER_ID, status: "active", member_role: "member" }
    ],
    grants: [],
    handles: { [OWNER_ID]: "owner", [ADMIN_ID]: "adminuser", [MODERATOR_ID]: "moduser", [MEMBER_ID]: "alice", [OTHER_ID]: "bob" },
    bans: [],
    messages: [],
    reactions: [],
    unread: [],
    mutes: [],
    invites: [],
    reports: [],
    catalogActive: new Set(["fashion", "food"]),
    notifications: [],
    communityNotifications: [],
    audits: [],
    events: [],
    published: [],
    statements: []
  };
}

function makeQuery(state: State): QueryLike {
  return async <T extends Row = Row>(text: string, values: readonly unknown[] = []) => {
    state.statements.push(text);
    let rows: Row[] = [];
    let rowCount = 0;

    if (text.startsWith("SELECT DISTINCT approver_id AS user_id FROM (")) {
      rows.push({ user_id: OWNER_ID }, { user_id: ADMIN_ID });
    } else if (text.includes("FROM social_communities WHERE id=$1")) {
      if (state.community.id === values[0]) rows.push({ ...state.community });
    } else if (text.includes("SELECT join_requires_approval,owner_user_id FROM social_communities WHERE id=$1")) {
      if (state.community.id === values[0]) rows.push({ ...state.community });
    } else if (text.includes("SELECT owner_user_id FROM social_communities WHERE id=$1")) {
      rows.push({ owner_user_id: state.community.owner_user_id });
    } else if (text.includes("FROM community_channels WHERE id=$1 AND community_id=$2")) {
      const found = state.channels.find((channel) => channel.id === values[0] && channel.community_id === values[1]);
      if (found) rows.push({ ...found });
    } else if (text.includes("SELECT status,member_role FROM social_community_members")) {
      const member = state.members.find((m) => m.user_id === values[1]);
      if (member) rows.push({ status: member.status, member_role: member.member_role });
    } else if (text.includes("SELECT capability FROM community_permission_grants")) {
      for (const grant of state.grants) {
        if (grant.user_id !== values[1] || grant.scope_type !== values[2]) continue;
        if (grant.scope_type === "channel" && grant.channel_id !== values[3]) continue;
        rows.push({ capability: grant.capability });
      }
    } else if (text.includes("SELECT channel_id,capability FROM community_permission_grants")) {
      for (const grant of state.grants) {
        if (grant.scope_type === "channel" && grant.user_id === values[1]) rows.push({ channel_id: grant.channel_id, capability: grant.capability });
      }
    } else if (text.startsWith("SELECT user_id FROM community_bans")) {
      const ban = state.bans.find((b) => b.user_id === values[1]);
      if (ban) rows.push({ user_id: ban.user_id });
    } else if (text.includes("FROM device_tokens dt")) {
      rows.push({ token: "device-token-1", notification_type: "offer.available" });
      rowCount = 1;
    } else if (text.startsWith("INSERT INTO notifications")) {
      const id = "notif-" + (state.notifications.length + 1);
      state.notifications.push({ userId: values[0], type: values[1], title: values[2], body: values[3], data: JSON.parse(String(values[4])) });
      rows.push({ id });
      rowCount = 1;
    } else if (text.startsWith("INSERT INTO notification_deliveries") || text.startsWith("UPDATE notification_deliveries")) {
      rowCount = 1;
    } else if (text.includes("SELECT count(*)::text AS count FROM social_community_members WHERE community_id=$1 AND status='pending'")) {
      rows.push({ count: String(state.members.filter((m) => m.status === "pending").length) });
    } else if (text.includes("SELECT count(*)::text AS count FROM social_community_members WHERE community_id=$1 AND status='active'")) {
      rows.push({ count: String(state.members.filter((m) => m.status === "active").length) });
    } else if (text.includes("SELECT ch.*,")) {
      for (const channel of state.channels) {
        rows.push({ ...channel, admins: [] });
      }
    } else if (text.includes("SELECT scope_key,unread_count FROM community_unread")) {
      for (const item of state.unread) {
        if (item.community_id === values[0] && item.user_id === values[1]) {
          rows.push({ scope_key: item.scope_key, unread_count: item.unread_count });
        }
      }
    } else if (text.startsWith("SELECT scope_key FROM community_mutes")) {
      for (const item of state.mutes) {
        if (item.community_id === values[0] && item.user_id === values[1] && item.muted &&
            (item.scope_key === "group" || item.scope_key === values[2])) {
          rows.push({ scope_key: item.scope_key });
        }
      }
    } else if (text.includes("SELECT scope_key,muted FROM community_mutes")) {
      for (const item of state.mutes) {
        if (item.community_id === values[0] && item.user_id === values[1]) {
          rows.push({ scope_key: item.scope_key, muted: item.muted });
        }
      }
    } else if (text.includes("SELECT slug FROM catalog_categories WHERE slug=$1 AND is_active=true")) {
      if (state.catalogActive.has(String(values[0]))) rows.push({ slug: String(values[0]) });
    } else if (text.startsWith("UPDATE social_communities")) {
      Object.assign(state.community, {
        name: values[1] ?? state.community.name,
        description: values[2] ?? state.community.description,
        rules: values[3] ? values[4] : state.community.rules,
        join_requires_approval: values[5] ?? state.community.join_requires_approval,
        visibility: values[6] ?? state.community.visibility,
        community_type: values[7] ?? state.community.community_type,
        catalog_slug: values[8] ? values[9] : state.community.catalog_slug,
        avatar_url: values[10] ? values[11] : state.community.avatar_url,
        cover_url: values[12] ? values[13] : state.community.cover_url
      });
      rowCount = 1;
    } else if (text.includes("FROM catalog_categories WHERE slug=$1")) {
      if (state.catalogActive.has(String(values[0]))) rows.push({ slug: String(values[0]) });
    } else if (text.includes("SELECT id FROM community_messages WHERE id=$1 AND community_id=$2 AND deleted_at IS NULL")) {
      const found = state.messages.find((m) => m.id === values[0] && m.community_id === values[1] && m.deleted_at === null);
      if (found) rows.push({ id: found.id });
    } else if (text.includes("SELECT cm.user_id,sp.handle")) {
      const explicit = (values[1] as string[]) ?? [];
      const handles = (values[2] as string[]) ?? [];
      for (const member of state.members) {
        if (member.status !== "active") continue;
        const handle = state.handles[member.user_id] ?? null;
        if (explicit.includes(member.user_id) || (handle && handles.includes(handle.toLowerCase()))) {
          rows.push({ user_id: member.user_id, handle });
        }
      }
    } else if (text.startsWith("INSERT INTO community_messages")) {
      const seq = state.messages.length + 1;
      const message = {
        id: String(values[0] ? "message-" + seq : "message"),
        seq,
        community_id: String(values[0]),
        channel_id: (values[1] as string | null) ?? null,
        sender_user_id: String(values[2]),
        body: String(values[3]),
        media_urls: JSON.parse(String(values[4])) as string[],
        reply_to_id: (values[5] as string | null) ?? null,
        mentions: JSON.parse(String(values[6])) as string[],
        pinned: false,
        deleted_at: null,
        created_at: new Date("2026-01-01T00:00:00.000Z"),
        edited_at: null
      };
      state.messages.push(message);
      rows.push({ id: message.id, seq: String(seq), created_at: message.created_at });
      rowCount = 1;
    } else if (text.includes("INSERT INTO community_unread") && text.includes("FROM social_community_members cm")) {
      for (const member of state.members) {
        if (member.status !== "active" || member.user_id === values[2]) continue;
        const existing = state.unread.find((u) => u.user_id === member.user_id && u.scope_key === values[1]);
        if (existing) existing.unread_count += 1;
        else state.unread.push({ community_id: String(values[0]), user_id: member.user_id, scope_key: String(values[1]), unread_count: 1, last_read_seq: 0 });
      }
      rowCount = state.members.length - 1;
    } else if (text.startsWith("INSERT INTO community_unread")) {
      const scopeKey = String(values[2]);
      const lastReadSeq = Number(values[3]);
      let item = state.unread.find((u) => u.user_id === values[1] && u.scope_key === scopeKey);
      if (!item) {
        item = { community_id: String(values[0]), user_id: String(values[1]), scope_key: scopeKey, unread_count: 0, last_read_seq: lastReadSeq };
        state.unread.push(item);
      } else {
        item.unread_count = 0;
        item.last_read_seq = Math.max(item.last_read_seq, lastReadSeq);
      }
      rows.push({ unread_count: item.unread_count, last_read_seq: item.last_read_seq });
      rowCount = 1;
    } else if (text.startsWith("SELECT cm.user_id FROM social_community_members cm WHERE cm.community_id=$1 AND cm.status='active' AND cm.user_id<>$2")) {
      for (const member of state.members) {
        if (member.status === "active" && member.user_id !== values[1]) rows.push({ user_id: member.user_id });
      }
    } else if (text.startsWith("SELECT COALESCE(max(seq),0)::text AS seq FROM community_messages")) {
      rows.push({ seq: String(state.messages.reduce((max, m) => Math.max(max, m.seq), 0)) });
    } else if (text.startsWith("SELECT m.id,m.seq,m.channel_id")) {
      for (const m of [...state.messages].reverse()) {
        if (m.community_id !== values[0] || m.channel_id !== values[1] || m.deleted_at !== null) continue;
        const reactions = state.reactions.filter((r) => r.message_id === m.id);
        const counts: Record<string, number> = {};
        for (const reaction of reactions) counts[reaction.reaction] = (counts[reaction.reaction] ?? 0) + 1;
        rows.push({
          ...m, display_name: String(m.sender_user_id), sender_handle: state.handles[String(m.sender_user_id)] ?? null,
          reactions: counts, my_reactions: reactions.filter((r) => r.user_id === values[4]).map((r) => r.reaction)
        });
      }
    } else if (text.startsWith("INSERT INTO community_events")) {
      const event: CommunityRealtimeEvent = {
        seq: state.events.length + 1,
        communityId: String(values[0]),
        channelId: (values[1] as string | null) ?? null,
        eventType: String(values[2]),
        actorUserId: String(values[3] ?? ""),
        payload: JSON.parse(String(values[4])) as Record<string, unknown>,
        createdAt: "2026-01-01T00:00:00.000Z"
      };
      state.events.push(event);
      state.published.push(event);
      rows.push({ seq: String(event.seq), created_at: new Date(event.createdAt) });
      rowCount = 1;
    } else if (text.includes("SELECT seq,channel_id,event_type,actor_user_id,payload,created_at FROM community_events")) {
      for (const event of state.events.filter((e) => e.seq > Number(values[1])).slice(0, Number(values[2]))) {
        rows.push({ seq: String(event.seq), channel_id: event.channelId, event_type: event.eventType, actor_user_id: event.actorUserId, payload: event.payload, created_at: new Date(event.createdAt) });
      }
    } else if (text.startsWith("INSERT INTO community_mutes")) {
      const key = { community_id: String(values[0]), user_id: String(values[1]), scope_key: String(values[2]), muted: Boolean(values[3]) };
      const found = state.mutes.find((m) => m.community_id === key.community_id && m.user_id === key.user_id && m.scope_key === key.scope_key);
      if (found) found.muted = key.muted;
      else state.mutes.push(key);
      rowCount = 1;
    } else if (text.startsWith("SELECT id,channel_id FROM community_messages WHERE id=$1 AND community_id=$2 AND deleted_at IS NULL")) {
      const found = state.messages.find((m) => m.id === values[0] && m.community_id === values[1] && m.deleted_at === null);
      if (found) rows.push({ id: found.id, channel_id: found.channel_id });
    } else if (text.startsWith("SELECT reaction FROM community_message_reactions WHERE message_id=$1 AND user_id=$2 FOR UPDATE")) {
      const found = state.reactions.find((r) => r.message_id === values[0] && r.user_id === values[1]);
      if (found) rows.push({ reaction: found.reaction });
    } else if (text.startsWith("DELETE FROM community_message_reactions WHERE message_id=$1 AND user_id=$2")) {
      state.reactions = state.reactions.filter((r) => !(r.message_id === values[0] && r.user_id === values[1]));
      rowCount = 1;
    } else if (text.startsWith("INSERT INTO community_message_reactions")) {
      state.reactions = state.reactions.filter((r) => !(r.message_id === values[0] && r.user_id === values[1]));
      state.reactions.push({ message_id: String(values[0]), user_id: String(values[1]), reaction: String(values[2]) });
      rowCount = 1;
    } else if (text.startsWith("SELECT count(*)::text AS count FROM community_message_reactions WHERE message_id=$1 AND reaction=$2")) {
      rows.push({ count: String(state.reactions.filter((r) => r.message_id === values[0] && r.reaction === values[1]).length) });
    } else if (text.startsWith("SELECT member_role FROM social_community_members WHERE community_id=$1 AND user_id=$2")) {
      const found = state.members.find((m) => m.user_id === values[1]);
      if (found) rows.push({ member_role: found.member_role });
    } else if (text.startsWith("UPDATE social_community_members SET member_role=$3")) {
      const found = state.members.find((m) => m.user_id === values[1]);
      if (found) found.member_role = String(values[2]);
      rowCount = found ? 1 : 0;
    } else if (text.startsWith("INSERT INTO community_bans")) {
      state.bans = state.bans.filter((b) => b.user_id !== values[1]);
      state.bans.push({ user_id: String(values[1]), reason: (values[3] as string | null) ?? null });
      rowCount = 1;
    } else if (text.startsWith("DELETE FROM community_bans")) {
      const before = state.bans.length;
      state.bans = state.bans.filter((b) => b.user_id !== values[1]);
      rowCount = before - state.bans.length;
    } else if (text.startsWith("DELETE FROM community_permission_grants WHERE community_id=$1 AND user_id=$2") && !text.includes("scope_type=$3")) {
      state.grants = state.grants.filter((g) => g.user_id !== values[1]);
      rowCount = 1;
    } else if (text.startsWith("DELETE FROM social_community_members WHERE community_id=$1 AND user_id=$2")) {
      const before = state.members.length;
      state.members = state.members.filter((m) => !(m.user_id === values[1] && (text.includes("member_role<>'owner'") || m.member_role !== "owner")));
      rowCount = before - state.members.length;
    } else if (text.startsWith("DELETE FROM community_mutes")) {
      state.mutes = state.mutes.filter((m) => m.user_id !== values[1]);
      rowCount = 1;
    } else if (text.startsWith("DELETE FROM community_unread")) {
      state.unread = state.unread.filter((u) => u.user_id !== values[1]);
      rowCount = 1;
    } else if (text.startsWith("DELETE FROM community_message_reactions WHERE user_id=$2")) {
      state.reactions = state.reactions.filter((r) => r.user_id !== values[1]);
      rowCount = 1;
    } else if (text.startsWith("INSERT INTO community_reports")) {
      state.reports.push({ community_id: values[0], reporter_user_id: values[1], kind: values[2], message_id: values[3], reported_user_id: values[4], reason: values[5], details: values[6] });
      rowCount = 1;
    } else if (text.startsWith("INSERT INTO community_invites")) {
      const invite = {
        id: INVITE_ID, community_id: String(values[0]), token: String(values[1]), created_by: String(values[2]),
        max_uses: (values[3] as number | null) ?? null, expires_at: (values[4] as Date | null) ?? null,
        use_count: 0, revoked_at: null, created_at: new Date("2026-01-01T00:00:00.000Z")
      };
      state.invites.push(invite);
      rows.push({ id: invite.id });
      rowCount = 1;
    } else if (text.includes("FROM community_invites WHERE community_id=$1 ORDER BY")) {
      for (const invite of state.invites) {
        if (invite.community_id === values[0]) rows.push({ ...invite });
      }
    } else if (text.startsWith("UPDATE community_invites SET revoked_at")) {
      const invite = state.invites.find((i) => i.id === values[0] && i.community_id === values[1]);
      if (invite) { invite.revoked_at = new Date("2026-01-01T00:00:00.000Z"); rowCount = 1; }
    } else if (text.includes("FROM community_invites i JOIN social_communities c ON c.id=i.community_id")) {
      const invite = state.invites.find((i) => i.token === values[0]);
      if (invite) rows.push({
        community_id: invite.community_id, name: state.community.name,
        community_type: state.community.community_type, catalog_slug: state.community.catalog_slug,
        visibility: state.community.visibility, join_requires_approval: state.community.join_requires_approval,
        avatar_url: state.community.avatar_url, max_uses: invite.max_uses, use_count: invite.use_count,
        expires_at: invite.expires_at, revoked_at: invite.revoked_at,
        member_count: String(state.members.filter((m) => m.status === "active").length)
      });
    } else if (text.startsWith("SELECT id,community_id,max_uses,use_count,expires_at,revoked_at FROM community_invites WHERE token=$1 FOR UPDATE")) {
      const invite = state.invites.find((i) => i.token === values[0]);
      if (invite) rows.push({ ...invite });
    } else if (text.includes("INSERT INTO social_community_members (community_id,user_id,status,responded_at)")) {
      const found = state.members.find((m) => m.user_id === values[1]);
      if (found) found.status = String(values[2]);
      else state.members.push({ user_id: String(values[1]), status: String(values[2]), member_role: "member" });
      rowCount = 1;
    } else if (text.startsWith("UPDATE community_invites SET use_count=use_count+1")) {
      const invite = state.invites.find((i) => i.id === values[0]);
      if (invite) invite.use_count += 1;
      rowCount = 1;
    } else if (text.includes("SELECT status FROM social_community_members WHERE community_id=$1 AND user_id=$2 FOR UPDATE")) {
      const found = state.members.find((m) => m.user_id === values[1]);
      if (found) rows.push({ status: found.status });
    }

    return { rows: rows as T[], rowCount };
  };
}

function makeHarness(state = makeState(), notificationImpl?: object) {
  const query = makeQuery(state);
  const database = {
    query,
    getPool: () => ({ query }),
    withTransaction: async <T>(work: (client: PoolClient) => Promise<T>) => work({ query } as unknown as PoolClient)
  } as unknown as DatabaseService;
  const audit = { record: async (input: AuditInput) => { state.audits.push(input); } } as unknown as AuditService;
  const notifications = notificationImpl ?? {
    create: async (input: Record<string, unknown>) => { state.notifications.push(input); return { id: "n-" + state.notifications.length }; },
    createCommunityMessageNotification: async (input: Record<string, unknown>) => { state.communityNotifications.push(input); return { id: "cn-" + state.communityNotifications.length }; }
  };
  const redis = { publish: async (channel: string, payload: Record<string, unknown>) => { state.published.push({ channel, ...payload }); return 1; } };
  const service = new CommunitiesService(database, audit, notifications as never, redis as never);
  return { state, query, database, service, notifications, redis };
}

function addGrant(state: State, userId: string, capability: string, scope: "group" | "channel" = "group", channelId: string | null = null) {
  state.grants.push({ user_id: userId, scope_type: scope, channel_id: channelId, capability });
}

function seedMessage(state: State, overrides: Partial<State["messages"][number]> = {}) {
  const message: State["messages"][number] = {
    id: MESSAGE_ID, seq: state.messages.length + 1, community_id: COMMUNITY_ID, channel_id: null,
    sender_user_id: OWNER_ID, body: "Hello", media_urls: [], reply_to_id: null, mentions: [],
    pinned: false, deleted_at: null, created_at: new Date("2026-01-01T00:00:00.000Z"), edited_at: null,
    ...overrides
  };
  state.messages.push(message);
  return message;
}

test("permissions expose new roles, invites and send_messages capabilities", () => {
  assert.ok(GROUP_CAPABILITIES.includes("manage_roles"));
  assert.ok(GROUP_CAPABILITIES.includes("manage_invites"));
  assert.ok(CHANNEL_CAPABILITIES.includes("send_messages"));
  assert.equal((COMMUNITY_REPORT_REASONS as readonly string[]).length, 6);
});

test("channel-type community post permission restricts regular members", async () => {
  const state = makeState();
  state.community.community_type = "channel";
  const { service } = makeHarness(state);

  await assert.rejects(service.postMessage(MEMBER_ID, COMMUNITY_ID, { body: "hi" }, null), ForbiddenException);
  assert.equal(state.messages.length, 0);

  addGrant(state, MEMBER_ID, "send_messages");
  await service.postMessage(MEMBER_ID, COMMUNITY_ID, { body: "allowed by grant" }, null);
  assert.equal(state.messages.at(-1)?.body, "allowed by grant");

  state.grants = [];
  await service.postMessage(ADMIN_ID, COMMUNITY_ID, { body: "admin post" }, null);
  await service.postMessage(MODERATOR_ID, COMMUNITY_ID, { body: "moderator post" }, null);
  assert.equal(state.messages.length, 3);

  state.bans.push({ user_id: ADMIN_ID, reason: "spam" });
  await assert.rejects(service.postMessage(ADMIN_ID, COMMUNITY_ID, { body: "banned" }, null), /banned/);
});

test("read-only and announcement channels block non-managers", async () => {
  const state = makeState();
  state.channels[0]!.read_only = true;
  const { service } = makeHarness(state);

  await assert.rejects(
    service.postMessage(MEMBER_ID, COMMUNITY_ID, { channelId: CHANNEL_ID, body: "cannot" }, null),
    /read-only or announcement/
  );
  addGrant(state, MEMBER_ID, "send_messages", "channel", CHANNEL_ID);
  addGrant(state, MEMBER_ID, "edit_channel", "channel", CHANNEL_ID);
  await assert.rejects(
    service.postMessage(MEMBER_ID, COMMUNITY_ID, { channelId: CHANNEL_ID, body: "still cannot" }, null),
    /read-only or announcement/
  );
  addGrant(state, MEMBER_ID, "manage_channels");
  await service.postMessage(MEMBER_ID, COMMUNITY_ID, { channelId: CHANNEL_ID, body: "manager can" }, null);
  assert.equal(state.messages.at(-1)?.body, "manager can");

  state.channels[0]!.read_only = false;
  state.channels[0]!.is_announcement = true;
  state.grants = [{ user_id: MEMBER_ID, scope_type: "channel", channel_id: CHANNEL_ID, capability: "send_messages" }];
  await assert.rejects(
    service.postMessage(MEMBER_ID, COMMUNITY_ID, { channelId: CHANNEL_ID, body: "announcement blocked" }, null),
    /read-only or announcement/
  );
  await service.postMessage(OWNER_ID, COMMUNITY_ID, { channelId: CHANNEL_ID, body: "owner announcement" }, null);
  assert.equal(state.messages.at(-1)?.body, "owner announcement");
});

test("mute suppresses non-mention notifications while mentions bypass mute", async () => {
  const state = makeState();
  state.mutes.push({ community_id: COMMUNITY_ID, user_id: MEMBER_ID, scope_key: "group", muted: true });
  state.mutes.push({ community_id: COMMUNITY_ID, user_id: OTHER_ID, scope_key: "group", muted: true });

  const query = makeQuery(state);
  const database = {
    query,
    getPool: () => ({ query }),
    withTransaction: async <T>(work: (client: PoolClient) => Promise<T>) => work({ query } as unknown as PoolClient)
  } as unknown as DatabaseService;
  const notifications = new NotificationsService(
    database,
    { enabled: false, flushPending: async () => undefined } as never,
    { publish: async () => 1 } as never
  );
  const { service } = makeHarness(state, notifications);
  const common = {
    type: "community.message.new", title: "New message", body: "hello all",
    communityId: COMMUNITY_ID, scopeKey: "group", isMention: false,
    data: { communityId: COMMUNITY_ID, channelId: null }
  };
  assert.equal(await notifications.createCommunityMessageNotification({ ...common, userId: MEMBER_ID }), null);
  assert.equal(state.notifications.length, 0);
  assert.equal(state.statements.some((sql) => sql.startsWith("INSERT INTO notification_deliveries")), false);
  assert.equal(await notifications.createCommunityMessageNotification({ ...common, userId: MEMBER_ID, isMention: true, type: "community.message.mention" }) !== null, true);
  assert.equal(state.notifications.length, 1);
  assert.equal(state.notifications[0]?.type, "community.message.mention");

  state.notifications = [];
  await service.postMessage(OWNER_ID, COMMUNITY_ID, { body: "hi @bob" }, null);
  assert.equal(state.notifications.some((n) => n.userId === MEMBER_ID), false);
  assert.equal(state.notifications.some((n) => n.userId === ADMIN_ID && n.type === "community.message.new"), true);
  assert.equal(state.notifications.some((n) => n.userId === OTHER_ID && n.type === "community.message.mention"), true);
  assert.deepEqual(state.messages.at(-1)?.mentions, [OTHER_ID]);
});

test("postMessage increments unread for active non-sender members and markRead clears it", async () => {
  const state = makeState();
  const { service } = makeHarness(state);

  await service.postMessage(OWNER_ID, COMMUNITY_ID, { body: "first" }, null);
  await service.postMessage(OWNER_ID, COMMUNITY_ID, { body: "second", channelId: CHANNEL_ID }, null);
  assert.equal(state.unread.find((u) => u.user_id === MEMBER_ID && u.scope_key === "group")?.unread_count, 1);
  assert.equal(state.unread.find((u) => u.user_id === MEMBER_ID && u.scope_key === CHANNEL_ID)?.unread_count, 1);
  assert.equal(state.unread.find((u) => u.user_id === OWNER_ID), undefined);
  assert.deepEqual(await service.getUnread(MEMBER_ID, COMMUNITY_ID), { group: 1, [CHANNEL_ID]: 1 });

  const marked = await service.markRead(MEMBER_ID, COMMUNITY_ID, { channelId: null });
  assert.equal(marked.unreadCount, 0);
  assert.equal(marked.scopeKey, "group");
  assert.equal(state.unread.find((u) => u.user_id === MEMBER_ID && u.scope_key === "group")?.unread_count, 0);
  assert.equal(state.unread.find((u) => u.user_id === MEMBER_ID && u.scope_key === CHANNEL_ID)?.unread_count, 1);
  assert.equal(state.unread.find((u) => u.user_id === MEMBER_ID && u.scope_key === "group")?.last_read_seq, 2);

  assert.deepEqual(await service.getMutes(MEMBER_ID, COMMUNITY_ID), {});
  assert.deepEqual(await service.setMute(MEMBER_ID, COMMUNITY_ID, { muted: true }), { scopeKey: "group", channelId: null, muted: true });
  assert.deepEqual(await service.getMutes(MEMBER_ID, COMMUNITY_ID), { group: true });
});

test("postMessage validates reply target, resolves explicit mention UUIDs, and emits ordered event", async () => {
  const state = makeState();
  const first = seedMessage(state, { id: "33333333-3333-4333-8333-333333333333" });
  const { service } = makeHarness(state);

  await assert.rejects(
    service.postMessage(OWNER_ID, COMMUNITY_ID, { body: "bad reply", replyToId: "44444444-4444-4444-8444-444444444444" }, null),
    /Reply target message was not found/
  );
  first.deleted_at = new Date("2026-01-02T00:00:00.000Z");
  await assert.rejects(
    service.postMessage(OWNER_ID, COMMUNITY_ID, { body: "deleted reply", replyToId: first.id }, null),
    /Reply target message was not found/
  );
  first.deleted_at = null;

  await service.postMessage(OWNER_ID, COMMUNITY_ID, { body: "replying", replyToId: first.id, mentions: [MEMBER_ID, OTHER_ID] }, null);
  assert.equal(state.messages.at(-1)?.reply_to_id, first.id);
  assert.deepEqual(state.messages.at(-1)?.mentions, [MEMBER_ID, OTHER_ID]);
  const event = state.events.at(-1);
  assert.equal(event?.eventType, "group.message.created");
  assert.equal(event?.payload.replyToId, first.id);
  assert.deepEqual(event?.payload.mentions, [MEMBER_ID, OTHER_ID]);
  assert.equal(state.events.every((e, index) => e.seq === index + 1), true);

  const listed = await service.listMessages(MEMBER_ID, COMMUNITY_ID, null, 50);
  assert.equal(listed.items.at(-1)?.replyToId, first.id);
  assert.deepEqual(listed.items.at(-1)?.mentions, [MEMBER_ID, OTHER_ID]);
  assert.deepEqual(listed.items.at(-1)?.reactions, {});
  assert.deepEqual(listed.items.at(-1)?.myReactions, []);
});

test("toggleReaction toggles row, returns count and emits reaction event", async () => {
  const state = makeState();
  seedMessage(state);
  const { service } = makeHarness(state);

  assert.deepEqual(await service.toggleReaction(MEMBER_ID, COMMUNITY_ID, MESSAGE_ID, "like", "req-1"), { reaction: "like", reacted: true, count: 1 });
  assert.deepEqual(await service.toggleReaction(OTHER_ID, COMMUNITY_ID, MESSAGE_ID, "like", "req-2"), { reaction: "like", reacted: true, count: 2 });
  assert.deepEqual(await service.toggleReaction(MEMBER_ID, COMMUNITY_ID, MESSAGE_ID, "love", "req-3"), { reaction: "love", reacted: true, count: 1 });
  assert.deepEqual(await service.toggleReaction(MEMBER_ID, COMMUNITY_ID, MESSAGE_ID, "love", "req-4"), { reaction: "love", reacted: false, count: 0 });
  await assert.rejects(service.toggleReaction(MEMBER_ID, COMMUNITY_ID, MESSAGE_ID, "angry", null), /Unsupported message reaction/);

  const listed = await service.listMessages(MEMBER_ID, COMMUNITY_ID, null, 50);
  assert.deepEqual(listed.items[0]?.reactions, { like: 1 });
  assert.deepEqual(listed.items[0]?.myReactions, []);
  assert.equal(state.events.at(-1)?.eventType, "community.message.reacted");
  assert.equal(state.audits.filter((a) => a.action === "community.message.reacted").length, 4);
});

test("setRole and ban/unban enforce authority and clean up member scope data", async () => {
  const state = makeState();
  addGrant(state, ADMIN_ID, "manage_roles");
  seedMessage(state);
  state.reactions.push({ message_id: MESSAGE_ID, user_id: MEMBER_ID, reaction: "like" });
  state.mutes.push({ community_id: COMMUNITY_ID, user_id: MEMBER_ID, scope_key: "group", muted: true });
  state.unread.push({ community_id: COMMUNITY_ID, user_id: MEMBER_ID, scope_key: "group", unread_count: 3, last_read_seq: 0 });
  const { service } = makeHarness(state);

  await assert.rejects(service.setRole(MEMBER_ID, COMMUNITY_ID, OTHER_ID, "admin", null), ForbiddenException);
  await assert.rejects(service.setRole(ADMIN_ID, COMMUNITY_ID, OWNER_ID, "member", null), /owner role cannot be changed/);
  assert.deepEqual(await service.setRole(ADMIN_ID, COMMUNITY_ID, MEMBER_ID, "moderator", "req-r"), { role: "moderator" });
  assert.equal(state.members.find((m) => m.user_id === MEMBER_ID)?.member_role, "moderator");
  assert.equal(state.events.at(-1)?.eventType, "community.member.role_changed");
  assert.equal(state.notifications.at(-1)?.userId, MEMBER_ID);
  assert.equal(state.audits.at(-1)?.action, "community.role.changed");

  await assert.rejects(service.banUser(ADMIN_ID, COMMUNITY_ID, OWNER_ID, null, null), /owner cannot be banned/);
  assert.deepEqual(await service.banUser(ADMIN_ID, COMMUNITY_ID, MEMBER_ID, "abuse", "req-b"), { banned: true });
  assert.equal(state.bans.find((b) => b.user_id === MEMBER_ID)?.reason, "abuse");
  assert.equal(state.members.find((m) => m.user_id === MEMBER_ID), undefined);
  assert.equal(state.mutes.length, 0);
  assert.equal(state.unread.length, 0);
  assert.equal(state.reactions.length, 0);
  assert.equal(state.events.at(-1)?.eventType, "community.member.banned");
  await assert.rejects(service.postMessage(MEMBER_ID, COMMUNITY_ID, { body: "after ban" }, null), /banned/);

  assert.deepEqual(await service.unbanUser(ADMIN_ID, COMMUNITY_ID, MEMBER_ID, "req-u"), { banned: false });
  assert.equal(state.bans.find((b) => b.user_id === MEMBER_ID), undefined);
  assert.equal(state.events.at(-1)?.eventType, "community.member.unbanned");
  assert.equal(state.audits.at(-1)?.action, "community.member.unbanned");
  assert.equal(state.audits.at(-1)?.requestId, "req-u");
});

test("invites create, resolve, join and revoke with approval flow", async () => {
  const state = makeState();
  addGrant(state, ADMIN_ID, "manage_invites");
  state.community.join_requires_approval = true;
  const { service } = makeHarness(state);

  await assert.rejects(service.createInvite(MEMBER_ID, COMMUNITY_ID), ForbiddenException);
  const invite = await service.createInvite(ADMIN_ID, COMMUNITY_ID, { maxUses: 1 }, "req-i");
  assert.equal(invite.token.length, 24);
  assert.equal(invite.deepLink, `deliveryapp://community/${invite.token}`);
  assert.equal(invite.path, `/c/${invite.token}`);
  assert.equal((await service.listInvites(ADMIN_ID, COMMUNITY_ID)).items.length, 1);

  const info = await service.getInviteByToken(invite.token);
  assert.deepEqual(info, {
    communityId: COMMUNITY_ID, name: "Riders", communityType: "group", catalog: "fashion",
    visibility: "public", joinRequiresApproval: true, memberCount: 5, avatarUrl: null
  });

  const newcomer = "newcomer-1";
  assert.deepEqual(await service.joinByToken(newcomer, invite.token, "req-j"), { status: "pending" });
  assert.equal(state.members.find((m) => m.user_id === newcomer)?.status, "pending");
  assert.equal(state.invites[0]?.use_count, 1);
  assert.deepEqual(state.notifications.filter((n) => n.type === "community.join_requested").map((n) => n.userId), [OWNER_ID, ADMIN_ID]);
  assert.equal(state.events.at(-1)?.eventType, "community.join.changed");
  await assert.rejects(service.getInviteByToken(invite.token), NotFoundException);

  await service.revokeInvite(ADMIN_ID, COMMUNITY_ID, INVITE_ID, "req-rev");
  assert.ok(state.invites[0]?.revoked_at);
});

test("reportContent validates kind/reason shape, inserts report and audits", async () => {
  const state = makeState();
  seedMessage(state);
  const { service } = makeHarness(state);

  await assert.rejects(service.reportContent(MEMBER_ID, COMMUNITY_ID, { kind: "message", reason: "invalid" as never, messageId: MESSAGE_ID }), /Invalid report reason/);
  await assert.rejects(service.reportContent(MEMBER_ID, COMMUNITY_ID, { kind: "message", reason: "spam", reportedUserId: OTHER_ID, messageId: MESSAGE_ID }), /cannot include reportedUserId/);
  await assert.rejects(service.reportContent(MEMBER_ID, COMMUNITY_ID, { kind: "member", reason: "spam", reportedUserId: MEMBER_ID }), /cannot report yourself/);
  await assert.rejects(service.reportContent(MEMBER_ID, COMMUNITY_ID, { kind: "member", reason: "spam", messageId: MESSAGE_ID }), /require reportedUserId/);

  assert.deepEqual(await service.reportContent(MEMBER_ID, COMMUNITY_ID, { kind: "message", messageId: MESSAGE_ID, reason: "spam" }, "req-1"), { reported: true });
  assert.deepEqual(await service.reportContent(MEMBER_ID, COMMUNITY_ID, { kind: "community", reason: "unsafe", details: "bad" }, "req-2"), { reported: true });
  assert.deepEqual(await service.reportContent(MEMBER_ID, COMMUNITY_ID, { kind: "member", reportedUserId: OTHER_ID, reason: "harassment" }, "req-3"), { reported: true });
  assert.equal(state.reports.length, 3);
  assert.ok(state.statements.some((sql) => sql.startsWith("INSERT INTO community_reports") && sql.includes("ON CONFLICT DO NOTHING")));
  assert.equal(state.audits.filter((a) => a.action === "community.report.created").length, 3);
});

test("updateCommunity validates catalog and media, uses settings capability and emits event", async () => {
  const state = makeState();
  addGrant(state, ADMIN_ID, "edit_info");
  const { service } = makeHarness(state);

  await assert.rejects(service.updateCommunity(ADMIN_ID, COMMUNITY_ID, { visibility: "private" }, null), ForbiddenException);
  await assert.rejects(service.updateCommunity(ADMIN_ID, COMMUNITY_ID, { catalog: "missing" }, null), /Catalog category is invalid or inactive/);
  await assert.rejects(service.updateCommunity(ADMIN_ID, COMMUNITY_ID, { avatarUrl: "http://insecure.example/a.png" }, null), /HTTPS URL/);

  const updated = await service.updateCommunity(ADMIN_ID, COMMUNITY_ID, {
    name: "New Riders", catalog: "food", avatarUrl: "https://cdn.example/a.png", rules: "New rules"
  }, "req-u");
  assert.equal(updated.name, "New Riders");
  assert.equal(updated.catalog, "food");
  assert.equal(updated.avatarUrl, "https://cdn.example/a.png");
  assert.equal(updated.communityType, "group");
  assert.equal(updated.memberCount, 5);
  assert.equal(updated.muted, false);
  assert.equal(state.events.at(-1)?.eventType, "community.info.updated");
  assert.equal(state.audits.at(-1)?.action, "community.info.updated");

  addGrant(state, ADMIN_ID, "manage_settings");
  await service.updateCommunity(ADMIN_ID, COMMUNITY_ID, { communityType: "channel", visibility: "private" }, "req-s");
  assert.equal(state.community.community_type, "channel");
  assert.equal(state.community.visibility, "private");
});

test("sendTyping publishes to redis without DB writes and typing socket message is forwarded", async () => {
  const state = makeState();
  const { service } = makeHarness(state);
  const before = state.statements.length;

  assert.deepEqual(await service.sendTyping(MEMBER_ID, COMMUNITY_ID, CHANNEL_ID), { typing: true });
  assert.ok(state.statements.length > before);
  assert.equal(state.statements.slice(before).some((sql) => /^(INSERT|UPDATE|DELETE)/.test(sql)), false);
  const typing = state.published.at(-1);
  assert.deepEqual(typing, { channel: "community:typing", communityId: COMMUNITY_ID, channelId: CHANNEL_ID, actorUserId: MEMBER_ID });
  assert.deepEqual(communityTypingSocketMessage(typing), {
    type: "community.typing",
    data: { communityId: COMMUNITY_ID, channelId: CHANNEL_ID, actorUserId: MEMBER_ID }
  });
});

test("push sendNotification selects community channel and suppresses muted non-mention pushes", async () => {
  const state = makeState();
  state.mutes.push({ community_id: COMMUNITY_ID, user_id: MEMBER_ID, scope_key: "group", muted: true });
  const { query, database } = makeHarness(state);
  const sent: Array<Record<string, unknown>> = [];
  const push = new PushService(database);
  (push as unknown as { messaging: unknown }).messaging = {
    sendEachForMulticast: async (input: Record<string, unknown>) => {
      sent.push(input);
      return { successCount: 1, failureCount: 0, responses: [{ success: true }] };
    }
  };

  await push.sendNotification({ notificationId: "n1", userId: OWNER_ID, title: "Offer", body: "Deal", notificationType: "offer.available" });
  assert.equal((sent[0]?.android as { notification: { channelId: string } }).notification.channelId, "courier_offers");

  await push.sendNotification({
    notificationId: "n2", userId: OWNER_ID, title: "Msg", body: "Hi", notificationType: "community.message.new",
    data: { communityId: COMMUNITY_ID, channelId: null }
  });
  const muteSql = state.statements.find((sql) => sql.includes("FROM device_tokens dt"));
  assert.ok(muteSql?.includes("n.notification_type <> 'community.message.new'"));
  assert.ok(muteSql?.includes("cm.scope_key IN ('group', COALESCE(n.data->>'channelId', 'group'))"));
  assert.equal((sent[1]?.android as { notification: { channelId: string } }).notification.channelId, "community_messages");
  assert.equal(typeof query, "function");
});
