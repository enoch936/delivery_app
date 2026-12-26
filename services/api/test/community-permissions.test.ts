import assert from "node:assert/strict";
import test from "node:test";
import { canDelegate, canPerform, capabilitiesForScope, isCapabilityForScope } from "../src/modules/communities/community-permissions.js";
import { CommunitiesService, type CommunityRealtimeEvent } from "../src/modules/communities/communities.service.js";
import { CommunityEventOrderedQueue, communityRoomKey } from "../src/modules/realtime/community-subscriptions.js";

const COMMUNITY_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CHANNEL_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OWNER_ID = "owner-1";
const MANAGER_ID = "manager-1";
const TARGET_ID = "target-1";

const communityRow = {
  id: COMMUNITY_ID,
  slug: "addis-riders",
  name: "Addis Riders",
  description: "Community",
  visibility: "public",
  join_requires_approval: true,
  rules: "Be kind",
  owner_user_id: OWNER_ID,
  owner_merchant_id: null,
  owner_business_account_id: null
};

const channelRow = {
  id: CHANNEL_ID,
  community_id: COMMUNITY_ID,
  slug: "announcements",
  name: "Announcements",
  description: "News",
  owner_user_id: OWNER_ID,
  visibility: "public",
  boost_count: 0,
  created_at: new Date("2026-12-26T00:00:00.000Z")
};

type FakeState = {
  grants: Array<{ user_id: string; capability: string; scope_type: string; channel_id: string | null }>;
  members: Array<{ user_id: string; status: string; member_role: string }>;
  events: CommunityRealtimeEvent[];
  published: CommunityRealtimeEvent[];
  queries: string[];
};

function fakeService(state: FakeState) {
  let nextSeq = state.events.length > 0 ? Math.max(...state.events.map((event) => event.seq)) : 0;
  let boostCount = channelRow.boost_count;

  const query = async <T>(text: string, values: readonly unknown[] = []) => {
    state.queries.push(text);
    const rows: unknown[] = [];
    if (text.includes("FROM social_communities WHERE id=$1")) rows.push(communityRow);
    else if (text.includes("FROM community_channels WHERE id=$1")) rows.push(channelRow);
    else if (text.includes("SELECT status,member_role FROM social_community_members")) {
      const member = state.members.find((m) => m.user_id === values[1]);
      if (member) rows.push({ status: member.status, member_role: member.member_role });
    } else if (text.includes("DELETE FROM community_permission_grants") && text.includes("scope_type=$3")) {
      state.grants = state.grants.filter((grant) => !(
        grant.user_id === values[1] && grant.scope_type === values[2] && grant.channel_id === values[3] && grant.capability === values[4]
      ));
    } else if (text.includes("SELECT capability FROM community_permission_grants")) {
      for (const grant of state.grants) {
        if (grant.user_id !== values[1]) continue;
        if (grant.scope_type !== values[2]) continue;
        if (grant.scope_type === "channel" && grant.channel_id !== values[3]) continue;
        rows.push({ capability: grant.capability });
      }
    } else if (text.includes("SELECT status FROM social_community_members WHERE community_id=$1 AND user_id=$2")) {
      const member = state.members.find((m) => m.user_id === values[1]);
      if (member) rows.push({ status: member.status });
    } else if (text.includes("INSERT INTO community_permission_grants")) {
      state.grants.push({ user_id: String(values[1]), scope_type: String(values[2]), channel_id: values[3] as string | null, capability: String(values[4]) });
    } else if (text.includes("INSERT INTO community_messages")) {
      rows.push({ id: "message-1", seq: String(nextSeq + 1), created_at: new Date("2026-12-26T00:00:00.000Z") });
    } else if (text.includes("UPDATE social_community_members SET member_role='admin'")) {
      const member = state.members.find((m) => m.user_id === values[1]);
      if (member) member.member_role = "admin";
    } else if (text.includes("UPDATE social_community_members cm SET member_role='member'")) {
      if (!state.grants.some((g) => g.user_id === values[1] && g.scope_type === "group")) {
        const member = state.members.find((m) => m.user_id === values[1]);
        if (member) member.member_role = "member";
      }
    } else if (text.includes("INSERT INTO community_events")) {
      nextSeq += 1;
      const payload = JSON.parse(String(values[4])) as Record<string, unknown>;
      const event: CommunityRealtimeEvent = {
        seq: nextSeq,
        communityId: String(values[0]),
        channelId: (values[1] as string | null) ?? null,
        eventType: String(values[2]),
        actorUserId: String(values[3] ?? ""),
        payload,
        createdAt: "2026-12-26T00:00:00.000Z"
      };
      state.events.push(event);
      state.published.push(event);
      rows.push({ seq: String(nextSeq), created_at: new Date(event.createdAt) });
    } else if (text.includes("INSERT INTO community_channel_boosts")) {
      boostCount += 1;
    } else if (text.includes("UPDATE community_channels SET boost_count=boost_count+1")) {
      rows.push({ boost_count: boostCount });
    } else if (text.includes("SELECT seq,channel_id,event_type,actor_user_id,payload,created_at FROM community_events")) {
      const since = Number(values[1]);
      const limit = Number(values[2]);
      for (const event of state.events.filter((item) => item.seq > since).slice(0, limit)) {
        rows.push({
          seq: String(event.seq),
          channel_id: event.channelId,
          event_type: event.eventType,
          actor_user_id: event.actorUserId,
          payload: event.payload,
          created_at: new Date(event.createdAt)
        });
      }
    } else if (text.includes("SELECT count(*)::text AS count FROM social_community_members WHERE community_id=$1 AND status='pending'")) {
      rows.push({ count: "0" });
    }
    return { rows } as never;
  };

  const database = { query, withTransaction: async (work: (client: { query: typeof query }) => Promise<unknown>) => work({ query }) };
  const audit = { record: async () => undefined };
  const notifications = { create: async () => ({ id: "notification-1" }) };
  const redis = { publish: async () => 1 };
  return new CommunitiesService(database as never, audit as never, notifications as never, redis as never);
}

