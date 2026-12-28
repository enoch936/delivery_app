import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { randomBytes } from "node:crypto";
import { DatabaseService } from "../../database/database.service.js";
import { RedisService } from "../../redis/redis.service.js";
import { AuditService } from "../../common/audit.service.js";
import { decodeKeysetCursor, encodeKeysetCursor } from "../../common/cursor.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { OrdersService } from "../orders/orders.service.js";
import { PromotionsService } from "../promotions/promotions.service.js";
import { CloudinaryMediaClient, extractCloudinaryPublicId, readCloudinaryConfig } from "../social/cloudinary-media.js";
import { SocialEvents } from "../social/social.events.js";
import { SupportService } from "../support/support.service.js";
import { validateProductAttributes } from "./product-attributes.js";
import { optimizeProductImage } from "./product-images.js";
import {
  hasMerchantPermission,
  normalizeInvitationPermissions,
  permissionsForRole,
  type MerchantPermission
} from "./merchant.permissions.js";

type Membership = Readonly<{
  merchantId: string; role: "owner" | "manager" | "staff"; merchantName: string; commissionBps: number;
  permissions: readonly string[]; isActive: boolean;
}>;

type MerchantRow = Readonly<{
  id: string; slug: string; display_name: string; description: string | null; logo_url: string | null; cover_image_url: string | null;
  legal_name: string | null; business_phone: string | null; business_email: string | null; website_url: string | null;
  tax_id: string | null; registration_number: string | null; established_at: Date | string | null; owner_display_name: string | null;
  verification_note: string | null; gallery_urls: string[] | null;
  business_kind: string; storefront_enabled: boolean; storefront_slug: string | null; tags: string[] | null; compliance_flags: Record<string, unknown> | null;
  status: string; commission_bps: number; delivery_radius_km: number;
  cancellation_policy: string | null; refund_policy: string | null; min_schedule_lead_minutes: number; max_schedule_days: number;
  rejection_reason: string | null; suspension_reason: string | null;
  supports_delivery: boolean; supports_pickup: boolean; pickup_instructions: string | null; allows_scheduling: boolean; accepting_orders: boolean;
  availability_note: string | null; allows_cash_at_pickup: boolean;
}>;

type StaffMemberRow = Readonly<{
  user_id: string; phone_e164: string | null; email: string | null; display_name: string | null;
  role: "owner" | "manager" | "staff"; permissions: string[]; is_active: boolean; created_at: Date;
}>;

type MerchantDocumentRow = Readonly<{
  id: string; merchant_id: string; document_type: string; storage_key: string; status: string;
  review_notes: string | null; reviewed_at: Date | null; created_at: Date;
}>;

@Injectable()
export class MerchantService {
  private readonly cloudinary: CloudinaryMediaClient | null;
  private readonly events: SocialEvents;
  private readonly redis: RedisService | null;

  constructor(
    private readonly database: DatabaseService,
    private readonly orders: OrdersService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly promotions: PromotionsService,
    private readonly support: SupportService,
    @Optional() @Inject("CLOUDINARY_MEDIA_CLIENT") cloudinary?: CloudinaryMediaClient | null,
    @Optional() events?: SocialEvents,
    @Optional() redis?: RedisService
  ) {
    const config = readCloudinaryConfig();
    this.cloudinary = cloudinary === undefined ? (config ? new CloudinaryMediaClient(config) : null) : cloudinary;
    this.events = events ?? new SocialEvents();
    this.redis = redis ?? null;
  }

  private emitMerchantProfileUpdated(
    actorUserId: string,
    merchantId: string,
    patch: { logoUrl?: string | null; coverImageUrl?: string | null; displayName?: string }
  ): void {
    const event = {
      type: "merchant.profile.updated" as const,
      actorUserId,
      merchantId,
      ...(patch.logoUrl !== undefined ? { logoUrl: patch.logoUrl } : {}),
      ...(patch.coverImageUrl !== undefined ? { coverImageUrl: patch.coverImageUrl } : {}),
      ...(patch.displayName !== undefined ? { displayName: patch.displayName } : {}),
      updatedAt: new Date().toISOString()
    };
    this.events.emitLocal(event);
    if (this.redis) void this.redis.publish("social:events", { ...event, origin: this.events.origin });
  }

  private async destroyCloudinaryIfOwned(url: string | null | undefined): Promise<void> {
    if (!this.cloudinary || !url) return;
    const publicId = extractCloudinaryPublicId(url, this.cloudinary.settings, "image");
    if (!publicId) return;
    await this.cloudinary.destroy(publicId, "image").catch(() => undefined);
  }

  async membership(userId: string): Promise<Membership> {
    const result = await this.database.query<Record<string, unknown>>(
      `SELECT mm.*, m.display_name, m.commission_bps
       FROM merchant_members mm JOIN merchants m ON m.id = mm.merchant_id
       WHERE mm.user_id = $1 ORDER BY CASE mm.role WHEN 'owner' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END LIMIT 1`,
      [userId]
    );
    const row = result.rows[0];
    if (!row) throw new ForbiddenException("You are not a member of a merchant account.");
    const role = (row.role === "owner" || row.role === "manager" || row.role === "staff") ? row.role : "staff";
    const isActive = typeof row.is_active === "boolean" ? row.is_active : true;
    if (!isActive) throw new ForbiddenException("Your merchant access has been deactivated.");
    const permissions = Array.isArray(row.permissions) ? row.permissions.filter((v): v is string => typeof v === "string") : [];
    return {
      merchantId: String(row.merchant_id), role, merchantName: String(row.display_name ?? ""), commissionBps: typeof row.commission_bps === "number" ? row.commission_bps : 0,
      permissions: permissionsForRole(role, permissions), isActive
    };
  }

  async me(userId: string) {
    const membership = await this.membership(userId);
    const merchant = await this.database.query<MerchantRow & Record<string, unknown>>(
      `SELECT * FROM merchants WHERE id = $1`, [membership.merchantId]
    );
    const [locations, categories, stats] = await Promise.all([
      this.database.query(`SELECT *, ST_Y(location::geometry) AS latitude, ST_X(location::geometry) AS longitude FROM merchant_locations WHERE merchant_id = $1 ORDER BY created_at ASC NULLS LAST`, [membership.merchantId])
        .catch(() => this.database.query(`SELECT * FROM merchant_locations WHERE merchant_id = $1`, [membership.merchantId]).catch(() => ({ rows: [] as Record<string, unknown>[] }))),
      this.database.query("SELECT * FROM product_categories WHERE merchant_id = $1", [membership.merchantId]).catch(() => ({ rows: [] as Record<string, unknown>[] })),
      this.database.query<{ today_orders: number; pending_orders: number; revenue_today: string }>(
        `SELECT count(*) FILTER (WHERE created_at::date = current_date)::int AS today_orders,
                count(*) FILTER (WHERE status IN ('PENDING_CONFIRMATION','AWAITING_PAYMENT','CONFIRMED'))::int AS pending_orders,
                COALESCE(sum(items_subtotal_minor) FILTER (WHERE created_at::date = current_date AND status NOT IN ('CANCELLED','FAILED')),0)::text AS revenue_today
         FROM orders WHERE merchant_id = $1`, [membership.merchantId]
      ).catch(() => ({ rows: [] as { today_orders: number; pending_orders: number; revenue_today: string }[] }))
    ]);
    const row = merchant.rows[0];
    if (!row) throw new NotFoundException("Merchant not found.");
    const asString = (value: unknown) => typeof value === "string" ? value : null;
    const asBool = (value: unknown, fallback: boolean) => typeof value === "boolean" ? value : fallback;
    const asNum = (value: unknown, fallback: number) => typeof value === "number" && Number.isFinite(value) ? value : fallback;
    const asStringArray = (value: unknown) => Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
    const categoryRows = categories.rows.filter((c) => !(c as Record<string, unknown>).archived_at);
    return {
      merchant: {
        id: row.id, slug: row.slug, displayName: row.display_name, description: asString(row.description), logoUrl: asString(row.logo_url), coverImageUrl: asString(row.cover_image_url),
        legalName: asString(row.legal_name), businessPhone: asString(row.business_phone), businessEmail: asString(row.business_email), websiteUrl: asString(row.website_url),
        taxId: asString(row.tax_id), registrationNumber: asString(row.registration_number),
        establishedAt: row.established_at instanceof Date ? row.established_at.toISOString().slice(0, 10) : asString(row.established_at),
        ownerDisplayName: asString(row.owner_display_name), verificationNote: asString(row.verification_note),
        galleryUrls: asStringArray(row.gallery_urls),
        businessKind: asString(row.business_kind) ?? "restaurant",
        storefrontEnabled: asBool(row.storefront_enabled, true),
        storefrontSlug: asString(row.storefront_slug),
        tags: asStringArray(row.tags),
        complianceFlags: (row.compliance_flags && typeof row.compliance_flags === "object" && !Array.isArray(row.compliance_flags) ? row.compliance_flags : {}) as Record<string, unknown>,
        status: row.status, commissionBps: asNum(row.commission_bps, 0),
        deliveryRadiusKm: row.delivery_radius_km === null || row.delivery_radius_km === undefined ? null : asNum(row.delivery_radius_km, 0),
        cancellationPolicy: asString(row.cancellation_policy), refundPolicy: asString(row.refund_policy),
        minScheduleLeadMinutes: asNum(row.min_schedule_lead_minutes, 60), maxScheduleDays: asNum(row.max_schedule_days, 3),
        rejectionReason: asString(row.rejection_reason), suspensionReason: asString(row.suspension_reason),
        supportsDelivery: asBool(row.supports_delivery, true), supportsPickup: asBool(row.supports_pickup, false), allowsCashAtPickup: asBool(row.allows_cash_at_pickup, true),
        pickupInstructions: asString(row.pickup_instructions),
        allowsScheduling: asBool(row.allows_scheduling, false), acceptingOrders: asBool(row.accepting_orders, true), availabilityNote: asString(row.availability_note)
      },
      membership: { role: membership.role, permissions: membership.permissions },
      locations: locations.rows.map((location) => {
        const l = location as Record<string, unknown>;
        return {
          id: String(l.id), name: asString(l.name) ?? "", addressLine: asString(l.address_line) ?? "",
          latitude: l.latitude === null || l.latitude === undefined ? null : asNum(l.latitude, 0), longitude: l.longitude === null || l.longitude === undefined ? null : asNum(l.longitude, 0),
          openingHours: (l.opening_hours && typeof l.opening_hours === "object") ? l.opening_hours : {}, isActive: asBool(l.is_active, true)
        };
      }),
      categories: categoryRows.map((category) => {
        const c = category as Record<string, unknown>;
        return { id: String(c.id), slug: asString(c.slug) ?? "", displayName: asString(c.display_name) ?? "", sortOrder: asNum(c.sort_order, 0) };
      }),
      stats: { todayOrders: stats.rows[0]?.today_orders ?? 0, pendingOrders: stats.rows[0]?.pending_orders ?? 0, revenueTodayMinor: Number(stats.rows[0]?.revenue_today ?? 0) }
    };
  }

  async merchantPromotions(userId: string) {
    const membership = await this.requirePermission(userId, "catalog:manage");
    return this.promotions.listMerchant(membership.merchantId);
  }

  async createMerchantPromotion(userId: string, input: Readonly<{
    code: string; displayName: string; kind: "PERCENT" | "FIXED"; value: number; currency: string;
    minimumOrderMinor: number; maximumDiscountMinor: number | null; usageLimit: number | null;
    perUserLimit: number; startsAt: Date | null; endsAt: Date | null;
  }>, requestId: string | null) {
    const membership = await this.requirePermission(userId, "catalog:manage");
    if (input.kind === "PERCENT" && input.value > 100) throw new BadRequestException("Percentage discounts must be between 1 and 100.");
    if (input.startsAt && input.endsAt && input.endsAt <= input.startsAt) throw new BadRequestException("The campaign end must be after its start.");
    const promotion = await this.promotions.create({ ...input, merchantId: membership.merchantId });
    await this.recordAudit(userId, "merchant.promotion_created", "promotion", promotion.id, requestId, { code: promotion.code });
    return promotion;
  }

  async updateMerchantPromotion(userId: string, promotionId: string, input: Readonly<{
    displayName?: string | undefined; isActive?: boolean | undefined; endsAt?: string | undefined;
    usageLimit?: number | undefined; maximumDiscountMinor?: number | undefined;
  }>, requestId: string | null) {
    const membership = await this.requirePermission(userId, "catalog:manage");
    const promotion = await this.promotions.updateMerchant(membership.merchantId, promotionId, input);
    await this.recordAudit(userId, "merchant.promotion_updated", "promotion", promotion.id, requestId, { isActive: promotion.isActive });
    return promotion;
  }

  async overview(userId: string) {
    const membership = await this.membership(userId);
    const merchantId = membership.merchantId;
    const [statsRes, hourlyRes, ratingRes, stockRes, campaignRes, unreadRes] = await Promise.all([
      this.database.query<Record<string, unknown>>(
        `SELECT
           count(*) FILTER (WHERE created_at::date = current_date)::int AS today_orders,
           count(*) FILTER (WHERE created_at::date = current_date AND status IN ('PENDING_CONFIRMATION','AWAITING_PAYMENT','CONFIRMED','ACCEPTED_BY_MERCHANT','PREPARING','READY_FOR_PICKUP','COURIER_ASSIGNED','COURIER_ACCEPTED','PICKED_UP','IN_TRANSIT'))::int AS active_today,
           COALESCE(sum(items_subtotal_minor) FILTER (WHERE created_at::date = current_date AND status NOT IN ('CANCELLED','FAILED')),0)::text AS revenue_today,
           count(*) FILTER (WHERE created_at::date = current_date AND status NOT IN ('CANCELLED','FAILED','PENDING_CONFIRMATION','AWAITING_PAYMENT'))::int AS accepted_today,
           count(*) FILTER (WHERE created_at::date = current_date)::int AS received_today,
           count(*) FILTER (WHERE created_at::date = current_date AND status = 'CANCELLED')::int AS cancelled_today,
           COALESCE(avg(EXTRACT(EPOCH FROM (updated_at - created_at))/60) FILTER (WHERE created_at::date = current_date AND status IN ('READY_FOR_PICKUP','PICKED_UP','IN_TRANSIT','DELIVERED')),0)::float AS avg_prep_minutes
         FROM orders WHERE merchant_id = $1`,
        [merchantId]
      ).catch(() => ({ rows: [] as Record<string, unknown>[] })),
      this.database.query<Record<string, unknown>>(
        `SELECT extract(hour from created_at)::int AS hour, count(*)::int AS orders
         FROM orders WHERE merchant_id = $1 AND created_at::date = current_date
         GROUP BY 1 ORDER BY 1`, [merchantId]
      ).catch(() => ({ rows: [] as Record<string, unknown>[] })),
      this.database.query<Record<string, unknown>>(
        `SELECT COALESCE(round(avg(pr.rating)::numeric, 2), 0)::float AS average, count(*)::int AS count
         FROM party_reviews pr WHERE pr.subject_type = 'merchant' AND pr.subject_id = $1`, [merchantId]
      ).catch(() => ({ rows: [] as Record<string, unknown>[] })),
      this.database.query<Record<string, unknown>>(
        `SELECT count(*)::int AS out_of_stock
         FROM products WHERE merchant_id = $1 AND archived_at IS NULL AND (is_available = false OR quantity_available <= 0)`, [merchantId]
      ).catch(() => ({ rows: [] as Record<string, unknown>[] })),
      this.database.query<Record<string, unknown>>(
        `SELECT count(*)::int AS ending_soon
         FROM promotions p
         JOIN promotion_scopes ps ON ps.promotion_id = p.id
         WHERE ps.merchant_id = $1 AND p.status = 'active' AND p.ends_at IS NOT NULL AND p.ends_at > now() AND p.ends_at <= now() + interval '48 hours'`, [merchantId]
      ).catch(() => ({ rows: [] as Record<string, unknown>[] })),
      this.database.query<Record<string, unknown>>(
        `SELECT count(*)::int AS unread_messages
         FROM social_conversations sc
         WHERE sc.merchant_id = $1 AND sc.unread_for_merchant > 0`, [merchantId]
      ).catch(() => ({ rows: [] as Record<string, unknown>[] })),
    ]);

    const stats = statsRes.rows[0] ?? {};
    const received = Number(stats.received_today ?? 0);
    const accepted = Number(stats.accepted_today ?? 0);
    const acceptanceRate = received > 0 ? Math.round((accepted / received) * 1000) / 10 : 0;
    const avgPrepMinutes = Math.max(0, Math.round(Number(stats.avg_prep_minutes ?? 0)));

    const hourly = Array.from({ length: 24 }, (_, hour) => ({ hour, orders: 0 }));
    for (const row of hourlyRes.rows) {
      const hour = Number(row.hour);
      if (hour >= 0 && hour < 24) hourly[hour]!.orders = Number(row.orders ?? 0);
    }

    const todos: Array<{ id: string; label: string; detail: string; tab: string; tone: "warn" | "info" | "ok" }> = [];
    const pendingOrders = Number(stats.active_today ?? 0);
    if (pendingOrders > 0) todos.push({ id: "orders", label: "Orders need action", detail: `${pendingOrders} active order${pendingOrders === 1 ? "" : "s"} need attention.`, tab: "orders", tone: "warn" });
    const unread = Number(unreadRes.rows[0]?.unread_messages ?? 0);
    if (unread > 0) todos.push({ id: "messages", label: "Unanswered messages", detail: `${unread} conversation${unread === 1 ? "" : "s"} waiting for reply.`, tab: "social", tone: "warn" });
    const outOfStock = Number(stockRes.rows[0]?.out_of_stock ?? 0);
    if (outOfStock > 0) todos.push({ id: "stock", label: "Products out of stock", detail: `${outOfStock} product${outOfStock === 1 ? "" : "s"} unavailable or out of stock.`, tab: "menu", tone: "warn" });
    const endingSoon = Number(campaignRes.rows[0]?.ending_soon ?? 0);
    if (endingSoon > 0) todos.push({ id: "campaigns", label: "Campaign ending soon", detail: `${endingSoon} campaign${endingSoon === 1 ? "" : "s"} end within 48 hours.`, tab: "promotions", tone: "info" });
    if (todos.length === 0) todos.push({ id: "clear", label: "All caught up", detail: "No urgent issues detected right now.", tab: "overview", tone: "ok" });

    return {
      todayOrders: Number(stats.today_orders ?? 0),
      revenueTodayMinor: Number(stats.revenue_today ?? 0),
      averagePrepMinutes: avgPrepMinutes,
      acceptanceRate,
      rating: { average: Number(ratingRes.rows[0]?.average ?? 0), count: Number(ratingRes.rows[0]?.count ?? 0) },
      ordersPerHour: hourly.filter((entry) => entry.hour >= 6 && entry.hour <= 22),
      todos,
    };
  }

