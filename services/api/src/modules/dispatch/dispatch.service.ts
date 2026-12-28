import { ConflictException, ForbiddenException, GoneException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, Optional } from "@nestjs/common";
import { rankDispatchCandidates, type DispatchCandidate } from "@delivery-app/domain";
import type { PoolClient } from "pg";
import { readRuntimeConfig, type RuntimeConfig } from "../../config/runtime-config.js";
import { DatabaseService } from "../../database/database.service.js";
import { haversineMeters } from "../../geo/distance.js";
import { AuditService } from "../../common/audit.service.js";
import { courierAvailabilityKey } from "../../redis/latest-location.service.js";
import { RedisService } from "../../redis/redis.service.js";
import type { UserRole } from "../auth/auth.types.js";
import { hasMerchantPermission } from "../merchant/merchant.permissions.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { PushService } from "../push/push.service.js";
import { canCourierTakeDeliveryOrder, hasActiveParcelRequest } from "./courier-work.js";
import { canDispatchOrderToCourier } from "./dispatch.policy.js";
import type { CourierSelection, DispatchOfferRecord, SelectableCourier } from "./dispatch.types.js";
import { MapsService } from "../maps/maps.service.js";

const OFFER_SWEEP_INTERVAL_MS = 5_000;
const OFFER_REOFFER_LOOKBACK_MINUTES = 10;

type CandidateRow = {
  user_id: string;
  courier_latitude: number;
  courier_longitude: number;
  pickup_latitude: number;
  pickup_longitude: number;
  active_assignments: string;
  rating: string;
  acceptance_rate: number;
  pending_offers: string;
  capacity_units: number;
};

type PublishedOffer = Readonly<{
  offerId: string;
  assignmentId: string;
  orderId: string;
  courierId: string;
  distanceToPickupMeters: number;
  expiresAt: string;
  latencyMs: number;
}>;

@Injectable()
export class DispatchService implements OnModuleInit, OnModuleDestroy {
  private readonly config: RuntimeConfig;
  private readonly logger = new Logger(DispatchService.name);
  private sweepTimer: NodeJS.Timeout | undefined;
  private sweeping = false;
  private offerTrackingColumns: boolean | null = null;

  constructor(
    private readonly database: DatabaseService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly push?: PushService,
    @Optional() private readonly maps?: MapsService
  ) {
    this.config = readRuntimeConfig();
  }

  onModuleInit(): void {
    this.sweepTimer = setInterval(() => { void this.sweepExpiredOffers(); }, OFFER_SWEEP_INTERVAL_MS);
    this.sweepTimer.unref();
    void this.sweepExpiredOffers();
  }

  onModuleDestroy(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
  }

  private async hasOfferTrackingColumns(client?: PoolClient): Promise<boolean> {
    if (this.offerTrackingColumns !== null) return this.offerTrackingColumns;
    try {
      const sql = `SELECT EXISTS (
           SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'dispatch_offers' AND column_name = 'seen_at'
         ) AS available`;
      const check = client
        ? await client.query<{ available: boolean }>(sql)
        : await this.database.query<{ available: boolean }>(sql);
      this.offerTrackingColumns = check.rows[0]?.available === true;
    } catch {
      this.offerTrackingColumns = false;
    }
    return this.offerTrackingColumns;
  }

  private async publishOfferEvent(status: "sent" | "seen" | "accepted" | "rejected" | "expired", data: Record<string, unknown>, courierId?: string): Promise<void> {
    if (!this.redis) return;
    await this.redis.publish("app:realtime", {
      targetRoles: ["admin", "operations"],
      type: "dispatch.offer.updated",
      data: { status, ...data }
    });
    if (courierId && (status === "sent" || status === "expired")) {
      await this.redis.publish("app:realtime", {
        userId: courierId,
        type: status === "sent" ? "offer.received" : "offer.expired",
        data: { status, ...data }
      });
    }
  }

  private async emitCreatedOffers(offers: readonly PublishedOffer[]): Promise<void> {
    if (offers.length === 0) return;
    await Promise.all(offers.map((offer) => this.publishOfferEvent("sent", {
      offerId: offer.offerId,
      assignmentId: offer.assignmentId,
      orderId: offer.orderId,
      courierId: offer.courierId,
      distanceToPickupMeters: offer.distanceToPickupMeters,
      expiresAt: offer.expiresAt,
      latencyMs: offer.latencyMs
    }, offer.courierId)));
    for (const offer of offers) {
      this.logger.log(`Dispatch offer sent: order=${offer.orderId} offer=${offer.offerId} courier=${offer.courierId} latencyMs=${offer.latencyMs}`);
    }
    void this.push?.flushPending();
  }