function initialState(): FakeState {
  return {
    grants: [],
    members: [
      { user_id: OWNER_ID, status: "active", member_role: "owner" },
      { user_id: MANAGER_ID, status: "active", member_role: "admin" },
      { user_id: TARGET_ID, status: "active", member_role: "member" }
    ],
    events: [],
    published: [],
    queries: []
  };
}

test("capabilities are scoped to group or channel and owner authority is implicit", () => {
  assert.equal(isCapabilityForScope("group", "manage_permissions"), true);
  assert.equal(isCapabilityForScope("group", "manage_admins"), false);
  assert.equal(isCapabilityForScope("channel", "boost_channel"), true);
  assert.equal(isCapabilityForScope("channel", "edit_info"), false);
  assert.equal(capabilitiesForScope("channel").includes("manage_admins"), true);

  const owner = { isOwner: true, isScopeOwner: false, capabilities: new Set<string>() };
  assert.equal(canDelegate("group", "manage_settings", owner), true);
  assert.equal(canPerform("approve_requests", owner), true);

  const manager = {
    isOwner: false,
    isScopeOwner: false,
    capabilities: new Set(["manage_permissions", "edit_info", "approve_requests"])
  };
  assert.equal(canDelegate("group", "edit_info", manager), true);
  assert.equal(canDelegate("group", "manage_settings", manager), false);
  assert.equal(canDelegate("channel", "edit_channel", manager), false);
  assert.equal(canPerform("edit_info", manager), true);
  assert.equal(canPerform("manage_settings", manager), false);

  const channelOwner = { isOwner: false, isScopeOwner: true, capabilities: new Set<string>() };
  assert.equal(canDelegate("channel", "boost_channel", channelOwner), true);
  assert.equal(canDelegate("group", "edit_info", channelOwner), false);
});

