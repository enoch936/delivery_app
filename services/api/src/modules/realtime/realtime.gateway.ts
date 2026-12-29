import { HttpException, Logger } from "@nestjs/common";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { RedisService } from "../../redis/redis.service.js";
import { AuthService } from "../auth/auth.service.js";
import type { AuthSession } from "../auth/auth.types.js";
import { SocialEvents, type SocialRealtimeEvent } from "../social/social.events.js";
import { CommunitiesService, type CommunityRealtimeEvent } from "../communities/communities.service.js";
import { CommunityEventOrderedQueue, communityTypingSocketMessage } from "./community-subscriptions.js";
import { TrackingService } from "../tracking/tracking.service.js";

const REALTIME_PATH = /^\/api\/v1\/social\/ws$/;
const ORDER_TRACKING_PATH = /^\/api\/v1\/tracking\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/ws$/i;
const PARCEL_TRACKING_PATH = /^\/api\/v1\/parcel-requests\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/tracking\/ws$/i;
const PARTICIPANTS_PATH = /^\/api\/v1\/tracking\/participants\/ws$/;
const HEARTBEAT_INTERVAL_MS = 30_000;
const TRACKING_FALLBACK_MS = 15_000;
const LOCATION_PUSH_MIN_MS = 1_000;

type Viewer = Readonly<{ userId: string; roles: readonly string[] }>;
type TrackingResource = Readonly<{ kind: "order" | "parcel"; id: string }>;

export type ParsedLocationPayload = Readonly<{
  courierUserId: string;
  latitude: number;
  longitude: number;
  headingDegrees: number | null;
  speedMps: number | null;
  recordedAt: string | null;
  activeOrderId: string | null;
}>;

export type LightLocationPayload = Readonly<{
  latitude: number;
  longitude: number;
  headingDegrees: number | null;
  speedMps: number | null;
  recordedAt: string | null;
}>;

type SubscriptionState = {
  resource: TrackingResource;
  timer: NodeJS.Timeout | null;
  lastPayload: string;
  trackedCourierId: string | null;
  lastLocationPushAt: number;
};

type ClientState = {
  userId: string;
  roles: readonly string[];
  session: AuthSession;
  mode: "app" | "order" | "parcel" | "participants";
  resource?: TrackingResource | undefined;
  alive: boolean;
  closed: boolean;
  lastPayload: string;
  lastLocationPushAt: number;
  timer: NodeJS.Timeout | null;
  heartbeat: NodeJS.Timeout;
  trackedCourierId: string | null;
  subscriptions: Map<string, SubscriptionState>;
  communityRooms: Map<string, CommunityRoomState>;
};

type CommunityRoomState = {
  communityId: string;
  channelId: string | null;
  queue: CommunityEventOrderedQueue;
  timer: NodeJS.Timeout | null;
};

export function shouldPushLocation(
  resource: TrackingResource,
  trackedCourierId: string | null,
  location: ParsedLocationPayload
): boolean {
  if (!trackedCourierId || trackedCourierId !== location.courierUserId) return false;
  if (resource.kind === "order") return location.activeOrderId === resource.id;
  return location.activeOrderId === null;
}

export function toLightLocationPayload(location: ParsedLocationPayload): LightLocationPayload {
  return {
    latitude: location.latitude,
    longitude: location.longitude,
    headingDegrees: location.headingDegrees,
    speedMps: location.speedMps,
    recordedAt: location.recordedAt
  };
}

export function socialPayloadForViewer(payload: unknown, userId: string | null): unknown {
  const envelope = payload as { type?: unknown; data?: unknown } | null;
  const data = envelope?.data as Record<string, unknown> | null | undefined;
  if (envelope?.type !== "social.event" || data?.type !== "follow.changed") return payload;
  if (userId !== null && data.actorUserId === userId) return payload;
  return {
    type: "social.event",
    data: {
      type: "follow.counts.changed",
      accountType: data.accountType,
      accountId: data.accountId,
      followerCount: data.followerCount
    }
  };
}

