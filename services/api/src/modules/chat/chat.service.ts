import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { DatabaseService } from "../../database/database.service.js";
import { RedisService } from "../../redis/redis.service.js";

export type OrderChatChannel = "merchant" | "courier";
export type ChatAttachmentInput = Readonly<{ storageKey: string; contentType: string; sizeBytes: number; fileName?: string | null }>;
export type MessageDeliveryStatus = "sending" | "sent" | "delivered" | "read";

@Injectable()
export class ChatService {
  private schemaReady: Promise<void> | null = null;
  constructor(private readonly database: DatabaseService, private readonly redis: RedisService) {}

  private ensureSchema(): Promise<void> {
    this.schemaReady ??= (async () => {
      await this.database.query("ALTER TABLE conversation_members ADD COLUMN IF NOT EXISTS last_delivered_at timestamptz");
      await this.database.query("ALTER TABLE attachments ADD COLUMN IF NOT EXISTS file_name text");
      await this.database.query("UPDATE conversation_members SET last_delivered_at = COALESCE(last_delivered_at, last_read_at, now()) WHERE last_delivered_at IS NULL");
    })().catch((error) => {
      this.schemaReady = null;
      throw error;
    });
    return this.schemaReady;
  }

  async ensureOrderConversation(userId: string, orderId: string, channel: OrderChatChannel) {
    await this.ensureSchema();
    const order = await this.database.query<{ id: string; user_id: string; merchant_id: string; courier_user_id: string | null }>(
      "SELECT id, user_id, merchant_id, courier_user_id FROM orders WHERE id = $1", [orderId]
    );
    const row = order.rows[0];
    if (!row) throw new NotFoundException("Order not found.");
    const merchantMember = await this.database.query("SELECT 1 FROM merchant_members WHERE merchant_id = $1 AND user_id = $2 AND is_active = true", [row.merchant_id, userId]);
    const admin = await this.database.query("SELECT 1 FROM user_role_assignments WHERE user_id = $1 AND role IN ('admin','support','operations')", [userId]);
    const isCustomer = row.user_id === userId;
    const isCourier = row.courier_user_id === userId;
    const isMerchant = (merchantMember.rowCount ?? 0) > 0;
    const isAdmin = (admin.rowCount ?? 0) > 0;
    const allowed = isCustomer || isAdmin || isMerchant || isCourier;
    if (!allowed) throw new ForbiddenException("You do not have access to this order conversation.");
    const conversationId = await this.database.withTransaction(async (client) => {
      const existing = await client.query<{ id: string }>(
        "SELECT id FROM conversations WHERE order_id = $1 ORDER BY (CASE WHEN channel = $2 THEN 0 ELSE 1 END), created_at ASC LIMIT 1",
        [row.id, channel]
      );
      let id = existing.rows[0]?.id;
      if (!id) {
        const created = await client.query<{ id: string }>(
          "INSERT INTO conversations (order_id, kind, channel) VALUES ($1,'order',$2) RETURNING id",
          [row.id, channel]
        );
        id = created.rows[0]?.id;
        if (!id) throw new Error("Conversation creation failed.");
      }
      const members = await this.orderMembers(client, row.id, row.user_id, row.merchant_id, row.courier_user_id);
      if (!members.has(userId)) members.set(userId, isAdmin ? "support" : isMerchant ? "merchant" : isCourier ? "courier" : "customer");
      for (const [memberId, role] of members) {
        await client.query(
          `INSERT INTO conversation_members (conversation_id, user_id, member_role, last_delivered_at)
           VALUES ($1,$2,$3,now())
           ON CONFLICT (conversation_id, user_id) DO UPDATE SET member_role = EXCLUDED.member_role,
             last_delivered_at = COALESCE(conversation_members.last_delivered_at, now())`,
          [id, memberId, role]
        );
      }
      await client.query(
        "DELETE FROM conversation_members WHERE conversation_id = $1 AND NOT (user_id = ANY($2::uuid[]))",
        [id, Array.from(members.keys())]
      );
      return id;
    });
    // Mark as delivered for the opener so sender gets delivered state when recipient opens.
    await this.markDelivered(conversationId, userId).catch(() => undefined);
    return this.conversation(conversationId, userId);
  }

