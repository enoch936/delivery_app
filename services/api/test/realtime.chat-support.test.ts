import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { WebSocket } from "ws";
import { AuthService } from "../src/modules/auth/auth.service.js";
import type { AuthSession } from "../src/modules/auth/auth.types.js";
import { ChatService } from "../src/modules/chat/chat.service.js";
import { CommunitiesService } from "../src/modules/communities/communities.service.js";
import { startRealtimeGateway } from "../src/modules/realtime/realtime.gateway.js";
import { SocialEvents } from "../src/modules/social/social.events.js";
import { SupportService } from "../src/modules/support/support.service.js";
import { TrackingService } from "../src/modules/tracking/tracking.service.js";
import { RedisService } from "../src/redis/redis.service.js";
import type { DatabaseService } from "../src/database/database.service.js";
import type { AuditService } from "../src/common/audit.service.js";
import type { NotificationsService } from "../src/modules/notifications/notifications.service.js";
import type { StorageService } from "../src/common/storage/storage.service.js";
import type { RuntimeConfig } from "../src/config/runtime-config.js";

const TOKENS = {
  customer: "tok_customer_000000000000000000000001",
  courier: "tok_courier_0000000000000000000000002",
  support: "tok_support_0000000000000000000000003",
  bystander: "tok_bystander_00000000000000000000004"
};

function makeSession(id: string, userId: string, roles: string[]): AuthSession {
  return {
    id,
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    user: { id: userId, phoneE164: "+251911000000", displayName: userId, roles }
  } as unknown as AuthSession;
}

class FakeRedisPubSub {
  configured = true;
  private readonly handlers = new Map<string, Array<(payload: unknown) => void>>();

  async subscribe(channel: string, handler: (payload: unknown) => void): Promise<void> {
    const list = this.handlers.get(channel) ?? [];
    list.push(handler);
    this.handlers.set(channel, list);
  }

  async publish(channel: string, payload: unknown): Promise<void> {
    for (const handler of this.handlers.get(channel) ?? []) {
      queueMicrotask(() => handler(payload));
    }
  }
}