export function isGlobalRealtimeEvent(type: unknown, userId?: unknown): type is string {
  return type === "offers.changed" && userId == null;
}

export function startRealtimeGateway(app: NestFastifyApplication): void {
  const authService = app.get(AuthService);
  const events = app.get(SocialEvents);
  const redis = app.get(RedisService);
  const tracking = app.get(TrackingService);
  const communities = app.get(CommunitiesService);
  const logger = new Logger("RealtimeGateway");
  const server = app.getHttpAdapter().getInstance().server as Server;
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 8_192 });
  const clients = new Map<WebSocket, ClientState>();
  const recentOrderEvents = new Map<string, number>();
  let gatewayClosed = false;

  const send = (client: WebSocket, state: ClientState, payload: unknown, force = false): void => {
    if (state.closed || client.readyState !== WebSocket.OPEN) return;
    const serialized = JSON.stringify(payload);
    if (!force && serialized === state.lastPayload) return;
    state.lastPayload = serialized;
    client.send(serialized);
  };

  const closeClient = (client: WebSocket, state: ClientState, code: number, reason: string): void => {
    if (state.closed) return;
    state.closed = true;
    if (state.timer) clearInterval(state.timer);
    clearInterval(state.heartbeat);
    for (const sub of state.subscriptions.values()) {
      if (sub.timer) clearInterval(sub.timer);
    }
    state.subscriptions.clear();
    for (const room of state.communityRooms.values()) {
      if (room.timer) clearInterval(room.timer);
    }
    state.communityRooms.clear();
    clients.delete(client);
    if (client.readyState === WebSocket.OPEN) client.close(code, reason);
  };

  const broadcastSocial = (payload: unknown): void => {
    const envelope = payload as { type?: unknown; data?: unknown } | null;
    const data = envelope?.data as Record<string, unknown> | null | undefined;
    if (envelope?.type === "social.event" && data?.type === "follow.changed") {
      const actorUserId = typeof data.actorUserId === "string" ? data.actorUserId : null;
      const details = JSON.stringify(payload);
      const counts = JSON.stringify(socialPayloadForViewer(payload, null));
      for (const [client, state] of clients) {
        if (state.mode !== "app" || client.readyState !== WebSocket.OPEN) continue;
        client.send(state.userId === actorUserId ? details : counts);
      }
      return;
    }
    const serialized = JSON.stringify(payload);
    for (const [client, state] of clients) {
      if (state.mode !== "app" || client.readyState !== WebSocket.OPEN) continue;
      client.send(serialized);
    }
  };

  void redis.subscribe("app:realtime", (payload) => {
    if (!payload || typeof payload !== "object") return;
    const event = payload as { userId?: unknown; targetRoles?: unknown; type?: unknown; data?: unknown };
    if (isGlobalRealtimeEvent(event.type, event.userId)) {
      const serialized = JSON.stringify({ type: event.type, data: event.data ?? {} });
      for (const [client, state] of clients) {
        if (state.mode === "app" && client.readyState === WebSocket.OPEN) client.send(serialized);
      }
      return;
    }
    const targetRoles = Array.isArray(event.targetRoles) ? event.targetRoles.filter((role): role is string => typeof role === "string") : [];
    if ((typeof event.userId !== "string" && targetRoles.length === 0) || typeof event.type !== "string") return;
    if (event.type === "session.revoked" && typeof event.userId === "string") {
      const revokedSessionId = event.data && typeof event.data === "object"
        ? (event.data as { sessionId?: unknown }).sessionId
        : undefined;
      for (const [client, state] of clients) {
        if (state.userId !== event.userId) continue;
        if (typeof revokedSessionId === "string" && state.session.id !== revokedSessionId) continue;
        closeClient(client, state, 4401, "Session revoked.");
      }
      return;
    }
    if (targetRoles.length > 0 && (event.type === "order.created" || event.type === "order.status.changed") && event.data && typeof event.data === "object") {
      const data = event.data as { orderId?: unknown; status?: unknown };
      if (typeof data.orderId === "string") {
        const key = `${event.type}:${data.orderId}:${typeof data.status === "string" ? data.status : ""}`;
        const now = Date.now();
        if ((recentOrderEvents.get(key) ?? 0) > now) return;
        recentOrderEvents.set(key, now + 2_000);
        for (const [eventKey, expiresAt] of recentOrderEvents) if (expiresAt <= now) recentOrderEvents.delete(eventKey);
        void refreshResource(clients, tracking, { kind: "order", id: data.orderId }, now).catch(() => undefined);
      }
    }
    const serialized = JSON.stringify({ type: event.type, data: event.data ?? {} });
    for (const [client, state] of clients) {
      if (state.mode !== "app") continue;
      const match = (typeof event.userId === "string" && state.userId === event.userId) || targetRoles.some((role) => state.roles.includes(role));
      if (match && client.readyState === WebSocket.OPEN) client.send(serialized);
    }
  }).then(() => undefined).catch(() => undefined);

  void redis.subscribe("community:events", (payload) => {
    const event = payload as CommunityRealtimeEvent | null;
    if (!event || typeof event.seq !== "number" || typeof event.communityId !== "string") return;
    for (const [client, state] of clients) {
      if (state.mode !== "app" || state.closed || client.readyState !== WebSocket.OPEN) continue;
      const room = state.communityRooms.get(event.communityId);
      if (!room) continue;
      for (const ordered of room.queue.push(event)) {
        client.send(JSON.stringify({ type: "community.event", data: ordered, seq: ordered.seq }));
      }
    }
  }).then(() => undefined).catch(() => undefined);

  void redis.subscribe("community:typing", (payload) => {
    const message = communityTypingSocketMessage(payload);
    if (!message) return;
    const serialized = JSON.stringify(message);
    for (const [client, state] of clients) {
      if (state.mode !== "app" || state.closed || client.readyState !== WebSocket.OPEN) continue;
      if (!state.communityRooms.has(message.data.communityId)) continue;
      client.send(serialized);
    }
  }).then(() => undefined).catch(() => undefined);

  const off = events.on((event) => broadcastSocial({ type: "social.event", data: event }));
  void redis.subscribe("social:events", (payload) => {
    const event = payload as (SocialRealtimeEvent & { origin?: string }) | null;
    if (!event || typeof event !== "object" || event.origin === events.origin) return;
    broadcastSocial({ type: "social.event", data: event });
  }).then(() => undefined).catch(() => undefined);

  void redis.subscribe("tracking:courier-location", (payload) => {
    const location = parseLocationPayload(payload);
    if (!location) return;
    const light = toLightLocationPayload(location);
    const now = Date.now();
    for (const [client, state] of clients) {
      if (state.closed || client.readyState !== WebSocket.OPEN) continue;
      if ((state.mode === "order" || state.mode === "parcel") && state.resource) {
        if (!shouldPushLocation(state.resource, state.trackedCourierId, location)) continue;
        if (now - state.lastLocationPushAt < LOCATION_PUSH_MIN_MS) continue;
        state.lastLocationPushAt = now;
        send(client, state, { type: "location", data: light });
      } else if (state.mode === "app" && state.subscriptions.size > 0) {
        for (const sub of state.subscriptions.values()) {
          if (!shouldPushLocation(sub.resource, sub.trackedCourierId, location)) continue;
          if (now - sub.lastLocationPushAt < LOCATION_PUSH_MIN_MS) continue;
          sub.lastLocationPushAt = now;
          client.send(JSON.stringify({ type: "location", data: { kind: sub.resource.kind, id: sub.resource.id, ...light } }));
        }
      } else if (state.mode === "participants") {
        if (now - state.lastLocationPushAt < LOCATION_PUSH_MIN_MS) continue;
        state.lastLocationPushAt = now;
        void refreshParticipants(client, state, tracking, "participants").catch(() => undefined);
      }
    }
  }).then(() => undefined).catch(() => undefined);

  server.on("upgrade", (request, socket, head) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    const mode = routeMode(path);
    if (!mode) return;
    socket.on("error", () => undefined);
    const token = bearerToken(request);
    if (!token) { rejectUpgrade(socket, 401, "A valid bearer session is required."); return; }
    void authService.authenticate(token)
      .then(async (session) => {
        let snapshot: unknown = null;
        if (mode.kind === "order" || mode.kind === "parcel") {
          snapshot = await trackSnapshot(tracking, mode.resource, viewer(session));
        } else if (mode.kind === "participants") {
          snapshot = await tracking.participants(viewer(session));
        }
        sockets.handleUpgrade(request, socket, head, (client) => {
          sockets.emit("connection", client, request, { session, mode, snapshot });
        });
      })
      .catch((error: unknown) => {
        const status = error instanceof HttpException ? error.getStatus() : 401;
        rejectUpgrade(socket, status, status === 403 ? "You cannot track this resource." : status === 404 ? "Not found." : "Authentication failed.");
      });
  });

  sockets.on("connection", (client: WebSocket, _request: IncomingMessage, context: { session: AuthSession; mode: ReturnType<typeof routeMode> & object; snapshot: unknown }) => {
    const state: ClientState = {
      userId: context.session.user.id,
      roles: context.session.user.roles,
      session: context.session,
      mode: context.mode.kind,
      resource: "resource" in context.mode ? context.mode.resource : undefined,
      alive: true,
      closed: false,
      lastPayload: "",
      lastLocationPushAt: 0,
      timer: null,
      heartbeat: setInterval(() => {
        if (Date.now() >= state.session.expiresAt.getTime()) { closeClient(client, state, 4401, "Session expired."); return; }
        if (!state.alive) { closeClient(client, state, 1001, "Connection timed out."); return; }
        state.alive = false;
        if (client.readyState === WebSocket.OPEN) client.ping();
      }, HEARTBEAT_INTERVAL_MS),
      trackedCourierId: courierUserIdFromSnapshot(context.snapshot),
      subscriptions: new Map<string, SubscriptionState>(),
      communityRooms: new Map<string, CommunityRoomState>()
    };
    clients.set(client, state);

    if (state.mode === "app") {
      client.on("message", (raw) => { void handleAppMessage(client, state, tracking, communities, redis.configured, raw); });
      send(client, state, { type: "ready" }, true);
      const url = new URL(_request.url ?? "/", "http://localhost");
      const resumeCommunityId = url.searchParams.get("communityId");
      if (resumeCommunityId && /^[0-9a-f-]{36}$/i.test(resumeCommunityId)) {
        const since = Number(url.searchParams.get("sinceSeq") ?? "0");
        const resumeChannelId = url.searchParams.get("channelId");
        const channelId = resumeChannelId && /^[0-9a-f-]{36}$/i.test(resumeChannelId) ? resumeChannelId : null;
        void subscribeCommunity(client, state, communities, redis.configured, resumeCommunityId, channelId, Number.isFinite(since) ? since : 0);
      }
    } else if (state.mode === "participants") {
      send(client, state, { type: "snapshot", data: context.snapshot }, true);
      if (!redis.configured) {
        state.timer = setInterval(() => void refreshParticipants(client, state, tracking, "participants"), TRACKING_FALLBACK_MS);
      }
    } else if (state.resource) {
      send(client, state, { type: "snapshot", data: context.snapshot }, true);
      if (!redis.configured) {
        state.timer = setInterval(() => void refreshTracking(client, state, tracking, false), TRACKING_FALLBACK_MS);
      }
    }

    client.on("pong", () => { state.alive = true; });
    client.on("close", () => closeClient(client, state, 1000, "Closed."));
    client.on("error", () => closeClient(client, state, 1011, "Socket error."));
  });

  server.on("close", () => {
    if (gatewayClosed) return;
    gatewayClosed = true;
    off();
    sockets.close();
  });
  logger.log("Realtime WebSocket gateway attached (app + tracking + participants).");
}