  private async orderMembers(client: Pick<DatabaseService, "query">, orderId: string, customerId: string, merchantId: string, courierUserId: string | null) {
    const members = new Map<string, string>();
    members.set(customerId, "customer");
    const merchantMembers = await client.query<{ user_id: string }>(
      "SELECT user_id FROM merchant_members WHERE merchant_id = $1 AND is_active = true",
      [merchantId]
    );
    for (const member of merchantMembers.rows) if (!members.has(member.user_id)) members.set(member.user_id, "merchant");
    const actualCourier = courierUserId ?? (await client.query<{ courier_user_id: string }>(
      "SELECT courier_user_id FROM delivery_assignments WHERE order_id = $1 AND status IN ('accepted','arrived_pickup','picked_up','delivered') ORDER BY created_at DESC LIMIT 1",
      [orderId]
    )).rows[0]?.courier_user_id ?? null;
    if (actualCourier) members.set(actualCourier, "courier");
    return members;
  }

  async list(userId: string) {
    await this.ensureSchema();
    const result = await this.database.query(
      `SELECT c.id, c.order_id, c.kind, c.channel, o.order_number,
              (SELECT jsonb_build_object('body', m.body, 'senderUserId', m.sender_user_id, 'createdAt', m.created_at)
               FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1) AS last_message,
              (SELECT count(*)::int FROM messages m
                WHERE m.conversation_id = c.id
                  AND m.sender_user_id <> $1
                  AND m.created_at > COALESCE(cm.last_read_at, 'epoch')) AS unread_count
       FROM conversations c JOIN conversation_members cm ON cm.conversation_id = c.id AND cm.user_id = $1
       LEFT JOIN orders o ON o.id = c.order_id
       ORDER BY COALESCE((SELECT max(created_at) FROM messages m WHERE m.conversation_id = c.id), c.created_at) DESC`,
      [userId]
    );
    return {
      items: result.rows.map((row) => ({
        id: row.id as string, orderId: row.order_id as string | null, orderNumber: row.order_number as string | null,
        kind: row.kind as string, channel: row.channel as OrderChatChannel | null,
        lastMessage: row.last_message, unreadCount: row.unread_count as number
      }))
    };
  }

  async conversation(conversationId: string, userId: string) {
    await this.ensureSchema();
    const result = await this.database.query<{ id: string; order_id: string | null; kind: string; channel: OrderChatChannel | null; joined_at: Date; last_read_at: Date | null; last_delivered_at: Date | null }>(
      `SELECT c.id, c.order_id, c.kind, c.channel, cm.created_at AS joined_at, cm.last_read_at, cm.last_delivered_at
       FROM conversations c JOIN conversation_members cm ON cm.conversation_id = c.id AND cm.user_id = $2
       WHERE c.id = $1`, [conversationId, userId]
    );
    const row = result.rows[0];
    if (!row) throw new ForbiddenException("Conversation not found.");
    if (row.order_id) await this.syncOrderMembers(conversationId, row.order_id).catch(() => undefined);
    const members = await this.database.query(
      `SELECT cm.user_id, cm.member_role, u.display_name, u.phone_e164, u.avatar_url,
              cm.last_read_at, cm.last_delivered_at,
              u.rating_average, u.rating_count, cp.rating_average AS courier_rating_average,
              (SELECT count(*)::int FROM party_reviews pr WHERE pr.subject_type = 'courier' AND pr.subject_user_id = u.id AND pr.is_hidden = false) AS courier_rating_count
         FROM conversation_members cm
         JOIN users u ON u.id = cm.user_id
         LEFT JOIN courier_profiles cp ON cp.user_id = u.id
        WHERE cm.conversation_id = $1`,
      [conversationId]
    );
    const context = row.order_id ? await this.orderContext(row.order_id) : null;
    return {
      id: row.id, orderId: row.order_id, kind: row.kind, channel: row.channel,
      lastReadAt: row.last_read_at?.toISOString() ?? null,
      lastDeliveredAt: row.last_delivered_at?.toISOString() ?? null,
      context,
      members: members.rows.map((member) => ({
        userId: member.user_id,
        role: member.member_role,
        displayName: member.display_name,
        phoneE164: member.phone_e164,
        avatarUrl: member.avatar_url ?? null,
        lastReadAt: member.last_read_at ? (member.last_read_at as Date).toISOString() : null,
        lastDeliveredAt: member.last_delivered_at ? (member.last_delivered_at as Date).toISOString() : null,
        ratingAverage: member.member_role === "courier" ? Number(member.courier_rating_average ?? 0) : Number(member.rating_average ?? 0),
        ratingCount: member.member_role === "courier" ? Number(member.courier_rating_count ?? 0) : Number(member.rating_count ?? 0)
      }))
    };
  }