  async findCandidates(orderId: string, excludeRecentOffers = false): Promise<DispatchCandidate[]> {
    const radius = this.config.dispatchRadiusMeters;
    const recentExclusion = excludeRecentOffers
      ? `AND NOT EXISTS (
           SELECT 1 FROM dispatch_offers prev
            WHERE prev.order_id = o.id AND prev.courier_user_id = cp.user_id
              AND prev.created_at > now() - make_interval(mins => ${OFFER_REOFFER_LOOKBACK_MINUTES})
         )`
      : "";
    const result = await this.database.query<CandidateRow>(
      `SELECT cp.user_id,
              ST_Y(ca.last_location::geometry) AS courier_latitude,
              ST_X(ca.last_location::geometry) AS courier_longitude,
              ST_Y(ml.location::geometry) AS pickup_latitude,
              ST_X(ml.location::geometry) AS pickup_longitude,
              (SELECT count(*)::text FROM delivery_assignments da WHERE da.courier_user_id = cp.user_id AND da.status IN ('accepted','arrived_pickup','picked_up')) AS active_assignments,
              cp.rating_average::text AS rating,
              COALESCE((SELECT count(*) FILTER (WHERE o.status = 'accepted')::float8 / NULLIF(count(*) FILTER (WHERE o.status IN ('accepted','rejected')), 0)
                        FROM dispatch_offers o WHERE o.courier_user_id = cp.user_id AND o.created_at > now() - interval '30 days'), 0.75) AS acceptance_rate,
              (SELECT count(*)::text FROM dispatch_offers o WHERE o.courier_user_id = cp.user_id AND o.status = 'pending' AND o.expires_at > now()) AS pending_offers,
              cp.capacity_units
       FROM orders o
       JOIN merchant_locations ml ON ml.id = o.merchant_location_id
       JOIN courier_profiles cp ON cp.status = 'approved'
       JOIN courier_availability ca ON ca.courier_user_id = cp.user_id
       WHERE o.id = $1 AND o.fulfillment_type = 'delivery' AND o.status = 'READY_FOR_PICKUP'
         AND ca.is_online = true AND ca.accepting_offers = true AND ca.active_order_id IS NULL
         AND (cp.service_category_slug IS NULL OR cp.service_category_slug = 'courier' OR EXISTS (
           SELECT 1 FROM merchant_service_categories msc
           JOIN service_categories sc ON sc.id = msc.service_category_id
           WHERE msc.merchant_id = o.merchant_id AND sc.slug = cp.service_category_slug AND sc.is_active = true
         ))
         AND ca.last_location IS NOT NULL AND ml.location IS NOT NULL
         AND ST_DWithin(ca.last_location::geography, ml.location::geography, $2)
         ${recentExclusion}
         AND (SELECT count(*) FROM dispatch_offers po WHERE po.courier_user_id = cp.user_id AND po.status = 'pending' AND po.expires_at > now()) < $3
       ORDER BY ST_DistanceSphere(ca.last_location::geometry, ml.location::geometry) ASC
       LIMIT 25`,
      [orderId, radius, this.config.maxPendingOffersPerCourier]
    );
    const baseCandidates = result.rows.map((row) => ({
      courierId: row.user_id,
      courierLatitude: Number(row.courier_latitude),
      courierLongitude: Number(row.courier_longitude),
      pickupLatitude: Number(row.pickup_latitude),
      pickupLongitude: Number(row.pickup_longitude),
      distanceToPickupMeters: haversineMeters(
        { latitude: Number(row.courier_latitude), longitude: Number(row.courier_longitude) },
        { latitude: Number(row.pickup_latitude), longitude: Number(row.pickup_longitude) }
      ),
      activeAssignments: Number(row.active_assignments),
      rating: Number(row.rating),
      acceptanceRate: Number(row.acceptance_rate),
      pendingOffers: Number(row.pending_offers),
      vehicleCapacity: row.capacity_units,
      requiredCapacity: 1,
      isOnline: true,
      isVerified: true
    })).filter((candidate) => candidate.distanceToPickupMeters <= radius);

    // Refine top candidates with map route distance when available (fallback to straight-line).
    const top = baseCandidates.slice(0, 5);
    if (this.maps) {
      await Promise.all(top.map(async (candidate) => {
        try {
          const route = await this.maps!.route({
            locations: [
              { latitude: candidate.courierLatitude, longitude: candidate.courierLongitude },
              { latitude: candidate.pickupLatitude, longitude: candidate.pickupLongitude }
            ],
            profile: "auto",
            alternates: 0,
            language: "en-US"
          });
          const meters = Math.round(route.distanceMeters);
          if (meters > 0) candidate.distanceToPickupMeters = meters;
        } catch {
          // Keep haversine fallback.
        }
      }));
    }
    const candidates = baseCandidates;
    return rankDispatchCandidates(candidates).map((ranked) => {
      const candidate = candidates.find((item) => item.courierId === ranked.courierId);
      return candidate ?? { courierId: ranked.courierId, distanceToPickupMeters: 0, activeAssignments: 0, rating: 0, acceptanceRate: 0, pendingOffers: 0, vehicleCapacity: 1, requiredCapacity: 1, isOnline: true, isVerified: true };
    });
  }

  /** Customers, merchants and operators can see which couriers can take a ready order. */
  async listSelectableCouriers(orderId: string, viewer: Readonly<{ userId: string; roles: readonly UserRole[] }>): Promise<CourierSelection> {
    const order = await this.assertCourierSelectionAccess(orderId, viewer);
    await this.database.withTransaction(async (client) => {
      await this.expireStaleOffers(client, order.id);
    });
    const pending = await this.database.query<{ courier_user_id: string; display_name: string | null; expires_at: Date }>(
      `SELECT o.courier_user_id, COALESCE(u.display_name, cp.full_name) AS display_name, o.expires_at
       FROM dispatch_offers o
       JOIN users u ON u.id = o.courier_user_id
       LEFT JOIN courier_profiles cp ON cp.user_id = o.courier_user_id
       WHERE o.order_id = $1 AND o.status = 'pending' AND o.expires_at > now()
       ORDER BY o.created_at DESC LIMIT 1`,
      [order.id]
    );
    const pendingRow = pending.rows[0];
    const eligible = canDispatchOrderToCourier(order.fulfillment_type, order.status);
    const items = eligible ? await this.listAvailableCouriers(order.id) : [];
    return {
      orderStatus: order.status,
      items,
      pendingRequest: eligible && pendingRow
        ? { courierId: pendingRow.courier_user_id, displayName: pendingRow.display_name, expiresAt: pendingRow.expires_at.toISOString() }
        : null
    };
  }