async function subscribeCommunity(
  client: WebSocket,
  state: ClientState,
  communities: CommunitiesService,
  redisConfigured: boolean,
  communityId: string,
  channelId: string | null,
  sinceSeq: number
): Promise<void> {
  const existing = state.communityRooms.get(communityId);
  if (existing) {
    existing.channelId = channelId;
    return;
  }
  if (state.communityRooms.size >= 8) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(JSON.stringify({ type: "community.error", data: { communityId, channelId, message: "Too many active community subscriptions." } }));
    }
    return;
  }
  try {
    await communities.assertMember(state.userId, communityId);
    const events = await communities.eventsSince(state.userId, communityId, sinceSeq, 200);
    const cursor = Math.max(0, Math.floor(sinceSeq), ...events.map((event) => event.seq));
    const room: CommunityRoomState = {
      communityId,
      channelId,
      queue: new CommunityEventOrderedQueue(cursor),
      timer: null
    };
    state.communityRooms.set(communityId, room);
    if (client.readyState === WebSocket.OPEN) {
      client.send(JSON.stringify({ type: "community.resume", data: { communityId, channelId, cursor, events } }));
    }
    if (!redisConfigured) {
      room.timer = setInterval(() => {
        if (state.closed || client.readyState !== WebSocket.OPEN) return;
        void communities.eventsSince(state.userId, communityId, room.queue.cursor, 100)
          .then((next) => {
            for (const event of next) {
              for (const ordered of room.queue.push(event)) {
                if (client.readyState === WebSocket.OPEN) {
                  client.send(JSON.stringify({ type: "community.event", data: ordered, seq: ordered.seq }));
                }
              }
            }
          })
          .catch(() => undefined);
      }, 3_000);
    }
  } catch (error) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(JSON.stringify({
        type: "community.error",
        data: { communityId, channelId, message: error instanceof Error ? error.message : "Community subscription rejected." }
      }));
    }
  }
}