  private async syncOrderMembers(conversationId: string, orderId: string): Promise<void> {
    const order = await this.database.query<{ user_id: string; merchant_id: string; courier_user_id: string | null }>(
      "SELECT user_id, merchant_id, courier_user_id FROM orders WHERE id = $1", [orderId]
    );
    const row = order.rows[0];
    if (!row) return;
    const members = await this.orderMembers(this.database, orderId, row.user_id, row.merchant_id, row.courier_user_id);
    for (const [memberId, role] of members) {
      await this.database.query(
        `INSERT INTO conversation_members (conversation_id, user_id, member_role, last_delivered_at)
         VALUES ($1,$2,$3,now())
         ON CONFLICT (conversation_id, user_id) DO UPDATE SET member_role = EXCLUDED.member_role,
           last_delivered_at = COALESCE(conversation_members.last_delivered_at, now())`,
        [conversationId, memberId, role]
      );
    }
  }

  private async orderContext(orderId: string) {
    const order = await this.database.query<{
      order_number: string; status: string; user_id: string; merchant_id: string; courier_user_id: string | null;
      merchant_name: string; merchant_logo_url: string | null; merchant_rating: string; merchant_rating_count: number;
    }>(
      `SELECT o.order_number, o.status, o.user_id, o.merchant_id, o.courier_user_id,
              COALESCE(o.merchant_name_snapshot, m.display_name) AS merchant_name, m.logo_url AS merchant_logo_url,
              m.rating_average AS merchant_rating, m.rating_count AS merchant_rating_count
         FROM orders o JOIN merchants m ON m.id = o.merchant_id WHERE o.id = $1`,
      [orderId]
    );
    const row = order.rows[0];
    if (!row) return null;
    const customer = await this.database.query<{ display_name: string | null; avatar_url: string | null; rating_average: string; rating_count: number }>(
      "SELECT display_name, avatar_url, rating_average, rating_count FROM users WHERE id = $1",
      [row.user_id]
    );
    const courierUserId = row.courier_user_id
      ?? (await this.database.query<{ courier_user_id: string }>(
        "SELECT courier_user_id FROM delivery_assignments WHERE order_id = $1 AND status IN ('accepted','arrived_pickup','picked_up','delivered') ORDER BY created_at DESC LIMIT 1",
        [orderId]
      )).rows[0]?.courier_user_id
      ?? null;
    const courier = courierUserId
      ? await this.database.query<{ display_name: string | null; avatar_url: string | null; rating_average: string; rating_count: number }>(
        `SELECT u.display_name, COALESCE(u.avatar_url, cp.avatar_url) AS avatar_url, cp.rating_average,
                (SELECT count(*)::int FROM party_reviews pr WHERE pr.subject_type = 'courier' AND pr.subject_user_id = u.id AND pr.is_hidden = false) AS rating_count
           FROM users u LEFT JOIN courier_profiles cp ON cp.user_id = u.id WHERE u.id = $1`,
        [courierUserId]
      )
      : { rows: [] };
    return {
      orderNumber: row.order_number,
      status: row.status,
      merchant: {
        id: row.merchant_id,
        name: row.merchant_name,
        avatarUrl: row.merchant_logo_url,
        ratingAverage: Number(row.merchant_rating ?? 0),
        ratingCount: Number(row.merchant_rating_count ?? 0)
      },
      customer: {
        id: row.user_id,
        name: customer.rows[0]?.display_name ?? null,
        avatarUrl: customer.rows[0]?.avatar_url ?? null,
        ratingAverage: Number(customer.rows[0]?.rating_average ?? 0),
        ratingCount: Number(customer.rows[0]?.rating_count ?? 0)
      },
      courier: courier.rows[0]
        ? {
            id: courierUserId,
            name: courier.rows[0].display_name ?? null,
            avatarUrl: courier.rows[0].avatar_url ?? null,
            ratingAverage: Number(courier.rows[0].rating_average ?? 0),
            ratingCount: Number(courier.rows[0].rating_count ?? 0)
          }
        : null
    };
  }

  private statusFor(createdAtIso: string, senderUserId: string, viewerUserId: string, members: readonly { user_id: string; last_read_at: Date | null; last_delivered_at: Date | null }[]): MessageDeliveryStatus {
    if (senderUserId !== viewerUserId) return "read";
    const createdAt = new Date(createdAtIso).getTime();
    const others = members.filter((m) => m.user_id !== senderUserId);
    if (others.length === 0) return "sent";
    const read = others.some((m) => m.last_read_at && m.last_read_at.getTime() >= createdAt);
    if (read) return "read";
    const delivered = others.some((m) => (m.last_delivered_at ?? m.last_read_at) && (m.last_delivered_at ?? m.last_read_at)!.getTime() >= createdAt);
    return delivered ? "delivered" : "sent";
  }