  /** Ask one chosen courier to take the order. The courier still accepts or declines the offer. */
  async requestCourier(input: Readonly<{
    orderId: string;
    courierId: string;
    actorUserId: string;
    roles: readonly UserRole[];
    requestedAs: "customer" | "merchant" | "operations";
    requestId: string | null;
  }>): Promise<{ assignmentId: string; offerId: string; courierId: string; expiresAt: string }> {
    const order = await this.assertCourierSelectionAccess(input.orderId, { userId: input.actorUserId, roles: input.roles });
    if (!canDispatchOrderToCourier(order.fulfillment_type, order.status)) {
      if (order.fulfillment_type !== "delivery") throw new ConflictException("Pickup orders are collected at the merchant and cannot be assigned to a courier.");
      throw new ConflictException("A courier can be chosen once the order is ready for pickup.");
    }
    const available = await this.listAvailableCouriers(order.id);
    const candidate = available.find((item) => item.courierId === input.courierId);
    if (!candidate) throw new ConflictException("That courier is not available right now. Choose another courier.");
    return this.database.withTransaction(async (client) => {
      const locked = await client.query<{ id: string; order_number: string; status: string; fulfillment_type: string; merchant_id: string; created_at?: Date }>(
        "SELECT id, order_number, status, fulfillment_type, merchant_id, created_at FROM orders WHERE id = $1 FOR UPDATE",
        [order.id]
      );
      const current = locked.rows[0];
      if (!current) throw new NotFoundException("Order not found.");
      if (!canDispatchOrderToCourier(current.fulfillment_type, current.status)) {
        if (current.fulfillment_type !== "delivery") throw new ConflictException("Pickup orders are collected at the merchant and cannot be assigned to a courier.");
        throw new ConflictException("This order is no longer waiting for a courier.");
      }
      await this.expireStaleOffers(client, current.id);
      const active = await client.query(
        "SELECT 1 FROM delivery_assignments WHERE order_id = $1 AND status IN ('offered','accepted','arrived_pickup','picked_up')",
        [current.id]
      );
      if ((active.rowCount ?? 0) > 0) throw new ConflictException("A courier has already been assigned or requested for this order.");
      const courier = await client.query<{ status: string; is_online: boolean; active_order_id: string | null }>(
        `SELECT cp.status, ca.is_online, ca.active_order_id
         FROM courier_profiles cp JOIN courier_availability ca ON ca.courier_user_id = cp.user_id
         WHERE cp.user_id = $1 FOR UPDATE OF cp, ca`,
        [input.courierId]
      );
      const profile = courier.rows[0];
      if (!profile || profile.status !== "approved" || !profile.is_online || profile.active_order_id) {
        throw new ConflictException("That courier is not available right now. Choose another courier.");
      }
      await this.assertCourierServiceScope(client, input.courierId, current.merchant_id);
      if (!canCourierTakeDeliveryOrder(await hasActiveParcelRequest(client, input.courierId))) {
        throw new ConflictException("That courier is completing an active parcel and is not available for a delivery.");
      }
      const assignment = await client.query<{ id: string }>(
        `INSERT INTO delivery_assignments (order_id, courier_user_id, status, distance_to_pickup_meters, estimated_pickup_seconds)
         VALUES ($1, $2, 'offered', $3, $4) RETURNING id`,
        [current.id, input.courierId, Math.round(candidate.distanceToPickupMeters), Math.round(candidate.distanceToPickupMeters / 5)]
      );
      const assignmentId = assignment.rows[0]?.id;
      if (!assignmentId) throw new Error("Delivery assignment creation failed.");
      const expiresAt = new Date(Date.now() + this.config.courierOfferTimeoutSeconds * 1000);
      const latencyMs = current.created_at ? Math.max(0, Date.now() - current.created_at.getTime()) : 0;
      const trackOffer = await this.hasOfferTrackingColumns(client);
      const offer = trackOffer
        ? await client.query<{ id: string }>(
            `INSERT INTO dispatch_offers (assignment_id, order_id, courier_user_id, status, score, distance_to_pickup_meters, expires_at, sent_at, offer_latency_ms)
             VALUES ($1,$2,$3,'pending',0,$4,$5,now(),$6) RETURNING id`,
            [assignmentId, current.id, input.courierId, Math.round(candidate.distanceToPickupMeters), expiresAt, latencyMs]
          )
        : await client.query<{ id: string }>(
            `INSERT INTO dispatch_offers (assignment_id, order_id, courier_user_id, status, score, distance_to_pickup_meters, expires_at)
             VALUES ($1,$2,$3,'pending',0,$4,$5) RETURNING id`,
            [assignmentId, current.id, input.courierId, Math.round(candidate.distanceToPickupMeters), expiresAt]
          );
      const offerId = offer.rows[0]?.id;
      if (!offerId) throw new Error("Dispatch offer creation failed.");
      await this.notifications.create({
        userId: input.courierId,
        type: "offer.received",
        title: "Delivery request",
        body: `You were chosen for order ${current.order_number}. Accept to deliver it.`,
        data: { orderId: current.id, assignmentId, offerId, expiresAt: expiresAt.toISOString() }
      }, client);
      await this.audit.record({
        actorUserId: input.actorUserId,
        action: "dispatch.courier_requested",
        entityType: "order",
        entityId: current.id,
        requestId: input.requestId,
        metadata: { courierId: input.courierId, assignmentId, offerId, requestedAs: input.requestedAs, latencyMs }
      }, client);
      return {
        assignmentId,
        offerId,
        courierId: input.courierId,
        expiresAt: expiresAt.toISOString(),
        distanceToPickupMeters: Math.round(candidate.distanceToPickupMeters),
        orderId: current.id,
        latencyMs
      };
    }).then(async (created) => {
      await this.emitCreatedOffers([created]);
      return { assignmentId: created.assignmentId, offerId: created.offerId, courierId: created.courierId, expiresAt: created.expiresAt };
    });
  }