  async members(userId: string) {
    const membership = await this.requirePermission(userId, "staff:manage");
    const [members, invitations] = await Promise.all([
      this.database.query<StaffMemberRow & { active_sessions: number }>(
        `SELECT u.id AS user_id, u.phone_e164, u.email, u.display_name, mm.role, mm.permissions, mm.is_active, mm.created_at,
                (SELECT count(*)::int FROM user_sessions s WHERE s.user_id = u.id AND s.revoked_at IS NULL AND s.expires_at > now()) AS active_sessions
         FROM merchant_members mm JOIN users u ON u.id = mm.user_id
         WHERE mm.merchant_id = $1 ORDER BY CASE mm.role WHEN 'owner' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END, u.display_name NULLS LAST`,
        [membership.merchantId]
      ),
      this.database.query<{ id: string; phone_e164: string; role: string; permissions: string[]; expires_at: Date; invited_by_name: string | null }>(
        `SELECT i.id, i.phone_e164, i.role, i.permissions, i.expires_at, u.display_name AS invited_by_name
         FROM merchant_staff_invitations i JOIN users u ON u.id = i.invited_by
         WHERE i.merchant_id = $1 AND i.status = 'pending' AND i.expires_at > now()
         ORDER BY i.created_at DESC`,
        [membership.merchantId]
      )
    ]);
    return {
      items: members.rows.map((row) => ({
        userId: row.user_id, phoneE164: row.phone_e164, email: row.email, displayName: row.display_name,
        role: row.role, permissions: permissionsForRole(row.role, row.permissions), isActive: row.is_active,
        activeSessions: row.active_sessions, joinedAt: row.created_at.toISOString()
      })),
      invitations: invitations.rows.map((row) => ({
        id: row.id, phoneE164: row.phone_e164, role: row.role,
        permissions: normalizeInvitationPermissions(row.role, row.permissions),
        expiresAt: row.expires_at.toISOString(), invitedByName: row.invited_by_name
      }))
    };
  }

  async inviteMember(userId: string, input: Readonly<{ phoneE164: string; role: "manager" | "staff"; permissions?: readonly string[] | undefined }>, requestIdValue: string | null) {
    const membership = await this.requirePermission(userId, "staff:manage");
    const permissions = normalizeInvitationPermissions(input.role, input.permissions);
    return this.database.withTransaction(async (client) => {
      const target = await client.query<{ id: string; account_status: string; display_name: string | null }>(
        "SELECT id, account_status, display_name FROM users WHERE phone_e164 = $1",
        [input.phoneE164]
      );
      const targetUser = target.rows[0];
      if (targetUser) {
        if (targetUser.id === userId) throw new ConflictException("You cannot invite yourself.");
        if (targetUser.account_status !== "active") throw new ConflictException("That phone number belongs to an account that is not active.");
        const existing = await client.query<{ role: string }>(
          "SELECT role FROM merchant_members WHERE merchant_id = $1 AND user_id = $2",
          [membership.merchantId, targetUser.id]
        );
        if (existing.rows[0]?.role === "owner") throw new ConflictException("The merchant owner cannot be assigned through an invitation.");
        await client.query(
          `INSERT INTO merchant_members (user_id, merchant_id, role, permissions, is_active, invited_by)
           VALUES ($1,$2,$3,$4,true,$5)
           ON CONFLICT (user_id, merchant_id) DO UPDATE
           SET role = EXCLUDED.role, permissions = EXCLUDED.permissions, is_active = true,
               invited_by = EXCLUDED.invited_by, updated_at = now()`,
          [targetUser.id, membership.merchantId, input.role, permissions, userId]
        );
        await client.query(
          "INSERT INTO user_role_assignments (user_id, role) VALUES ($1, 'merchant_staff') ON CONFLICT DO NOTHING",
          [targetUser.id]
        );
        await this.notifications.create({
          userId: targetUser.id,
          type: "merchant.staff_access",
          title: "Merchant workspace access",
          body: `You now have ${input.role} access to ${membership.merchantName}.`,
          data: { merchantId: membership.merchantId, role: input.role }
        }, client);
        await this.audit.record({
          actorUserId: userId, action: "merchant.staff_added", entityType: "merchant_member",
          entityId: targetUser.id, requestId: requestIdValue,
          metadata: { role: input.role, permissions }
        }, client);
        return {
          status: existing.rows[0] ? "updated" as const : "accepted" as const,
          userId: targetUser.id, phoneE164: input.phoneE164, role: input.role, permissions
        };
      }
      const invitation = await client.query<{ id: string; expires_at: Date }>(
        `INSERT INTO merchant_staff_invitations (merchant_id, phone_e164, role, permissions, invited_by)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (merchant_id, phone_e164) WHERE status = 'pending' DO UPDATE
         SET role = EXCLUDED.role, permissions = EXCLUDED.permissions, invited_by = EXCLUDED.invited_by,
             expires_at = now() + interval '7 days', updated_at = now()
         RETURNING id, expires_at`,
        [membership.merchantId, input.phoneE164, input.role, permissions, userId]
      );
      const row = invitation.rows[0];
      if (!row) throw new Error("Staff invitation creation failed.");
      await this.audit.record({
        actorUserId: userId, action: "merchant.staff_invited", entityType: "merchant_invitation",
        entityId: row.id, requestId: requestIdValue,
        metadata: { phoneE164: input.phoneE164, role: input.role, permissions }
      }, client);
      return {
        status: "pending" as const, invitationId: row.id, phoneE164: input.phoneE164,
        role: input.role, permissions, expiresAt: row.expires_at.toISOString()
      };
    });
  }

  async updateMember(
    userId: string,
    targetUserId: string,
    input: Readonly<{ role?: "manager" | "staff" | undefined; permissions?: readonly string[] | undefined; isActive?: boolean | undefined }>,
    requestIdValue: string | null
  ) {
    const membership = await this.requirePermission(userId, "staff:manage");
    const target = await this.database.query<{ role: "owner" | "manager" | "staff"; permissions: string[]; is_active: boolean }>(
      "SELECT role, permissions, is_active FROM merchant_members WHERE merchant_id = $1 AND user_id = $2",
      [membership.merchantId, targetUserId]
    );
    const row = target.rows[0];
    if (!row) throw new NotFoundException("Staff member not found.");
    if (row.role === "owner") throw new ConflictException("The merchant owner role cannot be changed or deactivated.");
    if (targetUserId === userId && input.isActive === false) throw new ConflictException("You cannot deactivate your own access.");
    const role = input.role ?? row.role;
    const permissions = permissionsForRole(role, input.permissions ?? row.permissions);
    const isActive = input.isActive ?? row.is_active;
    await this.database.query(
      `UPDATE merchant_members SET role = $3, permissions = $4, is_active = $5, updated_at = now()
       WHERE merchant_id = $1 AND user_id = $2`,
      [membership.merchantId, targetUserId, role, permissions, isActive]
    );
    await this.recordAudit(userId, "merchant.staff_updated", "merchant_member", targetUserId, requestIdValue, { role, permissions, isActive });
    return { userId: targetUserId, role, permissions, isActive };
  }

  async removeMember(userId: string, targetUserId: string, requestIdValue: string | null) {
    const membership = await this.requirePermission(userId, "staff:manage");
    if (targetUserId === userId) throw new ConflictException("You cannot remove your own access.");
    const result = await this.database.query(
      "DELETE FROM merchant_members WHERE merchant_id = $1 AND user_id = $2 AND role <> 'owner' RETURNING user_id",
      [membership.merchantId, targetUserId]
    );
    if (result.rowCount === 0) throw new NotFoundException("Staff member not found or owner cannot be removed.");
    await this.recordAudit(userId, "merchant.staff_removed", "merchant_member", targetUserId, requestIdValue);
    return { removed: true };
  }

  async revokeInvitation(userId: string, invitationId: string, requestIdValue: string | null) {
    const membership = await this.requirePermission(userId, "staff:manage");
    const result = await this.database.query(
      `UPDATE merchant_staff_invitations SET status = 'revoked', updated_at = now()
       WHERE id = $1 AND merchant_id = $2 AND status = 'pending' RETURNING id`,
      [invitationId, membership.merchantId]
    );
    if (result.rowCount === 0) throw new NotFoundException("Pending invitation not found.");
    await this.recordAudit(userId, "merchant.staff_invitation_revoked", "merchant_invitation", invitationId, requestIdValue);
    return { revoked: true };
  }

