import { BadRequestException, Injectable, NotFoundException, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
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
export class NotificationsService implements OnModuleInit, OnModuleDestroy {
  private offerPushTimer: NodeJS.Timeout | null = null;
  private dispatchingOffers = false;
  private checkingOfferWindows = false;
  private activeOfferFingerprint: string | null = null;
  constructor(
    private readonly database: DatabaseService,
    private readonly push: PushService,
    private readonly redis: RedisService
  ) {}

  onModuleInit(): void {
    this.offerPushTimer = setInterval(() => {
      void this.publishOfferWindowChanges();
      void this.dispatchOfferPushes();
    }, 60_000);
    this.offerPushTimer.unref();
    void this.publishOfferWindowChanges();
    void this.dispatchOfferPushes();
  }

  onModuleDestroy(): void {
    if (this.offerPushTimer) clearInterval(this.offerPushTimer);
  }

  async create(input: NotificationInput, client?: PoolClient): Promise<{ id: string }> {
    const executor = client ?? this.database.getPool();
    const result = await executor.query<{ id: string; created_at: Date }>(
      `INSERT INTO notifications (user_id, notification_type, title, body, data)
       VALUES ($1, $2, $3, $4, $5) RETURNING id, created_at`,
      [input.userId, input.type, input.title, input.body, JSON.stringify(input.data ?? {})]
    );
    const notification = result.rows[0];
    if (!notification) throw new Error("Notification creation failed.");
    const isOffer = input.type.startsWith("offer.");
    const isSecurity = input.type.startsWith("security.") || input.type.startsWith("auth.");
    const isOrder = input.type.startsWith("order.") || input.type.startsWith("merchant.order.") || input.type.startsWith("dispatch.") || input.type.startsWith("parcel.");
    await executor.query(
      `INSERT INTO notification_deliveries (notification_id, channel, status, attempted_at)
       SELECT $1::uuid, channel, CASE WHEN channel = 'push' THEN 'QUEUED' ELSE 'SENT' END,
         CASE WHEN channel = 'push' THEN NULL ELSE now() END
       FROM notification_preferences np, LATERAL (
         SELECT 'in_app' AS channel
         UNION ALL SELECT 'push' WHERE np.push_enabled
           AND ($3::boolean IS FALSE OR (np.promotions AND np.offer_push_enabled))
           AND ($4::boolean IS FALSE OR np.security_alerts)
           AND ($5::boolean IS FALSE OR np.order_updates)
       ) channels
       WHERE np.user_id = $2
       UNION ALL SELECT $1::uuid, 'in_app', 'SENT', now() WHERE NOT EXISTS (SELECT 1 FROM notification_preferences WHERE user_id = $2)`,
      [notification.id, input.userId, isOffer, isSecurity, isOrder]
    );
    if (!client) void this.push.flushPending();
    const category = notificationCategory(input.type, input.data);
    const orderType = input.type.startsWith("order.") || input.type.startsWith("merchant.order.");
    void this.redis.publish("app:realtime", {
      userId: input.userId,
      type: "notification.created",
      data: {
        id: notification.id,
        category,
        notificationType: input.type,
        title: input.title,
        body: input.body,
        data: input.data ?? {},
        readAt: null,
        createdAt: notification.created_at?.toISOString() ?? new Date().toISOString(),
        ...(input.data ?? {})
      }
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

  async createCommunityMessageNotification(input: Readonly<{
    userId: string;
    type: string;
    title: string;
    body: string;
    communityId: string;
    scopeKey: string;
    isMention: boolean;
    data?: Record<string, unknown>;
  }>): Promise<{ id: string } | null> {
    const scopeKey = input.scopeKey || "group";
    if (!input.isMention) {
      const muted = await this.database.query<{ scope_key: string }>(
        `SELECT scope_key FROM community_mutes
         WHERE community_id=$1 AND user_id=$2 AND muted=true AND scope_key IN ('group',$3)
         LIMIT 1`,
        [input.communityId, input.userId, scopeKey]
      );
      if (muted.rows[0]) return null;
    }
    const data: Record<string, unknown> = {
      communityId: input.communityId,
      scopeKey,
      ...(input.data ?? {})
    };
    if (data.channelId === undefined) data.channelId = scopeKey === "group" ? null : scopeKey;
    return this.create({
      userId: input.userId,
      type: input.type,
      title: input.title,
      body: input.body,
      data
    });
  }

  async realtimeSnapshot(userId: string, roles: readonly string[]) {
    const result = await this.database.query<{ category: string; count: string }>(
       `SELECT CASE
         WHEN notification_type LIKE 'offer.%' THEN 'offers'
         WHEN data ? 'orderId' OR notification_type LIKE 'order.%' OR notification_type LIKE 'merchant.order.%' THEN 'order'
         WHEN notification_type LIKE '%message%' THEN 'message'
         WHEN notification_type LIKE 'community.%' OR notification_type LIKE 'social.community%' THEN 'community'
         WHEN notification_type LIKE 'social.%' THEN 'social'
         ELSE 'other' END AS category, count(*)::text AS count
       FROM notifications WHERE user_id = $1 AND read_at IS NULL AND notification_type NOT LIKE 'offer.%' GROUP BY 1`, [userId]
    );
    const unreadNotificationsByCategory: Record<string, number> = { order: 0, social: 0, message: 0, community: 0, offers: 0, other: 0 };
    for (const row of result.rows) unreadNotificationsByCategory[row.category] = Number(row.count);
    const offers = await this.activeOffers(userId);
    unreadNotificationsByCategory.offers = offers.filter((offer) => offer.readAt === null).length;
    const messages = await this.database.query<{ count: string }>(
      `SELECT
         (SELECT count(*) FROM messages m JOIN conversation_members cm ON cm.conversation_id = m.conversation_id
          WHERE cm.user_id = $1 AND m.sender_user_id <> $1 AND m.created_at > COALESCE(cm.last_read_at, 'epoch'))
       + (SELECT count(*) FROM social_messages sm JOIN social_conversation_participants scp ON scp.conversation_id = sm.conversation_id
          WHERE scp.user_id = $1 AND sm.sender_user_id <> $1 AND sm.created_at > COALESCE(scp.last_read_at, 'epoch')) AS count`, [userId]
    );
    const unreadMessages = Number(messages.rows[0]?.count ?? "0");
    const activeOrders = await this.database.query<{ id: string; status: string }>(
      `SELECT o.id, o.status
       FROM (
         SELECT DISTINCT ON (o.id) o.id, o.status, o.created_at
         FROM orders o
         LEFT JOIN merchant_members mm ON mm.merchant_id = o.merchant_id AND mm.user_id = $1 AND mm.is_active = true
         WHERE (o.user_id = $1 OR o.courier_user_id = $1 OR mm.user_id = $1)
           AND o.status NOT IN ('DELIVERED','CANCELLED','FAILED','REFUNDED')
         ORDER BY o.id, o.created_at DESC
       ) o
       ORDER BY o.created_at DESC
       LIMIT 100`, [userId]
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
    const listOffers = category === "offers" || category === undefined;
    const queryLimit = category === undefined ? limit + offset : limit;
    const queryOffset = category === undefined ? 0 : offset;
    const [items, unread, offers] = await Promise.all([
      category === "offers" ? Promise.resolve({ rows: [] as Array<{ id: string; notification_type: string; title: string; body: string; data: Record<string, unknown>; read_at: Date | null; created_at: Date }> }) :
      this.database.query<{ id: string; notification_type: string; title: string; body: string; data: Record<string, unknown>; read_at: Date | null; created_at: Date }>(
        `SELECT id, notification_type, title, body, data, read_at, created_at
         FROM notifications WHERE user_id = $1 AND notification_type NOT LIKE 'offer.%' AND ($4::text IS NULL OR
           CASE
             WHEN notification_type LIKE 'offer.%' THEN 'offers'
             WHEN data ? 'orderId' OR notification_type LIKE 'order.%' OR notification_type LIKE 'merchant.order.%' THEN 'order'
             WHEN notification_type LIKE '%message%' THEN 'message'
             WHEN notification_type LIKE 'community.%' OR notification_type LIKE 'social.community%' THEN 'community'
             WHEN notification_type LIKE 'social.%' THEN 'social'
             ELSE 'other'
           END = $4)
         ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
        [userId, queryLimit, queryOffset, category ?? null]
      ),
      this.database.query<{ count: string }>("SELECT count(*)::text AS count FROM notifications WHERE user_id = $1 AND read_at IS NULL AND notification_type NOT LIKE 'offer.%'", [userId]),
      listOffers ? this.activeOffers(userId) : Promise.resolve([])
    ]);
    const notificationItems = items.rows.map((row) => ({
      id: row.id, type: row.notification_type, category: notificationCategory(row.notification_type, row.data), title: row.title, body: row.body, data: row.data,
      readAt: row.read_at?.toISOString() ?? null, createdAt: row.created_at.toISOString()
    }));
    const combined = [...notificationItems, ...offers].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const unreadOffers = offers.filter((offer) => offer.readAt === null).length;
    return {
      items: category === undefined ? combined.slice(offset, offset + limit) : category === "offers" ? offers.slice(offset, offset + limit) : notificationItems,
      unreadCount: Number(unread.rows[0]?.count ?? "0") + unreadOffers
    };
  }

  private async activeOffers(userId: string) {
    const result = await this.database.query<{
      offer_id: string; source_type: "banner" | "promotion"; title: string; body: string; image_url: string | null; accent_color: string;
      code: string | null; starts_at: Date; ends_at: Date | null; target_merchant_id: string | null; target_category_slug: string | null;
      merchant_name: string | null; offer_kind: string | null; offer_value: number | null; currency: string | null; minimum_order_minor: string | null;
      read_at: Date | null; push_sent_at: Date | null; created_at: Date;
    }>(
      `SELECT offer_id,source_type,title,body,image_url,accent_color,code,starts_at,ends_at,target_merchant_id,target_category_slug,
              merchant_name,offer_kind,offer_value,currency,minimum_order_minor,read_at,push_sent_at,created_at
       FROM (
         SELECT 'banner:' || b.id::text AS offer_id,'banner'::text AS source_type,b.title,b.subtitle AS body,b.image_url,b.accent_color,b.code,
                b.starts_at,b.ends_at,b.target_merchant_id,b.target_category_slug,tm.display_name AS merchant_name,
                NULL::text AS offer_kind,NULL::integer AS offer_value,NULL::char(3) AS currency,NULL::bigint AS minimum_order_minor,
                state.read_at,state.push_sent_at,b.created_at
         FROM discovery_banners b
         LEFT JOIN merchants tm ON tm.id=b.target_merchant_id AND tm.status='active' AND tm.storefront_enabled=true
         LEFT JOIN notification_offer_state state ON state.user_id=$1 AND state.offer_id='banner:' || b.id::text
         WHERE b.is_active AND b.starts_at <= now() AND (b.ends_at IS NULL OR b.ends_at > now())
           AND (b.target_merchant_id IS NULL OR tm.id IS NOT NULL)
           AND COALESCE(state.dismissed_at IS NULL,true)
         UNION ALL
         SELECT 'promotion:' || p.id::text,'promotion'::text,p.display_name,
                CASE WHEN p.minimum_order_minor > 0 THEN 'Minimum order applies' ELSE 'Available at checkout' END,
                COALESCE(m.cover_image_url,m.logo_url), '#E8613D',p.code,p.starts_at,p.ends_at,p.merchant_id,NULL::text,m.display_name,
                p.kind,p.value,p.currency,p.minimum_order_minor,state.read_at,state.push_sent_at,p.created_at
         FROM promotions p
         LEFT JOIN merchants m ON m.id=p.merchant_id AND m.status='active' AND m.storefront_enabled=true
         LEFT JOIN notification_offer_state state ON state.user_id=$1 AND state.offer_id='promotion:' || p.id::text
         WHERE p.is_active AND p.starts_at <= now() AND (p.ends_at IS NULL OR p.ends_at > now())
           AND (p.usage_limit IS NULL OR (SELECT count(*) FROM promotion_redemptions r WHERE r.promotion_id=p.id) < p.usage_limit)
           AND (p.merchant_id IS NULL OR m.id IS NOT NULL)
           AND (p.per_user_limit IS NULL OR (SELECT count(*) FROM promotion_redemptions r WHERE r.promotion_id=p.id AND r.user_id=$1) < p.per_user_limit)
           AND COALESCE(state.dismissed_at IS NULL,true)
       ) active
       ORDER BY created_at DESC,offer_id ASC LIMIT 100`, [userId]
    );
    return result.rows.map((row) => ({
      id: row.offer_id,
      type: "offer.available",
      category: "offers",
      title: row.title,
      body: row.body,
      data: {
        offerId: row.offer_id,
        sourceType: row.source_type,
        sourceLabel: row.merchant_name ? "Store offer" : "Platform offer",
        imageUrl: row.image_url,
        accentColor: row.accent_color,
        code: row.code,
        startsAt: row.starts_at.toISOString(),
        expiresAt: row.ends_at?.toISOString() ?? null,
        targetMerchantId: row.target_merchant_id,
        targetCategorySlug: row.target_category_slug,
        merchantName: row.merchant_name,
        offerKind: row.offer_kind,
        offerValue: row.offer_value,
        currency: row.currency,
        minimumOrderMinor: row.minimum_order_minor === null ? null : Number(row.minimum_order_minor)
      },
      readAt: row.read_at?.toISOString() ?? null,
      pushSentAt: row.push_sent_at?.toISOString() ?? null,
      createdAt: row.created_at.toISOString()
    }));
  }

  private async publishOfferWindowChanges(): Promise<void> {
    if (this.checkingOfferWindows) return;
    this.checkingOfferWindows = true;
    try {
      const result = await this.database.query<{ fingerprint: string }>(
        `SELECT COALESCE(string_agg(c.fingerprint, ',' ORDER BY c.fingerprint), '') AS fingerprint
         FROM (
           SELECT 'banner:' || b.id::text || ':' || b.updated_at::text AS fingerprint
           FROM discovery_banners b
           WHERE b.is_active AND b.starts_at <= now() AND (b.ends_at IS NULL OR b.ends_at > now())
             AND (b.target_merchant_id IS NULL OR EXISTS (
               SELECT 1 FROM merchants m WHERE m.id=b.target_merchant_id AND m.status='active' AND m.storefront_enabled=true
             ))
           UNION ALL
           SELECT 'promotion:' || p.id::text || ':' || p.display_name || ':' || p.code AS fingerprint
           FROM promotions p
           WHERE p.is_active AND p.starts_at <= now() AND (p.ends_at IS NULL OR p.ends_at > now())
             AND (p.usage_limit IS NULL OR (SELECT count(*) FROM promotion_redemptions r WHERE r.promotion_id=p.id) < p.usage_limit)
             AND (p.merchant_id IS NULL OR EXISTS (
               SELECT 1 FROM merchants m WHERE m.id=p.merchant_id AND m.status='active' AND m.storefront_enabled=true
             ))
         ) c`
      );
      const fingerprint = result.rows[0]?.fingerprint ?? '';
      if (this.activeOfferFingerprint === null) {
        this.activeOfferFingerprint = fingerprint;
      } else if (this.activeOfferFingerprint !== fingerprint) {
        this.activeOfferFingerprint = fingerprint;
        void this.redis.publish("app:realtime", { type: "offers.changed", data: {} });
      }
    } catch {
      // A later bounded pass retries if campaign state could not be read.
    } finally {
      this.checkingOfferWindows = false;
    }
  }

  private async dispatchOfferPushes(): Promise<void> {
    if (!this.push.enabled || this.dispatchingOffers) return;
    this.dispatchingOffers = true;
    let queued = 0;
    try {
      const users = await this.database.query<{ user_id: string; daily_cap: number }>(
        `SELECT np.user_id,np.offer_push_daily_cap AS daily_cap
         FROM notification_preferences np
         WHERE np.push_enabled AND np.promotions AND np.offer_push_enabled AND np.offer_push_daily_cap > 0
           AND EXISTS (SELECT 1 FROM device_tokens dt WHERE dt.user_id=np.user_id AND dt.revoked_at IS NULL)
         ORDER BY np.offer_push_last_sent_at ASC NULLS FIRST,np.updated_at DESC LIMIT 100`
      );
      for (const user of users.rows) {
        const daily = await this.database.query<{ count: string }>(
          `SELECT count(*)::text AS count
           FROM notification_deliveries d JOIN notifications n ON n.id=d.notification_id
           WHERE n.user_id=$1 AND n.notification_type='offer.push' AND d.channel='push'
             AND d.created_at >= (date_trunc('day',now() AT TIME ZONE 'Africa/Addis_Ababa') AT TIME ZONE 'Africa/Addis_Ababa')`,
          [user.user_id]
        );
        let sentToday = Number(daily.rows[0]?.count ?? "0");
        const remaining = Math.max(0, user.daily_cap - sentToday);
        if (!remaining) continue;
        const offers = (await this.activeOffers(user.user_id)).filter((offer) => offer.readAt === null && offer.pushSentAt === null).slice(0, remaining);
        for (const offer of offers) {
          const notificationId = await this.database.withTransaction(async (client) => {
            await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))", [user.user_id]);
            const preference = await client.query<{ daily_cap: number }>(
              `SELECT offer_push_daily_cap AS daily_cap FROM notification_preferences
               WHERE user_id=$1 AND push_enabled AND promotions AND offer_push_enabled AND offer_push_daily_cap > 0`,
              [user.user_id]
            );
            const currentCap = preference.rows[0]?.daily_cap;
            if (!currentCap) return null;
            const currentDaily = await client.query<{ count: string }>(
              `SELECT count(*)::text AS count FROM notification_deliveries d
               JOIN notifications n ON n.id=d.notification_id
               WHERE n.user_id=$1 AND n.notification_type='offer.push' AND d.channel='push'
                 AND d.created_at >= (date_trunc('day',now() AT TIME ZONE 'Africa/Addis_Ababa') AT TIME ZONE 'Africa/Addis_Ababa')`,
              [user.user_id]
            );
            if (Number(currentDaily.rows[0]?.count ?? "0") >= currentCap) return null;
            const claim = await client.query(
              `INSERT INTO notification_offer_state (user_id,offer_id,push_sent_at)
               VALUES ($1,$2,now())
               ON CONFLICT (user_id,offer_id) DO UPDATE SET push_sent_at=now(),updated_at=now()
               WHERE notification_offer_state.push_sent_at IS NULL
                 AND notification_offer_state.read_at IS NULL AND notification_offer_state.dismissed_at IS NULL
               RETURNING offer_id`, [user.user_id, offer.id]
            );
            if (!claim.rowCount) return null;
            const notification = await client.query<{ id: string; created_at: Date }>(
              `INSERT INTO notifications (user_id,notification_type,title,body,data)
               VALUES ($1,'offer.push',$2,$3,$4::jsonb) RETURNING id,created_at`,
              [user.user_id, offer.title, offer.body, JSON.stringify({ ...offer.data, category: "offers" })]
            );
            const id = notification.rows[0]?.id;
            if (!id) throw new Error("Offer notification could not be queued.");
            await client.query(
              `INSERT INTO notification_deliveries (notification_id,channel,status,attempted_at)
               VALUES ($1,'in_app','SENT',now()),($1,'push','QUEUED',NULL)`, [id]
            );
            await client.query("UPDATE notification_preferences SET offer_push_last_sent_at=now() WHERE user_id=$1", [user.user_id]);
            return { id, createdAt: notification.rows[0]?.created_at?.toISOString() ?? new Date().toISOString() };
          });
          if (!notificationId) continue;
          sentToday += 1;
          queued += 1;
          void this.redis.publish("app:realtime", {
            userId: user.user_id,
            type: "notification.created",
            data: {
              id: notificationId.id,
              category: "offers",
              notificationType: "offer.push",
              title: offer.title,
              body: offer.body,
              data: { ...offer.data, offerId: offer.id },
              readAt: null,
              createdAt: notificationId.createdAt,
              offerId: offer.id
            }
          });
        }
      }
    } catch {
      // The next bounded scheduler pass retries eligible offers.
    } finally {
      this.dispatchingOffers = false;
    }
    if (queued > 0) void this.push.flushPending();
  }

  async markOfferRead(userId: string, offerId: string, dismissed = false): Promise<void> {
    if (!/^(banner|promotion):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(offerId)) {
      throw new BadRequestException("Invalid offer identifier.");
    }
    const visibleOffers = await this.activeOffers(userId);
    if (!visibleOffers.some((offer) => offer.id === offerId)) throw new NotFoundException("This offer is no longer available.");
    await this.database.query(
      `INSERT INTO notification_offer_state (user_id,offer_id,read_at,dismissed_at)
       VALUES ($1,$2,now(),CASE WHEN $3::boolean THEN now() ELSE NULL END)
       ON CONFLICT (user_id,offer_id) DO UPDATE SET read_at=COALESCE(notification_offer_state.read_at,now()),
         dismissed_at=CASE WHEN $3::boolean THEN COALESCE(notification_offer_state.dismissed_at,now()) ELSE notification_offer_state.dismissed_at END,
         updated_at=now()`, [userId, offerId, dismissed]
    );
    void this.redis.publish("app:realtime", {
      userId,
      type: "notification.read",
      data: { category: "offers", offerId, readAt: new Date().toISOString() }
    });
  }

  async markRead(userId: string, notificationId: string): Promise<void> {
    const result = await this.database.query<{ notification_type: string; data: Record<string, unknown> }>(
      "UPDATE notifications SET read_at = COALESCE(read_at, now()) WHERE id = $1 AND user_id = $2 RETURNING notification_type, data",
      [notificationId, userId]
    );
    if (result.rowCount === 0) throw new NotFoundException("Notification not found.");
    void this.redis.publish("app:realtime", {
      userId,
      type: "notification.read",
      data: {
        notificationId,
        category: notificationCategory(result.rows[0]?.notification_type ?? "", result.rows[0]?.data),
        readAt: new Date().toISOString()
      }
    });
  }

  async markAllRead(userId: string): Promise<void> {
    await this.database.query("UPDATE notifications SET read_at = COALESCE(read_at, now()) WHERE user_id = $1 AND read_at IS NULL", [userId]);
    const offers = await this.activeOffers(userId);
    await this.database.query(
      `INSERT INTO notification_offer_state (user_id,offer_id,read_at)
       SELECT $1,offers.offer_id,now() FROM unnest($2::text[]) AS offers(offer_id)
       ON CONFLICT (user_id,offer_id) DO UPDATE SET read_at=COALESCE(notification_offer_state.read_at,now()),updated_at=now()`,
      [userId, offers.map((offer) => offer.id)]
    );
    void this.redis.publish("app:realtime", {
      userId,
      type: "notification.read-all",
      data: { readAt: new Date().toISOString() }
    });
  }

  async getPreferences(userId: string) {
    const result = await this.database.query<{ push_enabled: boolean; sms_enabled: boolean; email_enabled: boolean; order_updates: boolean; promotions: boolean; offer_push_enabled: boolean; offer_push_daily_cap: number; security_alerts: boolean; updated_at: Date }>(
      `SELECT push_enabled, sms_enabled, email_enabled, order_updates, promotions, offer_push_enabled, offer_push_daily_cap, security_alerts, updated_at
       FROM notification_preferences WHERE user_id = $1`,
      [userId]
    );
    const row = result.rows[0];
    if (!row) {
      await this.database.query("INSERT INTO notification_preferences (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
      return { pushEnabled: true, smsEnabled: true, emailEnabled: false, orderUpdates: true, promotions: false, offerPushEnabled: false, offerPushDailyCap: 2, securityAlerts: true, updatedAt: new Date().toISOString() };
    }
    return {
      pushEnabled: row.push_enabled, smsEnabled: row.sms_enabled, emailEnabled: row.email_enabled,
      orderUpdates: row.order_updates, promotions: row.promotions, offerPushEnabled: row.offer_push_enabled, offerPushDailyCap: row.offer_push_daily_cap, securityAlerts: row.security_alerts,
      updatedAt: row.updated_at.toISOString()
    };
  }

  async updatePreferences(userId: string, input: Partial<Readonly<{ pushEnabled: boolean; smsEnabled: boolean; emailEnabled: boolean; orderUpdates: boolean; promotions: boolean; offerPushEnabled: boolean; offerPushDailyCap: number; securityAlerts: boolean }>>) {
    if (input.offerPushDailyCap !== undefined && (!Number.isInteger(input.offerPushDailyCap) || input.offerPushDailyCap < 0 || input.offerPushDailyCap > 5)) throw new BadRequestException("Offer push cap must be from 0 to 5 per day.");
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
         offer_push_enabled = COALESCE($7, offer_push_enabled),
         offer_push_daily_cap = COALESCE($8, offer_push_daily_cap),
         security_alerts = COALESCE($9, security_alerts),
         updated_at = now()
       WHERE user_id = $1`,
      [userId, input.pushEnabled, input.smsEnabled, input.emailEnabled, input.orderUpdates, input.promotions, input.offerPushEnabled, input.offerPushDailyCap, input.securityAlerts]
    );
    return this.getPreferences(userId);
  }
}

function notificationCategory(type: string, data: Record<string, unknown> = {}): string {
  if (type.startsWith("offer.")) return "offers";
  if (data.orderId != null || type.startsWith("order.") || type.startsWith("merchant.order.")) return "order";
  if (type.includes("message")) return "message";
  if (type.startsWith("community.") || type.startsWith("social.community")) return "community";
  if (type.startsWith("social.")) return "social";
  return "other";
}
