import { HttpException, Logger } from "@nestjs/common";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { AuthService } from "../auth/auth.service.js";
import type { AuthSession } from "../auth/auth.types.js";
import { TrackingService } from "./tracking.service.js";

const ORDER_TRACKING_PATH = /^\/api\/v1\/tracking\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/ws$/i;
const PARCEL_TRACKING_PATH = /^\/api\/v1\/parcel-requests\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/tracking\/ws$/i;
const UPDATE_INTERVAL_MS = 3_000;
const HEARTBEAT_INTERVAL_MS = 30_000;

type TrackingViewer = Readonly<{ userId: string; roles: readonly string[] }>;
type TrackingResource = Readonly<{ kind: "order" | "parcel"; id: string }>;

export function startTrackingGateway(app: NestFastifyApplication): void {
  const authService = app.get(AuthService);
  const trackingService = app.get(TrackingService);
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
    let alive = true;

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
      if (client.readyState === WebSocket.OPEN) client.close(code, reason);
    };

    const updateTimer = setInterval(() => {
      if (closed) return;
      if (Date.now() >= context.session.expiresAt.getTime()) {
        close(4401, "Session expired.");
        return;
      }
      const update = context.resource.kind === "parcel"
        ? trackingService.trackParcel(context.resource.id, viewerFromSession(context.session))
        : trackingService.track(context.resource.id, viewerFromSession(context.session));
      void update
        .then((snapshot) => send({ type: "tracking", data: snapshot }))
        .catch((error: unknown) => {
          logger.warn(`Tracking subscription failed: ${error instanceof Error ? error.message : "unknown error"}`);
          close(1011, "Tracking is temporarily unavailable.");
        });
    }, UPDATE_INTERVAL_MS);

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
    });
    client.on("error", () => {
      closed = true;
      clearInterval(updateTimer);
      clearInterval(heartbeatTimer);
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