  async messages(conversationId: string, userId: string, limit: number, before: string | undefined) {
    await this.ensureSchema();
    await this.requireMember(conversationId, userId);
    // Opening/fetching messages means this user has received them.
    await this.markDelivered(conversationId, userId).catch(() => undefined);
    const members = await this.database.query<{ user_id: string; last_read_at: Date | null; last_delivered_at: Date | null }>(
      "SELECT user_id, last_read_at, last_delivered_at FROM conversation_members WHERE conversation_id = $1",
      [conversationId]
    );
    const result = await this.database.query(
      `SELECT m.id, m.sender_user_id, m.body, m.created_at,
              COALESCE((SELECT jsonb_agg(jsonb_build_object('id',a.id,'storageKey',a.storage_key,'contentType',a.content_type,'sizeBytes',a.size_bytes,'fileName',a.file_name))
                        FROM attachments a WHERE a.message_id = m.id),'[]'::jsonb) AS attachments
       FROM messages m WHERE m.conversation_id = $1 AND ($2::timestamptz IS NULL OR m.created_at < $2)
       ORDER BY m.created_at DESC LIMIT $3`,
      [conversationId, before ?? null, limit]
    );
    const items = result.rows.reverse().map((row) => {
      const createdAt = (row.created_at as Date).toISOString();
      const senderUserId = row.sender_user_id as string;
      return {
        id: row.id as string,
        senderUserId,
        body: row.body as string,
        attachments: row.attachments,
        createdAt,
        status: this.statusFor(createdAt, senderUserId, userId, members.rows),
      };
    });
    return {
      items,
      nextBefore: result.rows.length === limit ? (result.rows[0]?.created_at as Date | undefined)?.toISOString() ?? null : null
    };
  }

  async send(conversationId: string, userId: string, body: string, attachments: readonly ChatAttachmentInput[] = []) {
    await this.ensureSchema();
    await this.requireMember(conversationId, userId);
    const trimmed = body.trim();
    const cleanAttachments = attachments
      .filter((a) => a && typeof a.storageKey === "string" && a.storageKey.trim().length > 0)
      .slice(0, 10)
      .map((a) => ({
        storageKey: a.storageKey.trim().slice(0, 500),
        contentType: (a.contentType || "application/octet-stream").trim().slice(0, 120),
        sizeBytes: Math.max(1, Math.min(25 * 1024 * 1024, Number(a.sizeBytes) || 1)),
        fileName: (a.fileName ?? null)?.toString().trim().slice(0, 255) || null,
      }));
    if (trimmed.length === 0 && cleanAttachments.length === 0) throw new BadRequestException("Message cannot be empty.");
    const messageBody = trimmed.length > 0 ? trimmed : (cleanAttachments[0]?.fileName ? `Sent ${cleanAttachments[0].fileName}` : "Sent an attachment");
    const created = await this.database.withTransaction(async (client) => {
      const result = await client.query<{ id: string; created_at: Date }>(
        "INSERT INTO messages (conversation_id, sender_user_id, body) VALUES ($1,$2,$3) RETURNING id, created_at",
        [conversationId, userId, messageBody]
      );
      const row = result.rows[0];
      if (!row) throw new Error("Message creation failed.");
      for (const attachment of cleanAttachments) {
        await client.query(
          "INSERT INTO attachments (message_id, storage_key, content_type, size_bytes, file_name) VALUES ($1,$2,$3,$4,$5)",
          [row.id, attachment.storageKey, attachment.contentType, attachment.sizeBytes, attachment.fileName]
        );
      }
      await client.query("UPDATE conversation_members SET last_read_at = now(), last_delivered_at = now() WHERE conversation_id = $1 AND user_id = $2", [conversationId, userId]);
      return row;
    });
    const createdAt = created.created_at.toISOString();
    const members = await this.database.query<{ user_id: string; last_read_at: Date | null; last_delivered_at: Date | null }>("SELECT user_id, last_read_at, last_delivered_at FROM conversation_members WHERE conversation_id = $1", [conversationId]);
    const conversation = await this.database.query<{ order_id: string | null; channel: string | null }>(
      "SELECT order_id, channel FROM conversations WHERE id = $1", [conversationId]
    );
    const conversationData = {
      conversationId,
      ...(conversation.rows[0]?.order_id ? { orderId: conversation.rows[0].order_id } : {}),
      ...(conversation.rows[0]?.channel ? { channel: conversation.rows[0].channel } : {})
    };
    const messagePayload = {
      id: created.id,
      conversationId,
      senderUserId: userId,
      body: messageBody,
      attachments: cleanAttachments.map((a) => ({ ...a })),
      createdAt,
      status: "sent" as MessageDeliveryStatus,
    };
    for (const member of members.rows) {
      if (member.user_id !== userId) {
        const notification = await this.database.query<{ id: string; created_at: Date }>(
          "INSERT INTO notifications (user_id, notification_type, title, body, data) VALUES ($1,'message.received','New message',$2,$3) RETURNING id, created_at",
          [member.user_id, messageBody.slice(0, 160), JSON.stringify(conversationData)]
        );
        void this.redis.publish("app:realtime", {
          userId: member.user_id,
          type: "notification.created",
          data: {
            id: notification.rows[0]?.id,
            category: "message",
            notificationType: "message.received",
            title: "New message",
            body: messageBody.slice(0, 160),
            data: conversationData,
            readAt: null,
            createdAt: notification.rows[0]?.created_at.toISOString() ?? createdAt,
            ...conversationData
          }
        });
      }
      const payloadForMember = { ...messagePayload, status: this.statusFor(createdAt, userId, member.user_id, members.rows) };
      void this.redis.publish("app:realtime", {
        userId: member.user_id,
        type: "message.new",
        data: { ...conversationData, senderUserId: userId, message: payloadForMember }
      });
    }
    return { id: created.id, createdAt, status: "sent" as MessageDeliveryStatus, attachments: cleanAttachments };
  }

