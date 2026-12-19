import { Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { DatabaseService } from "../../database/database.service.js";
import { RedisService } from "../../redis/redis.service.js";
import { PushService } from "../push/push.service.js";

export type NotificationInput = Readonly<{
  userId: string;
  type: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
}>;

@Injectable()
export class NotificationsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly push: PushService,
    private readonly redis: RedisService
  ) {}

  async create(input: NotificationInput, client?: PoolClient): Promise<{ id: string }> {
    const executor = client ?? this.database.getPool();
    const result = await executor.query<{ id: string }>(
      `INSERT INTO notifications (user_id, notification_type, title, body, data)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [input.userId, input.type, input.title, input.body, JSON.stringify(input.data ?? {})]
    );
    const notification = result.rows[0];
    if (!notification) throw new Error("Notification creation failed.");
    await executor.query(
      `INSERT INTO notification_deliveries (notification_id, channel, status, attempted_at)
       SELECT $1::uuid, channel, CASE WHEN channel = 'push' THEN 'QUEUED' ELSE 'SENT' END,
         CASE WHEN channel = 'push' THEN NULL ELSE now() END
       FROM notification_preferences np, LATERAL (SELECT 'in_app' AS channel UNION ALL SELECT 'push' WHERE np.push_enabled) channels
       WHERE np.user_id = $2
       UNION ALL SELECT $1::uuid, 'in_app', 'SENT', now() WHERE NOT EXISTS (SELECT 1 FROM notification_preferences WHERE user_id = $2)`,
      [notification.id, input.userId]
    );
    if (!client) void this.push.flushPending();
    const category = notificationCategory(input.type, input.data);
    const orderType = input.type.startsWith("order.") || input.type.startsWith("merchant.order.");
    void this.redis.publish("app:realtime", {
      userId: input.userId,
      type: "notification.created",
      data: { id: notification.id, category, notificationType: input.type, ...(input.data ?? {}) }
    });
    if (orderType) {
      const eventType = input.type.endsWith("created") ? "order.created" : "order.status.changed";
      void this.redis.publish("app:realtime", {
        targetRoles: ["admin", "operations"],
        type: eventType,
        data: { category, notificationType: input.type, orderId: input.data?.orderId, status: input.data?.status }
      });
    }
    if (input.type.includes("message")) {
      void this.redis.publish("app:realtime", { userId: input.userId, type: "message.new", data: { category, ...(input.data ?? {}) } });
    }
    return notification;
  }

  async realtimeSnapshot(userId: string, roles: readonly string[]) {
    const result = await this.database.query<{ category: string; count: string }>(
       `SELECT CASE
         WHEN data ? 'orderId' OR notification_type LIKE 'order.%' OR notification_type LIKE 'merchant.order.%' THEN 'order'
         WHEN notification_type LIKE '%message%' THEN 'message'
         WHEN notification_type LIKE 'community.%' OR notification_type LIKE 'social.community%' THEN 'community'
         WHEN notification_type LIKE 'social.%' THEN 'social'
         ELSE 'other' END AS category, count(*)::text AS count
       FROM notifications WHERE user_id = $1 AND read_at IS NULL GROUP BY 1`, [userId]
    );
    const unreadNotificationsByCategory: Record<string, number> = { order: 0, social: 0, message: 0, community: 0, other: 0 };
    for (const row of result.rows) unreadNotificationsByCategory[row.category] = Number(row.count);
    const messages = await this.database.query<{ count: string }>(
      `SELECT
         (SELECT count(*) FROM messages m JOIN conversation_members cm ON cm.conversation_id = m.conversation_id
          WHERE cm.user_id = $1 AND m.sender_user_id <> $1 AND m.created_at > COALESCE(cm.last_read_at, 'epoch'))
       + (SELECT count(*) FROM social_messages sm JOIN social_conversation_participants scp ON scp.conversation_id = sm.conversation_id
          WHERE scp.user_id = $1 AND sm.sender_user_id <> $1 AND sm.created_at > COALESCE(scp.last_read_at, 'epoch')) AS count`, [userId]
    );
    const unreadMessages = Number(messages.rows[0]?.count ?? "0");
    const activeOrders = await this.database.query<{ id: string; status: string }>(
      `SELECT DISTINCT o.id, o.status FROM orders o
       LEFT JOIN merchant_members mm ON mm.merchant_id = o.merchant_id AND mm.user_id = $1 AND mm.is_active = true
       WHERE (o.user_id = $1 OR o.courier_user_id = $1 OR mm.user_id = $1)
         AND o.status NOT IN ('DELIVERED','CANCELLED','FAILED','REFUNDED')
       ORDER BY o.created_at DESC LIMIT 100`, [userId]
    );
    const activeOrderStatuses = Object.fromEntries(activeOrders.rows.map((order) => [order.id, order.status]));
    let pendingOrderCount = 0;
    if (roles.includes("admin") || roles.includes("operations")) {
      const pending = await this.database.query<{ count: string }>("SELECT count(*)::text AS count FROM orders WHERE status IN ('PENDING_CONFIRMATION','AWAITING_PAYMENT','CONFIRMED')");
      pendingOrderCount = Number(pending.rows[0]?.count ?? "0");
    } else if (roles.includes("merchant_staff")) {
      const pending = await this.database.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM orders o
         JOIN merchant_members mm ON mm.merchant_id = o.merchant_id
         WHERE mm.user_id = $1 AND mm.is_active = true AND o.status IN ('PENDING_CONFIRMATION','AWAITING_PAYMENT','CONFIRMED')`, [userId]
      );
      pendingOrderCount = Number(pending.rows[0]?.count ?? "0");
    }
    return { unreadMessages, unreadNotificationsByCategory, activeOrderStatuses, postStats: {}, pendingOrderCount };
  }

  async list(userId: string, limit: number, offset: number, category?: string) {
    const [items, unread] = await Promise.all([
      this.database.query<{ id: string; notification_type: string; title: string; body: string; data: Record<string, unknown>; read_at: Date | null; created_at: Date }>(
        `SELECT id, notification_type, title, body, data, read_at, created_at
         FROM notifications WHERE user_id = $1 AND ($4::text IS NULL OR
           CASE
             WHEN data ? 'orderId' OR notification_type LIKE 'order.%' OR notification_type LIKE 'merchant.order.%' THEN 'order'
             WHEN notification_type LIKE '%message%' THEN 'message'
             WHEN notification_type LIKE 'community.%' OR notification_type LIKE 'social.community%' THEN 'community'
             WHEN notification_type LIKE 'social.%' THEN 'social'
             ELSE 'other'
           END = $4)
         ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
        [userId, limit, offset, category ?? null]
      ),
      this.database.query<{ count: string }>("SELECT count(*)::text AS count FROM notifications WHERE user_id = $1 AND read_at IS NULL", [userId])
    ]);
    return {
      items: items.rows.map((row) => ({
        id: row.id, type: row.notification_type, category: notificationCategory(row.notification_type, row.data), title: row.title, body: row.body, data: row.data,
        readAt: row.read_at?.toISOString() ?? null, createdAt: row.created_at.toISOString()
      })),
      unreadCount: Number(unread.rows[0]?.count ?? "0")
    };
  }

  async markRead(userId: string, notificationId: string): Promise<void> {
    const result = await this.database.query<{ notification_type: string; data: Record<string, unknown> }>(
      "UPDATE notifications SET read_at = COALESCE(read_at, now()) WHERE id = $1 AND user_id = $2 RETURNING notification_type, data",
      [notificationId, userId]
    );
    if (result.rowCount === 0) throw new NotFoundException("Notification not found.");
    void this.redis.publish("app:realtime", { userId, type: "notification.read", data: { category: notificationCategory(result.rows[0]?.notification_type ?? "", result.rows[0]?.data) } });
  }

  async markAllRead(userId: string): Promise<void> {
    await this.database.query("UPDATE notifications SET read_at = COALESCE(read_at, now()) WHERE user_id = $1 AND read_at IS NULL", [userId]);
    void this.redis.publish("app:realtime", { userId, type: "notification.read-all", data: {} });
  }

  async getPreferences(userId: string) {
    const result = await this.database.query<{ push_enabled: boolean; sms_enabled: boolean; email_enabled: boolean; order_updates: boolean; promotions: boolean; security_alerts: boolean; updated_at: Date }>(
      `SELECT push_enabled, sms_enabled, email_enabled, order_updates, promotions, security_alerts, updated_at
       FROM notification_preferences WHERE user_id = $1`,
      [userId]
    );
    const row = result.rows[0];
    if (!row) {
      await this.database.query("INSERT INTO notification_preferences (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
      return { pushEnabled: true, smsEnabled: true, emailEnabled: false, orderUpdates: true, promotions: false, securityAlerts: true, updatedAt: new Date().toISOString() };
    }
    return {
      pushEnabled: row.push_enabled, smsEnabled: row.sms_enabled, emailEnabled: row.email_enabled,
      orderUpdates: row.order_updates, promotions: row.promotions, securityAlerts: row.security_alerts,
      updatedAt: row.updated_at.toISOString()
    };
  }

  async updatePreferences(userId: string, input: Partial<Readonly<{ pushEnabled: boolean; smsEnabled: boolean; emailEnabled: boolean; orderUpdates: boolean; promotions: boolean; securityAlerts: boolean }>>) {
    await this.database.query(
      `INSERT INTO notification_preferences (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`,
      [userId]
    );
    await this.database.query(
      `UPDATE notification_preferences SET
         push_enabled = COALESCE($2, push_enabled),
         sms_enabled = COALESCE($3, sms_enabled),
         email_enabled = COALESCE($4, email_enabled),
         order_updates = COALESCE($5, order_updates),
         promotions = COALESCE($6, promotions),
         security_alerts = COALESCE($7, security_alerts),
         updated_at = now()
       WHERE user_id = $1`,
      [userId, input.pushEnabled, input.smsEnabled, input.emailEnabled, input.orderUpdates, input.promotions, input.securityAlerts]
    );
    return this.getPreferences(userId);
  }
}

function notificationCategory(type: string, data: Record<string, unknown> = {}): string {
  if (data.orderId != null || type.startsWith("order.") || type.startsWith("merchant.order.")) return "order";
  if (type.includes("message")) return "message";
  if (type.startsWith("community.") || type.startsWith("social.community")) return "community";
  if (type.startsWith("social.")) return "social";
  return "other";
}
