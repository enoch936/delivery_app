import { HttpException, Logger } from "@nestjs/common";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { RedisService } from "../../redis/redis.service.js";
import { AuthService } from "../auth/auth.service.js";
import type { AuthSession } from "../auth/auth.types.js";
import { TrackingService } from "./tracking.service.js";

const ORDER_TRACKING_PATH = /^\/api\/v1\/tracking\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/ws$/i;
const PARCEL_TRACKING_PATH = /^\/api\/v1\/parcel-requests\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/tracking\/ws$/i;
const FALLBACK_REFRESH_MS = 15_000;
const LOCATION_PUSH_MIN_MS = 1_000;
const HEARTBEAT_INTERVAL_MS = 30_000;

type TrackingViewer = Readonly<{ userId: string; roles: readonly string[] }>;
type TrackingResource = Readonly<{ kind: "order" | "parcel"; id: string }>;

export function startTrackingGateway(app: NestFastifyApplication): void {
  const authService = app.get(AuthService);
  const trackingService = app.get(TrackingService);
  const redis = app.get(RedisService);
  const logger = new Logger("TrackingGateway");
  const server = app.getHttpAdapter().getInstance().server as Server;
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 8_192 });

  server.on("upgrade", (request, socket, head) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    const orderMatch = ORDER_TRACKING_PATH.exec(path);
    const parcelMatch = PARCEL_TRACKING_PATH.exec(path);
    const resource: TrackingResource | null = orderMatch
      ? { kind: "order", id: orderMatch[1]! }
      : parcelMatch ? { kind: "parcel", id: parcelMatch[1]! } : null;
    if (!resource) return;

    socket.on("error", () => undefined);
    const token = bearerToken(request);
    if (!token) {
      rejectUpgrade(socket, 401, "A valid bearer session is required.");
      return;
    }

    void authorize(authService, trackingService, resource, token)
      .then(({ session, snapshot }) => {
        sockets.handleUpgrade(request, socket, head, (client) => {
          sockets.emit("connection", client, request, { session, resource, snapshot });
        });
      })
      .catch((error: unknown) => {
        const status = error instanceof HttpException ? error.getStatus() : 401;
        const resourceName = resource.kind === "parcel" ? "parcel request" : "order";
        rejectUpgrade(socket, status, status === 403 ? `You cannot track this ${resourceName}.` : status === 404 ? `${resource.kind === "parcel" ? "Parcel request" : "Order"} not found.` : "Authentication failed.");
      });
  });

  sockets.on("connection", (client: WebSocket, _request: IncomingMessage, context: { session: AuthSession; resource: TrackingResource; snapshot: unknown }) => {
    let closed = false;
    let lastPayload = "";
    let lastLocationPushAt = 0;
    let alive = true;
    let unsubscribeLocation: (() => Promise<void>) | null = null;
    let trackedCourierId = courierUserIdFromSnapshot(context.snapshot);

    const send = (payload: unknown): void => {
      if (closed || client.readyState !== WebSocket.OPEN) return;
      const serialized = JSON.stringify(payload);
      if (serialized === lastPayload) return;
      lastPayload = serialized;
      client.send(serialized);
    };

    const close = (code: number, reason: string): void => {
      if (closed) return;
      closed = true;
      clearInterval(updateTimer);
      clearInterval(heartbeatTimer);
      void unsubscribeLocation?.().catch(() => undefined);
      if (client.readyState === WebSocket.OPEN) client.close(code, reason);
    };

    const refresh = (force: boolean): void => {
      if (closed) return;
      if (Date.now() >= context.session.expiresAt.getTime()) {
        close(4401, "Session expired.");
        return;
      }
      const update = context.resource.kind === "parcel"
        ? trackingService.trackParcel(context.resource.id, viewerFromSession(context.session))
        : trackingService.track(context.resource.id, viewerFromSession(context.session));
      void update
        .then((snapshot) => {
          trackedCourierId = courierUserIdFromSnapshot(snapshot) ?? trackedCourierId;
          if (force) lastPayload = "";
          send({ type: force ? "snapshot" : "tracking", data: snapshot });
        })
        .catch((error: unknown) => {
          logger.warn(`Tracking subscription failed: ${error instanceof Error ? error.message : "unknown error"}`);
          close(1011, "Tracking is temporarily unavailable.");
        });
    };

    const updateTimer = setInterval(() => refresh(false), FALLBACK_REFRESH_MS);

    if (context.resource.kind === "order") {
      void redis.subscribe("tracking:courier-location", (payload) => {
        if (closed) return;
        const location = parseLocationPayload(payload);
        if (!location || !trackedCourierId || location.courierUserId !== trackedCourierId) return;
        const now = Date.now();
        if (now - lastLocationPushAt < LOCATION_PUSH_MIN_MS) return;
        lastLocationPushAt = now;
        send({ type: "location", data: location });
      }).then((unsubscribe) => {
        unsubscribeLocation = unsubscribe;
        if (closed) void unsubscribe().catch(() => undefined);
      });
    }

    const heartbeatTimer = setInterval(() => {
      if (!alive) {
        close(1001, "Connection timed out.");
        return;
      }
      alive = false;
      if (client.readyState === WebSocket.OPEN) client.ping();
    }, HEARTBEAT_INTERVAL_MS);

    client.on("pong", () => {
      alive = true;
    });
    client.on("close", () => {
      closed = true;
      clearInterval(updateTimer);
      clearInterval(heartbeatTimer);
      void unsubscribeLocation?.().catch(() => undefined);
    });
    client.on("error", () => {
      closed = true;
      clearInterval(updateTimer);
      clearInterval(heartbeatTimer);
      void unsubscribeLocation?.().catch(() => undefined);
    });

    send({ type: "snapshot", data: context.snapshot });
  });

  server.on("close", () => sockets.close());
  logger.log("Tracking WebSocket gateway attached for orders and parcel requests.");
}

async function authorize(authService: AuthService, trackingService: TrackingService, resource: TrackingResource, token: string): Promise<{ session: AuthSession; snapshot: unknown }> {
  const session = await authService.authenticate(token);
  const snapshot = resource.kind === "parcel"
    ? await trackingService.trackParcel(resource.id, viewerFromSession(session))
    : await trackingService.track(resource.id, viewerFromSession(session));
  return { session, snapshot };
}

function viewerFromSession(session: AuthSession): TrackingViewer {
  return { userId: session.user.id, roles: session.user.roles };
}

function courierUserIdFromSnapshot(snapshot: unknown): string | null {
  if (typeof snapshot !== "object" || snapshot === null) return null;
  const courier = (snapshot as { courier?: unknown }).courier;
  if (typeof courier !== "object" || courier === null) return null;
  const id = (courier as { userId?: unknown }).userId;
  return typeof id === "string" && id.length > 0 ? id : null;
}

function parseLocationPayload(payload: unknown): { courierUserId: string; latitude: number; longitude: number; headingDegrees: number | null; speedMps: number | null; recordedAt: string | null; activeOrderId: string | null } | null {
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
  socket.write(
    `HTTP/1.1 ${status} ${status === 403 ? "Forbidden" : status === 404 ? "Not Found" : "Unauthorized"}\r\n` +
      "Connection: close\r\nContent-Type: application/json\r\n" +
      `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`
  );
  socket.destroy();
}