  async fulfillmentSettings(userId: string) {
    const membership = await this.membership(userId);
    const result = await this.database.query<{
      supports_delivery: boolean; supports_pickup: boolean; allows_scheduling: boolean;
      pickup_instructions: string | null; min_schedule_lead_minutes: number; max_schedule_days: number;
      accepting_orders: boolean; availability_note: string | null; allows_cash_at_pickup: boolean;
    }>(
      `SELECT supports_delivery, supports_pickup, allows_scheduling, pickup_instructions,
              min_schedule_lead_minutes, max_schedule_days, accepting_orders, availability_note, allows_cash_at_pickup
       FROM merchants WHERE id = $1`, [membership.merchantId]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Merchant not found.");
    return {
      supportsDelivery: row.supports_delivery, supportsPickup: row.supports_pickup,
      allowsScheduling: row.allows_scheduling, pickupInstructions: row.pickup_instructions,
      minScheduleLeadMinutes: row.min_schedule_lead_minutes, maxScheduleDays: row.max_schedule_days,
      acceptingOrders: row.accepting_orders, availabilityNote: row.availability_note,
      allowsCashAtPickup: row.allows_cash_at_pickup
    };
  }

  async updateFulfillmentSettings(
    userId: string,
    input: Readonly<{
      supportsDelivery: boolean; supportsPickup: boolean; allowsScheduling: boolean;
      allowsCashAtPickup?: boolean | undefined;
      pickupInstructions?: string | undefined; minScheduleLeadMinutes?: number | undefined; maxScheduleDays?: number | undefined;
    }>,
    requestIdValue: string | null
  ) {
    const membership = await this.requirePermission(userId, "settings:manage");
    if (!input.supportsDelivery && !input.supportsPickup) throw new BadRequestException("Enable delivery, pickup, or both.");
    await this.database.query(
      `UPDATE merchants SET supports_delivery = $2, supports_pickup = $3, allows_scheduling = $4,
              pickup_instructions = $5, min_schedule_lead_minutes = COALESCE($6, min_schedule_lead_minutes),
              max_schedule_days = COALESCE($7, max_schedule_days),
              allows_cash_at_pickup = COALESCE($8, allows_cash_at_pickup), updated_at = now()
       WHERE id = $1`,
      [membership.merchantId, input.supportsDelivery, input.supportsPickup, input.allowsScheduling,
        input.pickupInstructions ?? null, input.minScheduleLeadMinutes ?? null, input.maxScheduleDays ?? null,
        input.allowsCashAtPickup ?? null]
    );
    await this.recordAudit(userId, "merchant.fulfillment_settings_updated", "merchant", membership.merchantId, requestIdValue, {
      supportsDelivery: input.supportsDelivery, supportsPickup: input.supportsPickup,
      allowsScheduling: input.allowsScheduling, minScheduleLeadMinutes: input.minScheduleLeadMinutes ?? null,
      maxScheduleDays: input.maxScheduleDays ?? null, allowsCashAtPickup: input.allowsCashAtPickup ?? null
    });
    return this.fulfillmentSettings(userId);
  }

  async updateAvailability(userId: string, input: Readonly<{ acceptingOrders: boolean; note?: string | undefined }>, requestIdValue: string | null) {
    const membership = await this.requirePermission(userId, "settings:manage");
    await this.database.query(
      "UPDATE merchants SET accepting_orders = $2, availability_note = $3, updated_at = now() WHERE id = $1",
      [membership.merchantId, input.acceptingOrders, input.note?.trim() || null]
    );
    await this.recordAudit(userId, "merchant.availability_updated", "merchant", membership.merchantId, requestIdValue, {
      acceptingOrders: input.acceptingOrders, note: input.note ?? null
    });
    return this.fulfillmentSettings(userId);
  }

  async closures(userId: string) {
    const membership = await this.membership(userId);
    const result = await this.database.query<{ id: string; location_id: string | null; location_name: string | null; starts_at: Date; ends_at: Date; reason: string | null; created_at: Date }>(
      `SELECT c.id, c.location_id, ml.name AS location_name, c.starts_at, c.ends_at, c.reason, c.created_at
       FROM merchant_closures c LEFT JOIN merchant_locations ml ON ml.id = c.location_id
       WHERE c.merchant_id = $1 AND c.ends_at >= now() - interval '1 day'
       ORDER BY c.starts_at ASC`,
      [membership.merchantId]
    );
    return { items: result.rows.map((row) => ({
      id: row.id, locationId: row.location_id, locationName: row.location_name,
      startsAt: row.starts_at.toISOString(), endsAt: row.ends_at.toISOString(),
      reason: row.reason, createdAt: row.created_at.toISOString()
    })) };
  }

  async createClosure(
    userId: string,
    input: Readonly<{ locationId?: string | undefined; startsAt: string; endsAt: string; reason?: string | undefined }>,
    requestIdValue: string | null
  ) {
    const membership = await this.requirePermission(userId, "settings:manage");
    const start = new Date(input.startsAt);
    const end = new Date(input.endsAt);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) throw new BadRequestException("Closure times must be valid timestamps.");
    if (end <= start) throw new BadRequestException("Closure end time must be after the start time.");
    if (end.getTime() - start.getTime() > 90 * 86_400_000) throw new BadRequestException("A temporary closure can last at most 90 days.");
    if (start.getTime() > Date.now() + 366 * 86_400_000) throw new BadRequestException("Closures can be scheduled at most one year ahead.");
    const locationId = input.locationId ?? null;
    if (locationId) {
      const location = await this.database.query("SELECT 1 FROM merchant_locations WHERE id = $1 AND merchant_id = $2", [locationId, membership.merchantId]);
      if ((location.rowCount ?? 0) === 0) throw new NotFoundException("Location not found.");
    }
    const overlap = await this.database.query(
      `SELECT 1 FROM merchant_closures
       WHERE merchant_id = $1 AND starts_at < $3 AND ends_at > $2
         AND ($4::uuid IS NULL OR location_id IS NULL OR location_id = $4)
       LIMIT 1`,
      [membership.merchantId, start, end, locationId]
    );
    if ((overlap.rowCount ?? 0) > 0) throw new ConflictException("A closure already covers part of that time window.");
    const result = await this.database.query<{ id: string }>(
      `INSERT INTO merchant_closures (merchant_id, location_id, starts_at, ends_at, reason, created_by)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [membership.merchantId, locationId, start, end, input.reason?.trim() || null, userId]
    );
    const id = result.rows[0]?.id;
    if (!id) throw new Error("Closure creation failed.");
    await this.recordAudit(userId, "merchant.closure_created", "merchant_closure", id, requestIdValue, {
      locationId, startsAt: start.toISOString(), endsAt: end.toISOString(), reason: input.reason ?? null
    });
    return { id, locationId, startsAt: start.toISOString(), endsAt: end.toISOString(), reason: input.reason ?? null };
  }

  async deleteClosure(userId: string, closureId: string, requestIdValue: string | null) {
    const membership = await this.requirePermission(userId, "settings:manage");
    const result = await this.database.query(
      "DELETE FROM merchant_closures WHERE id = $1 AND merchant_id = $2 RETURNING id",
      [closureId, membership.merchantId]
    );
    if (result.rowCount === 0) throw new NotFoundException("Closure not found.");
    await this.recordAudit(userId, "merchant.closure_deleted", "merchant_closure", closureId, requestIdValue);
    return { deleted: true };
  }

  async merchantAudit(userId: string, limit: number, offset: number) {
    const membership = await this.requirePermission(userId, "audit:view");
    const [result, total] = await Promise.all([
      this.database.query(
        `SELECT a.id, a.actor_user_id, u.display_name AS actor_name, a.action, a.entity_type, a.entity_id, a.metadata, a.created_at
         FROM audit_log a JOIN users u ON u.id = a.actor_user_id
         JOIN merchant_members mm ON mm.user_id = a.actor_user_id AND mm.merchant_id = $1
         WHERE a.action LIKE 'merchant.%' ORDER BY a.created_at DESC LIMIT $2 OFFSET $3`,
        [membership.merchantId, limit, offset]
      ),
      this.database.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM audit_log a
         JOIN merchant_members mm ON mm.user_id = a.actor_user_id AND mm.merchant_id = $1
         WHERE a.action LIKE 'merchant.%'`,
        [membership.merchantId]
      )
    ]);
    return {
      total: total.rows[0]?.count ?? 0,
      items: result.rows.map((row) => ({
        id: row.id as string, actorUserId: row.actor_user_id as string, actorName: row.actor_name as string | null,
        action: row.action as string, entityType: row.entity_type as string, entityId: row.entity_id as string | null,
        metadata: row.metadata as Record<string, unknown>, createdAt: (row.created_at as Date).toISOString()
      }))
    };
  }

  async supportTickets(userId: string, limit: number, offset: number) {
    const membership = await this.requirePermission(userId, "support:manage");
    const result = await this.database.query(
      `SELECT t.id, t.ticket_number, t.subject, t.description, t.category, t.subcategory, t.status, t.priority, t.created_at, t.updated_at, t.last_message_at, t.rating,
              t.resolution_note, t.reopen_count, o.order_number,
              (SELECT count(*)::int FROM support_messages sm WHERE sm.ticket_id = t.id AND sm.is_internal = false) AS message_count
       FROM support_tickets t
       LEFT JOIN orders o ON o.id = t.order_id
       WHERE t.merchant_id = $1 OR (t.merchant_id IS NULL AND o.merchant_id = $1)
       ORDER BY CASE t.priority WHEN 'URGENT' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'NORMAL' THEN 2 ELSE 3 END,
                COALESCE(t.last_message_at, t.updated_at) DESC LIMIT $2 OFFSET $3`,
      [membership.merchantId, limit, offset]
    );
    return { items: result.rows.map((row) => ({
      id: row.id as string,
      ticketNumber: row.ticket_number ? `T-${String(row.ticket_number).padStart(6, "0")}` : `T-${String(row.id).slice(0, 8).toUpperCase()}`,
      subject: row.subject as string,
      description: row.description as string | null,
      category: row.category as string,
      subcategory: row.subcategory as string | null,
      status: row.status as string,
      priority: row.priority as string,
      orderNumber: row.order_number as string | null,
      messageCount: row.message_count as number,
      rating: row.rating as number | null,
      resolutionNote: row.resolution_note as string | null,
      reopenCount: row.reopen_count as number,
      lastMessageAt: (row.last_message_at as Date | null)?.toISOString() ?? null,
      createdAt: (row.created_at as Date).toISOString(),
      updatedAt: (row.updated_at as Date).toISOString()
    })) };
  }

  async supportTicketDetail(userId: string, ticketId: string, messageLimit?: number) {
    const membership = await this.requirePermission(userId, "support:manage");
    const ticket = await this.database.query(`SELECT t.id FROM support_tickets t LEFT JOIN orders o ON o.id = t.order_id WHERE t.id = $1 AND (t.merchant_id = $2 OR (t.merchant_id IS NULL AND o.merchant_id = $2))`, [ticketId, membership.merchantId]);
    if ((ticket.rowCount ?? 0) === 0) throw new NotFoundException("Support ticket not found.");
    return this.support.detail(userId, ticketId, true, messageLimit);
  }

  async createSupportTicket(userId: string, input: Readonly<{ subject: string; category: string; subcategory?: string | null; orderId: string | null; priority: string; message: string; attachmentIds?: readonly string[] }>, requestIdValue: string | null) {
    const membership = await this.requirePermission(userId, "support:manage");
    if (input.orderId) {
      const order = await this.database.query("SELECT 1 FROM orders WHERE id = $1 AND merchant_id = $2", [input.orderId, membership.merchantId]);
      if ((order.rowCount ?? 0) === 0) throw new NotFoundException("Order not found.");
    }
    const result = await this.support.create(userId, {
      subject: input.subject,
      category: input.category,
      subcategory: input.subcategory ?? null,
      orderId: input.orderId,
      priority: input.priority,
      message: input.message,
      source: "web",
      requesterRole: "merchant",
      attachmentIds: input.attachmentIds ?? [],
      merchantId: membership.merchantId
    });
    await this.recordAudit(userId, "merchant.support_ticket_created", "support_ticket", result.id, requestIdValue, { category: input.category, subcategory: input.subcategory ?? null, orderId: input.orderId, attachmentCount: (input.attachmentIds ?? []).length });
    return result;
  }

  async replySupportTicket(userId: string, ticketId: string, body: string, requestIdValue: string | null, attachmentIds: readonly string[] = []) {
    const membership = await this.requirePermission(userId, "support:manage");
    const ticket = await this.database.query(`SELECT t.id FROM support_tickets t LEFT JOIN orders o ON o.id = t.order_id WHERE t.id = $1 AND (t.merchant_id = $2 OR (t.merchant_id IS NULL AND o.merchant_id = $2))`, [ticketId, membership.merchantId]);
    if ((ticket.rowCount ?? 0) === 0) throw new NotFoundException("Support ticket not found.");
    const result = await this.support.reply(userId, ticketId, body, false, false, attachmentIds);
    await this.recordAudit(userId, "merchant.support_ticket_replied", "support_ticket", ticketId, requestIdValue, { attachmentCount: attachmentIds.length });
    return result;
  }

  async reopenSupportTicket(userId: string, ticketId: string, reason: string | null, requestIdValue: string | null) {
    const membership = await this.requirePermission(userId, "support:manage");
    const ticket = await this.database.query(`SELECT t.id FROM support_tickets t LEFT JOIN orders o ON o.id = t.order_id WHERE t.id = $1 AND (t.merchant_id = $2 OR (t.merchant_id IS NULL AND o.merchant_id = $2))`, [ticketId, membership.merchantId]);
    if ((ticket.rowCount ?? 0) === 0) throw new NotFoundException("Support ticket not found.");
    const result = await this.support.reopen(userId, ticketId, reason);
    await this.recordAudit(userId, "merchant.support_ticket_reopened", "support_ticket", ticketId, requestIdValue);
    return result;
  }

  async rateSupportTicket(userId: string, ticketId: string, rating: number, comment: string | null, requestIdValue: string | null) {
    const membership = await this.requirePermission(userId, "support:manage");
    const ticket = await this.database.query(`SELECT t.id FROM support_tickets t LEFT JOIN orders o ON o.id = t.order_id WHERE t.id = $1 AND (t.merchant_id = $2 OR (t.merchant_id IS NULL AND o.merchant_id = $2))`, [ticketId, membership.merchantId]);
    if ((ticket.rowCount ?? 0) === 0) throw new NotFoundException("Support ticket not found.");
    const result = await this.support.rate(userId, ticketId, rating, comment);
    await this.recordAudit(userId, "merchant.support_ticket_rated", "support_ticket", ticketId, requestIdValue, { rating });
    return result;
  }

  async setSupportTicketStatus(userId: string, ticketId: string, status: "OPEN" | "IN_PROGRESS" | "RESOLVED" | "CLOSED", requestIdValue: string | null) {
    const membership = await this.requirePermission(userId, "support:manage");
    const result = await this.database.query(
      `UPDATE support_tickets t SET status = $3, updated_at = now()
       WHERE t.id = $1 AND (
         t.merchant_id = $2
         OR (t.merchant_id IS NULL AND EXISTS (
           SELECT 1 FROM orders o WHERE o.id = t.order_id AND o.merchant_id = $2
         ))
       )
       RETURNING t.id`,
      [ticketId, membership.merchantId, status]
    );
    if (result.rowCount === 0) throw new NotFoundException("Support ticket not found.");
    await this.recordAudit(userId, "merchant.support_ticket_status", "support_ticket", ticketId, requestIdValue, { status });
    return { status };
  }

  async updateMerchant(userId: string, input: Readonly<{
    displayName?: string | undefined; description?: string | undefined; logoUrl?: string | null | undefined; coverImageUrl?: string | null | undefined;
    legalName?: string | undefined; businessPhone?: string | undefined; businessEmail?: string | undefined; websiteUrl?: string | undefined;
    taxId?: string | undefined; registrationNumber?: string | undefined; establishedAt?: string | undefined; ownerDisplayName?: string | undefined;
    verificationNote?: string | undefined; galleryUrls?: string[] | undefined;
    businessKind?: string | undefined; storefrontEnabled?: boolean | undefined; storefrontSlug?: string | null | undefined; tags?: string[] | undefined;
    commissionBps?: number | undefined; deliveryRadiusKm?: number | undefined; cancellationPolicy?: string | undefined; refundPolicy?: string | undefined;
  }>) {
    const membership = await this.requireManager(userId);
    if (input.storefrontEnabled === false) {
      const activeQr = await this.database.query<{ exists: boolean }>(
        "SELECT EXISTS (SELECT 1 FROM menu_qr_codes WHERE merchant_id = $1 AND is_active = true) AS exists",
        [membership.merchantId]
      );
      if (activeQr.rows[0]?.exists) {
        throw new BadRequestException("Deactivate this merchant's active menu QR codes before disabling its public storefront.");
      }
    }
    if (input.storefrontSlug && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.storefrontSlug)) {
      throw new BadRequestException("Storefront slugs cannot use the reserved merchant ID format.");
    }
    const galleryUrls = input.galleryUrls?.map((value) => value.trim()).filter((value) => value.length > 0) ?? null;
    const tags = input.tags?.map((value) => value.trim().toLowerCase()).filter((value) => value.length > 0 && value.length <= 48).slice(0, 20) ?? null;
    await this.database.query(
      `UPDATE merchants SET
              display_name = COALESCE($2, display_name),
              description = COALESCE($3, description),
              logo_url = CASE WHEN $25::boolean THEN $4::text ELSE logo_url END,
              cover_image_url = CASE WHEN $26::boolean THEN $5::text ELSE cover_image_url END,
              legal_name = COALESCE($6, legal_name),
              business_phone = COALESCE($7, business_phone),
              business_email = COALESCE($8, business_email),
              website_url = COALESCE($9, website_url),
              tax_id = COALESCE($10, tax_id),
              registration_number = COALESCE($11, registration_number),
              established_at = COALESCE($12::date, established_at),
              owner_display_name = COALESCE($13, owner_display_name),
              verification_note = COALESCE($14, verification_note),
              gallery_urls = COALESCE($15::jsonb, gallery_urls),
              business_kind = COALESCE($16, business_kind),
              storefront_enabled = COALESCE($17, storefront_enabled),
              storefront_slug = CASE WHEN $18::boolean THEN $19 ELSE storefront_slug END,
              tags = COALESCE($20::text[], tags),
              commission_bps = COALESCE($21, commission_bps),
              delivery_radius_km = COALESCE($22, delivery_radius_km),
              cancellation_policy = COALESCE($23, cancellation_policy),
              refund_policy = COALESCE($24, refund_policy),
              updated_at = now()
       WHERE id = $1`,
      [
        membership.merchantId,
        input.displayName ?? null,
        input.description ?? null,
        input.logoUrl ?? null,
        input.coverImageUrl ?? null,
        input.legalName ?? null,
        input.businessPhone ?? null,
        input.businessEmail ?? null,
        input.websiteUrl ?? null,
        input.taxId ?? null,
        input.registrationNumber ?? null,
        input.establishedAt ?? null,
        input.ownerDisplayName ?? null,
        input.verificationNote ?? null,
        galleryUrls ? JSON.stringify(galleryUrls) : null,
        input.businessKind ?? null,
        input.storefrontEnabled ?? null,
        input.storefrontSlug !== undefined,
        input.storefrontSlug ?? null,
        tags,
        input.commissionBps ?? null,
        input.deliveryRadiusKm ?? null,
        input.cancellationPolicy ?? null,
        input.refundPolicy ?? null,
        input.logoUrl !== undefined,
        input.coverImageUrl !== undefined
      ]
    );
    const previousImages = (input.logoUrl === null || input.coverImageUrl === null)
      ? await this.database.query<{ logo_url: string | null; cover_image_url: string | null }>(
          "SELECT logo_url, cover_image_url FROM merchants WHERE id = $1",
          [membership.merchantId]
        )
      : null;
    if (input.logoUrl === null) {
      await this.database.query("DELETE FROM merchant_profile_images WHERE merchant_id = $1 AND kind = 'logo'", [membership.merchantId]);
      await this.destroyCloudinaryIfOwned(previousImages?.rows[0]?.logo_url);
    }
    if (input.coverImageUrl === null) {
      await this.database.query("DELETE FROM merchant_profile_images WHERE merchant_id = $1 AND kind = 'cover'", [membership.merchantId]);
      await this.destroyCloudinaryIfOwned(previousImages?.rows[0]?.cover_image_url);
    }
    await this.recordAudit(userId, "merchant.profile_updated", "merchant", membership.merchantId, null, {
      fields: Object.keys(input).filter((key) => (input as Record<string, unknown>)[key] !== undefined)
    });
    const updated = await this.me(userId);
    if (input.logoUrl !== undefined || input.coverImageUrl !== undefined || input.displayName !== undefined) {
      this.emitMerchantProfileUpdated(userId, membership.merchantId, {
        ...(input.logoUrl !== undefined ? { logoUrl: updated.merchant.logoUrl } : {}),
        ...(input.coverImageUrl !== undefined ? { coverImageUrl: updated.merchant.coverImageUrl } : {}),
        ...(input.displayName !== undefined ? { displayName: updated.merchant.displayName } : {})
      });
    }
    return updated;
  }

  async uploadProfileImage(userId: string, kind: string, input: Readonly<{ contentType: string; dataBase64: string }>, requestId: string | null) {
    if (kind !== "logo" && kind !== "cover") throw new BadRequestException("Choose a logo or cover image.");
    const membership = await this.requireManager(userId);
    const image = await optimizeProductImage(input);
    const column = kind === "logo" ? "logo_url" : "cover_image_url";
    const previous = await this.database.query<{ previous_url: string | null }>(
      `SELECT ${column} AS previous_url FROM merchants WHERE id = $1`,
      [membership.merchantId]
    );
    const previousUrl = previous.rows[0]?.previous_url ?? null;
    const now = Date.now();
    let imageUrl = `/v1/merchant/profile-images/${membership.merchantId}/${kind}?v=${now}`;
    let uploadedPublicId: string | null = null;
    let storage: "cloudinary" | "database" = "database";
    if (this.cloudinary) {
      const uploaded = await this.cloudinary.upload({
        data: image.data,
        contentType: image.contentType,
        resourceType: "image",
        publicId: `${this.cloudinary.settings.folder}/merchants/${membership.merchantId}/${kind}/${now}`
      });
      imageUrl = uploaded.url;
      uploadedPublicId = uploaded.publicId;
      storage = "cloudinary";
    }
    const result = await this.database.withTransaction(async (client) => {
      if (storage === "database") {
        await client.query(
          `INSERT INTO merchant_profile_images (merchant_id, kind, image_data, content_type)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (merchant_id, kind) DO UPDATE SET image_data = EXCLUDED.image_data, content_type = EXCLUDED.content_type, updated_at = now()`,
          [membership.merchantId, kind, image.data, image.contentType]
        );
      } else {
        await client.query(
          "DELETE FROM merchant_profile_images WHERE merchant_id = $1 AND kind = $2",
          [membership.merchantId, kind]
        );
      }
      await client.query(
        `UPDATE merchants SET ${column} = $2, updated_at = now() WHERE id = $1`,
        [membership.merchantId, imageUrl]
      );
      await this.audit.record({
        actorUserId: userId, action: `merchant.profile_${kind}_upload`, entityType: "merchant", entityId: membership.merchantId,
        requestId, metadata: { contentType: image.contentType, width: image.width, height: image.height, sizeBytes: image.data.length, storage, publicId: uploadedPublicId }
      }, client);
      return {
        imageUrl,
        ...(kind === "logo" ? { logoUrl: imageUrl } : { coverImageUrl: imageUrl }),
        publicId: uploadedPublicId,
        storage,
        updatedAt: new Date(now).toISOString(),
        contentType: image.contentType,
        width: image.width,
        height: image.height,
        sizeBytes: image.data.length
      };
    });
    if (storage === "cloudinary" && previousUrl && previousUrl !== imageUrl) {
      await this.destroyCloudinaryIfOwned(previousUrl);
    }
    this.emitMerchantProfileUpdated(userId, membership.merchantId, kind === "logo" ? { logoUrl: imageUrl } : { coverImageUrl: imageUrl });
    return result;
  }

  async profileImageFile(merchantId: string, kind: string): Promise<{ buffer: Buffer; contentType: string }> {
    if (kind !== "logo" && kind !== "cover") throw new NotFoundException("Merchant image not found.");
    const result = await this.database.query<{ image_data: Buffer | null; content_type: string | null }>(
      "SELECT image_data, content_type FROM merchant_profile_images WHERE merchant_id = $1 AND kind = $2",
      [merchantId, kind]
    );
    const row = result.rows[0];
    if (!row?.image_data || !row.content_type) throw new NotFoundException("Merchant image not found.");
    return { buffer: row.image_data, contentType: row.content_type };
  }

  async setLocationHours(userId: string, locationId: string, openingHours: Record<string, unknown>) {
    const membership = await this.requireManager(userId);
    const result = await this.database.query("UPDATE merchant_locations SET opening_hours = $2, updated_at = now() WHERE id = $1 AND merchant_id = $3", [locationId, openingHours, membership.merchantId]);
    if (result.rowCount === 0) throw new NotFoundException("Location not found.");
    return { locationId, openingHours };
  }

  async documents(userId: string) {
    const membership = await this.membership(userId);
    const result = await this.database.query<MerchantDocumentRow>(
      `SELECT id, merchant_id, document_type, storage_key, status, review_notes, reviewed_at, created_at
       FROM merchant_documents WHERE merchant_id = $1 ORDER BY created_at DESC`,
      [membership.merchantId]
    );
    return {
      items: result.rows.map((row) => ({
        id: row.id as string, merchantId: row.merchant_id as string, documentType: row.document_type as string,
        storageKey: row.storage_key as string, status: row.status as string, reviewNotes: row.review_notes as string | null,
        reviewedAt: (row.reviewed_at as Date | null)?.toISOString() ?? null, createdAt: (row.created_at as Date).toISOString()
      }))
    };
  }

  async addDocument(userId: string, input: Readonly<{ documentType: string; storageKey: string }>) {
    const membership = await this.membership(userId);
    const result = await this.database.query<{ id: string; merchant_id: string; document_type: string; storage_key: string; status: string; created_at: Date }>(
      `INSERT INTO merchant_documents (merchant_id, document_type, storage_key, status) VALUES ($1,$2,$3,'pending') RETURNING id, merchant_id, document_type, storage_key, status, created_at`,
      [membership.merchantId, input.documentType, input.storageKey]
    );
    const row = result.rows[0];
    if (!row) throw new Error("Merchant document upload failed.");
    return { id: row.id, merchantId: row.merchant_id, documentType: row.document_type, storageKey: row.storage_key, status: row.status, createdAt: row.created_at.toISOString() };
  }

  async setLocationActive(userId: string, locationId: string, active: boolean) {
    const membership = await this.requireManager(userId);
    const result = await this.database.query("UPDATE merchant_locations SET is_active = $3 WHERE id = $1 AND merchant_id = $2", [locationId, membership.merchantId, active]);
    if (result.rowCount === 0) throw new NotFoundException("Location not found.");
    return { locationId, isActive: active };
  }

  async listOrders(userId: string, status: string | undefined, limit: number, offset: number, cursorValue?: string | undefined) {
    const membership = await this.requirePermission(userId, "orders:manage");
    const cursor = decodeKeysetCursor(cursorValue);
    const params: unknown[] = [membership.merchantId, status ?? null];
    let cursorFilter = "";
    if (cursor) {
      params.push(cursor.createdAt, cursor.id);
      const timeParam = params.length - 1;
      const idParam = params.length;
      cursorFilter = ` AND (o.created_at < $${timeParam}::timestamptz OR (o.created_at = $${timeParam}::timestamptz AND o.id < $${idParam}::uuid))`;
    }
    params.push(Math.min(Math.max(limit, 1), 50), cursor ? 0 : Math.max(offset, 0));
    const result = await this.database.query<Record<string, unknown>>(
      `SELECT o.id, o.order_number, o.status, o.payment_status, o.total_minor, o.currency, o.created_at, o.delivery_estimate_minutes,
              o.fulfillment_type, o.pickup_location_id, COALESCE(to_jsonb(o)->>'checkout_channel', 'app') AS checkout_channel,
              to_jsonb(o)->>'menu_qr_code_id' AS menu_qr_code_id, to_jsonb(o)->>'table_reference' AS table_reference,
              (SELECT ml.name FROM merchant_locations ml WHERE ml.id = o.pickup_location_id) AS pickup_location_name,
              COALESCE(o.merchant_name_snapshot, m.display_name) AS merchant_name,
              COALESCE(o.delivery_address_snapshot->>'addressLine', ca.address_line) AS delivery_address,
              u.display_name AS customer_name, to_jsonb(u)->>'first_name' AS customer_first_name,
              to_jsonb(u)->>'last_name' AS customer_last_name, u.avatar_url AS customer_avatar_url,
              COALESCE(NULLIF(o.delivery_address_snapshot->>'recipientName', ''), NULLIF(ca.recipient_name, '')) AS address_contact_name,
              u.phone_e164 AS customer_phone, u.email AS customer_email,
              (SELECT count(*)::int FROM order_items oi WHERE oi.order_id = o.id) AS item_count
       FROM orders o JOIN merchants m ON m.id = o.merchant_id
       JOIN users u ON u.id = o.user_id
       LEFT JOIN customer_addresses ca ON ca.id = o.delivery_address_id
       WHERE o.merchant_id = $1 AND (
         $2::text IS NULL OR
         ($2::text = 'history' AND o.status IN ('DELIVERED','CANCELLED','FAILED','REFUNDED','REFUND_PENDING')) OR
         ($2::text <> 'history' AND o.status = $2)
       ) ${cursorFilter}
       ORDER BY o.created_at DESC, o.id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    const orderIds = result.rows.map((row) => String(row.id));
    const previewResult = orderIds.length > 0
      ? await this.database.query<Record<string, unknown>>(
          `SELECT oi.order_id, oi.display_name, oi.quantity, oi.options,
                  COALESCE((SELECT pi.image_url FROM product_images pi WHERE pi.product_id = p.id ORDER BY pi.is_primary DESC, pi.sort_order, pi.created_at LIMIT 1), p.image_url) AS image_url
             FROM order_items oi
             LEFT JOIN products p ON p.id = oi.product_id
            WHERE oi.order_id = ANY($1::uuid[])
            ORDER BY oi.order_id, oi.id`,
          [orderIds]
        )
      : { rows: [] as Array<Record<string, unknown>> };
    const previews = new Map<string, Array<{
      name: string;
      quantity: number;
      imageUrl: string | null;
      options: Array<{ displayName: string; priceDeltaMinor: number }>;
    }>>();
    for (const row of previewResult.rows) {
      const id = String(row.order_id);
      const items = previews.get(id) ?? [];
      if (items.length < 3) {
        let rawOptions = row.options;
        if (typeof rawOptions === "string") {
          try { rawOptions = JSON.parse(rawOptions) as unknown; } catch { rawOptions = []; }
        }
        const options = Array.isArray(rawOptions)
          ? rawOptions.flatMap((option) => {
              if (!option || typeof option !== "object") return [];
              const value = option as Record<string, unknown>;
              if (typeof value.displayName !== "string") return [];
              const priceDeltaMinor = Number(value.priceDeltaMinor ?? 0);
              return [{ displayName: value.displayName, priceDeltaMinor: Number.isFinite(priceDeltaMinor) ? priceDeltaMinor : 0 }];
            })
          : [];
        items.push({
          name: String(row.display_name),
          quantity: Number(row.quantity),
          imageUrl: row.image_url ? String(row.image_url) : null,
          options,
        });
      }
      previews.set(id, items);
    }
    const total = await this.database.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM orders WHERE merchant_id = $1 AND (
         $2::text IS NULL OR
         ($2::text = 'history' AND status IN ('DELIVERED','CANCELLED','FAILED','REFUNDED','REFUND_PENDING')) OR
         ($2::text <> 'history' AND status = $2)
       )`,
      [membership.merchantId, status ?? null],
    );
    const lastRow = result.rows[result.rows.length - 1];
    return {
      items: result.rows.map((row) => {
        const customerName = resolveCustomerName({
          displayName: row.customer_name,
          firstName: row.customer_first_name,
          lastName: row.customer_last_name,
          addressName: row.address_contact_name,
          phone: row.customer_phone,
          email: row.customer_email
        });
        const checkoutChannel = String(row.checkout_channel ?? "app");
        const tableReference = row.table_reference ? String(row.table_reference) : null;
        const menuQrCodeId = row.menu_qr_code_id ? String(row.menu_qr_code_id) : null;
        const isTable = checkoutChannel === "qr_table" && menuQrCodeId !== null && tableReference !== null;
        return {
        id: row.id as string, orderNumber: row.order_number as string, status: row.status as string,
        paymentStatus: row.payment_status as string, totalMinor: Number(row.total_minor), currency: row.currency as string,
        deliveryAddress: row.delivery_address as string | null, itemCount: row.item_count as number,
        previewItems: previews.get(String(row.id)) ?? [],
        deliveryEstimateMinutes: row.delivery_estimate_minutes as number | null,
        fulfillmentType: row.fulfillment_type as "delivery" | "pickup",
        pickupLocationId: row.pickup_location_id as string | null,
        pickupLocationName: row.pickup_location_name as string | null,
        checkoutChannel,
        menuQrCodeId,
        tableReference,
        orderType: isTable ? "table" : row.fulfillment_type === "pickup" ? "pickup" : "delivery",
        customerName,
        customerPhone: row.customer_phone as string | null,
        customerAvatarUrl: row.customer_avatar_url as string | null,
        createdAt: (row.created_at as Date).toISOString()
        };
      }),
      total: total.rows[0]?.count ?? 0,
      nextCursor: lastRow ? encodeKeysetCursor(lastRow) : null
    };
  }

  async orderDetail(userId: string, orderId: string) {
    // Viewing an order exposes customer personal data, so it requires the
    // order permission rather than bare merchant membership.
    await this.requirePermission(userId, "orders:manage");
    return this.orders.detail(orderId, { userId, roles: ["merchant_staff"] });
  }

  async transition(userId: string, orderId: string, action: "accept" | "prepare" | "ready" | "reject" | "collected" | "picked_up", reason: string | undefined, requestIdValue: string | null, pickupCode?: string) {
    const membership = await this.requirePermission(userId, "orders:manage");
    const owned = await this.database.query("SELECT 1 FROM orders WHERE id = $1 AND merchant_id = $2", [orderId, membership.merchantId]);
    if ((owned.rowCount ?? 0) === 0) throw new NotFoundException("Order not found.");
    return this.orders.merchantTransition({ orderId, actorUserId: userId, action, reason, pickupCode, requestId: requestIdValue, ipHash: null });
  }

  async menu(userId: string) {
    const membership = await this.membership(userId);
    const [categories, products, attributes, images] = await Promise.all([
      this.database.query(
        `SELECT c.id, c.parent_id, c.catalog_category_id, c.slug, c.display_name, c.description, c.image_url, c.icon, c.sort_order, COALESCE(c.is_active, true) AS is_active,
                cc.slug AS catalog_category_slug, cc.display_name AS catalog_category_name
         FROM product_categories c
         LEFT JOIN catalog_categories cc ON cc.id = c.catalog_category_id
         WHERE c.merchant_id = $1 AND c.archived_at IS NULL ORDER BY c.sort_order, c.display_name`,
        [membership.merchantId]
      ),
      this.database.query(
        `SELECT p.id, p.category_id, p.sku, p.display_name, p.description, p.image_url, p.base_price_minor, p.compare_at_price_minor, p.currency,
                p.is_available, p.prep_minutes, p.archived_at, p.brand, p.attributes, COALESCE(i.quantity_available, 0) AS quantity_available
         FROM products p LEFT JOIN inventory i ON i.product_id = p.id
         WHERE p.merchant_id = $1 AND p.archived_at IS NULL ORDER BY p.display_name`, [membership.merchantId]
      ),
      this.database.query(
        `SELECT cad.id, cad.category_id, cad.key, cad.label, cad.field_type, cad.options, cad.is_required, cad.sort_order
         FROM category_attribute_definitions cad
         JOIN product_categories c ON c.id = cad.category_id
         WHERE c.merchant_id = $1 AND c.archived_at IS NULL
         ORDER BY cad.sort_order, cad.label`,
        [membership.merchantId]
      ),
      this.database.query(
        `SELECT pi.id, pi.product_id, pi.image_url, pi.alt_text, pi.sort_order, pi.is_primary
         FROM product_images pi
         JOIN products p ON p.id = pi.product_id
         WHERE p.merchant_id = $1 AND p.archived_at IS NULL
         ORDER BY pi.is_primary DESC, pi.sort_order, pi.created_at`,
        [membership.merchantId]
      )
    ]);
    const attrsByCategory = new Map();
    for (const row of attributes.rows) {
      const list = attrsByCategory.get(row.category_id) ?? [];
      list.push({ id: row.id, key: row.key, label: row.label, fieldType: row.field_type, options: Array.isArray(row.options) ? row.options : [], isRequired: Boolean(row.is_required), sortOrder: Number(row.sort_order ?? 0) });
      attrsByCategory.set(row.category_id, list);
    }
    const imagesByProduct = new Map();
    for (const row of images.rows) {
      const list = imagesByProduct.get(row.product_id) ?? [];
      list.push({ id: row.id, imageUrl: row.image_url, altText: row.alt_text ?? null, sortOrder: Number(row.sort_order ?? 0), isPrimary: Boolean(row.is_primary) });
      imagesByProduct.set(row.product_id, list);
    }
    return {
      categories: categories.rows.map((row) => ({
        id: row.id, parentId: row.parent_id ?? null, catalogCategoryId: row.catalog_category_id ?? null,
        catalogCategorySlug: row.catalog_category_slug ?? null, catalogCategoryName: row.catalog_category_name ?? null,
        slug: row.slug, displayName: row.display_name,
        description: row.description ?? null, imageUrl: row.image_url ?? null, icon: row.icon ?? null,
        sortOrder: Number(row.sort_order ?? 0), isActive: Boolean(row.is_active), attributeDefinitions: attrsByCategory.get(row.id) ?? []
      })),
      products: products.rows.map((row) => ({
        id: row.id, categoryId: row.category_id ?? null, sku: row.sku ?? null,
        displayName: row.display_name, description: row.description ?? null, imageUrl: row.image_url ?? null,
        basePriceMinor: Number(row.base_price_minor), compareAtPriceMinor: row.compare_at_price_minor === null ? null : Number(row.compare_at_price_minor),
        currency: row.currency, isAvailable: row.is_available,
        quantityAvailable: Number(row.quantity_available ?? 0), prepMinutes: Number(row.prep_minutes ?? 0),
        brand: row.brand ?? null, attributes: row.attributes ?? {},
        images: imagesByProduct.get(row.id) ?? [],
        archivedAt: row.archived_at?.toISOString?.() ?? (row.archived_at ? new Date(row.archived_at).toISOString() : null)
      }))
    };
  }

  async createCategory(userId: string, input: Readonly<{ slug: string; displayName: string; sortOrder: number; parentId?: string | undefined; catalogCategoryId?: string | undefined; description?: string | undefined; imageUrl?: string | undefined; icon?: string | undefined; isActive?: boolean | undefined }>) {
    const membership = await this.requireManager(userId);
    if (input.parentId) await this.assertCategoryOwned(membership.merchantId, input.parentId);
    if (input.catalogCategoryId) {
      const global = await this.database.query("SELECT 1 FROM catalog_categories WHERE id = $1 AND is_active = true", [input.catalogCategoryId]);
      if ((global.rowCount ?? 0) === 0) throw new NotFoundException("Catalog category not found.");
    }
    const result = await this.database.query<{ id: string }>(
      `INSERT INTO product_categories (merchant_id, parent_id, catalog_category_id, slug, display_name, description, image_url, icon, sort_order, is_active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (merchant_id, slug) DO UPDATE SET
         parent_id = EXCLUDED.parent_id, catalog_category_id = EXCLUDED.catalog_category_id, display_name = EXCLUDED.display_name, description = EXCLUDED.description,
         image_url = EXCLUDED.image_url, icon = EXCLUDED.icon, sort_order = EXCLUDED.sort_order, is_active = EXCLUDED.is_active
       RETURNING id`,
      [membership.merchantId, input.parentId ?? null, input.catalogCategoryId ?? null, input.slug, input.displayName, input.description ?? null, input.imageUrl ?? null, input.icon ?? null, input.sortOrder, input.isActive ?? true]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Category create failed.");
    await this.recordAudit(userId, "merchant.category_create", "product_category", row.id, null, { slug: input.slug, parentId: input.parentId ?? null, catalogCategoryId: input.catalogCategoryId ?? null });
    return { id: row.id };
  }

  async archiveCategory(userId: string, categoryId: string, requestId: string | null) {
    const membership = await this.requireManager(userId);
    const references = await this.database.query<{ child_count: number; product_count: number }>(
      `SELECT
         (SELECT count(*)::int FROM product_categories WHERE parent_id = $1 AND merchant_id = $2 AND archived_at IS NULL) AS child_count,
         (SELECT count(*)::int FROM products WHERE category_id = $1 AND merchant_id = $2 AND archived_at IS NULL) AS product_count`,
      [categoryId, membership.merchantId]
    );
    const reference = references.rows[0];
    if (reference && (Number(reference.child_count) > 0 || Number(reference.product_count) > 0)) {
      throw new ConflictException("Move this category's products and child categories before archiving it.");
    }
    const result = await this.database.query("UPDATE product_categories SET archived_at = now() WHERE id = $1 AND merchant_id = $2 AND archived_at IS NULL RETURNING id", [categoryId, membership.merchantId]);
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Category not found.");
    await this.recordAudit(userId, "merchant.category_archive", "product_category", categoryId, requestId, { archived: true });
    return { id: row.id, archived: true };
  }

  async createProduct(userId: string, input: Readonly<{ categoryId?: string | undefined; sku?: string | undefined; displayName: string; description?: string | undefined; imageUrl?: string | undefined; basePriceMinor: number; compareAtPriceMinor?: number | undefined; currency: string; initialStock?: number | undefined; brand?: string | undefined; attributes?: Record<string, unknown> | undefined; prepMinutes?: number | undefined }>) {
    const membership = await this.requireManager(userId);
    return this.database.withTransaction(async (client) => {
      if (input.categoryId) {
        const category = await client.query("SELECT 1 FROM product_categories WHERE id = $1 AND merchant_id = $2 AND archived_at IS NULL", [input.categoryId, membership.merchantId]);
        if ((category.rowCount ?? 0) === 0) throw new NotFoundException("Category not found.");
        await this.validateProductAttributeValues(client.query.bind(client) as DatabaseService["query"], membership.merchantId, input.categoryId, input.attributes ?? {});
      }
      const product = await client.query<{ id: string }>(
        `INSERT INTO products (merchant_id, category_id, sku, display_name, description, image_url, base_price_minor, compare_at_price_minor, currency, prep_minutes, brand, attributes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb) RETURNING id`,
        [membership.merchantId, input.categoryId ?? null, input.sku ?? null, input.displayName, input.description ?? null, input.imageUrl ?? null, input.basePriceMinor, input.compareAtPriceMinor ?? null, input.currency, input.prepMinutes ?? 15, input.brand ?? null, JSON.stringify(input.attributes ?? {})]
      );
      const id = product.rows[0]?.id;
      if (!id) throw new Error("Product creation failed.");
      await client.query("INSERT INTO inventory (product_id, quantity_available) VALUES ($1,$2)", [id, input.initialStock ?? 0]);
      if (input.imageUrl) {
        await client.query(`INSERT INTO product_images (product_id, image_url, sort_order, is_primary) VALUES ($1,$2,0,true)`, [id, input.imageUrl]);
      }
      return { id };
    });
  }

  async updateProduct(userId: string, productId: string, input: Readonly<{ displayName?: string | undefined; description?: string | undefined; imageUrl?: string | undefined; basePriceMinor?: number | undefined; compareAtPriceMinor?: number | null | undefined; isAvailable?: boolean | undefined; categoryId?: string | null | undefined; prepMinutes?: number | undefined; brand?: string | undefined; attributes?: Record<string, unknown> | undefined; archived?: boolean | undefined }>, requestId: string | null) {
    const membership = await this.requireManager(userId);
    const existing = await this.database.query<{ category_id: string | null; attributes: Record<string, unknown> | null }>(
      "SELECT category_id, attributes FROM products WHERE id = $1 AND merchant_id = $2 AND archived_at IS NULL",
      [productId, membership.merchantId]
    );
    const existingProduct = existing.rows[0];
    if (!existingProduct) throw new NotFoundException("Product not found.");
    const nextCategoryId = input.categoryId !== undefined ? input.categoryId : existingProduct.category_id;
    if (nextCategoryId) {
      await this.assertCategoryOwned(membership.merchantId, nextCategoryId);
      await this.validateProductAttributeValues(this.database.query.bind(this.database), membership.merchantId, nextCategoryId, input.attributes ?? existingProduct.attributes ?? {});
    }
    const result = await this.database.query(
      `UPDATE products SET display_name = COALESCE($3, display_name), description = COALESCE($4, description),
              image_url = COALESCE($5, image_url), base_price_minor = COALESCE($6, base_price_minor),
              compare_at_price_minor = CASE WHEN $7::boolean THEN $8::bigint ELSE compare_at_price_minor END,
              is_available = COALESCE($9, is_available),
              category_id = CASE WHEN $10::boolean THEN $11::uuid ELSE category_id END,
              prep_minutes = COALESCE($12, prep_minutes), brand = COALESCE($13, brand),
              attributes = CASE WHEN $14::boolean THEN $15::jsonb ELSE attributes END,
              archived_at = CASE WHEN $16::boolean IS TRUE THEN now() WHEN $16::boolean IS FALSE THEN NULL ELSE archived_at END,
              updated_at = now()
       WHERE id = $1 AND merchant_id = $2`,
      [productId, membership.merchantId, input.displayName ?? null, input.description ?? null, input.imageUrl ?? null, input.basePriceMinor ?? null,
       input.compareAtPriceMinor !== undefined, input.compareAtPriceMinor ?? null, input.isAvailable ?? null,
       input.categoryId !== undefined, input.categoryId ?? null, input.prepMinutes ?? null, input.brand ?? null,
       input.attributes !== undefined, JSON.stringify(input.attributes ?? {}), input.archived ?? null]
    );
    if (result.rowCount === 0) throw new NotFoundException("Product not found.");
    await this.recordAudit(userId, "merchant.product_update", "product", productId, requestId, { prepMinutes: input.prepMinutes ?? null, archived: input.archived ?? null });
    return { updated: true };
  }

  private async validateProductAttributeValues(
    query: DatabaseService["query"],
    merchantId: string,
    categoryId: string,
    attributes: Record<string, unknown>
  ) {
    const result = await query<{
      key: string;
      label: string;
      field_type: string;
      options: unknown;
      is_required: boolean;
    }>(
      `WITH RECURSIVE category_chain AS (
         SELECT id, parent_id, ARRAY[id]::uuid[] AS visited_ids, 0 AS depth
           FROM product_categories
          WHERE id = $1 AND merchant_id = $2 AND archived_at IS NULL
         UNION ALL
         SELECT parent.id, parent.parent_id, array_append(chain.visited_ids, parent.id), chain.depth + 1
           FROM product_categories parent
           JOIN category_chain chain ON chain.parent_id = parent.id
          WHERE parent.merchant_id = $2 AND parent.archived_at IS NULL
            AND NOT parent.id = ANY(chain.visited_ids)
       )
       SELECT cad.key, cad.label, cad.field_type, cad.options, cad.is_required
         FROM category_chain chain
         JOIN category_attribute_definitions cad ON cad.category_id = chain.id
        ORDER BY chain.depth DESC, cad.sort_order, cad.label`,
      [categoryId, merchantId]
    );
    const definitionsByKey = new Map<string, { key: string; label: string; fieldType: string; options: string[]; isRequired: boolean }>();
    for (const row of result.rows) {
      definitionsByKey.set(row.key, {
        key: row.key,
        label: row.label,
        fieldType: row.field_type,
        options: Array.isArray(row.options) ? row.options.filter((option): option is string => typeof option === "string") : [],
        isRequired: Boolean(row.is_required)
      });
    }
    const errors = validateProductAttributes([...definitionsByKey.values()], attributes);
    if (errors.length > 0) throw new BadRequestException(errors);
  }

  async archiveProduct(userId: string, productId: string, requestId: string | null) {
    const membership = await this.requireManager(userId);
    const result = await this.database.query("UPDATE products SET archived_at = now() WHERE id = $1 AND merchant_id = $2 AND archived_at IS NULL RETURNING id", [productId, membership.merchantId]);
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Product not found.");
    await this.recordAudit(userId, "merchant.product_archive", "product", productId, requestId, { archived: true });
    return { productId, archived: true };
  }

  async restoreProduct(userId: string, productId: string, requestId: string | null) {
    const membership = await this.requireManager(userId);
    const result = await this.database.query("UPDATE products SET archived_at = NULL WHERE id = $1 AND merchant_id = $2 RETURNING id", [productId, membership.merchantId]);
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Product not found.");
    await this.recordAudit(userId, "merchant.product_restore", "product", productId, requestId, { archived: false });
    return { productId, archived: false };
  }

  private async assertCategoryOwned(merchantId: string, categoryId: string): Promise<void> {
    const result = await this.database.query("SELECT 1 FROM product_categories WHERE id = $1 AND merchant_id = $2 AND archived_at IS NULL", [categoryId, merchantId]);
    if ((result.rowCount ?? 0) === 0) throw new NotFoundException("Category not found.");
  }

  private async assertProductOwned(merchantId: string, productId: string): Promise<void> {
    const result = await this.database.query("SELECT 1 FROM products WHERE id = $1 AND merchant_id = $2 AND archived_at IS NULL", [productId, merchantId]);
    if ((result.rowCount ?? 0) === 0) throw new NotFoundException("Product not found.");
  }

  async updateCategory(userId: string, categoryId: string, input: Readonly<{ displayName?: string | undefined; sortOrder?: number | undefined; parentId?: string | null | undefined; catalogCategoryId?: string | null | undefined; description?: string | null | undefined; imageUrl?: string | null | undefined; icon?: string | null | undefined; isActive?: boolean | undefined }>, requestId: string | null) {
    const membership = await this.requireManager(userId);
    if (input.parentId) {
      if (input.parentId === categoryId) throw new BadRequestException("Category cannot be its own parent.");
      await this.assertCategoryOwned(membership.merchantId, input.parentId);
      const ancestry = await this.database.query(
        `WITH RECURSIVE category_ancestors AS (
           SELECT id, parent_id, ARRAY[id]::uuid[] AS visited_ids
             FROM product_categories
            WHERE id = $1 AND merchant_id = $2 AND archived_at IS NULL
           UNION ALL
           SELECT parent.id, parent.parent_id, array_append(ancestors.visited_ids, parent.id)
             FROM product_categories parent
             JOIN category_ancestors ancestors ON ancestors.parent_id = parent.id
            WHERE parent.merchant_id = $2 AND parent.archived_at IS NULL
              AND NOT parent.id = ANY(ancestors.visited_ids)
         )
         SELECT 1 FROM category_ancestors WHERE id = $3 LIMIT 1`,
        [input.parentId, membership.merchantId, categoryId]
      );
      if ((ancestry.rowCount ?? 0) > 0) throw new BadRequestException("Category cannot be nested under one of its descendants.");
    }
    if (input.catalogCategoryId) {
      const global = await this.database.query("SELECT 1 FROM catalog_categories WHERE id = $1 AND is_active = true", [input.catalogCategoryId]);
      if ((global.rowCount ?? 0) === 0) throw new NotFoundException("Catalog category not found.");
    }
    const result = await this.database.query(
      `UPDATE product_categories SET
         display_name = COALESCE($2, display_name),
         sort_order = COALESCE($3, sort_order),
         parent_id = CASE WHEN $4::boolean THEN $5::uuid ELSE parent_id END,
         description = CASE WHEN $6::boolean THEN $7::text ELSE description END,
         image_url = CASE WHEN $8::boolean THEN $9::text ELSE image_url END,
         icon = CASE WHEN $10::boolean THEN $11::text ELSE icon END,
         is_active = COALESCE($12, is_active),
         catalog_category_id = CASE WHEN $14::boolean THEN $15::uuid ELSE catalog_category_id END
       WHERE id = $1 AND merchant_id = $13 RETURNING id`,
      [categoryId, input.displayName ?? null, input.sortOrder ?? null,
       input.parentId !== undefined, input.parentId ?? null,
       input.description !== undefined, input.description ?? null,
       input.imageUrl !== undefined, input.imageUrl ?? null,
       input.icon !== undefined, input.icon ?? null,
       input.isActive ?? null, membership.merchantId,
       input.catalogCategoryId !== undefined, input.catalogCategoryId ?? null]
    );
    if (result.rowCount === 0) throw new NotFoundException("Category not found.");
    await this.recordAudit(userId, "merchant.category_update", "product_category", categoryId, requestId, { updated: true, catalogCategoryId: input.catalogCategoryId ?? null });
    return { updated: true };
  }

  async listCategoryAttributes(userId: string, categoryId: string) {
    const membership = await this.membership(userId);
    await this.assertCategoryOwned(membership.merchantId, categoryId);
    const result = await this.database.query(`SELECT id, key, label, field_type, options, is_required, sort_order FROM category_attribute_definitions WHERE category_id = $1 ORDER BY sort_order, label`, [categoryId]);
    return { items: result.rows.map((row) => ({ id: row.id as string, key: row.key as string, label: row.label as string, fieldType: row.field_type as string, options: Array.isArray(row.options) ? row.options : [], isRequired: Boolean(row.is_required), sortOrder: Number(row.sort_order ?? 0) })) };
  }

  async createCategoryAttribute(userId: string, categoryId: string, input: Readonly<{ key: string; label: string; fieldType: string; options?: string[] | undefined; isRequired?: boolean | undefined; sortOrder?: number | undefined }>, requestId: string | null) {
    const membership = await this.requireManager(userId);
    await this.assertCategoryOwned(membership.merchantId, categoryId);
    const result = await this.database.query<{ id: string }>(
      "INSERT INTO category_attribute_definitions (category_id, key, label, field_type, options, is_required, sort_order) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7) RETURNING id",
      [categoryId, input.key, input.label, input.fieldType, JSON.stringify(input.options ?? []), input.isRequired ?? false, input.sortOrder ?? 0]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Attribute create failed.");
    await this.recordAudit(userId, "merchant.category_attribute_create", "category_attribute_definition", row.id, requestId, { categoryId, key: input.key });
    return { id: row.id };
  }

  async updateCategoryAttribute(userId: string, attributeId: string, input: Readonly<{ label?: string | undefined; fieldType?: string | undefined; options?: string[] | undefined; isRequired?: boolean | undefined; sortOrder?: number | undefined }>, requestId: string | null) {
    const membership = await this.requireManager(userId);
    const result = await this.database.query(
      `UPDATE category_attribute_definitions cad SET
         label = COALESCE($2, cad.label), field_type = COALESCE($3, cad.field_type),
         options = CASE WHEN $4::boolean THEN $5::jsonb ELSE cad.options END,
         is_required = COALESCE($6, cad.is_required), sort_order = COALESCE($7, cad.sort_order), updated_at = now()
       FROM product_categories c
       WHERE cad.id = $1 AND c.id = cad.category_id AND c.merchant_id = $8
       RETURNING cad.id`,
      [attributeId, input.label ?? null, input.fieldType ?? null, input.options !== undefined, JSON.stringify(input.options ?? []), input.isRequired ?? null, input.sortOrder ?? null, membership.merchantId]
    );
    if (result.rowCount === 0) throw new NotFoundException("Attribute not found.");
    await this.recordAudit(userId, "merchant.category_attribute_update", "category_attribute_definition", attributeId, requestId, { updated: true });
    return { updated: true };
  }

  async deleteCategoryAttribute(userId: string, attributeId: string, requestId: string | null) {
    const membership = await this.requireManager(userId);
    const result = await this.database.query(
      "DELETE FROM category_attribute_definitions cad USING product_categories c WHERE cad.id = $1 AND c.id = cad.category_id AND c.merchant_id = $2 RETURNING cad.id",
      [attributeId, membership.merchantId]
    );
    if (result.rowCount === 0) throw new NotFoundException("Attribute not found.");
    await this.recordAudit(userId, "merchant.category_attribute_delete", "category_attribute_definition", attributeId, requestId, { deleted: true });
    return { deleted: true };
  }

  async listProductImages(userId: string, productId: string) {
    const membership = await this.membership(userId);
    await this.assertProductOwned(membership.merchantId, productId);
    const result = await this.database.query(
      "SELECT id, image_url, alt_text, sort_order, is_primary FROM product_images WHERE product_id = $1 ORDER BY is_primary DESC, sort_order, created_at",
      [productId]
    );
    return { items: result.rows.map((row) => ({ id: row.id as string, imageUrl: row.image_url as string, altText: row.alt_text as string | null, sortOrder: Number(row.sort_order ?? 0), isPrimary: Boolean(row.is_primary) })) };
  }

  async addProductImage(userId: string, productId: string, input: Readonly<{ imageUrl: string; altText?: string | undefined; sortOrder?: number | undefined; isPrimary?: boolean | undefined }>, requestId: string | null) {
    const membership = await this.requireManager(userId);
    await this.assertProductOwned(membership.merchantId, productId);
    return this.database.withTransaction(async (client) => {
      if (input.isPrimary) await client.query("UPDATE product_images SET is_primary = false WHERE product_id = $1", [productId]);
      const result = await client.query<{ id: string }>(
        "INSERT INTO product_images (product_id, image_url, alt_text, sort_order, is_primary) VALUES ($1,$2,$3,$4,$5) RETURNING id",
        [productId, input.imageUrl, input.altText ?? null, input.sortOrder ?? 0, input.isPrimary ?? false]
      );
      const row = result.rows[0];
      if (!row) throw new NotFoundException("Image create failed.");
      if (input.isPrimary) await client.query("UPDATE products SET image_url = $2, updated_at = now() WHERE id = $1", [productId, input.imageUrl]);
      await this.audit.record({ actorUserId: userId, action: "merchant.product_image_add", entityType: "product_image", entityId: row.id, requestId, metadata: { productId } }, client);
      return { id: row.id };
    });
  }

  /**
   * Upload a product photo. The API optimizes it (WebP, ≤1600px, EXIF stripped)
   * and stores the bytes with the row; the public image route serves them.
   */
  async uploadProductImage(userId: string, productId: string, input: Readonly<{
    contentType: string; dataBase64: string; altText?: string | undefined; sortOrder?: number | undefined; isPrimary?: boolean | undefined;
  }>, requestId: string | null) {
    const membership = await this.requireManager(userId);
    await this.assertProductOwned(membership.merchantId, productId);
    const image = await optimizeProductImage(input);
    return this.database.withTransaction(async (client) => {
      if (input.isPrimary) await client.query("UPDATE product_images SET is_primary = false WHERE product_id = $1", [productId]);
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO product_images (product_id, image_url, alt_text, sort_order, is_primary, image_data, content_type)
         VALUES ($1, '', $2, $3, $4, $5, $6) RETURNING id`,
        [productId, input.altText ?? null, input.sortOrder ?? 0, input.isPrimary ?? false, image.data, image.contentType]
      );
      const id = inserted.rows[0]?.id;
      if (!id) throw new NotFoundException("Image create failed.");
      const imageUrl = `/v1/products/images/${id}`;
      await client.query("UPDATE product_images SET image_url = $2 WHERE id = $1", [id, imageUrl]);
      if (input.isPrimary) await client.query("UPDATE products SET image_url = $2, updated_at = now() WHERE id = $1", [productId, imageUrl]);
      await this.audit.record({
        actorUserId: userId, action: "merchant.product_image_upload", entityType: "product_image", entityId: id, requestId,
        metadata: { productId, contentType: image.contentType, width: image.width, height: image.height, sizeBytes: image.data.length }
      }, client);
      return { id, imageUrl, contentType: image.contentType, width: image.width, height: image.height, sizeBytes: image.data.length };
    });
  }

  /** Public bytes for an uploaded product photo; URL-sourced images have none. */
  async productImageFile(imageId: string): Promise<{ buffer: Buffer; contentType: string }> {
    const result = await this.database.query<{ image_data: Buffer | null; content_type: string | null }>(
      "SELECT image_data, content_type FROM product_images WHERE id = $1",
      [imageId]
    );
    const row = result.rows[0];
    if (!row || !row.image_data || !row.content_type) throw new NotFoundException("Product image not found.");
    return { buffer: row.image_data, contentType: row.content_type };
  }

  async updateProductImage(userId: string, imageId: string, input: Readonly<{ imageUrl?: string | undefined; altText?: string | null | undefined; sortOrder?: number | undefined; isPrimary?: boolean | undefined }>, requestId: string | null) {
    const membership = await this.requireManager(userId);
    return this.database.withTransaction(async (client) => {
      const owned = await client.query<{ product_id: string }>(
        "SELECT pi.product_id FROM product_images pi JOIN products p ON p.id = pi.product_id WHERE pi.id = $1 AND p.merchant_id = $2",
        [imageId, membership.merchantId]
      );
      const productId = owned.rows[0]?.product_id;
      if (!productId) throw new NotFoundException("Product image not found.");
      if (input.isPrimary) await client.query("UPDATE product_images SET is_primary = false WHERE product_id = $1", [productId]);
      const result = await client.query<{ image_url: string; is_primary: boolean }>(
        `UPDATE product_images SET image_url = COALESCE($2, image_url), alt_text = CASE WHEN $3::boolean THEN $4::text ELSE alt_text END, sort_order = COALESCE($5, sort_order), is_primary = COALESCE($6, is_primary) WHERE id = $1 RETURNING image_url, is_primary`,
        [imageId, input.imageUrl ?? null, input.altText !== undefined, input.altText ?? null, input.sortOrder ?? null, input.isPrimary ?? null]
      );
      const row = result.rows[0];
      if (!row) throw new NotFoundException("Product image not found.");
      if (row.is_primary) await client.query("UPDATE products SET image_url = $2, updated_at = now() WHERE id = $1", [productId, row.image_url]);
      await this.audit.record({ actorUserId: userId, action: "merchant.product_image_update", entityType: "product_image", entityId: imageId, requestId, metadata: { productId } }, client);
      return { updated: true };
    });
  }

  async deleteProductImage(userId: string, imageId: string, requestId: string | null) {
    const membership = await this.requireManager(userId);
    return this.database.withTransaction(async (client) => {
      const result = await client.query<{ product_id: string; is_primary: boolean }>(
        "DELETE FROM product_images pi USING products p WHERE pi.id = $1 AND p.id = pi.product_id AND p.merchant_id = $2 RETURNING pi.product_id, pi.is_primary",
        [imageId, membership.merchantId]
      );
      const row = result.rows[0];
      if (!row) throw new NotFoundException("Product image not found.");
      if (row.is_primary) {
        const next = await client.query<{ image_url: string }>(
          "SELECT image_url FROM product_images WHERE product_id = $1 ORDER BY is_primary DESC, sort_order, created_at LIMIT 1",
          [row.product_id]
        );
        await client.query("UPDATE products SET image_url = $2, updated_at = now() WHERE id = $1", [row.product_id, next.rows[0]?.image_url ?? null]);
      }
      await this.audit.record({ actorUserId: userId, action: "merchant.product_image_delete", entityType: "product_image", entityId: imageId, requestId, metadata: { productId: row.product_id } }, client);
      return { deleted: true };
    });
  }

  async setInventory(userId: string, productId: string, quantity: number) {
    const membership = await this.requireManager(userId);
    const product = await this.database.query("SELECT 1 FROM products WHERE id = $1 AND merchant_id = $2", [productId, membership.merchantId]);
    if ((product.rowCount ?? 0) === 0) throw new NotFoundException("Product not found.");
    await this.database.query(
      `INSERT INTO inventory (product_id, quantity_available) VALUES ($1,$2)
       ON CONFLICT (product_id) DO UPDATE SET quantity_available = $2, updated_at = now()`,
      [productId, quantity]
    );
    return { productId, quantityAvailable: quantity };
  }

  async settlements(userId: string, limit: number, offset: number) {
    const membership = await this.membership(userId);
    const result = await this.database.query(
      `SELECT id, period_start, period_end, gross_sales_minor, commission_minor, net_payable_minor, currency, status, paid_at, created_at
       FROM merchant_settlements WHERE merchant_id = $1 ORDER BY period_end DESC LIMIT $2 OFFSET $3`,
      [membership.merchantId, limit, offset]
    );
    return {
      items: result.rows.map((row) => ({
        id: row.id as string, periodStart: (row.period_start as Date).toISOString(), periodEnd: (row.period_end as Date).toISOString(),
        grossMinor: Number(row.gross_sales_minor), commissionMinor: Number(row.commission_minor), netPayableMinor: Number(row.net_payable_minor),
        currency: row.currency as string, status: row.status as string, paidAt: (row.paid_at as Date | null)?.toISOString() ?? null
      }))
    };
  }

  async salesSummary(userId: string, days: number) {
    const membership = await this.membership(userId);
    const now = new Date();
    const from = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    const to = now;
    const merchantRow = await this.database.query<{ display_name: string; commission_bps: number }>(
      `SELECT display_name, commission_bps FROM merchants WHERE id = $1`, [membership.merchantId]
    );
    const merchant = merchantRow.rows[0];
    const commissionBps = membership.commissionBps;

    const [orders, refunds, tips, prep] = await Promise.all([
      this.database.query<{
        orders: number; delivered: number; cancelled: number; accepted: number;
        gross_minor: string; delivery_fee_minor: string; service_fee_minor: string; tax_minor: string;
      }>(
        `SELECT count(*)::int AS orders,
                count(*) FILTER (WHERE status = 'DELIVERED')::int AS delivered,
                count(*) FILTER (WHERE status = 'CANCELLED')::int AS cancelled,
                count(*) FILTER (WHERE accepted_at IS NOT NULL AND accepted_at >= $2 AND accepted_at < $3)::int AS accepted,
                COALESCE(sum(items_subtotal_minor) FILTER (WHERE status NOT IN ('CANCELLED','FAILED')),0)::text AS gross_minor,
                COALESCE(sum(delivery_fee_minor) FILTER (WHERE status <> 'CANCELLED' AND status <> 'FAILED'),0)::text AS delivery_fee_minor,
                COALESCE(sum(service_fee_minor) FILTER (WHERE status <> 'CANCELLED' AND status <> 'FAILED'),0)::text AS service_fee_minor,
                COALESCE(sum(tax_minor) FILTER (WHERE status <> 'CANCELLED' AND status <> 'FAILED'),0)::text AS tax_minor
           FROM orders WHERE merchant_id = $1 AND created_at >= $2 AND created_at < $3`,
        [membership.merchantId, from, to]
      ),
      this.database.query<{ total: string; count: number }>(
        `SELECT COALESCE(sum(r.amount_minor),0)::text AS total, count(*)::int AS count
           FROM refunds r JOIN orders o ON o.id = r.order_id
          WHERE o.merchant_id = $1 AND r.created_at >= $2 AND r.created_at < $3 AND r.status = 'SUCCEEDED'`,
        [membership.merchantId, from, to]
      ),
      this.database.query<{ tips: string }>(
        `SELECT COALESCE(sum(f.tip_minor),0)::text AS tips
           FROM order_financials f JOIN orders o ON o.id = f.order_id
          WHERE o.merchant_id = $1 AND o.created_at >= $2 AND o.created_at < $3`,
        [membership.merchantId, from, to]
      ),
      this.database.query<{ avg_prep_minutes: string }>(
        `SELECT COALESCE(avg(EXTRACT(EPOCH FROM (ready.ready_at - o.accepted_at)) / 60.0),0)::text AS avg_prep_minutes
           FROM orders o
          CROSS JOIN LATERAL (
            SELECT (SELECT e.created_at FROM order_status_events e WHERE e.order_id = o.id AND e.to_status = 'READY_FOR_PICKUP' ORDER BY e.created_at DESC LIMIT 1) AS ready_at
          ) ready
          WHERE o.merchant_id = $1 AND o.accepted_at IS NOT NULL AND o.accepted_at >= $2 AND o.accepted_at < $3 AND ready.ready_at IS NOT NULL`,
        [membership.merchantId, from, to]
      )
    ]);

    const order = orders.rows[0];
    const grossMinor = Number(order?.gross_minor ?? 0);
    const commissionMinor = Math.round((grossMinor * commissionBps) / 10000);
    const refundsMinor = Number(refunds.rows[0]?.total ?? 0);
    const received = order?.orders ?? 0;
    const accepted = order?.accepted ?? 0;

    return {
      period: { from: from.toISOString(), to: to.toISOString(), days },
      currency: "ETB",
      commissionBps,
      orders: {
        received,
        accepted,
        delivered: order?.delivered ?? 0,
        cancelled: order?.cancelled ?? 0,
        acceptanceRate: received > 0 ? Math.round((accepted / received) * 1000) / 10 : 0,
        avgPrepMinutes: Math.round(Number(prep.rows[0]?.avg_prep_minutes ?? 0) * 10) / 10
      },
      grossSalesMinor: grossMinor,
      deliveryFeesMinor: Number(order?.delivery_fee_minor ?? 0),
      serviceFeesMinor: Number(order?.service_fee_minor ?? 0),
      taxMinor: Number(order?.tax_minor ?? 0),
      tipsMinor: Number(tips.rows[0]?.tips ?? 0),
      refundsMinor,
      commissionMinor,
      netAfterCommissionMinor: grossMinor - commissionMinor - refundsMinor,
      averageOrderMinor: received > 0 ? Math.round((grossMinor / received) * 100) / 100 : 0,
      calculationRules: {
        currency: "ETB",
        commissionBps,
        commissionRatePercent: Math.round((commissionBps / 10000) * 1000) / 10,
        grossSalesFormula: "sum(items_subtotal_minor) over orders created in the period excluding CANCELLED/FAILED",
        commissionFormula: "grossSalesMinor * (commissionBps / 10000)",
        netFormula: "grossSalesMinor - commissionMinor - refundsMinor",
        refundFormula: "sum(refunds.amount_minor) where status = SUCCEEDED for merchant orders created in the period",
        averageOrderFormula: "grossSalesMinor / orders received in the period"
      }
    };
  }

  async productPerformance(userId: string, days: number) {
    const membership = await this.membership(userId);
    const now = new Date();
    const from = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    const to = now;
    const result = await this.database.query(
      `SELECT oi.product_id AS product_id, oi.display_name AS display_name, p.category_id AS category_id,
              COALESCE(pc.display_name, 'Uncategorised') AS category_label,
              SUM(oi.quantity)::int AS quantity, SUM(oi.line_total_minor)::int AS revenue_minor
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         JOIN products p ON p.id = oi.product_id
         LEFT JOIN product_categories pc ON pc.id = p.category_id
        WHERE o.merchant_id = $1 AND o.created_at >= $2 AND o.created_at < $3
          AND o.status NOT IN ('CANCELLED','FAILED','REFUNDED')
        GROUP BY oi.product_id, oi.display_name, p.category_id, pc.display_name
        ORDER BY revenue_minor DESC`,
      [membership.merchantId, from, to]
    );
    const items = result.rows.map((row) => ({
      productId: row.product_id as string,
      displayName: row.display_name as string,
      categoryLabel: (row.category_label as string) ?? null,
      quantity: row.quantity as number,
      revenueMinor: Number(row.revenue_minor),
      sharePercent: 0
    }));
    const grossSalesMinor = items.reduce((sum, item) => sum + item.revenueMinor, 0);
    return {
      days,
      currency: "ETB",
      grossSalesMinor,
      items: items.map((item) => ({ ...item, sharePercent: grossSalesMinor > 0 ? Math.round(((item.revenueMinor / grossSalesMinor) * 100) * 10) / 10 : 0 })),
      bestSellers: [...items].sort((a, b) => b.quantity - a.quantity).slice(0, 5).map((item) => ({
        productId: item.productId, displayName: item.displayName, quantity: item.quantity, revenueMinor: item.revenueMinor
      }))
    };
  }

  async merchantReviews(userId: string, limit: number, offset: number) {
    const membership = await this.membership(userId);
    const [summary, items] = await Promise.all([
      this.database.query<{ average: string; count: number; distribution: Record<string, unknown> }>(
        `SELECT COALESCE(round(sum(pr.rating * pr.cnt)::numeric / NULLIF(sum(pr.cnt), 0), 2), 0)::text AS average,
                COALESCE(sum(pr.cnt), 0)::int AS count,
                jsonb_object_agg(pr.rating, pr.cnt) AS distribution
           FROM (SELECT rating, count(*)::int AS cnt FROM party_reviews
                  WHERE subject_type = 'merchant' AND subject_merchant_id = $1 AND is_hidden = false
                  GROUP BY rating) pr`,
        [membership.merchantId]
      ),
      this.database.query(
        `SELECT pr.id, pr.author_role, pr.rating, pr.comment, pr.created_at,
                u.display_name AS author_name, u.avatar_url AS author_avatar_url, o.order_number
           FROM party_reviews pr
           JOIN users u ON u.id = pr.author_user_id
           JOIN orders o ON o.id = pr.order_id
          WHERE pr.subject_type = 'merchant' AND pr.subject_merchant_id = $1 AND pr.is_hidden = false
          ORDER BY pr.created_at DESC LIMIT $2 OFFSET $3`,
        [membership.merchantId, limit, offset]
      )
    ]);
    const summaryRow = summary.rows[0];
    const distribution: Record<string, number> = {};
    const rawDistribution = summaryRow?.distribution;
    if (rawDistribution && typeof rawDistribution === "object") {
      for (const [key, value] of Object.entries(rawDistribution as Record<string, unknown>)) distribution[key] = Number(value);
    }
    return {
      average: Number(summaryRow?.average ?? 0), count: summaryRow?.count ?? 0, distribution,
      items: items.rows.map((row) => ({
        id: row.id as string, authorRole: row.author_role as string, authorName: row.author_name as string | null,
        authorAvatarUrl: row.author_avatar_url as string | null, orderNumber: row.order_number as string,
        customerName: row.author_name as string | null, merchantRating: row.rating as number, courierRating: null,
        comment: row.comment as string | null, createdAt: (row.created_at as Date).toISOString()
      }))
    };
  }

  async salesCsv(userId: string, days: number): Promise<string> {
    const membership = await this.membership(userId);
    const summary = await this.salesSummary(userId, days);
    const from = new Date(summary.period.from);
    const to = new Date(summary.period.to);
    const result = await this.database.query(
      `SELECT date_trunc('day', o.created_at)::date AS day,
              count(*)::int AS orders,
              COALESCE(sum(o.items_subtotal_minor) FILTER (WHERE o.status NOT IN ('CANCELLED','FAILED')),0)::text AS gross_minor,
              COALESCE(sum(o.total_minor) FILTER (WHERE o.status NOT IN ('CANCELLED','FAILED')),0)::text AS total_minor
         FROM orders o
        WHERE o.merchant_id = $1 AND o.created_at >= $2 AND o.created_at < $3
        GROUP BY 1 ORDER BY 1`,
      [membership.merchantId, from, to]
    );
    const header = "day,orders,gross_minor,total_minor";
    const rows = result.rows.map((row) => [
      String(row.day), row.orders, row.gross_minor, row.total_minor
    ].map((value) => `"${String(value).replace(/"/g, '""')}"`).join(","));
    return [header, ...rows].join("\n");
  }

  async listOptions(userId: string, productId: string) {
    const membership = await this.membership(userId);
    const product = await this.database.query("SELECT id FROM products WHERE id = $1 AND merchant_id = $2", [productId, membership.merchantId]);
    if ((product.rowCount ?? 0) === 0) throw new NotFoundException("Product not found.");
    const groups = await this.database.query(
      `SELECT g.id, g.display_name, g.description, g.selection_type, g.is_required, g.min_selections, g.max_selections, g.sort_order,
              g.template_id, g.template_group_index,
              COALESCE(json_agg(json_build_object('id', o.id, 'displayName', o.display_name, 'description', o.description, 'isPaidExtra', o.is_paid_extra, 'priceDeltaMinor', o.price_delta_minor, 'isDefault', o.is_default, 'isAvailable', o.is_available, 'sortOrder', o.sort_order) ORDER BY o.sort_order) FILTER (WHERE o.id IS NOT NULL), '[]') AS options
         FROM product_option_groups g
         LEFT JOIN product_options o ON o.group_id = g.id
        WHERE g.product_id = $1
        GROUP BY g.id, g.display_name, g.description, g.selection_type, g.is_required, g.min_selections, g.max_selections, g.sort_order, g.template_id, g.template_group_index
        ORDER BY g.sort_order, g.display_name`
    );
    const rows = groups.rows as Array<Record<string, unknown>>;
    return {
      groups: rows.map((row) => ({
        id: row.id as string, displayName: row.display_name as string, description: row.description as string | null, selectionType: row.selection_type as string,
        isRequired: row.is_required as boolean, minSelections: row.min_selections as number, maxSelections: row.max_selections as number,
        templateId: row.template_id as string | null, templateGroupIndex: row.template_group_index as number | null,
        options: ((row.options as Array<Record<string, unknown>>) ?? []).map((option) => ({
          id: option.id as string, displayName: (option.displayName as string) ?? "", description: option.description as string | null, isPaidExtra: option.isPaidExtra === true, priceDeltaMinor: Number(option.priceDeltaMinor ?? 0),
          isDefault: option.isDefault === true, isAvailable: option.isAvailable !== false, sortOrder: Number(option.sortOrder ?? 0)
        }))
      }))
    };
  }

  async createOptionGroup(userId: string, productId: string, input: Readonly<{ displayName: string; description?: string | undefined; selectionType?: string | undefined; isRequired?: boolean | undefined; minSelections?: number | undefined; maxSelections?: number | undefined }>, requestId: string | null) {
    const membership = await this.requireManager(userId);
    const product = await this.database.query("SELECT id FROM products WHERE id = $1 AND merchant_id = $2", [productId, membership.merchantId]);
    if ((product.rowCount ?? 0) === 0) throw new NotFoundException("Product not found.");
    const slug = input.displayName.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || `variation-${Date.now()}`;
    const result = await this.database.query(
      `INSERT INTO product_option_groups (product_id, slug, display_name, description, selection_type, is_required, min_selections, max_selections, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,0) RETURNING id`,
      [productId, slug, input.displayName, input.description ?? null, input.selectionType ?? "single", input.isRequired ?? false, input.minSelections ?? 0, input.maxSelections ?? 1]
    );
    const row = result.rows[0];
    if (!row) throw new Error("Option group create failed.");
    const groupId = row.id as string;
    await this.recordAudit(userId, "merchant.option_group_create", "product_option_group", groupId, requestId, { productId, displayName: input.displayName });
    return { id: groupId, productId, displayName: input.displayName };
  }

  async updateOptionGroup(userId: string, groupId: string, input: Readonly<{ displayName?: string | undefined; description?: string | null | undefined; selectionType?: "single" | "multi" | undefined; isRequired?: boolean | undefined; minSelections?: number | undefined; maxSelections?: number | undefined }>, requestId: string | null) {
    const membership = await this.requireManager(userId);
    const group = await this.database.query<{ product_id: string; selection_type: "single" | "multi"; min_selections: number; max_selections: number }>(
      `SELECT g.product_id, g.selection_type, g.min_selections, g.max_selections
         FROM product_option_groups g JOIN products p ON p.id = g.product_id
        WHERE g.id = $1 AND p.merchant_id = $2 AND p.archived_at IS NULL`,
      [groupId, membership.merchantId]
    );
    const row = group.rows[0];
    if (!row) throw new NotFoundException("Option group not found.");
    const selectionType = input.selectionType ?? row.selection_type;
    const minSelections = input.minSelections ?? Number(row.min_selections);
    const maxSelections = input.maxSelections ?? Number(row.max_selections);
    if (minSelections > maxSelections || (selectionType === "single" && maxSelections !== 1)) throw new BadRequestException("Option selection limits are invalid.");
    await this.database.query(
      `UPDATE product_option_groups SET display_name = COALESCE($2, display_name),
         description = CASE WHEN $3::boolean THEN $4::text ELSE description END,
         selection_type = $5, is_required = COALESCE($6, is_required),
         min_selections = $7, max_selections = $8, updated_at = now()
       WHERE id = $1`,
      [groupId, input.displayName ?? null, input.description !== undefined, input.description ?? null, selectionType, input.isRequired ?? null, minSelections, maxSelections]
    );
    await this.recordAudit(userId, "merchant.option_group_update", "product_option_group", groupId, requestId, { productId: row.product_id });
    return { id: groupId, updated: true };
  }

  async listOptionTemplates(userId: string) {
    const membership = await this.membership(userId);
    const result = await this.database.query(
      `SELECT id, display_name, description, groups, created_at
       FROM merchant_option_templates WHERE merchant_id=$1 ORDER BY display_name LIMIT 100`,
      [membership.merchantId]
    );
    return { items: result.rows.map((row) => ({ id: row.id as string, displayName: row.display_name as string, description: row.description as string | null, groups: row.groups, createdAt: (row.created_at as Date).toISOString() })) };
  }

  async createOptionTemplate(userId: string, input: Readonly<{ displayName: string; description?: string | undefined; groups: readonly Readonly<{ displayName: string; description?: string | undefined; selectionType: "single" | "multi"; isRequired?: boolean | undefined; minSelections?: number | undefined; maxSelections?: number | undefined; options: readonly Readonly<{ displayName: string; description?: string | undefined; priceDeltaMinor: number; isPaidExtra?: boolean | undefined; isDefault?: boolean | undefined }>[] }>[] }>, requestId: string | null) {
    const membership = await this.requireManager(userId);
    const cleanedGroups = input.groups.map((group) => {
      const minSelections = group.minSelections ?? 0;
      const maxSelections = group.maxSelections ?? (group.selectionType === "single" ? 1 : 20);
      if (minSelections > maxSelections || (group.selectionType === "single" && maxSelections !== 1)) throw new BadRequestException("Option template selection limits are invalid.");
      return { displayName: group.displayName.trim(), description: group.description?.trim() || null, selectionType: group.selectionType, isRequired: group.isRequired ?? false, minSelections, maxSelections, options: group.options.map((option) => ({ displayName: option.displayName.trim(), description: option.description?.trim() || null, priceDeltaMinor: option.priceDeltaMinor, isPaidExtra: option.isPaidExtra ?? option.priceDeltaMinor > 0, isDefault: option.isDefault ?? false })) };
    });
    const result = await this.database.query<{ id: string }>(
      `INSERT INTO merchant_option_templates (merchant_id,display_name,description,groups,created_by)
       VALUES ($1,$2,$3,$4::jsonb,$5) ON CONFLICT (merchant_id,display_name) DO NOTHING RETURNING id`,
      [membership.merchantId, input.displayName.trim(), input.description?.trim() || null, JSON.stringify(cleanedGroups), userId]
    );
    const id = result.rows[0]?.id;
    if (!id) throw new ConflictException("A template with that name already exists.");
    await this.recordAudit(userId, "merchant.option_template_create", "merchant_option_template", id, requestId, { groupCount: cleanedGroups.length });
    return { id, displayName: input.displayName.trim() };
  }

  async updateOptionTemplate(userId: string, templateId: string, input: Readonly<{ displayName: string; description?: string | undefined; groups: readonly Readonly<{ displayName: string; description?: string | undefined; selectionType: "single" | "multi"; isRequired?: boolean | undefined; minSelections?: number | undefined; maxSelections?: number | undefined; options: readonly Readonly<{ displayName: string; description?: string | undefined; priceDeltaMinor: number; isPaidExtra?: boolean | undefined; isDefault?: boolean | undefined }>[] }>[] }>, requestId: string | null) {
    const membership = await this.requireManager(userId);
    const groups = input.groups.map((group) => {
      const minSelections = group.minSelections ?? 0;
      const maxSelections = group.maxSelections ?? (group.selectionType === "single" ? 1 : 20);
      if (!group.displayName.trim() || group.displayName.length > 120 || minSelections > maxSelections || (group.selectionType === "single" && maxSelections !== 1)) throw new BadRequestException("Option template selection limits are invalid.");
      return { displayName: group.displayName.trim(), description: group.description?.trim() || null, selectionType: group.selectionType, isRequired: group.isRequired ?? false, minSelections, maxSelections, options: group.options.map((option) => ({ displayName: option.displayName.trim(), description: option.description?.trim() || null, priceDeltaMinor: option.priceDeltaMinor, isPaidExtra: option.isPaidExtra ?? option.priceDeltaMinor > 0, isDefault: option.isDefault ?? false })) };
    });
    await this.database.withTransaction(async (client) => {
      const template = await client.query("UPDATE merchant_option_templates SET display_name=$3, description=$4, groups=$5::jsonb, updated_at=now() WHERE id=$1 AND merchant_id=$2 RETURNING id", [templateId, membership.merchantId, input.displayName.trim(), input.description?.trim() || null, JSON.stringify(groups)]);
      if (!template.rowCount) throw new NotFoundException("Option template not found.");
      const attached = await client.query<{ id: string; template_group_index: number }>("SELECT id, template_group_index FROM product_option_groups WHERE template_id=$1", [templateId]);
      for (const attachedGroup of attached.rows) {
        const index = Number(attachedGroup.template_group_index);
        const definition = groups[index];
        if (!definition) {
          await client.query("UPDATE product_option_groups SET is_required=false, min_selections=0 WHERE id=$1", [attachedGroup.id]);
          await client.query("UPDATE product_options SET is_available=false, updated_at=now() WHERE group_id=$1", [attachedGroup.id]);
          continue;
        }
        await client.query("UPDATE product_option_groups SET display_name=$2, description=$3, selection_type=$4, is_required=$5, min_selections=$6, max_selections=$7, updated_at=now() WHERE id=$1", [attachedGroup.id, definition.displayName, definition.description, definition.selectionType, definition.isRequired, definition.minSelections, definition.maxSelections]);
        for (const [optionIndex, option] of definition.options.entries()) {
          const existing = await client.query<{ id: string }>("SELECT id FROM product_options WHERE group_id=$1 AND template_option_index=$2", [attachedGroup.id, optionIndex]);
          if (existing.rows[0]) {
            await client.query("UPDATE product_options SET display_name=$2, description=$3, is_paid_extra=$4, price_delta_minor=$5, is_default=$6, is_available=true, updated_at=now() WHERE id=$1", [existing.rows[0].id, option.displayName, option.description, option.isPaidExtra, option.isPaidExtra ? option.priceDeltaMinor : 0, option.isDefault]);
          } else {
            await client.query("INSERT INTO product_options (group_id,display_name,description,is_paid_extra,price_delta_minor,is_default,is_available,sort_order,template_option_index) VALUES ($1,$2,$3,$4,$5,$6,true,$7,$7)", [attachedGroup.id, option.displayName, option.description, option.isPaidExtra, option.isPaidExtra ? option.priceDeltaMinor : 0, option.isDefault, optionIndex]);
          }
        }
        await client.query("UPDATE product_options SET is_available=false, updated_at=now() WHERE group_id=$1 AND template_option_index >= $2", [attachedGroup.id, definition.options.length]);
      }
    });
    await this.recordAudit(userId, "merchant.option_template_update", "merchant_option_template", templateId, requestId, { groupCount: groups.length });
    return { id: templateId, displayName: input.displayName.trim(), updated: true };
  }

  async applyOptionTemplate(userId: string, productId: string, templateId: string, requestId: string | null) {
    const membership = await this.requireManager(userId);
    const result = await this.database.withTransaction(async (client) => {
      const product = await client.query("SELECT id FROM products WHERE id=$1 AND merchant_id=$2 AND archived_at IS NULL FOR UPDATE", [productId, membership.merchantId]);
      if (!product.rowCount) throw new NotFoundException("Product not found.");
      const template = await client.query<{ display_name: string; groups: unknown }>("SELECT display_name,groups FROM merchant_option_templates WHERE id=$1 AND merchant_id=$2", [templateId, membership.merchantId]);
      const templateRow = template.rows[0];
      if (!templateRow) throw new NotFoundException("Option template not found.");
      if (!Array.isArray(templateRow.groups)) throw new BadRequestException("Option template data is invalid.");
      const created: string[] = [];
      for (const [groupIndex, rawGroup] of (templateRow.groups as Array<Record<string, unknown>>).entries()) {
        if (typeof rawGroup.displayName !== "string" || rawGroup.displayName.trim().length < 1 || rawGroup.displayName.length > 120 || !Array.isArray(rawGroup.options) || rawGroup.options.length > 100) throw new BadRequestException("Option template data is invalid.");
        const selectionType = rawGroup.selectionType;
        const minSelections = Number(rawGroup.minSelections ?? 0);
        const maxSelections = Number(rawGroup.maxSelections ?? (selectionType === "single" ? 1 : 20));
        if ((selectionType !== "single" && selectionType !== "multi") || !Number.isInteger(minSelections) || !Number.isInteger(maxSelections) || minSelections < 0 || minSelections > maxSelections || maxSelections < 1 || maxSelections > 20 || (selectionType === "single" && maxSelections !== 1)) throw new BadRequestException("Option template selection limits are invalid.");
        if (rawGroup.description != null && (typeof rawGroup.description !== "string" || rawGroup.description.length > 500)) throw new BadRequestException("Option template data is invalid.");
        const suffix = randomBytes(4).toString("hex");
        const slug = `${rawGroup.displayName.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "option"}-${suffix}`;
        const group = await client.query<{ id: string }>(
          `INSERT INTO product_option_groups (product_id,slug,display_name,description,selection_type,is_required,min_selections,max_selections,sort_order,template_id,template_group_index)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,COALESCE((SELECT max(sort_order)+1 FROM product_option_groups WHERE product_id=$1),0),$9,$10) RETURNING id`,
          [productId, slug, rawGroup.displayName.trim(), rawGroup.description ?? null, selectionType, rawGroup.isRequired === true, minSelections, maxSelections, templateId, groupIndex]
        );
        const groupId = group.rows[0]?.id;
        if (!groupId) throw new Error("Option template group could not be applied.");
        created.push(groupId);
        let sortOrder = 0;
        for (const [optionIndex, rawOption] of (rawGroup.options as Array<Record<string, unknown>>).entries()) {
          if (typeof rawOption.displayName !== "string" || rawOption.displayName.trim().length < 1 || rawOption.displayName.length > 120 || !Number.isInteger(Number(rawOption.priceDeltaMinor)) || Number(rawOption.priceDeltaMinor) < 0 || Number(rawOption.priceDeltaMinor) > 1_000_000_000) throw new BadRequestException("Option template data is invalid.");
          if (rawOption.description != null && (typeof rawOption.description !== "string" || rawOption.description.length > 500)) throw new BadRequestException("Option template data is invalid.");
          const isPaidExtra = rawOption.isPaidExtra === true || (rawOption.isPaidExtra == null && Number(rawOption.priceDeltaMinor) > 0);
          await client.query("INSERT INTO product_options (group_id,display_name,description,is_paid_extra,price_delta_minor,is_default,sort_order,template_option_index) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [groupId, rawOption.displayName, rawOption.description ?? null, isPaidExtra, isPaidExtra ? Number(rawOption.priceDeltaMinor) : 0, rawOption.isDefault === true, sortOrder++, optionIndex]);
        }
      }
      return { groupIds: created, templateName: templateRow.display_name };
    });
    await this.recordAudit(userId, "merchant.option_template_apply", "product", productId, requestId, { templateId, groupCount: result.groupIds.length });
    return { productId, groupIds: result.groupIds, templateName: result.templateName };
  }

  async createOption(userId: string, productId: string, optionGroupId: string, input: Readonly<{ displayName: string; description?: string | undefined; priceDeltaMinor: number; isAvailable?: boolean | undefined; isDefault?: boolean | undefined; isPaidExtra?: boolean | undefined }>, requestId: string | null) {
    const membership = await this.requireManager(userId);
    const group = await this.database.query("SELECT id FROM product_option_groups WHERE id = $1 AND product_id = $2", [optionGroupId, productId]);
    if ((group.rowCount ?? 0) === 0) throw new NotFoundException("Option group not found.");
    const result = await this.database.query(
      `INSERT INTO product_options (group_id, display_name, description, is_paid_extra, price_delta_minor, is_available, is_default, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE((SELECT max(sort_order)+1 FROM product_options WHERE group_id=$1),0)) RETURNING id`,
      [optionGroupId, input.displayName, input.description ?? null, input.isPaidExtra ?? input.priceDeltaMinor > 0, input.isPaidExtra === false ? 0 : input.priceDeltaMinor, input.isAvailable ?? true, input.isDefault ?? false]
    );
    const row = result.rows[0];
    if (!row) throw new Error("Option create failed.");
    const optionId = row.id as string;
    await this.recordAudit(userId, "merchant.option_create", "product_option", optionId, requestId, { productId, optionGroupId, displayName: input.displayName });
    return { id: optionId, groupId: optionGroupId, displayName: input.displayName, priceDeltaMinor: input.priceDeltaMinor };
  }

  async updateOption(userId: string, optionId: string, input: Readonly<{ displayName?: string | undefined; description?: string | null | undefined; priceDeltaMinor?: number | undefined; isAvailable?: boolean | undefined; isDefault?: boolean | undefined; isPaidExtra?: boolean | undefined }>, requestId: string | null) {
    const membership = await this.requireManager(userId);
    const option = await this.database.query<{ product_id: string }>(
      `SELECT g.product_id FROM product_options o JOIN product_option_groups g ON g.id = o.group_id WHERE o.id = $1`,
      [optionId]
    );
    const row = option.rows[0];
    if (!row) throw new NotFoundException("Option not found.");
    const result = await this.database.query(
      `UPDATE product_options SET display_name = COALESCE($2, display_name), description = CASE WHEN $3::boolean THEN $4::text ELSE description END,
         is_paid_extra = COALESCE($5, is_paid_extra), price_delta_minor = CASE WHEN $5::boolean IS FALSE THEN 0 ELSE COALESCE($6, price_delta_minor) END,
         is_available = COALESCE($7, is_available), is_default = COALESCE($8, is_default), updated_at = now() WHERE id = $1`,
      [optionId, input.displayName ?? null, input.description !== undefined, input.description ?? null, input.isPaidExtra ?? null, input.priceDeltaMinor ?? null, input.isAvailable ?? null, input.isDefault ?? null]
    );
    if (result.rowCount === 0) throw new NotFoundException("Option not found.");
    await this.recordAudit(userId, "merchant.option_update", "product_option", optionId, requestId, { productId: row.product_id, displayName: input.displayName ?? null });
    return { id: optionId, updated: true };
  }

  async deleteOption(userId: string, optionId: string, requestId: string | null) {
    const membership = await this.requireManager(userId);
    const option = await this.database.query<{ product_id: string }>(
      `SELECT g.product_id FROM product_options o JOIN product_option_groups g ON g.id = o.group_id WHERE o.id = $1`,
      [optionId]
    );
    const row = option.rows[0];
    const result = await this.database.query("DELETE FROM product_options WHERE id = $1", [optionId]);
    if ((result.rowCount ?? 0) === 0) throw new NotFoundException("Option not found.");
    await this.recordAudit(userId, "merchant.option_delete", "product_option", optionId, requestId, { productId: row?.product_id ?? null });
    return { id: optionId, deleted: true };
  }

  async listVariants(userId: string, productId: string) {
    const membership = await this.membership(userId);
    const product = await this.database.query("SELECT id FROM products WHERE id = $1 AND merchant_id = $2", [productId, membership.merchantId]);
    if ((product.rowCount ?? 0) === 0) throw new NotFoundException("Product not found.");
    const result = await this.database.query(
      `SELECT v.id, v.sku, v.display_name, v.option_signature, v.price_minor, v.currency, v.quantity_available, v.is_available, v.is_default,
              COALESCE(json_agg(json_build_object('id', o.id, 'groupId', o.group_id, 'displayName', o.display_name, 'priceDeltaMinor', o.price_delta_minor) ORDER BY o.display_name) FILTER (WHERE o.id IS NOT NULL), '[]') AS options
       FROM product_variants v
       LEFT JOIN product_variant_options vo ON vo.variant_id = v.id
       LEFT JOIN product_options o ON o.id = vo.option_id
       WHERE v.product_id = $1
       GROUP BY v.id
       ORDER BY v.is_default DESC, v.display_name`,
      [productId]
    );
    return {
      items: result.rows.map((row) => ({
        id: row.id as string, sku: row.sku as string | null, displayName: row.display_name as string,
        optionSignature: row.option_signature as string, priceMinor: Number(row.price_minor), currency: row.currency as string,
        quantityAvailable: row.quantity_available as number, isAvailable: row.is_available as boolean, isDefault: row.is_default as boolean,
        options: (row.options as Array<Record<string, unknown>>) ?? []
      }))
    };
  }

  async createVariant(
    userId: string,
    productId: string,
    input: Readonly<{ sku?: string; displayName: string; optionIds: readonly string[]; priceMinor: number; currency: string; quantityAvailable: number; isAvailable?: boolean; isDefault?: boolean }>,
    requestId: string | null
  ) {
    const membership = await this.requireManager(userId);
    return this.database.withTransaction(async (client) => {
      const product = await client.query<{ currency: string }>("SELECT currency FROM products WHERE id = $1 AND merchant_id = $2", [productId, membership.merchantId]);
      const productRow = product.rows[0];
      if (!productRow) throw new NotFoundException("Product not found.");
      if (productRow.currency !== input.currency) throw new BadRequestException("Variant currency must match the product currency.");
      const resolved = await this.validateVariantOptions(client, productId, input.optionIds);
      let inserted;
      try {
        inserted = await client.query<{ id: string }>(
          `INSERT INTO product_variants (product_id, sku, display_name, option_signature, price_minor, currency, quantity_available, is_available, is_default)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
          [productId, input.sku ?? null, input.displayName, resolved.signature, input.priceMinor, input.currency,
            input.quantityAvailable, input.isAvailable ?? true, input.isDefault ?? false]
        );
      } catch {
        throw new ConflictException("A variant with this SKU or option combination already exists.");
      }
      const variantId = inserted.rows[0]?.id;
      if (!variantId) throw new Error("Variant create failed.");
      for (const option of resolved.options) {
        await client.query(
          "INSERT INTO product_variant_options (variant_id, option_id, group_id) VALUES ($1,$2,$3)",
          [variantId, option.id, option.group_id]
        );
      }
      await this.recordAudit(userId, "merchant.variant_create", "product_variant", variantId, requestId, { productId, optionIds: [...input.optionIds] });
      return { id: variantId, productId, optionSignature: resolved.signature };
    });
  }

  async updateVariant(
    userId: string,
    variantId: string,
    input: Readonly<{ sku?: string | null; displayName?: string; optionIds?: readonly string[]; priceMinor?: number; quantityAvailable?: number; isAvailable?: boolean; isDefault?: boolean }>,
    requestId: string | null
  ) {
    const membership = await this.requireManager(userId);
    return this.database.withTransaction(async (client) => {
      const current = await client.query<{ product_id: string }>(
        `SELECT v.product_id FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = $1 AND p.merchant_id = $2 FOR UPDATE OF v`,
        [variantId, membership.merchantId]
      );
      const currentRow = current.rows[0];
      if (!currentRow) throw new NotFoundException("Variant not found.");
      const resolved = input.optionIds ? await this.validateVariantOptions(client, currentRow.product_id, input.optionIds) : null;
      let updated;
      try {
        updated = await client.query<{ id: string; product_id: string }>(
          `UPDATE product_variants SET sku = CASE WHEN $2::boolean THEN $3 ELSE sku END,
                  display_name = COALESCE($4, display_name),
                  option_signature = CASE WHEN $5::boolean THEN $6 ELSE option_signature END,
                  price_minor = COALESCE($7, price_minor),
                  quantity_available = COALESCE($8, quantity_available),
                  is_available = COALESCE($9, is_available),
                  is_default = COALESCE($10, is_default), updated_at = now()
           WHERE id = $1 RETURNING id, product_id`,
          [variantId, input.sku !== undefined, input.sku ?? null, input.displayName ?? null,
            resolved !== null, resolved?.signature ?? null, input.priceMinor ?? null, input.quantityAvailable ?? null,
            input.isAvailable ?? null, input.isDefault ?? null]
        );
      } catch {
        throw new ConflictException("A variant with this SKU or option combination already exists.");
      }
      if (!updated.rows[0]) throw new NotFoundException("Variant not found.");
      if (resolved) {
        await client.query("DELETE FROM product_variant_options WHERE variant_id = $1", [variantId]);
        for (const option of resolved.options) {
          await client.query(
            "INSERT INTO product_variant_options (variant_id, option_id, group_id) VALUES ($1,$2,$3)",
            [variantId, option.id, option.group_id]
          );
        }
      }
      await this.recordAudit(userId, "merchant.variant_update", "product_variant", variantId, requestId, { productId: currentRow.product_id });
      return { id: variantId, productId: currentRow.product_id, updated: true };
    });
  }

  async deleteVariant(userId: string, variantId: string, requestId: string | null) {
    const membership = await this.requireManager(userId);
    const current = await this.database.query<{ product_id: string }>(
      `SELECT v.product_id FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = $1 AND p.merchant_id = $2`,
      [variantId, membership.merchantId]
    );
    const currentRow = current.rows[0];
    if (!currentRow) throw new NotFoundException("Variant not found.");
    const result = await this.database.query("DELETE FROM product_variants WHERE id = $1", [variantId]);
    if ((result.rowCount ?? 0) === 0) throw new NotFoundException("Variant not found.");
    await this.recordAudit(userId, "merchant.variant_delete", "product_variant", variantId, requestId, { productId: currentRow.product_id });
    return { id: variantId, deleted: true };
  }

  async bulkImport(userId: string, items: ReadonlyArray<{ displayName: string; categoryId?: string | undefined; sku?: string | undefined; description?: string | undefined; imageUrl?: string | undefined; basePriceMinor: number; initialStock?: number | undefined; currency: string }>, requestId: string | null) {
    const membership = await this.requireManager(userId);
    let created = 0;
    const failed: Array<{ displayName: string; error: string }> = [];
    for (const item of items) {
      try {
        await this.createProduct(userId, { ...item, currency: item.currency || "ETB" });
        created += 1;
      } catch (error) {
        failed.push({ displayName: item.displayName, error: error instanceof Error ? error.message : "Import failed" });
      }
    }
    await this.recordAudit(userId, "merchant.products_bulk_import", "merchant", membership.merchantId, requestId, { created, failed: failed.length });
    return { created, failed };
  }

  async exportProducts(userId: string) {
    const membership = await this.membership(userId);
    const result = await this.database.query(
      `SELECT p.display_name, p.sku, p.description, p.base_price_minor, p.compare_at_price_minor, p.currency, p.is_available, p.brand, c.slug AS category_slug, c.display_name AS category_name,
              COALESCE(i.quantity_available, 0) AS quantity_available
       FROM products p LEFT JOIN product_categories c ON c.id = p.category_id LEFT JOIN inventory i ON i.product_id = p.id
       WHERE p.merchant_id = $1 AND p.archived_at IS NULL ORDER BY p.display_name`,
      [membership.merchantId]
    );
    return { items: result.rows.map((row) => ({
      displayName: row.display_name as string, sku: row.sku as string | null, description: row.description as string | null,
      basePriceMinor: Number(row.base_price_minor), compareAtPriceMinor: row.compare_at_price_minor === null ? null : Number(row.compare_at_price_minor),
      currency: row.currency as string, isAvailable: row.is_available as boolean, brand: row.brand as string | null,
      categorySlug: row.category_slug as string | null, categoryName: row.category_name as string | null,
      quantityAvailable: Number(row.quantity_available ?? 0)
    })) };
  }

  async bulkArchive(userId: string, ids: readonly string[], requestId: string | null) {
    const membership = await this.requireManager(userId);
    if (ids.length === 0) return { archived: 0 };
    const result = await this.database.query(`UPDATE products SET archived_at = now() WHERE merchant_id = $1 AND id = ANY($2::uuid[]) AND archived_at IS NULL`, [membership.merchantId, ids]);
    await this.recordAudit(userId, "merchant.products_bulk_archive", "merchant", membership.merchantId, requestId, { requested: ids.length, archived: result.rowCount ?? 0 });
    return { archived: result.rowCount ?? 0 };
  }

  private async validateVariantOptions(client: Pick<DatabaseService, "query">, productId: string, optionIds: readonly string[]): Promise<{ signature: string; options: Array<{ id: string; group_id: string }> }> {
    const result = await client.query<{ id: string; group_id: string }>(
      `SELECT o.id, o.group_id FROM product_options o JOIN product_option_groups g ON g.id = o.group_id
       WHERE g.product_id = $1 AND o.id = ANY($2::uuid[])`,
      [productId, [...optionIds]]
    );
    if (result.rows.length !== optionIds.length) throw new BadRequestException("One of the selected options does not belong to this product.");
    const groups = new Set<string>();
    for (const option of result.rows) {
      if (groups.has(option.group_id)) throw new ConflictException("A variant can select only one option from each option group.");
      groups.add(option.group_id);
    }
    return { signature: [...optionIds].sort().join(","), options: result.rows };
  }

  private async recordAudit(userId: string, action: string, entityType: string, entityId: string | null, requestId: string | null, metadata: Record<string, unknown> = {}) {
    await this.audit.record({ actorUserId: userId, action, entityType, entityId, requestId, metadata });
  }

  private async requirePermission(userId: string, permission: MerchantPermission): Promise<Membership> {
    const membership = await this.membership(userId);
    if (!hasMerchantPermission(membership.role, membership.permissions, permission)) {
      throw new ForbiddenException("Your merchant role does not include this permission.");
    }
    return membership;
  }

  private requireManager(userId: string): Promise<Membership> {
    return this.requirePermission(userId, "settings:manage");
  }
}

function resolveCustomerName(input: Readonly<Record<string, unknown>>): string {
  const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
  const displayName = text(input.displayName);
  if (displayName) return displayName;
  const fullName = [text(input.firstName), text(input.lastName)].filter(Boolean).join(" ");
  if (fullName) return fullName;
  const addressName = text(input.addressName);
  if (addressName) return addressName;
  const phone = text(input.phone);
  if (phone) return `${phone.slice(0, Math.min(4, phone.length))}${"•".repeat(Math.max(2, phone.length - 7))}${phone.slice(-3)}`;
  const email = text(input.email);
  if (email.includes("@")) {
    const [local = "", domain = ""] = email.split("@", 2);
    return `${local.slice(0, 1)}•••@${domain}`;
  }
  return "Customer";
}