async function handleAppMessage(client: WebSocket, state: ClientState, tracking: TrackingService, communities: CommunitiesService, redisConfigured: boolean, raw: WebSocket.RawData): Promise<void> {
  let message: { type?: unknown; data?: unknown };
  try { message = JSON.parse(raw.toString()) as { type?: unknown; data?: unknown }; } catch { return; }
  if (message.type === "community.subscribe" || message.type === "community.unsubscribe") {
    const data = message.data && typeof message.data === "object" ? message.data as Record<string, unknown> : {};
    const communityId = typeof data.communityId === "string" && /^[0-9a-f-]{36}$/i.test(data.communityId) ? data.communityId : null;
    if (!communityId) return;
    const channelId = typeof data.channelId === "string" && /^[0-9a-f-]{36}$/i.test(data.channelId) ? data.channelId : null;
    if (message.type === "community.unsubscribe") {
      const room = state.communityRooms.get(communityId);
      if (room?.timer) clearInterval(room.timer);
      state.communityRooms.delete(communityId);
      return;
    }
    const sinceSeq = typeof data.sinceSeq === "number" && Number.isFinite(data.sinceSeq) ? data.sinceSeq : 0;
    await subscribeCommunity(client, state, communities, redisConfigured, communityId, channelId, sinceSeq);
    return;
  }
  if (message.type !== "tracking.subscribe" && message.type !== "tracking.unsubscribe") return;
  const data = message.data && typeof message.data === "object" ? message.data as { kind?: unknown; id?: unknown } : {};
  if ((data.kind !== "order" && data.kind !== "parcel") || typeof data.id !== "string" || !/^[0-9a-f-]{36}$/i.test(data.id)) return;
  const resource: TrackingResource = { kind: data.kind, id: data.id };
  const key = `${resource.kind}:${resource.id}`;
  const existing = state.subscriptions.get(key);
  if (message.type === "tracking.unsubscribe") {
    if (existing?.timer) clearInterval(existing.timer);
    state.subscriptions.delete(key);
    return;
  }
  if (existing) return;
  if (state.subscriptions.size >= 8) {
    client.send(JSON.stringify({ type: "tracking.error", data: { kind: resource.kind, id: resource.id, message: "Too many active tracking subscriptions." } }));
    return;
  }
  const sub: SubscriptionState = {
    resource,
    timer: null,
    lastPayload: "",
    trackedCourierId: null,
    lastLocationPushAt: 0
  };
  const sendSnapshot = async () => {
    if (state.closed || client.readyState !== WebSocket.OPEN) return;
    if (Date.now() >= state.session.expiresAt.getTime()) return;
    try {
      const snapshot = await trackSnapshot(tracking, resource, viewer(state.session));
      sub.trackedCourierId = courierUserIdFromSnapshot(snapshot) ?? sub.trackedCourierId;
      const payload = JSON.stringify({ type: "tracking", data: { kind: resource.kind, id: resource.id, snapshot } });
      if (payload !== sub.lastPayload && client.readyState === WebSocket.OPEN) {
        sub.lastPayload = payload;
        client.send(payload);
      }
    } catch (error) {
      client.send(JSON.stringify({ type: "tracking.error", data: { kind: resource.kind, id: resource.id, message: error instanceof Error ? error.message : "Tracking is unavailable." } }));
      if (sub.timer) clearInterval(sub.timer);
      state.subscriptions.delete(key);
    }
  };
  state.subscriptions.set(key, sub);
  void sendSnapshot();
  if (!redisConfigured) {
    sub.timer = setInterval(() => void sendSnapshot(), TRACKING_FALLBACK_MS);
  }
}