test("ordered community queue buffers out-of-order events and drops stale or duplicate sequences", () => {
  const queue = new CommunityEventOrderedQueue(0, 4);
  const event = (seq: number): CommunityRealtimeEvent => ({
    seq, communityId: COMMUNITY_ID, channelId: null, eventType: "group.message.created",
    actorUserId: OWNER_ID, payload: {}, createdAt: "2026-12-26T00:00:00.000Z"
  });

  assert.deepEqual(queue.push(event(2)), []);
  assert.deepEqual(queue.push(event(1)).map((item) => item.seq), [1, 2]);
  assert.deepEqual(queue.push(event(2)), []);
  assert.deepEqual(queue.push(event(1)), []);
  assert.deepEqual(queue.push(event(4)), []);
  assert.deepEqual(queue.push(event(3)).map((item) => item.seq), [3, 4]);
  assert.equal(queue.cursor, 4);
  assert.equal(communityRoomKey(COMMUNITY_ID, null), `${COMMUNITY_ID}:group`);
});

test("only managers holding a capability can grant it, and grants require active members", async () => {
  const state = initialState();
  state.grants.push({ user_id: MANAGER_ID, capability: "manage_permissions", scope_type: "group", channel_id: null });
  state.grants.push({ user_id: MANAGER_ID, capability: "approve_requests", scope_type: "group", channel_id: null });
  const service = fakeService(state);

  await assert.rejects(
    service.grantPermission(MANAGER_ID, COMMUNITY_ID, { targetUserId: TARGET_ID, scope: "group", capability: "manage_settings" }, null),
    /You can only grant capabilities you hold yourself/
  );
  await assert.rejects(
    service.grantPermission(OWNER_ID, COMMUNITY_ID, { targetUserId: "missing-user", scope: "group", capability: "approve_requests" }, null),
    /Only active community members/
  );

  const granted = await service.grantPermission(MANAGER_ID, COMMUNITY_ID, { targetUserId: TARGET_ID, scope: "group", capability: "approve_requests" }, null);
  assert.deepEqual(granted, { granted: true, capability: "approve_requests" });
  assert.equal(state.members.find((m) => m.user_id === TARGET_ID)?.member_role, "admin");
  assert.equal(state.events.at(-1)?.eventType, "community.permission.granted");
  assert.equal(state.events.at(-1)?.seq, 1);
});

test("revoking the last group permission demotes an admin back to member", async () => {
  const state = initialState();
  state.grants.push({ user_id: TARGET_ID, capability: "approve_requests", scope_type: "group", channel_id: null });
  state.members.find((m) => m.user_id === TARGET_ID)!.member_role = "admin";
  const service = fakeService(state);

  const revoked = await service.revokePermission(OWNER_ID, COMMUNITY_ID, { targetUserId: TARGET_ID, scope: "group", capability: "approve_requests" }, null);
  assert.deepEqual(revoked, { revoked: true, capability: "approve_requests" });
  assert.equal(state.grants.length, 0);
  assert.equal(state.members.find((m) => m.user_id === TARGET_ID)?.member_role, "member");
  assert.equal(state.events.at(-1)?.eventType, "community.permission.revoked");
});

test("channel boosts require boost capability and eventsSince resumes with contiguous sequences", async () => {
  const state = initialState();
  const service = fakeService(state);

  await assert.rejects(service.boostChannel(TARGET_ID, COMMUNITY_ID, CHANNEL_ID, null), /permission to boost this channel/);
  assert.deepEqual(await service.boostChannel(OWNER_ID, COMMUNITY_ID, CHANNEL_ID, null), { channelId: CHANNEL_ID, boostCount: 1 });
  await service.postMessage(OWNER_ID, COMMUNITY_ID, { body: "Hello community" }, null);
  assert.equal(state.events.length, 2);
  assert.deepEqual(state.events.map((event) => event.seq), [1, 2]);

  const resumed = await service.eventsSince(TARGET_ID, COMMUNITY_ID, 1, 100);
  assert.deepEqual(resumed.map((event) => event.seq), [2]);
  assert.equal(resumed[0]?.eventType, "group.message.created");
});