  private async listAvailableCouriers(orderId: string): Promise<SelectableCourier[]> {
    const result = await this.database.query<{
      user_id: string;
      display_name: string | null;
      vehicle_type: string | null;
      rating_average: string;
      completed_deliveries: number;
      distance_meters: number;
    }>(
      `SELECT cp.user_id,
              COALESCE(u.display_name, cp.full_name) AS display_name,
              cp.vehicle_type, cp.rating_average::text AS rating_average, cp.completed_deliveries,
              ST_DistanceSphere(ca.last_location::geometry, ml.location::geometry)::float8 AS distance_meters
       FROM orders o
       JOIN merchant_locations ml ON ml.id = o.merchant_location_id
       JOIN courier_profiles cp ON cp.status = 'approved'
       JOIN users u ON u.id = cp.user_id
       JOIN courier_availability ca ON ca.courier_user_id = cp.user_id
       WHERE o.id = $1
         AND ca.is_online = true AND ca.accepting_offers = true AND ca.active_order_id IS NULL
         AND (cp.service_category_slug IS NULL OR cp.service_category_slug = 'courier' OR EXISTS (
           SELECT 1 FROM merchant_service_categories msc
           JOIN service_categories sc ON sc.id = msc.service_category_id
           WHERE msc.merchant_id = o.merchant_id AND sc.slug = cp.service_category_slug AND sc.is_active = true
         ))
         AND ca.last_location IS NOT NULL AND ml.location IS NOT NULL
         AND ST_DWithin(ca.last_location::geography, ml.location::geography, $2)
         AND (SELECT count(*) FROM dispatch_offers po WHERE po.courier_user_id = cp.user_id AND po.status = 'pending' AND po.expires_at > now()) < $3
       ORDER BY distance_meters ASC
       LIMIT 50`,
      [orderId, this.config.dispatchRadiusMeters, this.config.maxPendingOffersPerCourier]
    );
    return result.rows.map((row) => {
      const distance = Math.round(Number(row.distance_meters));
      return {
        courierId: row.user_id,
        displayName: row.display_name,
        vehicleType: row.vehicle_type,
        rating: Number(row.rating_average),
        completedDeliveries: Number(row.completed_deliveries),
        distanceToPickupMeters: distance,
        estimatedPickupMinutes: Math.max(1, Math.round(distance / 300))
      };
    });
  }

  private async assertCourierSelectionAccess(
    orderId: string,
    viewer: Readonly<{ userId: string; roles: readonly UserRole[] }>
  ): Promise<{ id: string; status: string; user_id: string; merchant_id: string; fulfillment_type: string }> {
    const result = await this.database.query<{ id: string; status: string; user_id: string; merchant_id: string; fulfillment_type: string }>(
      "SELECT id, status, user_id, merchant_id, fulfillment_type FROM orders WHERE id = $1",
      [orderId]
    );
    const order = result.rows[0];
    if (!order) throw new NotFoundException("Order not found.");
    const isOwner = order.user_id === viewer.userId;
    const isOperations = viewer.roles.includes("admin") || viewer.roles.includes("operations") || viewer.roles.includes("support");
    let isMerchant = false;
    if (!isOwner && !isOperations) {
      const membership = await this.database.query<{ role: string; permissions: string[] }>(
        "SELECT role, permissions FROM merchant_members WHERE merchant_id = $1 AND user_id = $2 AND is_active = true",
        [order.merchant_id, viewer.userId]
      );
      const row = membership.rows[0];
      isMerchant = row !== undefined && hasMerchantPermission(row.role, row.permissions, "orders:manage");
    }
    if (!isOwner && !isMerchant && !isOperations) throw new ForbiddenException("You cannot choose a courier for this order.");
    return order;
  }

  private async expireStaleOffers(client: PoolClient, orderId: string): Promise<void> {
    await client.query(
      `UPDATE dispatch_offers
       SET status = 'expired', responded_at = now()
       WHERE order_id = $1 AND status = 'pending' AND expires_at <= now()`,
      [orderId]
    );
    await this.releaseOrphanedAssignments(client, orderId);
  }

  private async releaseOrphanedAssignments(client: PoolClient, orderId: string): Promise<void> {
    await client.query(
      `UPDATE delivery_assignments da
       SET status = 'cancelled', cancelled_at = now(), cancellation_reason = 'Courier request expired'
       WHERE da.order_id = $1 AND da.status = 'offered'
         AND NOT EXISTS (
           SELECT 1 FROM dispatch_offers o
           WHERE o.assignment_id = da.id AND o.status = 'pending' AND o.expires_at > now()
         )`,
      [orderId]
    );
  }