async function refreshTracking(client: WebSocket, state: ClientState, tracking: TrackingService, force: boolean): Promise<void> {
  if (state.closed || !state.resource) return;
  if (Date.now() >= state.session.expiresAt.getTime()) return;
  try {
    const snapshot = await trackSnapshot(tracking, state.resource, viewer(state.session));
    state.trackedCourierId = courierUserIdFromSnapshot(snapshot) ?? state.trackedCourierId;
    if (force) state.lastPayload = "";
    sendState(client, state, { type: force ? "snapshot" : "tracking", data: snapshot });
  } catch {
    // Keep socket alive; next refresh or reconnect will recover.
  }
}

async function refreshResource(clients: Map<WebSocket, ClientState>, tracking: TrackingService, resource: TrackingResource, now: number): Promise<void> {
  const key = `${resource.kind}:${resource.id}`;
  for (const [client, state] of clients) {
    if (state.closed || state.mode === "participants" || state.mode === "app") continue;
    if (state.resource?.kind !== resource.kind || state.resource.id !== resource.id) continue;
    if (now - state.lastLocationPushAt < LOCATION_PUSH_MIN_MS) continue;
    state.lastLocationPushAt = now;
    void refreshTracking(client, state, tracking, true).catch(() => undefined);
  }
  for (const [client, state] of clients) {
    const sub = state.subscriptions.get(key);
    if (!sub || state.closed || client.readyState !== WebSocket.OPEN) continue;
    try {
      const snapshot = await trackSnapshot(tracking, resource, viewer(state.session));
      sub.trackedCourierId = courierUserIdFromSnapshot(snapshot) ?? sub.trackedCourierId;
      const payload = JSON.stringify({ type: "tracking", data: { kind: resource.kind, id: resource.id, snapshot } });
      if (payload !== sub.lastPayload && client.readyState === WebSocket.OPEN) {
        sub.lastPayload = payload;
        client.send(payload);
      }
    } catch {
      // Keep socket alive; next snapshot refresh will recover.
    }
  }
}

