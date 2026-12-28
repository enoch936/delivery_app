import { BadRequestException, ForbiddenException, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { StorageService } from "../../common/storage/storage.service.js";
import { DatabaseService } from "../../database/database.service.js";
import { AuditService } from "../../common/audit.service.js";
import { courierAvailabilityKey } from "../../redis/latest-location.service.js";
import { RedisService } from "../../redis/redis.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";

@Injectable()
export class AdminService {
  constructor(
    private readonly database: DatabaseService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly storage: StorageService,
    @Optional() private readonly redis?: RedisService
  ) {}

  async dashboard() {
    const result = await this.database.query<{
      orders_today: number; gmv_today: string; active_orders: number; online_couriers: number;
      pending_merchants: number; pending_couriers: number; open_tickets: number; pending_refunds: number;
      deliveries_today: number; new_users_today: number;
      unassigned_orders: number; available_couriers: number; busy_couriers: number;
      merchants_available: number; collected_payments: string; platform_revenue: string;
      refund_liability: string; total_orders_today: number; cancelled_orders_today: number;
      failed_payments_today: number; total_payments_today: number;
    }>(
      `SELECT
        (SELECT count(*)::int FROM orders WHERE created_at::date = current_date) AS orders_today,
        (SELECT COALESCE(sum(total_minor),0)::text FROM orders WHERE created_at::date = current_date AND status NOT IN ('CANCELLED','FAILED')) AS gmv_today,
        (SELECT count(*)::int FROM orders WHERE status NOT IN ('DELIVERED','CANCELLED','FAILED','REFUNDED','REFUND_PENDING')) AS active_orders,
        (SELECT count(*)::int FROM courier_availability WHERE is_online = true) AS online_couriers,
        (SELECT count(*)::int FROM merchants WHERE status = 'pending') AS pending_merchants,
        (SELECT count(*)::int FROM courier_profiles WHERE status = 'pending') AS pending_couriers,
        (SELECT count(*)::int FROM support_tickets WHERE status IN ('OPEN','IN_PROGRESS')) AS open_tickets,
        (SELECT count(*)::int FROM refunds WHERE status = 'PENDING') AS pending_refunds,
        (SELECT count(*)::int FROM orders WHERE status = 'DELIVERED' AND delivered_at::date = current_date) AS deliveries_today,
        (SELECT count(*)::int FROM users WHERE created_at::date = current_date) AS new_users_today,
        (SELECT count(*)::int FROM orders WHERE status IN ('CONFIRMED','READY_FOR_PICKUP')
          AND NOT EXISTS (SELECT 1 FROM delivery_assignments da WHERE da.order_id = orders.id AND da.status NOT IN ('cancelled','failed','rejected'))) AS unassigned_orders,
        (SELECT count(*)::int FROM courier_availability WHERE is_online = true AND accepting_offers = true) AS available_couriers,
        (SELECT count(*)::int FROM courier_availability WHERE is_online = true AND active_order_id IS NOT NULL) AS busy_couriers,
        (SELECT count(*)::int FROM merchants WHERE status = 'active') AS merchants_available,
        (SELECT COALESCE(sum(amount_minor),0)::text FROM payments WHERE status = 'SUCCEEDED' AND created_at::date = current_date) AS collected_payments,
        (SELECT COALESCE(sum(f.commission_minor),0)::text FROM order_financials f JOIN orders o ON o.id = f.order_id WHERE o.status = 'DELIVERED' AND o.delivered_at::date = current_date) AS platform_revenue,
        (SELECT COALESCE(sum(amount_minor),0)::text FROM refunds WHERE status = 'PENDING') AS refund_liability,
        (SELECT count(*)::int FROM orders WHERE created_at::date = current_date) AS total_orders_today,
        (SELECT count(*)::int FROM orders WHERE status = 'CANCELLED' AND created_at::date = current_date) AS cancelled_orders_today,
        (SELECT count(*)::int FROM payments WHERE status IN ('FAILED','EXPIRED') AND created_at::date = current_date) AS failed_payments_today,
        (SELECT count(*)::int FROM payments WHERE created_at::date = current_date) AS total_payments_today`
    );
    const row = result.rows[0];

    // ordersByStatus — map of status -> count for active orders
    const statusResult = await this.database.query<{ status: string; cnt: number }>(
      `SELECT status, count(*)::int AS cnt FROM orders
       WHERE status NOT IN ('DELIVERED','CANCELLED','FAILED','REFUNDED','REFUND_PENDING')
       GROUP BY status`
    );
    const ordersByStatus: Record<string, number> = {};
    for (const r of statusResult.rows) {
      ordersByStatus[r.status] = r.cnt;
    }

    const pendingCouriers = row?.pending_couriers ?? 0;
    const pendingMerchants = row?.pending_merchants ?? 0;
    const pendingRefunds = row?.pending_refunds ?? 0;
    const openTickets = row?.open_tickets ?? 0;
    const unassignedOrders = row?.unassigned_orders ?? 0;
    const totalOrdersToday = row?.total_orders_today ?? 0;
    const cancelledOrdersToday = row?.cancelled_orders_today ?? 0;
    const failedPaymentsToday = row?.failed_payments_today ?? 0;
    const totalPaymentsToday = row?.total_payments_today ?? 0;

    const operationalAlerts: Array<{ level: string; message: string }> = [];
    if (pendingCouriers > 5) operationalAlerts.push({ level: "warning", message: `${pendingCouriers} courier applications awaiting review` });
    if (pendingMerchants > 3) operationalAlerts.push({ level: "warning", message: `${pendingMerchants} merchant applications awaiting review` });
    if (pendingRefunds > 10) operationalAlerts.push({ level: "critical", message: `${pendingRefunds} refunds pending — review payment reconciliation` });
    if (openTickets > 20) operationalAlerts.push({ level: "info", message: `${openTickets} open support tickets` });
    if (unassignedOrders > 5) operationalAlerts.push({ level: "critical", message: `${unassignedOrders} orders unassigned — dispatch at risk` });

    return {
      ordersToday: row?.orders_today ?? 0,
      gmvTodayMinor: Number(row?.gmv_today ?? 0),
      activeOrders: row?.active_orders ?? 0,
      onlineCouriers: row?.online_couriers ?? 0,
      pendingMerchants,
      pendingCouriers,
      openTickets,
      pendingRefunds,
      deliveriesToday: row?.deliveries_today ?? 0,
      newUsersToday: row?.new_users_today ?? 0,
      ordersByStatus,
      unassignedOrders,
      availableCouriers: row?.available_couriers ?? 0,
      busyCouriers: row?.busy_couriers ?? 0,
      merchantsAvailable: row?.merchants_available ?? 0,
      collectedPaymentsMinor: Number(row?.collected_payments ?? 0),
      platformRevenueMinor: Number(row?.platform_revenue ?? 0),
      refundLiabilityMinor: Number(row?.refund_liability ?? 0),
      cancellationRateToday: totalOrdersToday > 0 ? Math.round((cancelledOrdersToday / totalOrdersToday) * 10000) / 10000 : 0,
      failedPaymentsToday,
      paymentFailureRateToday: totalPaymentsToday > 0 ? Math.round((failedPaymentsToday / totalPaymentsToday) * 10000) / 10000 : 0,
      operationalAlerts
    };
  }

  async operatorOverview(filters: { from?: string; to?: string; citySlug?: string; zoneSlug?: string; merchantId?: string; categorySlug?: string }) {
    const to = filters.to ? new Date(filters.to) : new Date();
    const from = filters.from ? new Date(filters.from) : new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000);

    // Build dynamic filter fragments
    const cityFilter = filters.citySlug ? `AND c.slug = '${filters.citySlug.replace(/'/g, "''")}'` : "";
    const zoneFilter = filters.zoneSlug ? `AND sz.slug = '${filters.zoneSlug.replace(/'/g, "''")}'` : "";
    const merchantFilter = filters.merchantId ? `AND o.merchant_id = '${filters.merchantId.replace(/'/g, "''")}'` : "";
    const categoryFilter = filters.categorySlug ? `AND m.service_category_slug = '${filters.categorySlug.replace(/'/g, "''")}'` : "";

    const [kpiResult, zoneResult, categoryResult] = await Promise.all([
      this.database.query<{
        orders: number; gmv: string; delivered: number; cancelled: number;
        avg_delivery_minutes: string; new_users: number;
      }>(
        `SELECT
          count(o.id)::int AS orders,
          COALESCE(sum(o.total_minor) FILTER (WHERE o.status NOT IN ('CANCELLED','FAILED')),0)::text AS gmv,
          count(o.id) FILTER (WHERE o.status = 'DELIVERED')::int AS delivered,
          count(o.id) FILTER (WHERE o.status = 'CANCELLED')::int AS cancelled,
          COALESCE(avg(EXTRACT(EPOCH FROM (o.delivered_at - o.created_at))/60) FILTER (WHERE o.status = 'DELIVERED'),0)::text AS avg_delivery_minutes,
          (SELECT count(*)::int FROM users WHERE created_at >= $1 AND created_at < $2) AS new_users
         FROM orders o
         JOIN merchants m ON m.id = o.merchant_id
         LEFT JOIN merchant_locations ml ON ml.id = o.merchant_location_id
         LEFT JOIN service_zones sz ON sz.id = ml.service_zone_id
         LEFT JOIN cities c ON c.id = sz.city_id
         WHERE o.created_at >= $1 AND o.created_at < $2
         ${merchantFilter} ${categoryFilter} ${zoneFilter} ${cityFilter}`,
        [from, to]
      ),
      this.database.query(
        `SELECT sz.id, sz.display_name,
                count(o.id)::int AS orders,
                COALESCE(sum(o.total_minor) FILTER (WHERE o.status NOT IN ('CANCELLED','FAILED')),0)::text AS gmv,
                COALESCE(avg(EXTRACT(EPOCH FROM (o.delivered_at - o.created_at))/60) FILTER (WHERE o.status = 'DELIVERED'),0)::text AS avg_delivery_minutes
         FROM service_zones sz
         LEFT JOIN cities c ON c.id = sz.city_id
         LEFT JOIN merchant_locations ml ON ST_Contains(sz.boundary, ml.location::geometry)
         LEFT JOIN orders o ON o.merchant_location_id = ml.id AND o.created_at >= $1 AND o.created_at < $2
           ${merchantFilter} ${categoryFilter}
         WHERE 1=1 ${zoneFilter} ${cityFilter}
         GROUP BY sz.id ORDER BY orders DESC LIMIT 50`,
        [from, to]
      ),
      this.database.query(
        `SELECT sc.slug, sc.display_name,
                count(o.id)::int AS orders,
                COALESCE(sum(o.total_minor) FILTER (WHERE o.status NOT IN ('CANCELLED','FAILED')),0)::text AS gmv
         FROM service_categories sc
         LEFT JOIN merchants m ON m.service_category_slug = sc.slug
         LEFT JOIN orders o ON o.merchant_id = m.id AND o.created_at >= $1 AND o.created_at < $2
           ${merchantFilter}
         WHERE 1=1 ${categoryFilter}
         GROUP BY sc.slug, sc.display_name ORDER BY orders DESC LIMIT 50`,
        [from, to]
      )
    ]);

    const kpi = kpiResult.rows[0];
    const orders = kpi?.orders ?? 0;
    const cancelled = kpi?.cancelled ?? 0;

    return {
      from: from.toISOString(),
      to: to.toISOString(),
      filters,
      ordersTotal: orders,
      gmvMinor: Number(kpi?.gmv ?? 0),
      delivered: kpi?.delivered ?? 0,
      cancelled,
      cancellationRate: orders > 0 ? Math.round((cancelled / orders) * 10000) / 10000 : 0,
      avgDeliveryMinutes: Math.round(Number(kpi?.avg_delivery_minutes ?? 0) * 10) / 10,
      newUsers: kpi?.new_users ?? 0,
      zonePerformance: zoneResult.rows.map(r => ({
        zoneId: r.id as string,
        zoneName: r.display_name as string,
        orders: r.orders as number,
        gmvMinor: Number(r.gmv),
        avgDeliveryMinutes: Math.round(Number(r.avg_delivery_minutes) * 10) / 10
      })),
      categoryPerformance: categoryResult.rows.map(r => ({
        categorySlug: r.slug as string,
        categoryName: r.display_name as string,
        orders: r.orders as number,
        gmvMinor: Number(r.gmv)
      }))
    };
  }

  async merchants(status: string | undefined, limit: number, offset: number) {
    const result = await this.database.query(
      `SELECT m.id, m.slug, m.display_name, m.logo_url, m.cover_image_url, m.status, m.rating_average, m.rating_count, m.created_at,
              (SELECT count(*)::int FROM orders o WHERE o.merchant_id = m.id) AS order_count,
              (SELECT u.phone_e164 FROM merchant_members mm JOIN users u ON u.id = mm.user_id WHERE mm.merchant_id = m.id AND mm.role = 'owner' LIMIT 1) AS owner_phone,
              m.rejection_reason, m.suspension_reason,
              (SELECT count(*)::int FROM merchant_documents d WHERE d.merchant_id = m.id AND d.status = 'pending') AS pending_documents
       FROM merchants m WHERE ($1::text IS NULL OR m.status = $1) ORDER BY m.created_at DESC LIMIT $2 OFFSET $3`,
      [status ?? null, limit, offset]
    );
    return {
      items: result.rows.map((row) => ({
        id: row.id as string, slug: row.slug as string, displayName: row.display_name as string, status: row.status as string,
        logoUrl: (row.logo_url as string | null) ?? null, coverImageUrl: (row.cover_image_url as string | null) ?? null,
        rating: Number(row.rating_average), ratingCount: row.rating_count as number, orderCount: row.order_count as number,
        ownerPhone: row.owner_phone as string | null, createdAt: (row.created_at as Date).toISOString(),
        rejectionReason: row.rejection_reason as string | null, suspensionReason: row.suspension_reason as string | null,
        pendingDocuments: row.pending_documents as number
      }))
    };
  }

  async orders(status: string | undefined, limit: number, offset: number) {
    const result = await this.database.query(
      `SELECT o.id, o.order_number, o.status, o.payment_status, o.fulfillment_type, o.total_minor, o.currency, o.created_at, o.delivered_at,
              o.delivery_address_snapshot, o.merchant_name_snapshot,
              COALESCE(o.merchant_name_snapshot, m.display_name) AS merchant_name,
              ml.name AS merchant_location_name, ml.address_line AS merchant_address, ST_Y(ml.location::geometry)::float8 AS merchant_lat, ST_X(ml.location::geometry)::float8 AS merchant_lng,
              u.id AS customer_user_id, u.phone_e164 AS customer_phone, u.display_name AS customer_name,
              ca.display_name AS courier_name, ca.phone_e164 AS courier_phone, da.courier_user_id, da.status AS assignment_status,
              da.accepted_at, da.arrived_at, da.picked_up_at, da.delivered_at AS assignment_delivered_at,
              (SELECT oi.display_name FROM order_items oi WHERE oi.order_id = o.id ORDER BY oi.created_at ASC LIMIT 1) AS first_item_name,
              (SELECT oi.image_url FROM order_items oi WHERE oi.order_id = o.id AND oi.image_url IS NOT NULL ORDER BY oi.created_at ASC LIMIT 1) AS first_item_image,
              (SELECT count(*)::int FROM order_items oi WHERE oi.order_id = o.id) AS item_count
       FROM orders o
       JOIN merchants m ON m.id = o.merchant_id
       JOIN users u ON u.id = o.user_id
       LEFT JOIN LATERAL (
         SELECT ml.id, ml.name, ml.address_line, ml.location
         FROM merchant_locations ml WHERE ml.merchant_id = o.merchant_id AND ml.is_active = true
         ORDER BY ml.created_at ASC LIMIT 1
       ) ml ON true
       LEFT JOIN LATERAL (
         SELECT da.courier_user_id, da.status, da.accepted_at, da.arrived_at, da.picked_up_at, da.delivered_at
         FROM delivery_assignments da
         WHERE da.order_id = o.id AND da.status NOT IN ('cancelled','failed','rejected')
         ORDER BY da.created_at DESC LIMIT 1
       ) da ON true
       LEFT JOIN users ca ON ca.id = da.courier_user_id
       WHERE ($1::text IS NULL OR o.status = $1)
       ORDER BY o.created_at DESC LIMIT $2 OFFSET $3`,
      [status ?? null, limit, offset]
    );
    return {
      items: result.rows.map((row) => ({
        id: row.id as string,
        orderNumber: row.order_number as string,
        status: row.status as string,
        paymentStatus: row.payment_status as string,
        fulfillmentType: row.fulfillment_type as string,
        totalMinor: Number(row.total_minor),
        currency: row.currency as string,
        merchantName: row.merchant_name as string,
        merchantLocationName: row.merchant_location_name as string | null,
        merchantAddress: row.merchant_address as string | null,
        merchantLatitude: row.merchant_lat === null ? null : Number(row.merchant_lat),
        merchantLongitude: row.merchant_lng === null ? null : Number(row.merchant_lng),
        customer: {
          userId: row.customer_user_id as string,
          name: (row.customer_name as string | null) ?? (row.customer_phone as string | null) ?? "Customer",
          phone: row.customer_phone as string | null,
          type: "customer" as const
        },
        customerPhone: row.customer_phone as string | null,
        courier: row.courier_user_id ? {
          userId: row.courier_user_id as string,
          name: (row.courier_name as string | null) ?? (row.courier_phone as string | null) ?? "Courier",
          phone: row.courier_phone as string | null,
          type: "courier" as const,
          assignmentStatus: row.assignment_status as string | null,
          acceptedAt: (row.accepted_at as Date | null)?.toISOString() ?? null,
          arrivedAt: (row.arrived_at as Date | null)?.toISOString() ?? null,
          pickedUpAt: (row.picked_up_at as Date | null)?.toISOString() ?? null,
          deliveredAt: (row.assignment_delivered_at as Date | null)?.toISOString() ?? null
        } : null,
        courierPhone: row.courier_phone as string | null,
        orderName: (row.first_item_name as string | null) ?? row.order_number as string,
        orderPhoto: row.first_item_image as string | null,
        itemCount: Number(row.item_count ?? 0),
        deliveryAddress: row.delivery_address_snapshot as Record<string, unknown> | null,
        createdAt: (row.created_at as Date).toISOString(),
        deliveredAt: (row.delivered_at as Date | null)?.toISOString() ?? null
      }))
    };
  }

  async orderDetail(orderId: string) {
    const result = await this.database.query(
      `SELECT o.id, o.order_number, o.status, o.payment_status, o.fulfillment_type, o.total_minor, o.items_subtotal_minor AS subtotal_minor,
              o.delivery_fee_minor, o.service_fee_minor, o.discount_minor, o.tip_minor, o.currency,
              o.created_at, o.delivered_at, o.cancelled_at, o.delivery_instructions, o.delivery_address_snapshot,
              o.merchant_name_snapshot, o.scheduled_for,
              COALESCE(o.merchant_name_snapshot, m.display_name) AS merchant_name, m.id AS merchant_id, m.logo_url AS merchant_logo_url,
              ml.name AS merchant_location_name, ml.address_line AS merchant_address, ml.contact_phone_e164 AS merchant_phone,
              ST_Y(ml.location::geometry)::float8 AS merchant_lat, ST_X(ml.location::geometry)::float8 AS merchant_lng,
              u.id AS customer_user_id, u.phone_e164 AS customer_phone, u.display_name AS customer_name, u.avatar_url AS customer_avatar,
              da.id AS assignment_id, da.status AS assignment_status, da.courier_user_id,
              cu.display_name AS courier_name, cu.phone_e164 AS courier_phone, COALESCE(cu.avatar_url, cp.avatar_url) AS courier_avatar,
              cp.vehicle_type AS courier_vehicle, cp.rating_average AS courier_rating,
              da.accepted_at, da.arrived_at, da.picked_up_at, da.delivered_at AS assignment_delivered_at, da.cancelled_at AS assignment_cancelled_at,
              ST_Y(ca.last_location::geometry)::float8 AS courier_lat, ST_X(ca.last_location::geometry)::float8 AS courier_lng, ca.last_seen_at AS courier_last_seen_at
       FROM orders o
       JOIN merchants m ON m.id = o.merchant_id
       JOIN users u ON u.id = o.user_id
       LEFT JOIN LATERAL (
         SELECT ml.id, ml.name, ml.address_line, ml.contact_phone_e164, ml.location
         FROM merchant_locations ml WHERE ml.merchant_id = o.merchant_id
         ORDER BY ml.is_active DESC, ml.created_at ASC LIMIT 1
       ) ml ON true
       LEFT JOIN LATERAL (
         SELECT * FROM delivery_assignments da
         WHERE da.order_id = o.id
         ORDER BY da.created_at DESC LIMIT 1
       ) da ON true
       LEFT JOIN users cu ON cu.id = da.courier_user_id
       LEFT JOIN courier_profiles cp ON cp.user_id = da.courier_user_id
       LEFT JOIN courier_availability ca ON ca.courier_user_id = da.courier_user_id
       WHERE o.id = $1`,
      [orderId]
    );
    const row = result.rows[0] as Record<string, unknown> | undefined;
    if (!row) throw new NotFoundException("Order not found.");
    const [items, events] = await Promise.all([
      this.database.query(
        `SELECT oi.id, oi.display_name, oi.quantity, oi.unit_price_minor, oi.line_total_minor, p.image_url, oi.options
         FROM order_items oi
         LEFT JOIN products p ON p.id = oi.product_id
         WHERE oi.order_id = $1
         ORDER BY oi.display_name ASC, oi.id ASC`,
        [orderId]
      ),
      this.database.query(
        `SELECT to_status, created_at, metadata FROM order_status_events WHERE order_id = $1 ORDER BY created_at ASC`,
        [orderId]
      )
    ]);
    return {
      id: row.id,
      orderNumber: row.order_number,
      status: row.status,
      paymentStatus: row.payment_status,
      fulfillmentType: row.fulfillment_type,
      currency: row.currency,
      totals: {
        subtotalMinor: Number(row.subtotal_minor ?? 0),
        deliveryFeeMinor: Number(row.delivery_fee_minor ?? 0),
        serviceFeeMinor: Number(row.service_fee_minor ?? 0),
        discountMinor: Number(row.discount_minor ?? 0),
        tipMinor: Number(row.tip_minor ?? 0),
        totalMinor: Number(row.total_minor ?? 0),
        currency: row.currency
      },
      merchant: {
        id: row.merchant_id,
        name: row.merchant_name,
        logoUrl: (row.merchant_logo_url as string | null) ?? null,
        locationName: row.merchant_location_name ?? null,
        addressLine: row.merchant_address ?? null,
        phone: row.merchant_phone ?? null,
        latitude: row.merchant_lat === null || row.merchant_lat === undefined ? null : Number(row.merchant_lat),
        longitude: row.merchant_lng === null || row.merchant_lng === undefined ? null : Number(row.merchant_lng),
        type: "merchant" as const
      },
      customer: {
        userId: row.customer_user_id,
        name: (row.customer_name as string | null) ?? (row.customer_phone as string | null) ?? "Customer",
        phone: row.customer_phone ?? null,
        avatarUrl: row.customer_avatar ?? null,
        type: "customer" as const
      },
      courier: row.courier_user_id ? {
        userId: row.courier_user_id,
        name: (row.courier_name as string | null) ?? (row.courier_phone as string | null) ?? "Courier",
        phone: row.courier_phone ?? null,
        avatarUrl: row.courier_avatar ?? null,
        vehicleType: row.courier_vehicle ?? null,
        rating: row.courier_rating === null || row.courier_rating === undefined ? null : Number(row.courier_rating),
        type: "courier" as const,
        assignmentId: row.assignment_id ?? null,
        assignmentStatus: row.assignment_status ?? null,
        acceptedAt: (row.accepted_at as Date | null)?.toISOString() ?? null,
        arrivedAt: (row.arrived_at as Date | null)?.toISOString() ?? null,
        pickedUpAt: (row.picked_up_at as Date | null)?.toISOString() ?? null,
        deliveredAt: (row.assignment_delivered_at as Date | null)?.toISOString() ?? null,
        failedAt: null,
        cancelledAt: (row.assignment_cancelled_at as Date | null)?.toISOString() ?? null,
        location: row.courier_lat === null || row.courier_lat === undefined || row.courier_lng === null || row.courier_lng === undefined
          ? null
          : { latitude: Number(row.courier_lat), longitude: Number(row.courier_lng), lastSeenAt: (row.courier_last_seen_at as Date | null)?.toISOString() ?? null }
      } : null,
      deliveryAddress: row.delivery_address_snapshot ?? null,
      deliveryInstructions: row.delivery_instructions ?? null,
      scheduledFor: (row.scheduled_for as Date | null)?.toISOString() ?? null,
      items: items.rows.map((item) => ({
        id: item.id,
        displayName: item.display_name,
        quantity: Number(item.quantity),
        unitPriceMinor: Number(item.unit_price_minor),
        lineTotalMinor: Number(item.line_total_minor),
        imageUrl: item.image_url ?? null,
        options: item.options ?? null
      })),
      timeline: events.rows.map((event) => ({
        status: event.to_status,
        at: (event.created_at as Date).toISOString(),
        note: (event.metadata as { note?: string } | null)?.note ?? null
      })),
      createdAt: (row.created_at as Date).toISOString(),
      deliveredAt: (row.delivered_at as Date | null)?.toISOString() ?? null,
      cancelledAt: (row.cancelled_at as Date | null)?.toISOString() ?? null
    };
  }

  async setMerchantStatus(actorUserId: string, merchantId: string, status: "active" | "suspended" | "closed", reason: string | null, requestId: string | null) {
    const normalizedReason = reason?.trim() || null;
    if ((status === "closed" || status === "suspended") && !normalizedReason) {
      throw new BadRequestException("A reason is required for this merchant status change.");
    }
    const result = await this.database.query(
      `UPDATE merchants SET status = $2,
              rejection_reason = CASE WHEN $2 = 'closed' THEN $3 ELSE NULL END,
              suspension_reason = CASE WHEN $2 = 'suspended' THEN $3 ELSE NULL END,
              updated_at = now()
       WHERE id = $1 RETURNING id, business_kind`,
      [merchantId, status, normalizedReason]
    );
    const row = result.rows[0] as { id: string; business_kind: string } | undefined;
    if (!row) throw new NotFoundException("Merchant not found.");
    const appStatus = status === "active" ? "approved" : status === "closed" ? "rejected" : "under_review";
    await this.database.query(
      `UPDATE business_applications SET status = $2, review_notes = CASE WHEN $2='under_review' THEN COALESCE($3, review_notes) ELSE review_notes END,
              rejection_reason = CASE WHEN $2='rejected' THEN COALESCE($3, rejection_reason) ELSE rejection_reason END,
              reviewed_by = $4, reviewed_at = now(), updated_at = now()
       WHERE merchant_id = $1 AND status IN ('submitted','under_review','approved')`,
      [merchantId, appStatus, normalizedReason, actorUserId]
    ).catch(() => undefined);
    await this.database.query(
      `INSERT INTO business_applications (applicant_user_id, application_type, merchant_id, requested_business_kind, status, rejection_reason, review_notes, reviewed_by, submitted_at, reviewed_at)
       SELECT COALESCE((SELECT user_id FROM merchant_members WHERE merchant_id = $1 ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END, created_at LIMIT 1), $4),
              'merchant', $1, $2, $3, $5, $6, $4, now(), now()
       WHERE NOT EXISTS (SELECT 1 FROM business_applications WHERE merchant_id = $1)`,
      [merchantId, row.business_kind, appStatus, actorUserId, status === "closed" ? normalizedReason : null, status === "suspended" ? normalizedReason : null]
    ).catch(() => undefined);
    await this.audit.record({ actorUserId, action: `admin.merchant_${status}`, entityType: "merchant", entityId: merchantId, requestId, metadata: { reason: normalizedReason } });
    return { merchantId, status, rejectionReason: status === "closed" ? normalizedReason : null, suspensionReason: status === "suspended" ? normalizedReason : null };
  }

  async merchantDocuments(merchantId: string) {
    const result = await this.database.query(
      `SELECT id, merchant_id, document_type, storage_key, status, review_notes, reviewed_at, created_at
       FROM merchant_documents WHERE merchant_id = $1 ORDER BY created_at DESC`,
      [merchantId]
    );
    return { items: result.rows.map((row) => ({
      id: row.id as string, merchantId: row.merchant_id as string, documentType: row.document_type as string,
      storageKey: row.storage_key as string, status: row.status as string, reviewNotes: row.review_notes as string | null,
      reviewedAt: (row.reviewed_at as Date | null)?.toISOString() ?? null, createdAt: (row.created_at as Date).toISOString()
    })) };
  }

  async reviewMerchantDocument(actorUserId: string, documentId: string, status: "approved" | "rejected", notes: string | null, requestId: string | null) {
    const normalizedNotes = notes?.trim() || null;
    if (status === "rejected" && !normalizedNotes) {
      throw new BadRequestException("A reason is required when rejecting a merchant document.");
    }
    const result = await this.database.query(
      "UPDATE merchant_documents SET status = $2, review_notes = $3, reviewed_by = $4, reviewed_at = now() WHERE id = $1 RETURNING merchant_id",
      [documentId, status, normalizedNotes, actorUserId]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Document not found.");
    await this.audit.record({ actorUserId, action: `admin.merchant_document_${status}`, entityType: "merchant_document", entityId: documentId, requestId, metadata: { merchantId: row.merchant_id as string, notes: normalizedNotes } });
    return { documentId, status };
  }

  async couriers(status: string | undefined, limit: number, offset: number) {
    const result = await this.database.query(
      `SELECT cp.user_id, cp.status, cp.full_name, cp.vehicle_type, cp.vehicle_plate, cp.rating_average, cp.completed_deliveries,
              cp.rejection_reason, cp.created_at, u.phone_e164, COALESCE(u.avatar_url, cp.avatar_url) AS avatar_url, ca.is_online,
              (SELECT count(*)::int FROM courier_documents d WHERE d.courier_user_id = cp.user_id AND d.status = 'pending') AS pending_documents
       FROM courier_profiles cp JOIN users u ON u.id = cp.user_id
       LEFT JOIN courier_availability ca ON ca.courier_user_id = cp.user_id
       WHERE ($1::text IS NULL OR cp.status = $1) ORDER BY cp.created_at DESC LIMIT $2 OFFSET $3`,
      [status ?? null, limit, offset]
    );
    return {
      items: result.rows.map((row) => ({
        userId: row.user_id as string, status: row.status as string, fullName: row.full_name,
        phoneE164: row.phone_e164, avatarUrl: (row.avatar_url as string | null) ?? null, vehicleType: row.vehicle_type, vehiclePlate: row.vehicle_plate,
        rating: Number(row.rating_average), completedDeliveries: row.completed_deliveries as number,
        rejectionReason: row.rejection_reason, isOnline: row.is_online ?? false,
        pendingDocuments: row.pending_documents as number, createdAt: (row.created_at as Date).toISOString()
      }))
    };
  }

  async reviewCourier(actorUserId: string, courierUserId: string, decision: "approve" | "reject" | "suspend" | "reactivate", reason: string | null, requestId: string | null) {
    const normalizedReason = reason?.trim() || null;
    if ((decision === "reject" || decision === "suspend") && !normalizedReason) {
      throw new BadRequestException("A reason is required for this courier decision.");
    }
    const status = decision === "approve" || decision === "reactivate" ? "approved" : decision === "reject" ? "rejected" : "suspended";
    const profile = await this.database.query<{ status: string }>("SELECT status FROM courier_profiles WHERE user_id = $1", [courierUserId]);
    const fromStatus = profile.rows[0]?.status ?? null;
    if (!profile.rows[0]) throw new NotFoundException("Courier not found.");
    const result = await this.database.query(
      `UPDATE courier_profiles SET status = $2, rejection_reason = $3, last_decision_reason = $4,
              approved_by = CASE WHEN $2 = 'approved' THEN $5 ELSE approved_by END,
              approved_at = CASE WHEN $2 = 'approved' AND approved_at IS NULL THEN now() ELSE approved_at END,
              suspended_at = CASE WHEN $2 = 'suspended' THEN now() ELSE suspended_at END,
              reactivated_at = CASE WHEN $2 = 'approved' AND $6 = 'reactivate' THEN now() ELSE reactivated_at END,
              updated_at = now()
       WHERE user_id = $1`,
      [courierUserId, status, decision === "approve" || decision === "reactivate" ? null : normalizedReason, normalizedReason, actorUserId, decision]
    );
    if (result.rowCount === 0) throw new NotFoundException("Courier not found.");
    if (status !== "approved") {
      await this.database.query("UPDATE courier_availability SET is_online = false, accepting_offers = false WHERE courier_user_id = $1", [courierUserId]);
      await this.redis?.del(courierAvailabilityKey(courierUserId));
    }
    await this.database.query("INSERT INTO courier_verification_events (courier_user_id, actor_user_id, from_status, to_status, reason, metadata) VALUES ($1,$2,$3,$4,$5,$6)", [courierUserId, actorUserId, fromStatus, status, normalizedReason, JSON.stringify({ decision })]);
    await this.audit.record({ actorUserId, action: `admin.courier_${status}`, entityType: "courier", entityId: courierUserId, requestId, metadata: { reason: normalizedReason, decision } });
    await this.notifications.create({ userId: courierUserId, type: `courier.${status}`, title: `Courier account ${status}`, body: normalizedReason ? `Your courier account was ${status}: ${normalizedReason}` : `Your courier account was ${status}.`, data: { status, reason: normalizedReason } });
    return { courierUserId, status };
  }

  async courierDocuments(courierUserId: string) {
    const result = await this.database.query(
      "SELECT id, document_type, storage_key, status, review_notes, reviewed_at, created_at FROM courier_documents WHERE courier_user_id = $1 ORDER BY created_at DESC",
      [courierUserId]
    );
    return { items: result.rows };
  }

  async reviewDocument(actorUserId: string, documentId: string, status: "approved" | "rejected", notes: string | null, requestId: string | null) {
    const normalizedNotes = notes?.trim() || null;
    if (status === "rejected" && !normalizedNotes) {
      throw new BadRequestException("A reason is required when rejecting a courier document.");
    }
    const result = await this.database.query(
      "UPDATE courier_documents SET status = $2, review_notes = $3, reviewed_by = $4, reviewed_at = now() WHERE id = $1 RETURNING courier_user_id, document_type",
      [documentId, status, normalizedNotes, actorUserId]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Document not found.");
    await this.database.query("INSERT INTO courier_verification_events (courier_user_id, document_id, actor_user_id, from_status, to_status, reason, metadata) VALUES ($1,$2,$3,'pending',$4,$5,$6)", [row.courier_user_id, documentId, actorUserId, status, normalizedNotes, JSON.stringify({ documentType: row.document_type })]);
    await this.audit.record({ actorUserId, action: `admin.document_${status}`, entityType: "courier_document", entityId: documentId, requestId, metadata: { courierUserId: row.courier_user_id, notes: normalizedNotes } });
    await this.notifications.create({ userId: row.courier_user_id, type: `courier.document_${status}`, title: `Document ${status}`, body: normalizedNotes ? `Your ${String(row.document_type).replaceAll("_", " ")} was ${status}: ${normalizedNotes}` : `Your ${String(row.document_type).replaceAll("_", " ")} was ${status}.`, data: { documentId, status, notes: normalizedNotes } });
    return { documentId, status };
  }

  async courierDocumentFile(actorUserId: string, documentId: string, roles: readonly string[]) {
    const result = await this.database.query<{ id: string; courier_user_id: string; storage_key: string; storage_provider: string | null; content_type: string | null; original_name: string | null }>(
      "SELECT id, courier_user_id, storage_key, storage_provider, content_type, original_name FROM courier_documents WHERE id = $1",
      [documentId]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Document not found.");
    const isAdmin = roles.includes("admin") || roles.includes("operations") || roles.includes("support");
    if (!isAdmin) throw new ForbiddenException("You cannot access this document.");
    const file = await this.storage.read(row.storage_key, row.storage_provider, row.storage_key.startsWith("http") ? row.storage_key : null);
    await this.audit.record({ actorUserId, action: "admin.courier_document_downloaded", entityType: "courier_document", entityId: documentId, requestId: null, metadata: { courierUserId: row.courier_user_id } });
    return { id: row.id, courierUserId: row.courier_user_id, fileName: row.original_name, contentType: row.content_type ?? "application/octet-stream", dataBase64: file.toString("base64") };
  }
  async users(search: string | undefined, limit: number, offset: number) {
    const result = await this.database.query(
      `SELECT u.id, u.phone_e164, u.email, u.display_name, u.avatar_url, u.account_status, u.created_at,
              COALESCE(jsonb_agg(DISTINCT ura.role) FILTER (WHERE ura.role IS NOT NULL),'[]'::jsonb) AS roles
       FROM users u LEFT JOIN user_role_assignments ura ON ura.user_id = u.id
       WHERE ($1::text IS NULL OR u.phone_e164 ILIKE '%' || $1 || '%' OR u.email ILIKE '%' || $1 || '%' OR u.display_name ILIKE '%' || $1 || '%')
       GROUP BY u.id ORDER BY u.created_at DESC LIMIT $2 OFFSET $3`,
      [search ?? null, limit, offset]
    );
    return {
      items: result.rows.map((row) => ({
        id: row.id as string, phoneE164: row.phone_e164, email: row.email, displayName: row.display_name,
        avatarUrl: (row.avatar_url as string | null) ?? null,
        accountStatus: row.account_status, roles: row.roles, createdAt: (row.created_at as Date).toISOString()
      }))
    };
  }

  async setUserRoles(actorUserId: string, userId: string, roles: readonly string[], requestId: string | null) {
    await this.database.withTransaction(async (client) => {
      await client.query("DELETE FROM user_role_assignments WHERE user_id = $1", [userId]);
      for (const role of roles) {
        await client.query("INSERT INTO user_role_assignments (user_id, role, granted_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [userId, role, actorUserId]);
      }
    });
    await this.audit.record({ actorUserId, action: "admin.user_roles_updated", entityType: "user", entityId: userId, requestId, metadata: { roles } });
    return { userId, roles };
  }

  async setUserStatus(actorUserId: string, userId: string, accountStatus: string, requestId: string | null) {
    const result = await this.database.query("UPDATE users SET account_status = $2, updated_at = now() WHERE id = $1", [userId, accountStatus]);
    if (result.rowCount === 0) throw new NotFoundException("User not found.");
    if (accountStatus !== "active") await this.database.query("UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [userId]);
    await this.audit.record({ actorUserId, action: "admin.user_status_updated", entityType: "user", entityId: userId, requestId, metadata: { accountStatus } });
    return { userId, accountStatus };
  }

  async operators(limit: number, offset: number) {
    const result = await this.database.query(
      `SELECT u.id, u.phone_e164, u.display_name, u.account_status, u.created_at,
              COALESCE(jsonb_agg(DISTINCT ura.role) FILTER (WHERE ura.role IS NOT NULL),'[]'::jsonb) AS roles,
              (SELECT count(*)::int FROM user_sessions s WHERE s.user_id = u.id AND s.revoked_at IS NULL AND s.expires_at > now()) AS active_sessions
       FROM users u JOIN user_role_assignments ura ON ura.user_id = u.id
       WHERE ura.role IN ('admin','support','operations','finance','business_admin')
       GROUP BY u.id ORDER BY u.created_at DESC LIMIT $1 OFFSET $2`,
      [limit, offset]
    );
    return { items: result.rows.map(row => ({
      id: row.id as string, phoneE164: row.phone_e164 as string, displayName: row.display_name as string | null,
      accountStatus: row.account_status as string, roles: row.roles as string[],
      activeSessions: row.active_sessions as number, createdAt: (row.created_at as Date).toISOString()
    })) };
  }

  async createOperator(actorUserId: string, input: { phoneE164: string; displayName?: string; roles: string[] }, reqId: string | null) {
    const userResult = await this.database.query<{ id: string }>(
      "SELECT id FROM users WHERE phone_e164 = $1", [input.phoneE164]
    );
    const userId = userResult.rows[0]?.id;
    if (!userId) throw new NotFoundException("User not found. Ask the staff member to create an account first.");
    if (input.displayName) {
      await this.database.query("UPDATE users SET display_name = $2 WHERE id = $1", [userId, input.displayName]);
    }
    await this.database.withTransaction(async (client) => {
      await client.query("DELETE FROM user_role_assignments WHERE user_id = $1 AND role IN ('admin','support','operations','finance','business_admin')", [userId]);
      for (const role of input.roles) {
        await client.query("INSERT INTO user_role_assignments (user_id, role, granted_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [userId, role, actorUserId]);
      }
    });
    await this.audit.record({ actorUserId, action: "admin.operator_created", entityType: "user", entityId: userId, requestId: reqId, metadata: { roles: input.roles } });
    return { userId, roles: input.roles };
  }

  async revokeOperatorSessions(actorUserId: string, userId: string, reqId: string | null) {
    const result = await this.database.query(
      "UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL RETURNING id", [userId]
    );
    await this.audit.record({ actorUserId, action: "admin.sessions_revoked", entityType: "user", entityId: userId, requestId: reqId, metadata: { sessionsRevoked: result.rowCount } });
    return { userId, sessionsRevoked: result.rowCount ?? 0 };
  }

  async auditLog(limit: number, offset: number, entityType: string | undefined) {
    const result = await this.database.query(
      `SELECT id, actor_user_id, action, entity_type, entity_id, request_id, metadata, created_at
       FROM audit_log WHERE ($3::text IS NULL OR entity_type = $3) ORDER BY created_at DESC LIMIT $1 OFFSET $2`,
      [limit, offset, entityType ?? null]
    );
    return {
      items: result.rows.map((row) => ({
        id: row.id as string, actorUserId: row.actor_user_id, action: row.action as string, entityType: row.entity_type as string,
        entityId: row.entity_id, requestId: row.request_id, metadata: row.metadata, createdAt: (row.created_at as Date).toISOString()
      }))
    };
  }

  async businessApplications(status: string | undefined, limit: number, offset: number) {
    const result = await this.database.query(
      `SELECT ba.id, ba.application_type, ba.status, ba.requested_business_kind, ba.submitted_data, ba.review_notes,
              ba.rejection_reason, ba.submitted_at, ba.reviewed_at, ba.created_at,
              COALESCE(m.display_name, business_account.display_name) AS subject_name,
              COALESCE(applicant.phone_e164, account_owner.phone_e164) AS applicant_phone
       FROM business_applications ba
       LEFT JOIN merchants m ON m.id = ba.merchant_id
       LEFT JOIN business_accounts business_account ON business_account.id = ba.business_account_id
       LEFT JOIN users applicant ON applicant.id = ba.applicant_user_id
       LEFT JOIN users account_owner ON account_owner.id = business_account.created_by
       WHERE ($1::text IS NULL OR ba.status = $1)
       ORDER BY ba.created_at DESC LIMIT $2 OFFSET $3`,
      [status ?? null, limit, offset]
    );
    return {
      items: result.rows.map((row) => ({
        id: row.id as string, applicationType: row.application_type as string, status: row.status as string,
        requestedBusinessKind: row.requested_business_kind as string, subjectName: row.subject_name as string | null,
        applicantPhone: row.applicant_phone as string | null, submittedData: row.submitted_data, reviewNotes: row.review_notes as string | null,
        rejectionReason: row.rejection_reason as string | null, submittedAt: (row.submitted_at as Date | null)?.toISOString() ?? null,
        reviewedAt: (row.reviewed_at as Date | null)?.toISOString() ?? null, createdAt: (row.created_at as Date).toISOString()
      }))
    };
  }

  async reviewBusinessApplication(
    actorUserId: string,
    applicationId: string,
    status: "under_review" | "approved" | "rejected",
    notes: string | null,
    rejectionReason: string | null,
    requestId: string | null
  ) {
    const existing = await this.database.query<{
      application_type: string; merchant_id: string | null; business_account_id: string | null; status: string;
    }>(
      `SELECT application_type, merchant_id, business_account_id, status FROM business_applications WHERE id = $1 FOR UPDATE`,
      [applicationId]
    );
    const application = existing.rows[0];
    if (!application) throw new NotFoundException("Business application not found.");
    const reason = status === "rejected" ? rejectionReason ?? "Application rejected by operator." : null;
    const updated = await this.database.query(
      `UPDATE business_applications SET status = $2, review_notes = CASE WHEN $3::boolean THEN $4 ELSE review_notes END,
              rejection_reason = $5, reviewed_by = $6, reviewed_at = now(), updated_at = now()
       WHERE id = $1 RETURNING id`,
      [applicationId, status, notes !== null, notes, reason, actorUserId]
    );
    if (!updated.rows[0]) throw new NotFoundException("Business application not found.");
    if (application.application_type === "merchant" && application.merchant_id) {
      const merchantStatus = status === "approved" ? "active" : status === "rejected" ? "closed" : "pending";
      await this.database.query(
        `UPDATE merchants SET status = $2, rejection_reason = $3,
                verification_note = CASE WHEN $4::boolean THEN $5 ELSE verification_note END, updated_at = now()
         WHERE id = $1`,
        [application.merchant_id, merchantStatus, reason, notes !== null, notes]
      );
    } else if (application.application_type === "business_account" && application.business_account_id) {
      const accountStatus = status === "approved" ? "active" : status === "rejected" ? "closed" : "pending";
      await this.database.query(
        `UPDATE business_accounts SET status = $2, approved_by = CASE WHEN $2 = 'active' THEN $3 ELSE approved_by END,
                approved_at = CASE WHEN $2 = 'active' THEN now() ELSE approved_at END, updated_at = now()
         WHERE id = $1`,
        [application.business_account_id, accountStatus, actorUserId]
      );
    }
    await this.audit.record({ actorUserId, action: `admin.business_application_${status}`, entityType: "business_application", entityId: applicationId, requestId, metadata: { from: application.status, rejectionReason: reason } });
    return { applicationId, status, rejectionReason: reason };
  }

  async catalogCategories(status: string | undefined, limit: number, offset: number) {
    const result = await this.database.query(
      `SELECT id, parent_id, slug, display_name, description, icon, image_url, business_kinds, is_active, sort_order, created_at, updated_at
       FROM catalog_categories
       WHERE ($1::text IS NULL OR (CASE WHEN is_active THEN 'active' ELSE 'inactive' END) = $1)
       ORDER BY sort_order, display_name LIMIT $2 OFFSET $3`,
      [status ?? null, limit, offset]
    );
    return {
      items: result.rows.map((row) => ({
        id: row.id as string, parentId: row.parent_id as string | null, slug: row.slug as string,
        displayName: row.display_name as string, description: row.description as string | null,
        icon: row.icon as string | null, imageUrl: row.image_url as string | null,
        businessKinds: (row.business_kinds as string[] | null) ?? [], isActive: row.is_active as boolean,
        sortOrder: row.sort_order as number, createdAt: (row.created_at as Date).toISOString(), updatedAt: (row.updated_at as Date).toISOString()
      }))
    };
  }

  async updateMerchantLocation(actorUserId: string, locationId: string, input: Readonly<{ name?: string; addressLine?: string; latitude?: number; longitude?: number }>, requestId: string | null) {
    const result = await this.database.query<{ id: string }>(
      `UPDATE merchant_locations
       SET name = COALESCE($2, name),
           address_line = COALESCE($3, address_line),
           location = CASE WHEN $4::float8 IS NOT NULL AND $5::float8 IS NOT NULL THEN ST_SetSRID(ST_MakePoint($5, $4), 4326)::geography ELSE location END,
           updated_at = now()
       WHERE id = $1
       RETURNING id`,
      [locationId, input.name?.trim() || null, input.addressLine?.trim() || null, input.latitude ?? null, input.longitude ?? null]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Merchant location not found.");
    await this.audit.record({ actorUserId, action: "admin.merchant_location_updated", entityType: "merchant_location", entityId: locationId, requestId, metadata: { fields: Object.keys(input) } });
    return { id: locationId, updated: true };
  }

  async createCatalogCategory(
    actorUserId: string,
    input: Readonly<{ slug: string; displayName: string; parentId?: string; description?: string; icon?: string; imageUrl?: string; businessKinds?: string[]; sortOrder?: number; isActive?: boolean }>,
    requestId: string | null
  ) {
    const result = await this.database.query<{ id: string }>(
      `INSERT INTO catalog_categories (slug, display_name, parent_id, description, icon, image_url, business_kinds, sort_order, is_active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [input.slug, input.displayName, input.parentId ?? null, input.description ?? null, input.icon ?? null, input.imageUrl ?? null,
        input.businessKinds ?? [], input.sortOrder ?? 0, input.isActive ?? true]
    );
    const row = result.rows[0];
    if (!row) throw new Error("Catalog category create failed.");
    await this.audit.record({ actorUserId, action: "admin.catalog_category_create", entityType: "catalog_category", entityId: row.id, requestId, metadata: { slug: input.slug } });
    return { id: row.id, slug: input.slug };
  }

  async updateCatalogCategory(
    actorUserId: string,
    categoryId: string,
    input: Readonly<{ displayName?: string; parentId?: string | null; description?: string | null; icon?: string | null; imageUrl?: string | null; businessKinds?: string[]; sortOrder?: number; isActive?: boolean }>,
    requestId: string | null
  ) {
    if (input.parentId === categoryId) throw new BadRequestException("A category cannot be its own parent.");
    if (input.parentId) {
      const cycle = await this.database.query<{ hit: boolean }>(
        `WITH RECURSIVE ancestors(id, parent_id) AS (
           SELECT id, parent_id FROM catalog_categories WHERE id = $1
           UNION ALL
           SELECT c.id, c.parent_id FROM catalog_categories c JOIN ancestors a ON c.id = a.parent_id
         ) SELECT EXISTS(SELECT 1 FROM ancestors WHERE id = $2) AS hit`,
        [input.parentId, categoryId]
      );
      if (cycle.rows[0]?.hit) throw new BadRequestException("Category parent would create a cycle.");
    }
    const result = await this.database.query<{ id: string }>(
      `UPDATE catalog_categories SET display_name = COALESCE($2, display_name),
              parent_id = CASE WHEN $3::boolean THEN $4::uuid ELSE parent_id END,
              description = CASE WHEN $5::boolean THEN $6 ELSE description END,
              icon = CASE WHEN $7::boolean THEN $8 ELSE icon END,
              image_url = CASE WHEN $9::boolean THEN $10 ELSE image_url END,
              business_kinds = CASE WHEN $11::boolean THEN $12::text[] ELSE business_kinds END,
              sort_order = COALESCE($13, sort_order), is_active = COALESCE($14, is_active), updated_at = now()
       WHERE id = $1 RETURNING id`,
      [categoryId, input.displayName ?? null, input.parentId !== undefined, input.parentId ?? null,
        input.description !== undefined, input.description ?? null, input.icon !== undefined, input.icon ?? null,
        input.imageUrl !== undefined, input.imageUrl ?? null, input.businessKinds !== undefined, input.businessKinds ?? [],
        input.sortOrder ?? null, input.isActive ?? null]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Catalog category not found.");
    await this.audit.record({ actorUserId, action: "admin.catalog_category_update", entityType: "catalog_category", entityId: categoryId, requestId, metadata: { fields: Object.keys(input) } });
    return { id: categoryId, updated: true };
  }
}