  async offerOrder(input: Readonly<{ orderId: string; actorUserId: string | null; requestId: string | null; allowExisting?: boolean; excludeRecentOffers?: boolean }>): Promise<{ assignmentId: string; offersCreated: number; candidatesEvaluated: number }> {
    const outcome = await this.database.withTransaction(async (client) => {
      const order = await client.query<{ id: string; status: string; fulfillment_type: string; delivery_fee_minor: string; tip_minor: string; currency: string; user_id: string; created_at?: Date }>(
        "SELECT id, status, fulfillment_type, delivery_fee_minor, tip_minor, currency, user_id, created_at FROM orders WHERE id = $1 FOR UPDATE",
        [input.orderId]
      );
      const row = order.rows[0];
      if (!row) throw new NotFoundException("Order not found.");
      if (!canDispatchOrderToCourier(row.fulfillment_type, row.status)) {
        if (row.fulfillment_type !== "delivery") throw new ConflictException("Pickup orders are collected at the merchant and cannot be dispatched.");
        throw new ConflictException("Only orders that are ready for pickup can be dispatched.");
      }
      await this.expireStaleOffers(client, row.id);
      const active = await client.query<{ id: string }>(
        "SELECT id FROM delivery_assignments WHERE order_id = $1 AND status IN ('offered','accepted','arrived_pickup','picked_up') ORDER BY created_at DESC LIMIT 1",
        [row.id]
      );
      if (active.rows[0]) {
        if (!input.allowExisting) throw new ConflictException("This order already has an active delivery assignment.");
        const offerCount = await client.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM dispatch_offers WHERE assignment_id = $1 AND status IN ('pending','accepted')",
          [active.rows[0].id]
        );
        return { assignmentId: active.rows[0].id, offersCreated: Number(offerCount.rows[0]?.count ?? 0), candidatesEvaluated: 0, publishedOffers: [] as PublishedOffer[] };
      }
      const candidates = await this.findCandidates(row.id, input.excludeRecentOffers === true);
      if (candidates.length === 0) return { assignmentId: "", offersCreated: 0, candidatesEvaluated: 0, publishedOffers: [] as PublishedOffer[] };
      const assignment = await client.query<{ id: string }>(
        `INSERT INTO delivery_assignments (order_id, courier_user_id, status, distance_to_pickup_meters, estimated_pickup_seconds)
         VALUES ($1, $2, 'offered', $3, $4) RETURNING id`,
        [row.id, candidates[0]!.courierId, Math.round(candidates[0]!.distanceToPickupMeters), Math.round(candidates[0]!.distanceToPickupMeters / 5)]
      );
      const assignmentId = assignment.rows[0]?.id;
      if (!assignmentId) throw new Error("Delivery assignment creation failed.");
      const expiresAt = new Date(Date.now() + this.config.courierOfferTimeoutSeconds * 1000);
      const latencyMs = row.created_at ? Math.max(0, Date.now() - row.created_at.getTime()) : 0;
      const trackOffer = await this.hasOfferTrackingColumns(client);
      const publishedOffers: PublishedOffer[] = [];
      for (const candidate of candidates.slice(0, 5)) {
        const offer = trackOffer
          ? await client.query<{ id: string }>(
              `INSERT INTO dispatch_offers (assignment_id, order_id, courier_user_id, status, score, distance_to_pickup_meters, expires_at, sent_at, offer_latency_ms)
               VALUES ($1,$2,$3,'pending',$4,$5,$6,now(),$7) ON CONFLICT (assignment_id, courier_user_id) DO NOTHING RETURNING id`,
              [assignmentId, row.id, candidate.courierId, candidate.distanceToPickupMeters, Math.round(candidate.distanceToPickupMeters), expiresAt, latencyMs]
            )
          : await client.query<{ id: string }>(
              `INSERT INTO dispatch_offers (assignment_id, order_id, courier_user_id, status, score, distance_to_pickup_meters, expires_at)
               VALUES ($1,$2,$3,'pending',$4,$5,$6) ON CONFLICT (assignment_id, courier_user_id) DO NOTHING RETURNING id`,
              [assignmentId, row.id, candidate.courierId, candidate.distanceToPickupMeters, Math.round(candidate.distanceToPickupMeters), expiresAt]
            );
        const offerId = offer.rows[0]?.id;
        if (offerId) {
          publishedOffers.push({
            offerId,
            assignmentId,
            orderId: row.id,
            courierId: candidate.courierId,
            distanceToPickupMeters: Math.round(candidate.distanceToPickupMeters),
            expiresAt: expiresAt.toISOString(),
            latencyMs
          });
          await this.notifications.create({
            userId: candidate.courierId, type: "offer.received", title: "New delivery offer",
            body: `A delivery is available ${Math.round(candidate.distanceToPickupMeters / 100) / 10} km from you.`,
            data: { orderId: row.id, assignmentId, offerId, expiresAt: expiresAt.toISOString() }
          }, client);
        }
      }
      if (publishedOffers.length === 0) throw new ConflictException("No eligible courier offers could be created.");
      await this.audit.record({ actorUserId: input.actorUserId, action: "dispatch.offers_created", entityType: "order", entityId: row.id, requestId: input.requestId, metadata: { assignmentId, offersCreated: publishedOffers.length, candidates: candidates.length, latencyMs } }, client);
      return { assignmentId, offersCreated: publishedOffers.length, candidatesEvaluated: candidates.length, publishedOffers };
    });
    await this.emitCreatedOffers(outcome.publishedOffers);
    return { assignmentId: outcome.assignmentId, offersCreated: outcome.offersCreated, candidatesEvaluated: outcome.candidatesEvaluated };
  }

  async sweepExpiredOffers(): Promise<{ expired: number; reoffered: number }> {
    if (this.sweeping) return { expired: 0, reoffered: 0 };
    this.sweeping = true;
    try {
      const expired = await this.database.withTransaction(async (client) => {
        const rows = await client.query<{ id: string; order_id: string; assignment_id: string; courier_user_id: string }>(
          `UPDATE dispatch_offers
           SET status = 'expired', responded_at = now()
           WHERE id IN (
             SELECT id FROM dispatch_offers
              WHERE status = 'pending' AND expires_at <= now()
              ORDER BY expires_at ASC LIMIT 100 FOR UPDATE SKIP LOCKED
           )
           RETURNING id, order_id, assignment_id, courier_user_id`
        );
        const orderIds = [...new Set(rows.rows.map((r) => r.order_id))];
        for (const orderId of orderIds) {
          await this.releaseOrphanedAssignments(client, orderId);
        }
        return rows.rows;
      });
      if (expired.length === 0) return { expired: 0, reoffered: 0 };
      await Promise.all(expired.map((row) => this.publishOfferEvent("expired", {
        offerId: row.id,
        assignmentId: row.assignment_id,
        orderId: row.order_id,
        courierId: row.courier_user_id
      }, row.courier_user_id)));
      const affectedOrders = [...new Set(expired.map((r) => r.order_id))];
      let reoffered = 0;
      for (const orderId of affectedOrders) {
        try {
          const result = await this.offerOrder({ orderId, actorUserId: null, requestId: null, allowExisting: false, excludeRecentOffers: true });
          if (result.offersCreated > 0) reoffered += 1;
        } catch {
          // Order may already be assigned, cancelled, or outside delivery state.
        }
      }
      return { expired: expired.length, reoffered };
    } catch {
      return { expired: 0, reoffered: 0 };
    } finally {
      this.sweeping = false;
    }
  }

  async markOfferSeen(courierId: string, offerId: string): Promise<{ offerId: string; seen: boolean }> {
    const trackOffer = await this.hasOfferTrackingColumns();
    const row = trackOffer
      ? await this.database.query<{ id: string; order_id: string; assignment_id: string }>(
          `UPDATE dispatch_offers SET seen_at = COALESCE(seen_at, now())
            WHERE id = $1 AND courier_user_id = $2 AND status = 'pending'
            RETURNING id, order_id, assignment_id`,
          [offerId, courierId]
        )
      : await this.database.query<{ id: string; order_id: string; assignment_id: string }>(
          `SELECT id, order_id, assignment_id FROM dispatch_offers
            WHERE id = $1 AND courier_user_id = $2 AND status = 'pending'`,
          [offerId, courierId]
        );
    const offer = row.rows[0];
    if (!offer) throw new NotFoundException("Pending offer not found.");
    await this.publishOfferEvent("seen", { offerId: offer.id, orderId: offer.order_id, assignmentId: offer.assignment_id, courierId });
    return { offerId: offer.id, seen: true };
  }

  async listOffers(courierId: string): Promise<{ items: DispatchOfferRecord[] }> {
    await this.database.query("UPDATE dispatch_offers SET status = 'expired', responded_at = now() WHERE courier_user_id = $1 AND status = 'pending' AND expires_at <= now()", [courierId]);
    await this.database.query(
      `UPDATE delivery_assignments da
       SET status = 'cancelled', cancelled_at = now(), cancellation_reason = 'Offer expired'
       WHERE da.status = 'offered'
         AND EXISTS (SELECT 1 FROM dispatch_offers o WHERE o.assignment_id = da.id AND o.courier_user_id = $1)
         AND NOT EXISTS (SELECT 1 FROM dispatch_offers o WHERE o.assignment_id = da.id AND o.status = 'pending' AND o.expires_at > now())`,
      [courierId]
    );
    const result = await this.database.query<{
      offer_id: string; assignment_id: string; order_id: string; order_number: string; merchant_name: string;
      pickup_address: string | null; delivery_address: string | null; delivery_zone: string | null;
      pickup_lat: number | null; pickup_lng: number | null; dropoff_area_lat: number | null; dropoff_area_lng: number | null;
      distance_meters: number; distance_to_delivery: number | null;
      delivery_estimate_minutes: number | null; delivery_fee_minor: string; tip_minor: string; currency: string; expires_at: Date; created_at: Date;
    }>(
      `SELECT o.id AS offer_id, o.assignment_id, o.order_id, ord.order_number,
              COALESCE(ord.merchant_name_snapshot, m.display_name) AS merchant_name,
              ml.address_line AS pickup_address,
              COALESCE(ord.delivery_address_snapshot->>'addressLine', ca.address_line) AS delivery_address,
              sz.display_name AS delivery_zone,
              ST_Y(ml.location::geometry)::float8 AS pickup_lat,
              ST_X(ml.location::geometry)::float8 AS pickup_lng,
              round(ST_Y(ca.location::geometry)::numeric, 2)::float8 AS dropoff_area_lat,
              round(ST_X(ca.location::geometry)::numeric, 2)::float8 AS dropoff_area_lng,
              o.distance_to_pickup_meters AS distance_meters,
              COALESCE(
                ST_DistanceSphere(ml.location::geometry, ca.location::geometry)::float8,
                ST_DistanceSphere(ml.location::geometry, ST_SetSRID(ST_MakePoint(ord.delivery_lng, ord.delivery_lat), 4326))::float8
              ) AS distance_to_delivery,
              ord.delivery_estimate_minutes, ord.delivery_fee_minor, ord.tip_minor, ord.currency, o.expires_at, o.created_at
       FROM dispatch_offers o
       JOIN orders ord ON ord.id = o.order_id
       JOIN merchants m ON m.id = ord.merchant_id
       LEFT JOIN merchant_locations ml ON ml.id = ord.merchant_location_id
       LEFT JOIN customer_addresses ca ON ca.id = ord.delivery_address_id
       LEFT JOIN service_zones sz ON sz.id = ca.service_zone_id
       WHERE o.courier_user_id = $1 AND o.status = 'pending' AND o.expires_at > now()
         AND ord.fulfillment_type = 'delivery'
       ORDER BY o.created_at DESC`,
      [courierId]
    );
    return {
      items: result.rows.map((row) => {
        // Pending offers expose only a coarse drop-off area; exact street address
        // is released by the active delivery endpoint after the courier accepts.
        const area = row.delivery_zone?.toString()?.trim() || coarseAddressArea(row.delivery_address?.toString() ?? null);
        return {
          offerId: row.offer_id, assignmentId: row.assignment_id, orderId: row.order_id, orderNumber: row.order_number,
          merchantName: row.merchant_name, pickupAddress: row.pickup_address, deliveryAddress: area, deliveryArea: area,
          pickupLatitude: row.pickup_lat === null ? null : Number(row.pickup_lat),
          pickupLongitude: row.pickup_lng === null ? null : Number(row.pickup_lng),
          dropoffAreaLatitude: row.dropoff_area_lat === null ? null : Number(row.dropoff_area_lat),
          dropoffAreaLongitude: row.dropoff_area_lng === null ? null : Number(row.dropoff_area_lng),
          distanceToPickupMeters: Math.round(Number(row.distance_meters)),
          deliveryDistanceMeters: row.distance_to_delivery === null ? null : Math.round(Number(row.distance_to_delivery)),
          estimatedMinutes: row.delivery_estimate_minutes,
          compensationMinor: Number(row.delivery_fee_minor) + Number(row.tip_minor),
          tipMinor: Number(row.tip_minor), currency: row.currency,
          expiresAt: row.expires_at.toISOString(), createdAt: row.created_at.toISOString()
        };
      })
    };
  }

  async acceptOffer(courierId: string, offerId: string, requestId: string | null): Promise<{ assignmentId: string; orderId: string }> {
    return this.database.withTransaction(async (client) => {
      const offerResult = await client.query<{ id: string; assignment_id: string; order_id: string; status: string; expires_at: Date; distance_to_pickup_meters: number | null }>(
        "SELECT id, assignment_id, order_id, status, expires_at, distance_to_pickup_meters FROM dispatch_offers WHERE id = $1 AND courier_user_id = $2 FOR UPDATE",
        [offerId, courierId]
      );
      const offer = offerResult.rows[0];
      if (!offer) throw new NotFoundException("Offer not found.");
      if (offer.status === "expired" || offer.expires_at <= new Date()) {
        await client.query("UPDATE dispatch_offers SET status = 'expired', responded_at = now() WHERE id = $1", [offer.id]);
        throw new GoneException("This delivery offer has expired.");
      }
      if (offer.status !== "pending") throw new ConflictException("This offer is no longer available.");
      const courier = await client.query<{ status: string; is_online: boolean; active_order_id: string | null }>(
        `SELECT cp.status, ca.is_online, ca.active_order_id
         FROM courier_profiles cp JOIN courier_availability ca ON ca.courier_user_id = cp.user_id
         WHERE cp.user_id = $1 FOR UPDATE OF cp, ca`,
        [courierId]
      );
      const profile = courier.rows[0];
      if (!profile || profile.status !== "approved" || !profile.is_online) throw new ConflictException("You must be approved and online to accept deliveries.");
      if (profile.active_order_id) throw new ConflictException("Complete your active delivery before accepting another.");
      if (!canCourierTakeDeliveryOrder(await hasActiveParcelRequest(client, courierId))) {
        throw new ConflictException("Complete your active parcel before accepting a delivery.");
      }
      const assignment = await client.query<{ id: string; status: string }>("SELECT id, status FROM delivery_assignments WHERE id = $1 FOR UPDATE", [offer.assignment_id]);
      if (!assignment.rows[0] || assignment.rows[0].status !== "offered") throw new ConflictException("This delivery has already been assigned to another courier.");
      const order = await client.query<{ id: string; order_number: string; user_id: string; status: string; fulfillment_type: string; merchant_id: string }>("SELECT id, order_number, user_id, status, fulfillment_type, merchant_id FROM orders WHERE id = $1 FOR UPDATE", [offer.order_id]);
      const orderRow = order.rows[0];
      if (!orderRow) throw new NotFoundException("Order not found.");
      if (!canDispatchOrderToCourier(orderRow.fulfillment_type, orderRow.status)) {
        if (orderRow.fulfillment_type !== "delivery") throw new ConflictException("Pickup orders cannot be accepted for courier delivery.");
        throw new ConflictException("This order is no longer available for dispatch.");
      }
      await this.assertCourierServiceScope(client, courierId, orderRow.merchant_id);
      await client.query("UPDATE delivery_assignments SET status = 'accepted', accepted_at = now(), courier_user_id = $2, distance_to_pickup_meters = $3 WHERE id = $1", [offer.assignment_id, courierId, offer.distance_to_pickup_meters]);
      await client.query("UPDATE dispatch_offers SET status = 'accepted', responded_at = now() WHERE id = $1", [offer.id]);
      await client.query("UPDATE dispatch_offers SET status = 'cancelled', responded_at = now() WHERE assignment_id = $1 AND id <> $2 AND status = 'pending'", [offer.assignment_id, offer.id]);
      await client.query("UPDATE orders SET status = 'COURIER_ASSIGNED', courier_user_id = $2, version = version + 1 WHERE id = $1", [orderRow.id, courierId]);
      await client.query("UPDATE courier_availability SET active_order_id = $2, accepting_offers = false, updated_at = now() WHERE courier_user_id = $1", [courierId, orderRow.id]);
      await client.query("INSERT INTO order_status_events (order_id, from_status, to_status, actor_user_id, metadata) VALUES ($1,'READY_FOR_PICKUP','COURIER_ASSIGNED',$2,$3)", [orderRow.id, courierId, JSON.stringify({ note: "Courier accepted the delivery" })]);
      await this.notifications.create({
        userId: orderRow.user_id, type: "order.courier_assigned", title: "Courier assigned",
        body: `A courier is on the way to collect order ${orderRow.order_number}.`, data: { orderId: orderRow.id }
      }, client);
      await client.query("INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload) VALUES ('delivery.assigned','order',$1,$2)", [orderRow.id, JSON.stringify({ orderId: orderRow.id, courierId, assignmentId: offer.assignment_id })]);
      await this.audit.record({ actorUserId: courierId, action: "dispatch.offer_accepted", entityType: "order", entityId: orderRow.id, requestId, metadata: { assignmentId: offer.assignment_id } }, client);
      return { assignmentId: offer.assignment_id, orderId: orderRow.id };
    }).then(async (accepted) => {
      await this.redis?.del(courierAvailabilityKey(courierId));
      await this.publishOfferEvent("accepted", { offerId, orderId: accepted.orderId, assignmentId: accepted.assignmentId, courierId });
      return accepted;
    });
  }

  async rejectOffer(courierId: string, offerId: string, reason: string | undefined, requestId: string | null): Promise<void> {
    const rejected = await this.database.withTransaction(async (client) => {
      const offer = await client.query<{ assignment_id: string; order_id: string; status: string }>(
        "SELECT assignment_id, order_id, status FROM dispatch_offers WHERE id = $1 AND courier_user_id = $2 FOR UPDATE",
        [offerId, courierId]
      );
      const row = offer.rows[0];
      if (!row || row.status !== "pending") throw new NotFoundException("Pending offer not found.");
      await client.query("UPDATE dispatch_offers SET status = 'rejected', responded_at = now() WHERE id = $1", [offerId]);
      const cancelled = await client.query(
        `UPDATE delivery_assignments da
         SET status = 'cancelled', cancelled_at = now(), cancellation_reason = 'Courier declined'
         WHERE da.id = $1 AND da.status = 'offered'
           AND NOT EXISTS (
             SELECT 1 FROM dispatch_offers o
             WHERE o.assignment_id = da.id AND o.status = 'pending' AND o.expires_at > now()
           )`,
        [row.assignment_id]
      );
      await this.audit.record({ actorUserId: courierId, action: "dispatch.offer_rejected", entityType: "dispatch_offer", entityId: offerId, requestId, metadata: { reason: reason ?? null } }, client);
      return { ...row, assignmentCancelled: (cancelled.rowCount ?? 0) > 0 };
    });
    await this.publishOfferEvent("rejected", { offerId, orderId: rejected.order_id, assignmentId: rejected.assignment_id, courierId, reason: reason ?? null });
  }

  async reassign(input: Readonly<{ orderId: string; courierId: string; actorUserId: string; roles: readonly string[]; reason: string; requestId: string | null }>): Promise<void> {
    if (!this.config.dispatchHardAssignmentEnabled) {
      throw new ForbiddenException('Hard courier assignment is disabled by dispatch settings.');
    }
    const allowed = input.roles.some((role) => this.config.dispatchHardAssignmentRoles.includes(role));
    if (!allowed) {
      throw new ForbiddenException('You do not have permission to force-assign a courier.');
    }
    await this.database.withTransaction(async (client) => {
      const order = await client.query<{ id: string; status: string; user_id: string; fulfillment_type: string; merchant_id: string }>("SELECT id, status, user_id, fulfillment_type, merchant_id FROM orders WHERE id = $1 FOR UPDATE", [input.orderId]);
      const row = order.rows[0];
      if (!row) throw new NotFoundException("Order not found.");
      if (row.fulfillment_type !== "delivery") throw new ConflictException("Pickup orders cannot be reassigned to a courier.");
      if (["DELIVERED", "CANCELLED", "REFUNDED", "FAILED"].includes(row.status)) throw new ConflictException("This order can no longer be reassigned.");
      const courier = await client.query<{ status: string; active_order_id: string | null }>(
        `SELECT cp.status, ca.active_order_id
         FROM courier_profiles cp JOIN courier_availability ca ON ca.courier_user_id = cp.user_id
         WHERE cp.user_id = $1 AND cp.status = 'approved'
         FOR UPDATE OF cp, ca`,
        [input.courierId]
      );
      if (!courier.rows[0]) throw new ConflictException("The selected courier is not approved.");
      await this.assertCourierServiceScope(client, input.courierId, row.merchant_id);
      if (courier.rows[0].active_order_id && courier.rows[0].active_order_id !== row.id) {
        throw new ConflictException("The selected courier already has an active delivery.");
      }
      if (!canCourierTakeDeliveryOrder(await hasActiveParcelRequest(client, input.courierId))) {
        throw new ConflictException("The selected courier is completing an active parcel.");
      }
      await client.query("UPDATE delivery_assignments SET status = 'cancelled', cancelled_at = now(), cancellation_reason = $2 WHERE order_id = $1 AND status IN ('offered','accepted','arrived_pickup')", [row.id, input.reason]);
      await client.query("UPDATE dispatch_offers SET status = 'cancelled', responded_at = now() WHERE order_id = $1 AND status = 'pending'", [row.id]);
      const released = await client.query<{ courier_user_id: string }>("UPDATE courier_availability SET active_order_id = NULL, accepting_offers = true WHERE active_order_id = $1 RETURNING courier_user_id", [row.id]);
      const assignment = await client.query<{ id: string }>(
        "INSERT INTO delivery_assignments (order_id, courier_user_id, status, accepted_at) VALUES ($1,$2,'accepted',now()) RETURNING id",
        [row.id, input.courierId]
      );
      await client.query("UPDATE orders SET status = 'COURIER_ASSIGNED', courier_user_id = $2, version = version + 1 WHERE id = $1", [row.id, input.courierId]);
      await client.query("UPDATE courier_availability SET active_order_id = $2, accepting_offers = false, updated_at = now() WHERE courier_user_id = $1", [input.courierId, row.id]);
      await client.query("INSERT INTO order_status_events (order_id, from_status, to_status, actor_user_id, metadata) VALUES ($1,$2,'COURIER_ASSIGNED',$3,$4)", [row.id, row.status, input.actorUserId, JSON.stringify({ note: `Reassigned: ${input.reason}`, assignmentId: assignment.rows[0]?.id })]);
      await this.notifications.create({ userId: row.user_id, type: "order.courier_reassigned", title: "Courier reassigned", body: "A new courier has been assigned to your order.", data: { orderId: row.id } }, client);
      await this.audit.record({ actorUserId: input.actorUserId, action: "dispatch.reassigned", entityType: "order", entityId: row.id, requestId: input.requestId, metadata: { courierId: input.courierId, reason: input.reason } }, client);
      return released.rows.map((item) => item.courier_user_id);
    }).then(async (releasedCouriers) => {
      const affected = new Set([input.courierId, ...releasedCouriers]);
      await Promise.all([...affected].map((id) => this.redis?.del(courierAvailabilityKey(id))));
    });
  }

  private async assertCourierServiceScope(client: PoolClient, courierId: string, merchantId: string): Promise<void> {
    const result = await client.query<{ can_serve: boolean }>(
      `SELECT (cp.service_category_slug IS NULL OR cp.service_category_slug = 'courier' OR EXISTS (
                SELECT 1 FROM merchant_service_categories msc
                JOIN service_categories sc ON sc.id = msc.service_category_id
                WHERE msc.merchant_id = $2 AND sc.slug = cp.service_category_slug AND sc.is_active = true
              )) AS can_serve
       FROM courier_profiles cp WHERE cp.user_id = $1`, [courierId, merchantId]
    );
    if (result.rows[0]?.can_serve !== true) throw new ConflictException("This courier is not authorized for the business service category.");
  }
}

/** Return only a broad area label from a street address; never expose building or street details pre-acceptance. */
function coarseAddressArea(address: string | null): string | null {
  if (!address) return null;
  const parts = address.split(",").map((part) => part.trim()).filter(Boolean);
  const area = parts.length > 1 ? parts[parts.length - 1] : parts[0];
  return area ? area.slice(0, 80) : null;
}