async function refreshParticipants(client: WebSocket, state: ClientState, tracking: TrackingService, type: "participants" | "snapshot"): Promise<void> {
  if (state.closed) return;
  if (Date.now() >= state.session.expiresAt.getTime()) return;
  try {
    const snapshot = await tracking.participants(viewer(state.session));
    sendState(client, state, { type, data: snapshot });
  } catch {
    // Keep socket alive.
  }
}

function sendState(client: WebSocket, state: ClientState, payload: unknown): void {
  if (state.closed || client.readyState !== WebSocket.OPEN) return;
  const serialized = JSON.stringify(payload);
  if (serialized === state.lastPayload) return;
  state.lastPayload = serialized;
  client.send(serialized);
}

function trackSnapshot(tracking: TrackingService, resource: TrackingResource, viewer: Viewer): Promise<unknown> {
  return resource.kind === "parcel" ? tracking.trackParcel(resource.id, viewer) : tracking.track(resource.id, viewer);
}

function routeMode(path: string): { kind: "app" } | { kind: "participants" } | { kind: "order" | "parcel"; resource: TrackingResource } | null {
  if (REALTIME_PATH.test(path)) return { kind: "app" };
  if (PARTICIPANTS_PATH.test(path)) return { kind: "participants" };
  const orderMatch = ORDER_TRACKING_PATH.exec(path);
  if (orderMatch) return { kind: "order", resource: { kind: "order", id: orderMatch[1]! } };
  const parcelMatch = PARCEL_TRACKING_PATH.exec(path);
  if (parcelMatch) return { kind: "parcel", resource: { kind: "parcel", id: parcelMatch[1]! } };
  return null;
}