async function openSocket(port: number, token: string): Promise<WebSocket> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/v1/social/ws?access_token=${token}`);
  await new Promise<void>((resolve, reject) => {
    const onMessage = (raw: WebSocket.RawData) => {
      const msg = JSON.parse(raw.toString()) as { type?: string };
      if (msg.type === "ready") {
        socket.off("message", onMessage);
        resolve();
      }
    };
    socket.on("message", onMessage);
    socket.once("error", reject);
  });
  return socket;
}

function waitForEvent(
  socket: WebSocket,
  predicate: (event: { type: string; data: Record<string, unknown> }) => boolean,
  timeoutMs = 1000
): Promise<{ type: string; data: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off("message", onMessage);
      reject(new Error(`Timed out waiting for realtime event within ${timeoutMs}ms`));
    }, timeoutMs);
    const onMessage = (raw: WebSocket.RawData) => {
      const parsed = JSON.parse(raw.toString()) as { type: string; data: Record<string, unknown> };
      if (predicate(parsed)) {
        clearTimeout(timer);
        socket.off("message", onMessage);
        resolve(parsed);
      }
    };
    socket.on("message", onMessage);
  });
}

test("order chat and support chat events arrive on second client within 1s with strict permission isolation", async (t) => {
  const server = createServer();
  const redis = new FakeRedisPubSub();
  const events = new SocialEvents();
  const sessions = new Map<string, AuthSession>([
    [TOKENS.customer, makeSession("s1", "user-customer", ["customer"])],
    [TOKENS.courier, makeSession("s2", "user-courier", ["courier"])],
    [TOKENS.support, makeSession("s3", "user-support", ["support"])],
    [TOKENS.bystander, makeSession("s4", "user-bystander", ["customer"])]
  ]);
  const authService = {
    authenticate: async (token: string) => {
      const found = sessions.get(token);
      if (!found) throw new Error("unauthorized");
      return found;
    }
  };
  const fakeApp = {
    get: (token: unknown) => {
      if (token === AuthService) return authService;
      if (token === SocialEvents) return events;
      if (token === RedisService) return redis;
      if (token === TrackingService) return {};
      if (token === CommunitiesService) return {};
      throw new Error(`Unexpected token: ${String(token)}`);
    },
    getHttpAdapter: () => ({ getInstance: () => ({ server }) })
  } as unknown as NestFastifyApplication;

  startRealtimeGateway(fakeApp);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  const customerWs = await openSocket(port, TOKENS.customer);
  const courierWs = await openSocket(port, TOKENS.courier);
  const supportWs = await openSocket(port, TOKENS.support);
  const bystanderWs = await openSocket(port, TOKENS.bystander);

  t.after(async () => {
    customerWs.close();
    courierWs.close();
    supportWs.close();
    bystanderWs.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const bystanderEvents: Array<{ type: string; data: Record<string, unknown> }> = [];
  bystanderWs.on("message", (raw) => bystanderEvents.push(JSON.parse(raw.toString())));
  const customerEvents: Array<{ type: string; data: Record<string, unknown> }> = [];
  customerWs.on("message", (raw) => customerEvents.push(JSON.parse(raw.toString())));

  // 1) Order chat message published by customer arrives on courier within 1s with full message payload.
  const chatDb = {
    async query(sql: string, _params: unknown[] = []) {
      if (sql.startsWith("CREATE TABLE") || sql.startsWith("CREATE INDEX") || sql.startsWith("ALTER TABLE") || sql.includes("last_delivered_at = COALESCE") || sql.startsWith("DELETE FROM chat_media_uploads")) return { rows: [], rowCount: 0 };
      if (sql.includes("INSERT INTO support_ticket_messages")) return { rows: [{ id: "sup-msg-1", created_at: new Date("2026-12-29T13:00:01Z") }], rowCount: 1 };
      if (sql.includes("UPDATE support_tickets SET")) return { rows: [], rowCount: 1 };
      if (sql.includes("SELECT requester_user_id")) return { rows: [{ requester_user_id: "user-customer", assigned_to_user_id: "user-support", status: "open", read_by_requester_at: null, read_by_support_at: null }], rowCount: 1 };
      if (sql.includes("FROM support_tickets t") && sql.includes("WHERE t.id = $1")) return { rows: [{ id: "ticket-1", requester_user_id: "user-customer", assigned_to_user_id: "user-support", category: "support", subject: "Help", status: "open", priority: "normal", related_type: null, related_id: null, created_at: new Date("2026-12-29T13:00:00Z"), updated_at: new Date("2026-12-29T13:00:01Z"), last_message_at: new Date("2026-12-29T13:00:01Z"), read_by_requester_at: null, read_by_support_at: new Date("2026-12-29T13:00:01Z"), requester_name: "Customer", requester_phone: "+251900000001", requester_avatar_url: null, assigned_name: "Support", assigned_phone: "+251900000002" }], rowCount: 1 };
      if (sql.includes("FROM support_ticket_messages m")) return { rows: [{ id: "sup-msg-1", ticket_id: "ticket-1", sender_user_id: "user-customer", sender_role: "customer", body: "Need help", created_at: new Date("2026-12-29T13:00:01Z"), sender_name: "Customer", sender_avatar_url: null }], rowCount: 1 };
      if (sql.includes("SELECT 1 FROM conversation_members")) return { rows: [{ ok: 1 }], rowCount: 1 };
      if (sql.includes("INSERT INTO messages")) return { rows: [{ id: "msg-1", created_at: new Date("2026-12-29T13:00:00Z") }], rowCount: 1 };
      if (sql.includes("SELECT user_id FROM conversation_members")) return { rows: [{ user_id: "user-customer" }, { user_id: "user-courier" }], rowCount: 2 };
      if (sql.includes("SELECT order_id, channel FROM conversations")) return { rows: [{ order_id: "order-1", channel: "courier" }], rowCount: 1 };
      if (sql.includes("UPDATE conversation_members SET last_read_at = now(), last_delivered_at = now()")) return { rows: [], rowCount: 1 };
      if (sql.includes("FROM chat_media_uploads")) return { rows: [], rowCount: 0 };
      return { rows: [], rowCount: 1 };
    },
    async withTransaction<T>(fn: (client: { query: (sql: string, params?: unknown[]) => Promise<unknown> }) => Promise<T>): Promise<T> {
      return fn(this as never);
    },
  } as unknown as DatabaseService;

  const chatService = new ChatService(chatDb, redis as unknown as RedisService);

  const startedAt = Date.now();
  const courierMsgPromise = waitForEvent(courierWs, (ev) => ev.type === "message.new" && ev.data.conversationId === "conv-1", 1000);
  await chatService.send("conv-1", "user-customer", "Meet me at the gate");
  const courierMsg = await courierMsgPromise;
  assert.ok(Date.now() - startedAt < 1000);
  assert.equal((courierMsg.data.message as Record<string, unknown>).id, "msg-1");
  assert.equal((courierMsg.data.message as Record<string, unknown>).body, "Meet me at the gate");

  // Read receipt propagates to the other conversation member.
  const readPromise = waitForEvent(customerWs, (ev) => ev.type === "message.read" && ev.data.conversationId === "conv-1", 1000);
  await chatService.markRead("conv-1", "user-courier");
  const readEv = await readPromise;
  assert.equal(readEv.data.userId, "user-courier");

  // 2) Support chat public reply arrives on both requester and support within 1s.
  const supportQuery = async (sql: string) => {
    if (sql.includes("INSERT INTO support_settings")) return { rows: [{ count: 1 }], rowCount: 1 };
    if (sql.includes("UPDATE notifications SET read_at")) return { rows: [{ id: "support-notification-1" }], rowCount: 1 };
    if (sql.includes("FROM support_tickets t LEFT JOIN orders")) {
      return {
        rows: [{
          id: "ticket-1",
          ticket_number: 42,
          user_id: "user-customer",
          merchant_id: null,
          status: "OPEN",
          priority: "NORMAL",
          requester_name: "Customer One"
        }],
        rowCount: 1
      };
    }
    if (sql.includes("INSERT INTO support_messages")) return { rows: [{ id: "sm-1", created_at: new Date("2026-12-29T13:01:00Z") }], rowCount: 1 };
    if (sql.includes("SELECT display_name FROM users")) return { rows: [{ display_name: "Agent Sara" }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  };
  const supportDb = {
    query: supportQuery,
    withTransaction: async <T>(work: (client: { query: typeof supportQuery }) => Promise<T>) => work({ query: supportQuery })
  } as unknown as DatabaseService;
  const supportService = new SupportService(
    supportDb,
    { record: async () => undefined } as unknown as AuditService,
    { create: async () => ({ id: "n-1" }) } as unknown as NotificationsService,
    {} as unknown as StorageService,
    {} as unknown as RuntimeConfig,
    redis as unknown as RedisService
  );

  const custSupportPromise = waitForEvent(customerWs, (ev) => ev.type === "support.message.new" && ev.data.ticketId === "ticket-1", 1000);
  const staffSupportPromise = waitForEvent(supportWs, (ev) => ev.type === "support.message.new" && ev.data.ticketId === "ticket-1", 1000);
  await supportService.reply("user-support", "ticket-1", "We are checking your order now.", true, false, []);
  const [custSupport, staffSupport] = await Promise.all([custSupportPromise, staffSupportPromise]);
  assert.equal((custSupport.data.message as Record<string, unknown>).body, "We are checking your order now.");
  assert.equal((staffSupport.data.message as Record<string, unknown>).isInternal, false);

  const supportReadNotificationPromise = waitForEvent(
    supportWs,
    (ev) => ev.type === "notification.read" && ev.data.notificationId === "support-notification-1",
    1000
  );
  await supportService.markRead("user-support", "ticket-1", true);
  const supportReadNotification = await supportReadNotificationPromise;
  assert.equal(supportReadNotification.data.category, "other");

  // 3) Internal support note reaches support staff within 1s and NEVER leaks to requester or bystander.
  const staffInternalPromise = waitForEvent(
    supportWs,
    (ev) => ev.type === "support.message.new" && (ev.data.message as Record<string, unknown>)?.isInternal === true,
    1000
  );
  await supportService.reply("user-support", "ticket-1", "Internal refund note", true, true, []);
  await staffInternalPromise;

  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(bystanderEvents.length, 0, "Bystander must never receive chat or support events");
  assert.equal(
    customerEvents.some((ev) => (ev.data?.message as Record<string, unknown> | undefined)?.isInternal === true),
    false,
    "Requester must never receive internal support notes"
  );
  assert.equal(
    bystanderEvents.some((ev) => ev.type === "notification.read"),
    false,
    "Support notification read state must only reach the reading user"
  );

  const notificationStartedAt = Date.now();
  const customerNotificationPromise = waitForEvent(
    customerWs,
    (ev) => ev.type === "notification.created" && ev.data.id === "notification-1",
    1000
  );
  await redis.publish("app:realtime", {
    userId: "user-customer",
    type: "notification.created",
    data: {
      id: "notification-1",
      category: "order",
      notificationType: "order.status.changed",
      title: "Order update",
      body: "Your order is ready.",
      createdAt: new Date().toISOString()
    }
  });
  const customerNotification = await customerNotificationPromise;
  assert.ok(Date.now() - notificationStartedAt < 1000);
  assert.equal(customerNotification.data.title, "Order update");
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(
    bystanderEvents.some((ev) => ev.type === "notification.created"),
    false,
    "A notification must only reach its target user"
  );
});