  async markDelivered(conversationId: string, userId: string) {
    await this.ensureSchema();
    const result = await this.database.query<{ last_delivered_at: Date | null }>(
      "UPDATE conversation_members SET last_delivered_at = now() WHERE conversation_id = $1 AND user_id = $2 RETURNING last_delivered_at",
      [conversationId, userId]
    );
    if (result.rowCount === 0) throw new ForbiddenException("Conversation not found.");
    const deliveredAt = result.rows[0]?.last_delivered_at?.toISOString() ?? new Date().toISOString();
    const members = await this.database.query<{ user_id: string }>("SELECT user_id FROM conversation_members WHERE conversation_id = $1", [conversationId]);
    for (const member of members.rows) {
      void this.redis.publish("app:realtime", { userId: member.user_id, type: "message.delivered", data: { conversationId, userId, deliveredAt } });
    }
    return { delivered: true, deliveredAt };
  }

  async markRead(conversationId: string, userId: string) {
    await this.ensureSchema();
    const result = await this.database.query(
      "UPDATE conversation_members SET last_read_at = now(), last_delivered_at = COALESCE(last_delivered_at, now()) WHERE conversation_id = $1 AND user_id = $2",
      [conversationId, userId]
    );
    if (result.rowCount === 0) throw new ForbiddenException("Conversation not found.");
    await this.database.query(
      `UPDATE notifications SET read_at = COALESCE(read_at, now())
       WHERE user_id = $1 AND notification_type = 'message.received'
         AND data->>'conversationId' = $2 AND read_at IS NULL`,
      [userId, conversationId]
    );
    const readAt = new Date().toISOString();
    const members = await this.database.query<{ user_id: string }>("SELECT user_id FROM conversation_members WHERE conversation_id = $1", [conversationId]);
    const recipients = members.rows.length > 0 ? members.rows.map((row) => row.user_id) : [userId];
    for (const memberId of recipients) {
      void this.redis.publish("app:realtime", { userId: memberId, type: "message.read", data: { conversationId, userId, readAt } });
    }
    return { read: true, readAt };
  }

  async addAttachment(conversationId: string, messageId: string, userId: string, input: Readonly<{ storageKey: string; contentType: string; sizeBytes: number; fileName?: string | null }>) {
    await this.ensureSchema();
    await this.requireMember(conversationId, userId);
    const message = await this.database.query("SELECT 1 FROM messages WHERE id = $1 AND conversation_id = $2 AND sender_user_id = $3", [messageId, conversationId, userId]);
    if ((message.rowCount ?? 0) === 0) throw new NotFoundException("Message not found.");
    const result = await this.database.query<{ id: string }>(
      "INSERT INTO attachments (message_id, storage_key, content_type, size_bytes, file_name) VALUES ($1,$2,$3,$4,$5) RETURNING id",
      [messageId, input.storageKey, input.contentType, input.sizeBytes, input.fileName ?? null]
    );
    return { id: result.rows[0]?.id };
  }

  private async requireMember(conversationId: string, userId: string): Promise<void> {
    const result = await this.database.query("SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2", [conversationId, userId]);
    if ((result.rowCount ?? 0) === 0) throw new ForbiddenException("Conversation not found.");
  }
}
