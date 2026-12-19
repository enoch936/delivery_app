import { Logger } from "@nestjs/common";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { AuthService } from "../auth/auth.service.js";
import type { AuthSession } from "../auth/auth.types.js";
import { RedisService } from "../../redis/redis.service.js";
import { SocialEvents, type SocialRealtimeEvent } from "./social.events.js";

const SOCIAL_PATH = /^\/api\/v1\/social\/ws$/;
const HEARTBEAT_INTERVAL_MS = 30_000;

export function startSocialGateway(app: NestFastifyApplication): void {
  const authService = app.get(AuthService);
  const events = app.get(SocialEvents);
  const redis = app.get(RedisService);
  const logger = new Logger("SocialGateway");
  const server = app.getHttpAdapter().getInstance().server as Server;
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 8_192 });
  const clients = new Set<WebSocket>();
  let closed = false;

  const broadcast = (payload: unknown): void => {
    const serialized = JSON.stringify(payload);
    for (const client of clients) {
      if (client.readyState === WebSocket.OPEN) client.send(serialized);
    }
  };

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
    clients.add(client);
    const close = (code: number, reason: string): void => {
      if (done) return;
      done = true;
      clearInterval(heartbeatTimer);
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
    client.on("close", () => { done = true; clearInterval(heartbeatTimer); clients.delete(client); });
    client.on("error", () => { done = true; clearInterval(heartbeatTimer); clients.delete(client); });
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