function viewer(session: AuthSession): Viewer { return { userId: session.user.id, roles: session.user.roles }; }

function courierUserIdFromSnapshot(snapshot: unknown): string | null {
  if (typeof snapshot !== "object" || snapshot === null) return null;
  const courier = (snapshot as { courier?: unknown }).courier;
  if (typeof courier !== "object" || courier === null) return null;
  const id = (courier as { userId?: unknown }).userId;
  return typeof id === "string" && id.length > 0 ? id : null;
}

function parseLocationPayload(payload: unknown): ParsedLocationPayload | null {
  if (typeof payload !== "object" || payload === null) return null;
  const value = payload as Record<string, unknown>;
  if (typeof value.courierUserId !== "string") return null;
  if (typeof value.latitude !== "number" || typeof value.longitude !== "number") return null;
  return {
    courierUserId: value.courierUserId,
    latitude: value.latitude,
    longitude: value.longitude,
    headingDegrees: typeof value.headingDegrees === "number" ? value.headingDegrees : null,
    speedMps: typeof value.speedMps === "number" ? value.speedMps : null,
    recordedAt: typeof value.recordedAt === "string" ? value.recordedAt : null,
    activeOrderId: typeof value.activeOrderId === "string" ? value.activeOrderId : null
  };
}

function bearerToken(request: IncomingMessage): string | null {
  const queryToken = new URL(request.url ?? "/", "http://localhost").searchParams.get("access_token");
  if (queryToken && queryToken.length >= 32) return queryToken;
  const authorization = request.headers.authorization;
  if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) return null;
  const token = authorization.slice(7).trim();
  return token.length >= 32 ? token : null;
}

function rejectUpgrade(socket: Duplex, status: number, message: string): void {
  const body = JSON.stringify({ error: { code: status === 403 ? "FORBIDDEN" : status === 404 ? "NOT_FOUND" : "UNAUTHORIZED", message } });
  socket.write(`HTTP/1.1 ${status} ${status === 403 ? "Forbidden" : status === 404 ? "Not Found" : "Unauthorized"}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  socket.destroy();
}
