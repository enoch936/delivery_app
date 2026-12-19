import { Logger } from "@nestjs/common";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { AuthService } from "../auth/auth.service.js";
import type { AuthSession } from "../auth/auth.types.js";
import { RedisService } from "../../redis/redis.service.js";
import { SocialEvents, type SocialRealtimeEvent } from "./social.events.js";
import { TrackingService } from "../tracking/tracking.service.js";

const SOCIAL_PATH = /^\/api\/v1\/social\/ws$/;
const HEARTBEAT_INTERVAL_MS = 30_000;

export function startSocialGateway(app: NestFastifyApplication): void {
  const authService = app.get(AuthService);
  const events = app.get(SocialEvents);
  const redis = app.get(RedisService);
  const tracking = app.get(TrackingService);
  const logger = new Logger("SocialGateway");
  const server = app.getHttpAdapter().getInstance().server as Server;
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 8_192 });
  const clients = new Map<WebSocket, { userId: string; roles: readonly string[]; session: AuthSession; subscriptions: Map<string, NodeJS.Timeout> }>();
  const recentOrderEvents = new Map<string, number>();
  let closed = false;

  const broadcast = (payload: unknown): void => {
    const serialized = JSON.stringify(payload);
    for (const client of clients.keys()) {
      if (client.readyState === WebSocket.OPEN) client.send(serialized);
    }
  };

  void redis.subscribe("app:realtime", (payload) => {
    if (!payload || typeof payload !== "object") return;
    const event = payload as { userId?: unknown; targetRoles?: unknown; type?: unknown; data?: unknown };
    const targetRoles = Array.isArray(event.targetRoles) ? event.targetRoles.filter((role): role is string => typeof role === "string") : [];
    if ((typeof event.userId !== "string" && targetRoles.length === 0) || typeof event.type !== "string") return;
    if (targetRoles.length > 0 && (event.type === "order.created" || event.type === "order.status.changed") && event.data && typeof event.data === "object") {
      const data = event.data as { orderId?: unknown; status?: unknown };
      if (typeof data.orderId === "string") {
        const key = `${event.type}:${data.orderId}:${typeof data.status === "string" ? data.status : ""}`;
        const now = Date.now();
        if ((recentOrderEvents.get(key) ?? 0) > now) return;
        recentOrderEvents.set(key, now + 2_000);
        for (const [eventKey, expiresAt] of recentOrderEvents) if (expiresAt <= now) recentOrderEvents.delete(eventKey);
      }
    }
    const serialized = JSON.stringify({ type: event.type, data: event.data ?? {} });
    for (const [client, identity] of clients) {
      if ((typeof event.userId === "string" && identity.userId === event.userId || targetRoles.some((role) => identity.roles.includes(role))) && client.readyState === WebSocket.OPEN) client.send(serialized);
    }
  }).then(() => undefined).catch(() => undefined);

  const off = events.on((event) => broadcast({ type: "social.event", data: event }));
  void redis.subscribe("social:events", (payload) => {
    const event = payload as (SocialRealtimeEvent & { origin?: string }) | null;
    if (!event || typeof event !== "object" || event.origin === events.origin) return;
    broadcast({ type: "social.event", data: event });
  }).then(() => undefined).catch(() => undefined);

  server.on("upgrade", (request, socket, head) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    if (!SOCIAL_PATH.test(path)) return;
    socket.on("error", () => undefined);
    const token = bearerToken(request);
    if (!token) { rejectUpgrade(socket, 401, "A valid bearer session is required."); return; }
    void authService.authenticate(token)
      .then((session) => {
        sockets.handleUpgrade(request, socket, head, (client) => {
          sockets.emit("connection", client, request, { session });
        });
      })
      .catch(() => rejectUpgrade(socket, 401, "Authentication failed."));
  });

  sockets.on("connection", (client: WebSocket, _request: IncomingMessage, context: { session: AuthSession }) => {
    let alive = true;
    let done = false;
    const identity = { userId: context.session.user.id, roles: context.session.user.roles, session: context.session, subscriptions: new Map<string, NodeJS.Timeout>() };
    clients.set(client, identity);
    const close = (code: number, reason: string): void => {
      if (done) return;
      done = true;
      clearInterval(heartbeatTimer);
      for (const timer of identity.subscriptions.values()) clearInterval(timer);
      identity.subscriptions.clear();
      clients.delete(client);
      if (client.readyState === WebSocket.OPEN) client.close(code, reason);
    };
    const heartbeatTimer = setInterval(() => {
      if (Date.now() >= context.session.expiresAt.getTime()) { close(4401, "Session expired."); return; }
      if (!alive) { close(1001, "Connection timed out."); return; }
      alive = false;
      if (client.readyState === WebSocket.OPEN) client.ping();
    }, HEARTBEAT_INTERVAL_MS);
    client.on("pong", () => { alive = true; });
    client.on("message", (raw) => {
      let message: { type?: unknown; data?: unknown };
      try { message = JSON.parse(raw.toString()) as { type?: unknown; data?: unknown }; } catch { return; }
      if (message.type !== "tracking.subscribe" && message.type !== "tracking.unsubscribe") return;
      const data = message.data && typeof message.data === "object" ? message.data as { kind?: unknown; id?: unknown } : {};
      if ((data.kind !== "order" && data.kind !== "parcel") || typeof data.id !== "string" || !/^[0-9a-f-]{36}$/i.test(data.id)) return;
      const resourceKind = data.kind;
      const resourceId = data.id;
      const key = `${resourceKind}:${resourceId}`;
      const existing = identity.subscriptions.get(key);
      if (message.type === "tracking.unsubscribe") {
        if (existing) clearInterval(existing);
        identity.subscriptions.delete(key);
        return;
      }
      if (existing) return;
      if (identity.subscriptions.size >= 8) { client.send(JSON.stringify({ type: "tracking.error", data: { kind: resourceKind, id: resourceId, message: "Too many active tracking subscriptions." } })); return; }
      let lastPayload = "";
      const sendSnapshot = async () => {
        if (client.readyState !== WebSocket.OPEN) return;
        if (Date.now() >= identity.session.expiresAt.getTime()) { close(4401, "Session expired."); return; }
        try {
          const viewer = { userId: identity.userId, roles: identity.roles };
          const snapshot = resourceKind === "parcel" ? await tracking.trackParcel(resourceId, viewer) : await tracking.track(resourceId, viewer);
          const payload = JSON.stringify({ type: "tracking", data: { kind: resourceKind, id: resourceId, snapshot } });
          if (payload !== lastPayload && client.readyState === WebSocket.OPEN) client.send(payload);
          lastPayload = payload;
        } catch (error) {
          client.send(JSON.stringify({ type: "tracking.error", data: { kind: resourceKind, id: resourceId, message: error instanceof Error ? error.message : "Tracking is unavailable." } }));
          const timer = identity.subscriptions.get(key);
          if (timer) clearInterval(timer);
          identity.subscriptions.delete(key);
        }
      };
      void sendSnapshot();
      identity.subscriptions.set(key, setInterval(() => void sendSnapshot(), 3_000));
    });
    client.on("close", () => { done = true; clearInterval(heartbeatTimer); for (const timer of identity.subscriptions.values()) clearInterval(timer); identity.subscriptions.clear(); clients.delete(client); });
    client.on("error", () => { done = true; clearInterval(heartbeatTimer); for (const timer of identity.subscriptions.values()) clearInterval(timer); identity.subscriptions.clear(); clients.delete(client); });
    client.send(JSON.stringify({ type: "ready" }));
  });

  server.on("close", () => { if (closed) return; closed = true; off(); sockets.close(); });
  logger.log("Social WebSocket gateway attached at /api/v1/social/ws.");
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
  const body = JSON.stringify({ error: { code: "UNAUTHORIZED", message } });
  socket.write(`HTTP/1.1 ${status} Unauthorized\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  socket.destroy();
}
