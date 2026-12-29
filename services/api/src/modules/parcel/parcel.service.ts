import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  Injectable,
  NotFoundException
} from "@nestjs/common";
import type { OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import {
  assertDriverRequestTransition,
  assertParcelTransition,
  calculateDeliveryPrice,
  type DriverRequestStatus,
  type ParcelRequestStatus
} from "@delivery-app/domain";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { PoolClient } from "pg";
import { readRuntimeConfig } from "../../config/runtime-config.js";
import { haversineMeters } from "../../geo/distance.js";
import { AuditService } from "../../common/audit.service.js";
import { DatabaseService } from "../../database/database.service.js";
import {
  ACTIVE_PARCEL_REQUEST_STATUSES,
  canCourierAcceptParcel,
  hasActiveParcelRequest
} from "../dispatch/courier-work.js";
import { MapsService } from "../maps/maps.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { PaymentsService } from "../payments/payments.service.js";
import { SocialMediaService } from "../social/social-media.service.js";

const TERMINAL_PARCEL_STATUSES = ["delivered", "cancelled", "expired", "failed"] as const;
export const PARCEL_DISPATCH_MAX_ATTEMPTS = 12;
const PARCEL_DISPATCH_INTERVAL_MS = 5_000;
const PARCEL_DISPATCH_MAX_BATCH = 10;
const PARCEL_DISPATCH_MAX_BACKOFF_SECONDS = 300;
const PARCEL_SCHEDULE_DISPATCH_LEAD_MINUTES = 15;
const REQUIRED_CAPACITY: Readonly<Record<string, number>> = {
  xs: 1, small: 1, medium: 2, large: 3, xl: 4
};
const RESTRICTED_TERMS = [
  "firearm", "weapon", "ammunition", "explosive", "flammable",
  "controlled substance", "illegal drug", "hazardous waste"
];

export type ParcelRequestMode = "send_package" | "driver_request";

export type ParcelCreateInput = Readonly<{
  pickupAddressLine: string;
  pickupLatitude: number;
  pickupLongitude: number;
  dropoffAddressLine: string;
  dropoffLatitude: number;
  dropoffLongitude: number;
  recipientName?: string | null | undefined;
  recipientPhoneE164?: string | null | undefined;
  packageDescription?: string | null | undefined;
  deliveryTypeSlug?: string | undefined;
  requestMode?: ParcelRequestMode | undefined;
  mediaUploadIds?: readonly string[] | undefined;
  packageSize?: string | undefined;
  declaredValueMinor?: number | null | undefined;
  notes?: string | null | undefined;
  scheduledPickupAt?: string | null | undefined;
}>;

/**
 * Normalizes Ethiopian local phone numbers (`09...`, `07...`, `9...`, `7...`, `251...`)
 * and international E.164 strings into canonical E.164 format (`+251...`).
 * Returns `null` when the input is not a valid phone number.
 */
export function normalizeParcelPhoneE164(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/[\s().-]/g, "");
  if (!cleaned) return null;
  if (/^\+[1-9]\d{7,14}$/.test(cleaned)) return cleaned;
  if (/^00[1-9]\d{7,14}$/.test(cleaned)) return `+${cleaned.slice(2)}`;
  if (/^0[79]\d{8}$/.test(cleaned)) return `+251${cleaned.slice(1)}`;
  if (/^[79]\d{8}$/.test(cleaned)) return `+251${cleaned}`;
  if (/^251[79]\d{8}$/.test(cleaned)) return `+${cleaned}`;
  return null;
}

type ParcelRow = {
  id: string;
  requester_user_id: string;
  status: string;
  pickup_address_line: string | null;
  pickup_latitude: number | string | null;
  pickup_longitude: number | string | null;
  dropoff_address_line: string | null;
  dropoff_latitude: number | string | null;
  dropoff_longitude: number | string | null;
  recipient_name: string | null;
  recipient_phone_e164: string | null;
  package_description: string | null;
  package_size: string;
  delivery_type_slug?: string;
  delivery_type_name?: string;
  request_mode?: string;
  declared_value_minor: string | number | null;
  estimated_price_minor: string | number | null;
  currency: string;
  notes: string | null;
  scheduled_pickup_at: Date | null;
  assigned_courier_user_id: string | null;
  courier_display_name?: string | null;
  delivery_code_hash: string | null;
  delivery_attempt_count: number;
  payment_status?: string;
  created_at: Date;
  updated_at: Date;
  assigned_at: Date | null;
  picked_up_at: Date | null;
  delivered_at: Date | null;
  dispatch_mode?: "open" | "automatic";
  dispatch_attempt_count?: number;
  dispatch_next_attempt_at?: Date | null;
};

export function parcelDispatchRadiusMeters(baseRadiusMeters: number, attemptNo: number): number {
  const multiplier = Math.min(2, 1 + Math.max(0, attemptNo - 1) * 0.1);
  return Math.max(0, Math.round(baseRadiusMeters * multiplier));
}

export function parcelDispatchBackoffSeconds(attemptNo: number): number {
  const exponent = Math.max(0, Math.min(16, attemptNo - 1));
  return Math.min(PARCEL_DISPATCH_MAX_BACKOFF_SECONDS, 5 * 2 ** exponent);
}

type ParcelPriceRule = Readonly<{
  base_delivery_fee_minor: string;
  per_km_fee_minor: string;
  minimum_delivery_fee_minor: string;
  maximum_delivery_fee_minor: string;
  service_fee_minor: string;
  night_surcharge_minor: string;
  currency: string;
}>;

@Injectable()
export class ParcelService implements OnModuleInit, OnModuleDestroy {
  private readonly config = readRuntimeConfig();
  private readonly logger = new Logger(ParcelService.name);
  private dispatchTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly database: DatabaseService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly maps: MapsService,
    private readonly media: SocialMediaService,
    private readonly payments: PaymentsService
  ) {}

  onModuleInit(): void {
    if (this.dispatchTimer) return;
    this.dispatchTimer = setInterval(() => {
      void this.dispatchPendingParcels().catch((error: unknown) => {
        this.logger.error("Parcel dispatch cycle failed", error instanceof Error ? error.stack : undefined);
      });
    }, PARCEL_DISPATCH_INTERVAL_MS);
    this.dispatchTimer.unref?.();
    void this.dispatchPendingParcels().catch((error: unknown) => {
      this.logger.error("Initial parcel dispatch cycle failed", error instanceof Error ? error.stack : undefined);
    });
  }

  onModuleDestroy(): void {
    if (this.dispatchTimer) clearInterval(this.dispatchTimer);
    this.dispatchTimer = null;
  }

  async deliveryTypes(includeInactive = false) {
    const result = await this.database.query<{ slug: string; display_name: string; description: string; sort_order: number; is_active: boolean }>(
      `SELECT slug, display_name, description, sort_order, is_active FROM courier_delivery_types
       WHERE $1::boolean OR is_active = true ORDER BY sort_order, display_name`, [includeInactive]
    );
    return { items: result.rows.map((row) => ({ slug: row.slug, displayName: row.display_name, description: row.description, sortOrder: row.sort_order, isActive: row.is_active })) };
  }

  /** Claims due, paid parcel requests and sends one courier offer at a time. */
  async dispatchPendingParcels(batchSize = PARCEL_DISPATCH_MAX_BATCH): Promise<number> {
    let processed = 0;
    const max = Math.max(1, Math.min(PARCEL_DISPATCH_MAX_BATCH, Math.trunc(batchSize)));
    for (let index = 0; index < max; index += 1) {
      const claimed = await this.database.withTransaction(async (client): Promise<true | string | false> => {
        const result = await client.query<ParcelRow>(
          `SELECT pr.* FROM parcel_requests pr
           WHERE pr.dispatch_mode = 'automatic'
             AND pr.payment_status = 'PAID'
             AND pr.status IN ('requested', 'matching')
             AND (pr.dispatch_next_attempt_at IS NULL OR pr.dispatch_next_attempt_at <= now())
             AND (pr.scheduled_pickup_at IS NULL OR pr.scheduled_pickup_at <= now() + ($1::int * interval '1 minute'))
             AND NOT EXISTS (
               SELECT 1 FROM parcel_dispatch_offers pdo
               WHERE pdo.parcel_request_id = pr.id AND pdo.status = 'pending' AND pdo.expires_at > now()
             )
           ORDER BY COALESCE(pr.dispatch_next_attempt_at, pr.created_at), pr.created_at
           LIMIT 1 FOR UPDATE OF pr SKIP LOCKED`,
          [PARCEL_SCHEDULE_DISPATCH_LEAD_MINUTES]
        );
        const parcel = result.rows[0];
        if (!parcel) return false;

        await client.query(
          `UPDATE parcel_dispatch_offers SET status = 'expired', responded_at = now()
           WHERE parcel_request_id = $1 AND status = 'pending' AND expires_at <= now()`,
          [parcel.id]
        );

        const currentAttempts = Number(parcel.dispatch_attempt_count ?? 0);
        if (currentAttempts >= PARCEL_DISPATCH_MAX_ATTEMPTS) {
          await this.exhaustDispatch(client, parcel);
          return parcel.id;
        }

        const attemptNo = currentAttempts + 1;
        const radiusMeters = parcelDispatchRadiusMeters(this.config.dispatchRadiusMeters, attemptNo);
        const candidateResult = await client.query<{
          user_id: string;
          distance_meters: number | string;
        }>(
          `SELECT cp.user_id,
                  ST_DistanceSphere(
                    ca.last_location::geometry,
                    ST_SetSRID(ST_MakePoint(pr.pickup_longitude, pr.pickup_latitude), 4326)
                  )::float8 AS distance_meters
           FROM courier_profiles cp
           JOIN parcel_requests pr ON pr.id = $1
           JOIN courier_availability ca ON ca.courier_user_id = cp.user_id
           JOIN courier_delivery_types cdt ON cdt.slug = pr.delivery_type_slug AND cdt.is_active = true
           WHERE pr.id = $1 AND cp.status = 'approved'
             AND ca.is_online = true AND ca.accepting_offers = true AND ca.active_order_id IS NULL
             AND ca.last_location IS NOT NULL
             AND (pr.request_mode <> 'driver_request' OR cp.driver_enabled = true)
             AND (cp.service_category_slug IS NULL OR cp.service_category_slug = 'courier' OR cp.service_category_slug = pr.delivery_type_slug)
             AND cp.capacity_units >= CASE pr.package_size WHEN 'xs' THEN 1 WHEN 'small' THEN 1 WHEN 'medium' THEN 2 WHEN 'large' THEN 3 ELSE 4 END
             AND ST_DWithin(
               ca.last_location::geography,
               ST_SetSRID(ST_MakePoint(pr.pickup_longitude, pr.pickup_latitude), 4326)::geography,
               $2
             )
             AND (SELECT count(*) FROM dispatch_offers o
                  WHERE o.courier_user_id = cp.user_id AND o.status = 'pending' AND o.expires_at > now())
               + (SELECT count(*) FROM parcel_dispatch_offers po
                  WHERE po.courier_user_id = cp.user_id AND po.status = 'pending' AND po.expires_at > now()) < $3
             AND NOT EXISTS (
               SELECT 1 FROM dispatch_offers active_order
               JOIN delivery_assignments da ON da.id = active_order.assignment_id
               WHERE active_order.courier_user_id = cp.user_id
                 AND active_order.status = 'accepted'
                 AND da.status IN ('accepted', 'arrived_pickup', 'picked_up')
             )
             AND NOT EXISTS (
               SELECT 1 FROM parcel_requests active_parcel
               WHERE active_parcel.assigned_courier_user_id = cp.user_id
                 AND active_parcel.status IN ('assigned', 'picked_up', 'in_transit')
             )
             AND NOT EXISTS (
               SELECT 1 FROM parcel_dispatch_offers prior
               WHERE prior.parcel_request_id = pr.id AND prior.courier_user_id = cp.user_id
             )
           ORDER BY distance_meters ASC, cp.rating_average DESC, cp.user_id
           LIMIT 1 FOR UPDATE OF cp, ca SKIP LOCKED`,
          [parcel.id, radiusMeters, this.config.maxPendingOffersPerCourier]
        );
        const candidate = candidateResult.rows[0];
        if (!candidate) {
          const nextAttemptCount = attemptNo;
          if (nextAttemptCount >= PARCEL_DISPATCH_MAX_ATTEMPTS) {
            await this.exhaustDispatch(client, parcel, nextAttemptCount);
            return parcel.id;
          }
          const backoffSeconds = parcelDispatchBackoffSeconds(nextAttemptCount);
          if (parcel.status !== 'matching') {
            this.assertRequestTransition(parcel.request_mode, parcel.status, 'matching');
          }
          await client.query(
            `UPDATE parcel_requests SET status = 'matching', dispatch_attempt_count = $2,
               dispatch_next_attempt_at = now() + ($3::int * interval '1 second'), updated_at = now()
             WHERE id = $1`,
            [parcel.id, nextAttemptCount, backoffSeconds]
          );
          if (parcel.status !== 'matching') {
            await this.recordStatusEvent(client, parcel.id, parcel.status, 'matching', null, { dispatch: 'searching', attemptNo: nextAttemptCount });
          }
          return true;
        }

        const timeoutSeconds = Math.max(15, Math.min(600, this.config.courierOfferTimeoutSeconds));
        const offer = await client.query<{ id: string; expires_at: Date }>(
          `INSERT INTO parcel_dispatch_offers
             (parcel_request_id, courier_user_id, attempt_no, distance_to_pickup_meters, expires_at)
           VALUES ($1, $2, $3, $4, now() + ($5::int * interval '1 second'))
           RETURNING id, expires_at`,
          [parcel.id, candidate.user_id, attemptNo, Math.round(Number(candidate.distance_meters)), timeoutSeconds]
        );
        const offerRow = offer.rows[0];
        if (!offerRow) throw new Error('Parcel dispatch offer creation failed.');
        if (parcel.status !== 'matching') {
          this.assertRequestTransition(parcel.request_mode, parcel.status, 'matching');
        }
        await client.query(
          `UPDATE parcel_requests SET status = 'matching', dispatch_attempt_count = $2,
             dispatch_next_attempt_at = NULL, updated_at = now()
           WHERE id = $1`,
          [parcel.id, attemptNo]
        );
        if (parcel.status !== 'matching') {
          await this.recordStatusEvent(client, parcel.id, parcel.status, 'matching', null, { dispatch: 'offer_sent', attemptNo });
        }
        const isDriverRequest = parcel.request_mode === "driver_request";
        await this.notifications.create({
          userId: candidate.user_id,
          type: 'parcel.offer_received',
          title: isDriverRequest ? 'New driver request' : 'New parcel delivery offer',
          body: isDriverRequest
            ? 'A customer nearby requested a driver. Accept before the offer expires.'
            : `A ${parcel.delivery_type_slug ?? 'parcel'} pickup is available nearby. Accept before the offer expires.`,
          data: {
            parcelRequestId: parcel.id,
            parcelDispatchOfferId: offerRow.id,
            deliveryTypeSlug: parcel.delivery_type_slug ?? 'parcel',
            requestMode: parcel.request_mode ?? 'send_package',
            attemptNo,
            expiresAt: offerRow.expires_at.toISOString()
          }
        }, client);
        await this.audit.record({
          actorUserId: null,
          action: 'parcel.dispatch_offer_sent',
          entityType: 'parcel_request',
          entityId: parcel.id,
          requestId: null,
          metadata: { courierId: candidate.user_id, offerId: offerRow.id, attemptNo, radiusMeters }
        }, client);
        return true;
      });
      if (!claimed) break;
      processed += 1;
      if (typeof claimed === "string") {
        try {
          await this.payments.refundParcelIfUnassigned(
            claimed,
            "No courier was found after automatic dispatch attempts."
          );
        } catch (error) {
          this.logger.error(
            `Automatic parcel refund could not be started for ${claimed}`,
            error instanceof Error ? error.stack : undefined
          );
        }
      }
    }
    return processed;
  }

  private async exhaustDispatch(client: PoolClient, parcel: ParcelRow, attemptCount = PARCEL_DISPATCH_MAX_ATTEMPTS): Promise<void> {
    this.assertRequestTransition(parcel.request_mode, parcel.status, 'failed');
    await client.query(
      `UPDATE parcel_requests SET status = 'failed', dispatch_attempt_count = $2,
         dispatch_next_attempt_at = NULL, dispatch_exhausted_at = now(), updated_at = now()
       WHERE id = $1`,
      [parcel.id, attemptCount]
    );
    await client.query(
      `UPDATE parcel_dispatch_offers SET status = 'expired', responded_at = now()
       WHERE parcel_request_id = $1 AND status = 'pending'`,
      [parcel.id]
    );
    await this.recordStatusEvent(client, parcel.id, parcel.status, 'failed', null, { dispatch: 'exhausted', attempts: attemptCount });
    await this.notifications.create({
      userId: parcel.requester_user_id,
      type: 'parcel.dispatch_unavailable',
      title: 'No courier was available',
      body: 'This parcel was not dispatched after several courier searches. Check payment details for the refund status.',
      data: { parcelRequestId: parcel.id, status: 'failed' }
    }, client);
    await this.audit.record({
      actorUserId: null,
      action: 'parcel.dispatch_exhausted',
      entityType: 'parcel_request',
      entityId: parcel.id,
      requestId: null,
      metadata: { attempts: attemptCount }
    }, client);
  }

  async createDeliveryType(actorUserId: string, input: Readonly<{ slug: string; displayName: string; description: string; sortOrder?: number; isActive?: boolean }>, requestId: string | null) {
    const slug = input.slug.trim().toLowerCase();
    const displayName = input.displayName.trim();
    const description = input.description.trim();
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new BadRequestException("Use a lowercase hyphenated service type slug.");
    if (displayName.length < 2 || displayName.length > 80 || description.length < 2 || description.length > 300) throw new BadRequestException("Add a valid service type name and description.");
    const row = await this.database.withTransaction(async (client) => {
      await client.query("INSERT INTO service_categories (slug, display_name, description, sort_order, is_active) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (slug) DO NOTHING", [slug, displayName, description, input.sortOrder ?? 0, input.isActive ?? true]);
      const inserted = await client.query<{ slug: string }>("INSERT INTO courier_delivery_types (slug, display_name, description, sort_order, is_active) VALUES ($1,$2,$3,$4,$5) RETURNING slug", [slug, displayName, description, input.sortOrder ?? 0, input.isActive ?? true]);
      await this.audit.record({ actorUserId, action: "courier.delivery_type_created", entityType: "courier_delivery_type", entityId: slug, requestId, metadata: { isActive: input.isActive ?? true } }, client);
      return inserted.rows[0];
    });
    return row ? (await this.deliveryTypes(true)).items.find((item) => item.slug === row.slug) ?? null : null;
  }

  async updateDeliveryType(actorUserId: string, slug: string, input: Readonly<{ displayName?: string; description?: string; sortOrder?: number; isActive?: boolean }>, requestId: string | null) {
    const key = slug.trim().toLowerCase();
    const displayName = input.displayName?.trim();
    const description = input.description?.trim();
    if ((displayName !== undefined && (displayName.length < 2 || displayName.length > 80)) || (description !== undefined && (description.length < 2 || description.length > 300))) throw new BadRequestException("Add a valid service type name and description.");
    const row = await this.database.withTransaction(async (client) => {
      const updated = await client.query<{ slug: string }>("UPDATE courier_delivery_types SET display_name = COALESCE($2, display_name), description = COALESCE($3, description), sort_order = COALESCE($4, sort_order), is_active = COALESCE($5, is_active), updated_at = now() WHERE slug = $1 RETURNING slug", [key, displayName ?? null, description ?? null, input.sortOrder ?? null, input.isActive ?? null]);
      if (!updated.rows[0]) throw new NotFoundException("Courier delivery type not found.");
      await this.audit.record({ actorUserId, action: "courier.delivery_type_updated", entityType: "courier_delivery_type", entityId: key, requestId, metadata: { fields: Object.keys(input) } }, client);
      return updated.rows[0];
    });
    return (await this.deliveryTypes(true)).items.find((item) => item.slug === row.slug) ?? null;
  }

  async create(userId: string, input: ParcelCreateInput, idempotencyKey: string, requestId: string | null) {
    const requestMode: ParcelRequestMode = input.requestMode === "driver_request" ? "driver_request" : "send_package";
    const isDriverRequest = requestMode === "driver_request";
    const normalizedPhone = normalizeParcelPhoneE164(input.recipientPhoneE164);
    const trimmedName = input.recipientName?.trim() || null;
    const trimmedDescription = input.packageDescription?.trim() || null;
    this.validateCreateInput(input, requestMode, normalizedPhone);
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey)) {
      throw new BadRequestException("Could not verify your request. Please try again.");
    }
    const size = isDriverRequest ? "small" : (input.packageSize ?? "small").toLowerCase();
    if (!Object.hasOwn(REQUIRED_CAPACITY, size)) throw new BadRequestException("Choose a valid package size.");
    const deliveryTypeSlug = input.deliveryTypeSlug ?? "parcel";
    const deliveryType = await this.database.query<{ slug: string }>("SELECT slug FROM courier_delivery_types WHERE slug = $1 AND is_active = true", [deliveryTypeSlug]);
    if (!deliveryType.rows[0]) throw new BadRequestException("Choose an active courier service type.");
    const mediaUploadIds = isDriverRequest ? [] : (input.mediaUploadIds ?? []);
    if (mediaUploadIds.length > 3 || new Set(mediaUploadIds).size !== mediaUploadIds.length) {
      throw new BadRequestException("Attach up to three unique package photos.");
    }
    const scheduled = input.scheduledPickupAt ? new Date(input.scheduledPickupAt) : null;
    if (scheduled) {
      const earliest = Date.now() + 5 * 60_000;
      const latest = Date.now() + 30 * 24 * 60 * 60_000;
      if (!Number.isFinite(scheduled.getTime()) || scheduled.getTime() < earliest || scheduled.getTime() > latest) {
        throw new BadRequestException("Schedule pickup at least 5 minutes from now and within the next 30 days.");
      }
    }

    const requiresDeliveryCode = !isDriverRequest || normalizedPhone !== null;
    const price = await this.quote(input.pickupLatitude, input.pickupLongitude, input.dropoffLatitude, input.dropoffLongitude, deliveryTypeSlug);
    return this.database.withTransaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`parcel:${userId}:${idempotencyKey}`]);
      const existing = await client.query<{ request_path: string; response_status: number; response_body: unknown }>(
        "SELECT request_path, response_status, response_body FROM idempotency_records WHERE user_id = $1 AND idempotency_key = $2",
        [userId, idempotencyKey]
      );
      const prior = existing.rows[0];
      if (prior) {
        if (prior.request_path !== "/v1/parcel-requests") {
          throw new ConflictException("This request key was already used for a different action. Please try again.");
        }
        if (prior.response_status === 0) throw new ConflictException("Your request is already being processed. Please wait a moment.");
        return prior.response_body;
      }

      const result = await client.query<{ id: string; status: string; created_at: Date }>(
        `INSERT INTO parcel_requests (
           requester_user_id, status, pickup_address_line, pickup_latitude, pickup_longitude,
           dropoff_address_line, dropoff_latitude, dropoff_longitude, recipient_name, recipient_phone_e164,
           package_description, package_size, delivery_type_slug, declared_value_minor, estimated_price_minor, currency, notes, scheduled_pickup_at, request_mode
         ) VALUES ($1,'quoted',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
         RETURNING id, status, created_at`,
        [
          userId, input.pickupAddressLine.trim(), input.pickupLatitude, input.pickupLongitude,
          input.dropoffAddressLine.trim(), input.dropoffLatitude, input.dropoffLongitude,
          trimmedName, normalizedPhone, trimmedDescription,
          size, deliveryTypeSlug, input.declaredValueMinor ?? null, price.estimatedPriceMinor, price.currency,
          input.notes?.trim() || null, scheduled, requestMode
        ]
      );
      const row = result.rows[0];
      if (!row) throw new Error("Parcel request creation failed.");
      const attachedMedia = isDriverRequest
        ? []
        : await this.media.attachToParcel(client, userId, row.id, mediaUploadIds);
      const deliveryCodeHash = requiresDeliveryCode
        ? this.hashCode(this.deliveryCodeForParcel(row.id))
        : null;
      await client.query("UPDATE parcel_requests SET delivery_code_hash = $2 WHERE id = $1", [row.id, deliveryCodeHash]);
      await this.recordStatusEvent(client, row.id, null, "quoted", userId, {
        requestMode,
        requiresDeliveryCode,
        distanceMeters: price.distanceMeters,
        estimatedPriceMinor: price.estimatedPriceMinor,
        currency: price.currency
      });
      await this.audit.record({
        actorUserId: userId,
        action: "parcel.request_created",
        entityType: "parcel_request",
        entityId: row.id,
        requestId,
        metadata: {
          requestMode,
          requiresDeliveryCode,
          packageSize: size,
          deliveryTypeSlug,
          imageCount: attachedMedia.length,
          estimatedPriceMinor: price.estimatedPriceMinor,
          currency: price.currency
        }
      }, client);
      const response = {
        id: row.id,
        status: row.status,
        requestMode,
        requiresDeliveryCode,
        deliveryTypeSlug,
        imageCount: attachedMedia.length,
        distanceMeters: price.distanceMeters,
        durationSeconds: price.durationSeconds,
        estimatedDurationMinutes: price.estimatedDurationMinutes,
        distanceIsRoadNetwork: price.distanceIsRoadNetwork,
        distanceProvider: price.distanceIsRoadNetwork ? "valhalla" as const : "estimate" as const,
        estimatedPriceMinor: price.estimatedPriceMinor,
        currency: price.currency,
        createdAt: row.created_at.toISOString()
      };
      await client.query(
        `INSERT INTO idempotency_records (user_id, idempotency_key, request_path, response_status, response_body)
         VALUES ($1,$2,'/v1/parcel-requests',201,$3)`,
        [userId, idempotencyKey, JSON.stringify(response)]
      );
      return response;
    });
  }

  async estimateQuote(input: Readonly<{
    pickupLatitude: number;
    pickupLongitude: number;
    dropoffLatitude: number;
    dropoffLongitude: number;
    deliveryTypeSlug?: string | undefined;
    requestMode?: ParcelRequestMode | undefined;
  }>) {
    this.validateCoordinates({
      pickupLatitude: input.pickupLatitude,
      pickupLongitude: input.pickupLongitude,
      dropoffLatitude: input.dropoffLatitude,
      dropoffLongitude: input.dropoffLongitude
    });
    const requestMode: ParcelRequestMode = input.requestMode === "driver_request" ? "driver_request" : "send_package";
    const deliveryTypeSlug = input.deliveryTypeSlug ?? "parcel";
    const deliveryType = await this.database.query<{ slug: string }>(
      "SELECT slug FROM courier_delivery_types WHERE slug = $1 AND is_active = true",
      [deliveryTypeSlug]
    );
    if (!deliveryType.rows[0]) throw new BadRequestException("Choose an active courier service type.");
    const price = await this.quote(
      input.pickupLatitude,
      input.pickupLongitude,
      input.dropoffLatitude,
      input.dropoffLongitude,
      deliveryTypeSlug
    );
    return {
      requestMode,
      deliveryTypeSlug,
      distanceMeters: price.distanceMeters,
      durationSeconds: price.durationSeconds,
      estimatedDurationMinutes: price.estimatedDurationMinutes,
      distanceIsRoadNetwork: price.distanceIsRoadNetwork,
      distanceProvider: price.distanceIsRoadNetwork ? "valhalla" as const : "estimate" as const,
      estimatedPriceMinor: price.estimatedPriceMinor,
      currency: price.currency
    };
  }

  async adminList(limit: number, offset: number, requestMode?: ParcelRequestMode) {
    const modeFilter = requestMode ?? null;
    const [result, count] = await Promise.all([
      this.database.query<ParcelRow>(
        `SELECT pr.*, u.display_name AS courier_display_name, cdt.display_name AS delivery_type_name
         FROM parcel_requests pr
         LEFT JOIN users u ON u.id = pr.assigned_courier_user_id
         LEFT JOIN courier_delivery_types cdt ON cdt.slug = pr.delivery_type_slug
         WHERE ($3::text IS NULL OR pr.request_mode = $3)
         ORDER BY pr.created_at DESC
         LIMIT $1 OFFSET $2`,
        [Math.min(limit, 100), Math.max(offset, 0), modeFilter]
      ),
      this.database.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM parcel_requests WHERE ($1::text IS NULL OR request_mode = $1)`,
        [modeFilter]
      )
    ]);
    return {
      items: result.rows.map((row) => ({
        id: row.id,
        status: row.status,
        requestMode: row.request_mode === "driver_request" ? "driver_request" : "send_package",
        requiresDeliveryCode: Boolean(row.delivery_code_hash),
        paymentStatus: row.payment_status ?? "UNPAID",
        deliveryTypeSlug: row.delivery_type_slug,
        deliveryTypeLabel: row.delivery_type_name ?? row.delivery_type_slug,
        packageSize: row.package_size,
        packageDescription: row.package_description,
        pickupAddressLine: row.pickup_address_line,
        dropoffAddressLine: row.dropoff_address_line,
        recipientName: row.recipient_name,
        recipientPhoneE164: row.recipient_phone_e164,
        estimatedPriceMinor: row.estimated_price_minor === null ? null : Number(row.estimated_price_minor),
        currency: row.currency,
        courierName: row.courier_display_name ?? null,
        notes: row.notes,
        createdAt: row.created_at.toISOString(),
        updatedAt: row.updated_at.toISOString()
      })),
      total: Number(count.rows[0]?.n ?? "0")
    };
  }

  async listMine(userId: string, limit: number, offset: number) {
    const result = await this.database.query<ParcelRow>(
      `SELECT pr.*, u.display_name AS courier_display_name, cdt.display_name AS delivery_type_name
       FROM parcel_requests pr LEFT JOIN users u ON u.id = pr.assigned_courier_user_id
       LEFT JOIN courier_delivery_types cdt ON cdt.slug = pr.delivery_type_slug
       WHERE pr.requester_user_id = $1 ORDER BY pr.created_at DESC LIMIT $2 OFFSET $3`,
      [userId, Math.min(limit, 100), Math.max(offset, 0)]
    );
    const count = await this.database.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM parcel_requests WHERE requester_user_id = $1",
      [userId]
    );
    return {
      items: result.rows.map((row) => ({
        id: row.id,
        status: row.status,
        requestMode: row.request_mode === "driver_request" ? "driver_request" : "send_package",
        requiresDeliveryCode: Boolean(row.delivery_code_hash),
        deliveryTypeSlug: row.delivery_type_slug,
        deliveryTypeLabel: row.delivery_type_name ?? row.delivery_type_slug,
        packageSize: row.package_size,
        pickupAddressLine: row.pickup_address_line,
        dropoffAddressLine: row.dropoff_address_line,
        estimatedPriceMinor: row.estimated_price_minor === null ? null : Number(row.estimated_price_minor),
        currency: row.currency,
        courierName: row.courier_display_name ?? null,
        scheduledPickupAt: row.scheduled_pickup_at?.toISOString() ?? null,
        createdAt: row.created_at.toISOString()
      })),
      total: Number(count.rows[0]?.n ?? "0")
    };
  }

  async availableForCourier(courierUserId: string, limit: number, offset: number) {
    const result = await this.database.query<ParcelRow & { distance_meters: number | string; dispatch_offer_id: string | null; offer_expires_at: Date | null }>(
      `SELECT pr.*, cdt.display_name AS delivery_type_name,
              parcel_offer.id AS dispatch_offer_id, parcel_offer.expires_at AS offer_expires_at,
              ST_DistanceSphere(
                ca.last_location::geometry,
                ST_SetSRID(ST_MakePoint(pr.pickup_longitude, pr.pickup_latitude), 4326)
              )::float8 AS distance_meters
       FROM parcel_requests pr
       JOIN courier_delivery_types cdt ON cdt.slug = pr.delivery_type_slug AND cdt.is_active = true
       JOIN courier_profiles cp ON cp.user_id = $1 AND cp.status = 'approved'
       JOIN courier_availability ca ON ca.courier_user_id = cp.user_id
       LEFT JOIN LATERAL (
         SELECT pdo.id, pdo.expires_at FROM parcel_dispatch_offers pdo
         WHERE pdo.parcel_request_id = pr.id AND pdo.courier_user_id = cp.user_id
           AND pdo.status = 'pending' AND pdo.expires_at > now()
         ORDER BY pdo.created_at DESC LIMIT 1
       ) parcel_offer ON true
       WHERE pr.status IN ('requested','matching')
         AND (pr.dispatch_mode = 'open' OR parcel_offer.id IS NOT NULL)
         AND pr.pickup_latitude IS NOT NULL AND pr.pickup_longitude IS NOT NULL
         AND ca.is_online = true AND ca.accepting_offers = true AND ca.active_order_id IS NULL
         AND ca.last_location IS NOT NULL
         AND (pr.request_mode <> 'driver_request' OR cp.driver_enabled = true)
         AND (cp.service_category_slug IS NULL OR cp.service_category_slug = 'courier' OR cp.service_category_slug = pr.delivery_type_slug)
         AND cp.capacity_units >= CASE pr.package_size WHEN 'xs' THEN 1 WHEN 'small' THEN 1 WHEN 'medium' THEN 2 WHEN 'large' THEN 3 ELSE 4 END
         AND ST_DWithin(
           ca.last_location::geography,
           ST_SetSRID(ST_MakePoint(pr.pickup_longitude, pr.pickup_latitude), 4326)::geography,
           $2
         )
         AND NOT EXISTS (
           SELECT 1 FROM parcel_requests active
           WHERE active.assigned_courier_user_id = cp.user_id AND active.status IN ('assigned','picked_up','in_transit')
         )
       ORDER BY distance_meters ASC, pr.created_at ASC
       LIMIT $3 OFFSET $4`,
      [courierUserId, this.config.dispatchRadiusMeters, Math.min(limit, 100), Math.max(offset, 0)]
    );
    return {
      items: result.rows.map((row) => ({
        id: row.id,
        status: row.status,
        requestMode: row.request_mode === "driver_request" ? "driver_request" : "send_package",
        requiresDeliveryCode: Boolean(row.delivery_code_hash),
        deliveryTypeSlug: row.delivery_type_slug,
        deliveryTypeLabel: row.delivery_type_name ?? row.delivery_type_slug,
        pickupAddressLine: row.pickup_address_line,
        dropoffAddressLine: row.dropoff_address_line,
        packageDescription: row.package_description,
        packageSize: row.package_size,
        notes: row.notes,
        declaredValueMinor: row.declared_value_minor === null ? null : Number(row.declared_value_minor),
        estimatedPriceMinor: row.estimated_price_minor === null ? null : Number(row.estimated_price_minor),
        currency: row.currency,
        dispatchOfferId: row.dispatch_offer_id,
        offerExpiresAt: row.offer_expires_at?.toISOString() ?? null,
        scheduledPickupAt: row.scheduled_pickup_at?.toISOString() ?? null,
        distanceToPickupMeters: Math.round(Number(row.distance_meters)),
        createdAt: row.created_at.toISOString()
      }))
    };
  }

  async activeForCourier(courierUserId: string) {
    const result = await this.database.query<{ id: string }>(
      `SELECT id FROM parcel_requests
       WHERE assigned_courier_user_id = $1 AND status = ANY($2::text[])
       ORDER BY assigned_at DESC LIMIT 1`,
      [courierUserId, [...ACTIVE_PARCEL_REQUEST_STATUSES]]
    );
    const id = result.rows[0]?.id;
    return { item: id ? await this.detail(courierUserId, id) : null };
  }

  async courierHistory(courierUserId: string, limit: number, offset: number) {
    const statuses = [...TERMINAL_PARCEL_STATUSES];
    const [items, count] = await Promise.all([
      this.database.query<ParcelRow & { courier_earning_minor: string | number | null }>(
        `SELECT pr.*, cdt.display_name AS delivery_type_name, pf.courier_earning_minor
         FROM parcel_requests pr JOIN courier_delivery_types cdt ON cdt.slug = pr.delivery_type_slug
         LEFT JOIN parcel_financials pf ON pf.parcel_request_id = pr.id
         WHERE pr.assigned_courier_user_id = $1 AND pr.status = ANY($2::text[])
         ORDER BY COALESCE(pr.delivered_at, pr.updated_at) DESC LIMIT $3 OFFSET $4`,
        [courierUserId, statuses, Math.min(limit, 100), Math.max(offset, 0)]
      ),
      this.database.query<{ total: string }>("SELECT count(*)::text AS total FROM parcel_requests WHERE assigned_courier_user_id = $1 AND status = ANY($2::text[])", [courierUserId, statuses])
    ]);
    return {
      items: items.rows.map((row) => ({
        id: row.id, status: row.status,
        requestMode: row.request_mode === "driver_request" ? "driver_request" : "send_package",
        requiresDeliveryCode: Boolean(row.delivery_code_hash),
        deliveryTypeSlug: row.delivery_type_slug,
        deliveryTypeLabel: row.delivery_type_name ?? row.delivery_type_slug,
        packageDescription: row.package_description, packageSize: row.package_size,
        quotedFeeMinor: row.estimated_price_minor === null ? null : Number(row.estimated_price_minor),
        courierEarningMinor: row.status === "delivered" && row.courier_earning_minor !== null
          ? Number(row.courier_earning_minor)
          : null,
        currency: row.currency,
        feeStatus: row.status === "delivered" && row.courier_earning_minor !== null ? "earned" as const : "quote_only" as const,
        requestedAt: row.created_at.toISOString(), deliveredAt: row.delivered_at?.toISOString() ?? null
      })),
      total: Number(count.rows[0]?.total ?? "0")
    };
  }

  async accept(courierUserId: string, id: string, requestId: string | null) {
    await this.database.withTransaction(async (client) => {
      const parcelResult = await client.query<ParcelRow>(
        "SELECT * FROM parcel_requests WHERE id = $1 FOR UPDATE",
        [id]
      );
      const parcel = parcelResult.rows[0];
      if (!parcel) throw new NotFoundException("Parcel request not found.");
      let offerId: string | null = null;
      let attemptNo: number | null = null;
      if (parcel.dispatch_mode === "automatic") {
        const offerResult = await client.query<{ id: string; attempt_no: number }>(
          `SELECT id, attempt_no FROM parcel_dispatch_offers
           WHERE parcel_request_id = $1 AND courier_user_id = $2 AND status = 'pending' AND expires_at > now()
           ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
          [id, courierUserId]
        );
        const offer = offerResult.rows[0];
        if (!offer) throw new ConflictException("This parcel is assigned through a courier offer. Wait for an offer before accepting it.");
        offerId = offer.id;
        attemptNo = offer.attempt_no;
      }
      await this.assignParcelToCourier(client, parcel, courierUserId, requestId, offerId, attemptNo);
    });
    return this.detail(courierUserId, id);
  }

  async acceptDispatchOffer(courierUserId: string, offerId: string, requestId: string | null) {
    const parcelLookup = await this.database.query<{ parcel_request_id: string }>(
      "SELECT parcel_request_id FROM parcel_dispatch_offers WHERE id = $1 AND courier_user_id = $2",
      [offerId, courierUserId]
    );
    const parcelId = parcelLookup.rows[0]?.parcel_request_id;
    if (!parcelId) throw new NotFoundException("Parcel offer not found.");

    await this.database.withTransaction(async (client) => {
      const parcelResult = await client.query<ParcelRow>(
        "SELECT * FROM parcel_requests WHERE id = $1 FOR UPDATE",
        [parcelId]
      );
      const parcel = parcelResult.rows[0];
      if (!parcel) throw new NotFoundException("Parcel request not found.");
      const offerResult = await client.query<{ id: string; attempt_no: number; status: string; expires_at: Date }>(
        `SELECT id, attempt_no, status, expires_at FROM parcel_dispatch_offers
         WHERE id = $1 AND parcel_request_id = $2 AND courier_user_id = $3 FOR UPDATE`,
        [offerId, parcelId, courierUserId]
      );
      const offer = offerResult.rows[0];
      if (!offer) throw new NotFoundException("Parcel offer not found.");
      if (offer.status === "accepted" && parcel.assigned_courier_user_id === courierUserId) return;
      if (offer.status !== "pending") throw new ConflictException("This parcel offer is no longer available.");
      if (offer.expires_at <= new Date()) throw new ConflictException("This parcel offer has expired.");
      if (parcel.dispatch_mode !== "automatic") throw new ConflictException("This parcel is no longer using automatic dispatch.");
      await this.assignParcelToCourier(client, parcel, courierUserId, requestId, offer.id, offer.attempt_no);
    });
    return this.detail(courierUserId, parcelId);
  }

  async rejectParcelOffer(courierUserId: string, parcelId: string, reason: string | undefined, requestId: string | null) {
    const offerLookup = await this.database.query<{ id: string }>(
      `SELECT id FROM parcel_dispatch_offers
       WHERE parcel_request_id = $1 AND courier_user_id = $2 AND status = 'pending'
       ORDER BY created_at DESC LIMIT 1`,
      [parcelId, courierUserId]
    );
    const offerId = offerLookup.rows[0]?.id;
    if (!offerId) throw new NotFoundException("Pending parcel offer not found.");

    const expired = await this.database.withTransaction(async (client) => {
      const parcelResult = await client.query<{ id: string }>(
        "SELECT id FROM parcel_requests WHERE id = $1 FOR UPDATE",
        [parcelId]
      );
      if (!parcelResult.rows[0]) throw new NotFoundException("Parcel request not found.");
      const offerResult = await client.query<{ id: string; status: string; expires_at: Date }>(
        `SELECT id, status, expires_at FROM parcel_dispatch_offers
         WHERE id = $1 AND parcel_request_id = $2 AND courier_user_id = $3 FOR UPDATE`,
        [offerId, parcelId, courierUserId]
      );
      const offer = offerResult.rows[0];
      if (!offer) throw new NotFoundException("Parcel offer not found.");
      if (offer.status !== "pending") throw new ConflictException("This parcel offer is no longer available.");
      const isExpired = offer.expires_at <= new Date();
      await client.query(
        `UPDATE parcel_dispatch_offers SET status = $2, responded_at = now(), rejection_reason = $3
         WHERE id = $1`,
        [offerId, isExpired ? "expired" : "rejected", isExpired ? null : reason?.trim().slice(0, 300) || null]
      );
      await client.query(
        `UPDATE parcel_requests SET dispatch_next_attempt_at = now(), updated_at = now()
         WHERE id = $1 AND dispatch_mode = 'automatic' AND status IN ('requested', 'matching')`,
        [parcelId]
      );
      await this.audit.record({
        actorUserId: courierUserId,
        action: isExpired ? "parcel.dispatch_offer_expired" : "parcel.dispatch_offer_rejected",
        entityType: "parcel_dispatch_offer",
        entityId: offerId,
        requestId,
        metadata: { parcelRequestId: parcelId, reason: isExpired ? null : reason?.trim() || null }
      }, client);
      return isExpired;
    });
    void this.dispatchPendingParcels(1).catch((error: unknown) => {
      this.logger.error("Parcel redispatch after courier response failed", error instanceof Error ? error.stack : undefined);
    });
    if (expired) throw new ConflictException("This parcel offer has expired.");
    return { parcelRequestId: parcelId, status: "rejected" as const };
  }

  private async assignParcelToCourier(
    client: PoolClient,
    parcel: ParcelRow,
    courierUserId: string,
    requestId: string | null,
    offerId: string | null,
    attemptNo: number | null
  ): Promise<void> {
    if (!["requested", "matching"].includes(parcel.status)) {
      throw new ConflictException("This parcel request is no longer available.");
    }
    if (parcel.pickup_latitude === null || parcel.pickup_longitude === null) {
      throw new ConflictException("This parcel request has no pinned pickup location.");
    }
    const courierResult = await client.query<{
      status: string; service_category_slug: string | null; capacity_units: number; driver_enabled: boolean | null; is_online: boolean;
      accepting_offers: boolean; active_order_id: string | null; courier_latitude: number | null; courier_longitude: number | null;
    }>(
      `SELECT cp.status, cp.service_category_slug, cp.capacity_units, cp.driver_enabled, ca.is_online, ca.accepting_offers, ca.active_order_id,
              ST_Y(ca.last_location::geometry) AS courier_latitude,
              ST_X(ca.last_location::geometry) AS courier_longitude
       FROM courier_profiles cp
       JOIN courier_availability ca ON ca.courier_user_id = cp.user_id
       WHERE cp.user_id = $1
       FOR UPDATE OF cp, ca`,
      [courierUserId]
    );
    const courier = courierResult.rows[0];
    if (!courier || courier.status !== "approved") throw new ForbiddenException("An approved courier account is required.");
    if (parcel.request_mode === "driver_request" && courier.driver_enabled !== true) {
      throw new ForbiddenException("Enable driver mode to accept driver requests.");
    }
    if (!courierCanServe(courier.service_category_slug, parcel.delivery_type_slug ?? "parcel")) {
      throw new ForbiddenException("Your courier account is not approved for this delivery type.");
    }
    if (!courier.is_online || !courier.accepting_offers || courier.active_order_id) {
      throw new ConflictException("Go online and finish your active delivery before accepting a parcel.");
    }
    const radius = attemptNo === null
      ? this.config.dispatchRadiusMeters
      : parcelDispatchRadiusMeters(this.config.dispatchRadiusMeters, attemptNo);
    const distanceToPickup = courier.courier_latitude === null || courier.courier_longitude === null
      ? null
      : haversineMeters(
          { latitude: Number(courier.courier_latitude), longitude: Number(courier.courier_longitude) },
          { latitude: Number(parcel.pickup_latitude), longitude: Number(parcel.pickup_longitude) }
        );
    if (distanceToPickup === null || distanceToPickup > radius) {
      throw new ConflictException("This parcel is outside your current pickup radius.");
    }
    const needed = REQUIRED_CAPACITY[parcel.package_size] ?? 1;
    if (courier.capacity_units < needed) throw new ConflictException("This package exceeds your approved courier capacity.");
    const activeDelivery = await client.query(
      `SELECT 1 FROM delivery_assignments
       WHERE courier_user_id = $1 AND status IN ('accepted','arrived_pickup','picked_up') LIMIT 1`,
      [courierUserId]
    );
    const hasActiveParcel = await hasActiveParcelRequest(client, courierUserId);
    if (!canCourierAcceptParcel({
      activeOrderId: courier.active_order_id,
      hasActiveDeliveryAssignment: (activeDelivery.rowCount ?? 0) > 0,
      hasActiveParcel
    })) {
      throw new ConflictException("Complete your active delivery or parcel before accepting another.");
    }
    this.assertRequestTransition(parcel.request_mode, parcel.status, 'assigned');
    if (offerId) {
      await client.query(
        `UPDATE parcel_dispatch_offers SET status = 'accepted', responded_at = now() WHERE id = $1 AND status = 'pending'`,
        [offerId]
      );
      await client.query(
        `UPDATE parcel_dispatch_offers SET status = 'cancelled', responded_at = now()
         WHERE parcel_request_id = $1 AND id <> $2 AND status = 'pending'`,
        [parcel.id, offerId]
      );
    }
    await client.query(
      `UPDATE parcel_requests
       SET status = 'assigned', assigned_courier_user_id = $2, assigned_at = now(),
           dispatch_next_attempt_at = NULL, updated_by = $2
       WHERE id = $1`,
      [parcel.id, courierUserId]
    );
    await this.recordStatusEvent(client, parcel.id, parcel.status, "assigned", courierUserId, offerId ? { offerId } : {});
    await client.query(
      "UPDATE courier_availability SET accepting_offers = false, updated_at = now() WHERE courier_user_id = $1",
      [courierUserId]
    );
    await this.notifications.create({
      userId: parcel.requester_user_id,
      type: "parcel.courier_assigned",
      title: "Courier assigned",
      body: "A courier accepted your parcel request.",
      data: { parcelRequestId: parcel.id, status: "assigned" }
    }, client);
    await this.notifications.create({
      userId: courierUserId,
      type: "parcel.assigned",
      title: "Parcel accepted",
      body: "Open the parcel details for pickup and recipient information.",
      data: { parcelRequestId: parcel.id, status: "assigned" }
    }, client);
    await this.audit.record({
      actorUserId: courierUserId,
      action: offerId ? "parcel.dispatch_offer_accepted" : "parcel.courier_assigned",
      entityType: "parcel_request",
      entityId: parcel.id,
      requestId,
      metadata: { requesterUserId: parcel.requester_user_id, offerId }
    }, client);
  }

  async transitionAsCourier(
    courierUserId: string,
    id: string,
    action: "picked_up" | "in_transit" | "delivered",
    deliveryCode: string | undefined,
    requestId: string | null
  ) {
    const outcome = await this.database.withTransaction(async (client) => {
      const result = await client.query<ParcelRow>(
        "SELECT * FROM parcel_requests WHERE id = $1 FOR UPDATE",
        [id]
      );
      const parcel = result.rows[0];
      if (!parcel) throw new NotFoundException("Parcel request not found.");
      if (parcel.assigned_courier_user_id !== courierUserId) {
        throw new ForbiddenException("This parcel is assigned to a different courier.");
      }
      const nextStatus = action as ParcelRequestStatus;
      try {
        this.assertRequestTransition(parcel.request_mode, parcel.status, nextStatus);
      } catch {
        throw new ConflictException("This parcel cannot take that action in its current status.");
      }
      const isDriverRequest = parcel.request_mode === "driver_request";
      const requiresCode = !isDriverRequest || Boolean(parcel.delivery_code_hash);
      if (action === "delivered" && requiresCode) {
        if (parcel.delivery_attempt_count >= 5) {
          throw new ConflictException("Recipient code attempts are locked. Contact support to verify this handoff.");
        }
        const code = deliveryCode?.trim() ?? "";
        if (!/^\d{6}$/.test(code) || !parcel.delivery_code_hash || !this.matchesCode(code, parcel.delivery_code_hash)) {
          await client.query(
            "UPDATE parcel_requests SET delivery_attempt_count = delivery_attempt_count + 1, updated_by = $2 WHERE id = $1",
            [id, courierUserId]
          );
          return { invalidCode: true as const };
        }
      }
      await client.query(
        `UPDATE parcel_requests SET status = $2,
           picked_up_at = CASE WHEN $2 = 'picked_up' THEN now() ELSE picked_up_at END,
           delivered_at = CASE WHEN $2 = 'delivered' THEN now() ELSE delivered_at END,
           updated_by = $3
         WHERE id = $1`,
        [id, nextStatus, courierUserId]
      );
      await this.recordStatusEvent(client, id, parcel.status, nextStatus, courierUserId, {
        requestMode: parcel.request_mode ?? "send_package",
        codeVerified: action === "delivered" && requiresCode
      });
      if (action === "delivered") {
        await client.query(
          "UPDATE courier_availability SET accepting_offers = is_online AND active_order_id IS NULL, updated_at = now() WHERE courier_user_id = $1",
          [courierUserId]
        );
        await this.payments.recordParcelDelivered(id, courierUserId, client);
        await this.notifications.create({
          userId: parcel.requester_user_id,
          type: "parcel.delivered",
          title: isDriverRequest ? "Trip completed" : "Parcel delivered",
          body: isDriverRequest ? "Your driver completed the trip." : "Your recipient confirmed the parcel delivery.",
          data: { parcelRequestId: id, status: "delivered", requestMode: parcel.request_mode ?? "send_package" }
        }, client);
      } else {
        await this.notifications.create({
          userId: parcel.requester_user_id,
          type: `parcel.${nextStatus}`,
          title: isDriverRequest
            ? (nextStatus === "picked_up" ? "Driver arrived & picked up" : "Trip in progress")
            : (nextStatus === "picked_up" ? "Parcel picked up" : "Parcel in transit"),
          body: isDriverRequest
            ? (nextStatus === "picked_up" ? "Your driver has started the pickup." : "You are on the way to your destination.")
            : (nextStatus === "picked_up" ? "The courier collected your parcel." : "Your parcel is on its way to the recipient."),
          data: { parcelRequestId: id, status: nextStatus, requestMode: parcel.request_mode ?? "send_package" }
        }, client);
      }
      await this.audit.record({
        actorUserId: courierUserId,
        action: `parcel.${nextStatus}`,
        entityType: "parcel_request",
        entityId: id,
        requestId,
        metadata: { from: parcel.status, to: nextStatus }
      }, client);
      await client.query(
        "INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload) VALUES ('parcel.status_changed','parcel_request',$1,$2)",
        [id, JSON.stringify({ parcelRequestId: id, status: nextStatus })]
      );
      return { invalidCode: false as const };
    });
    if (outcome.invalidCode) throw new BadRequestException("The recipient delivery code is incorrect.");
    return this.detail(courierUserId, id);
  }

  async detail(userId: string, id: string) {
    const row = await this.getParcel(id);
    const isRequester = row.requester_user_id === userId;
    const isAssignedCourier = row.assigned_courier_user_id === userId;
    if (!isRequester && !isAssignedCourier) throw new ForbiddenException("You cannot view this parcel request.");
    const events = await this.database.query<{
      from_status: string | null; to_status: string; metadata: Record<string, unknown>; created_at: Date; actor_user_id: string | null;
    }>(
      "SELECT from_status, to_status, metadata, created_at, actor_user_id FROM parcel_status_events WHERE parcel_request_id = $1 ORDER BY created_at ASC",
      [id]
    );
    const activeStatuses = ["assigned", "picked_up", "in_transit"];
    const media = await this.media.listParcelMedia(userId, id);
    const requestMode: ParcelRequestMode = row.request_mode === "driver_request" ? "driver_request" : "send_package";
    const requiresDeliveryCode = requestMode !== "driver_request" || Boolean(row.delivery_code_hash);
    return {
      id: row.id,
      status: row.status,
      requestMode,
      requiresDeliveryCode,
      deliveryTypeSlug: row.delivery_type_slug,
      deliveryTypeLabel: row.delivery_type_name ?? row.delivery_type_slug,
      pickup: {
        addressLine: row.pickup_address_line,
        latitude: row.pickup_latitude === null ? null : Number(row.pickup_latitude),
        longitude: row.pickup_longitude === null ? null : Number(row.pickup_longitude)
      },
      dropoff: {
        addressLine: row.dropoff_address_line,
        latitude: row.dropoff_latitude === null ? null : Number(row.dropoff_latitude),
        longitude: row.dropoff_longitude === null ? null : Number(row.dropoff_longitude)
      },
      recipient: row.recipient_name || row.recipient_phone_e164 ? {
        name: row.recipient_name ?? null,
        phoneE164: row.recipient_phone_e164 ?? null
      } : null,
      packageDescription: row.package_description,
      packageSize: row.package_size,
      declaredValueMinor: row.declared_value_minor === null ? null : Number(row.declared_value_minor),
      estimatedPriceMinor: row.estimated_price_minor === null ? null : Number(row.estimated_price_minor),
      currency: row.currency,
      notes: row.notes,
      media,
      scheduledPickupAt: row.scheduled_pickup_at?.toISOString() ?? null,
      assignedCourier: row.assigned_courier_user_id ? {
        userId: row.assigned_courier_user_id,
        displayName: row.courier_display_name ?? null
      } : null,
      deliveryCode: isRequester && requiresDeliveryCode && activeStatuses.includes(row.status)
        ? this.deliveryCodeForParcel(row.id)
        : null,
      timeline: events.rows.map((event) => ({
        fromStatus: event.from_status,
        status: event.to_status,
        metadata: event.metadata,
        actorUserId: event.actor_user_id,
        createdAt: event.created_at.toISOString()
      })),
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString()
    };
  }

  async tracking(userId: string, id: string) {
    const row = await this.getParcel(id);
    if (row.requester_user_id !== userId && row.assigned_courier_user_id !== userId) {
      throw new ForbiddenException("You cannot track this parcel request.");
    }
    if (!row.assigned_courier_user_id || !ACTIVE_PARCEL_REQUEST_STATUSES.includes(row.status as (typeof ACTIVE_PARCEL_REQUEST_STATUSES)[number])) {
      return { status: row.status, courier: null };
    }
    const location = await this.database.query<{
      display_name: string | null; latitude: number | null; longitude: number | null; last_seen_at: Date | null;
    }>(
      `SELECT u.display_name, ST_Y(ca.last_location::geometry) AS latitude,
              ST_X(ca.last_location::geometry) AS longitude, ca.last_seen_at
       FROM courier_availability ca JOIN users u ON u.id = ca.courier_user_id
       WHERE ca.courier_user_id = $1`,
      [row.assigned_courier_user_id]
    );
    const courier = location.rows[0];
    const isFresh = courier?.last_seen_at ? Date.now() - courier.last_seen_at.getTime() < 120_000 : false;
    return {
      status: row.status,
      courier: courier ? {
        displayName: courier.display_name,
        location: courier.latitude === null ? null : { latitude: Number(courier.latitude), longitude: Number(courier.longitude) },
        lastSeenAt: courier.last_seen_at?.toISOString() ?? null,
        isFresh
      } : null
    };
  }

  async cancel(userId: string, id: string, reason: string | undefined, requestId: string | null) {
    const shouldRefund = await this.database.withTransaction(async (client) => {
      const result = await client.query<ParcelRow>(
        "SELECT * FROM parcel_requests WHERE id = $1 FOR UPDATE",
        [id]
      );
      const parcel = result.rows[0];
      if (!parcel) throw new NotFoundException("Parcel request not found.");
      if (parcel.requester_user_id !== userId) throw new ForbiddenException("You cannot cancel this parcel request.");
      try {
        this.assertRequestTransition(parcel.request_mode, parcel.status, "cancelled");
      } catch {
        throw new ConflictException("This parcel can no longer be cancelled by the sender.");
      }
      await client.query(
        `UPDATE parcel_requests SET status = 'cancelled', cancelled_at = now(), cancel_reason = $2,
           assigned_courier_user_id = NULL, dispatch_next_attempt_at = NULL, updated_by = $3
         WHERE id = $1`,
        [id, reason?.trim() || null, userId]
      );
      await client.query(
        `UPDATE parcel_dispatch_offers SET status = 'cancelled', responded_at = now()
         WHERE parcel_request_id = $1 AND status = 'pending'`,
        [id]
      );
      await this.recordStatusEvent(client, id, parcel.status, "cancelled", userId, { reason: reason?.trim() || null });
      if (parcel.assigned_courier_user_id) {
        await client.query(
          "UPDATE courier_availability SET accepting_offers = is_online AND active_order_id IS NULL, updated_at = now() WHERE courier_user_id = $1",
          [parcel.assigned_courier_user_id]
        );
        await this.notifications.create({
          userId: parcel.assigned_courier_user_id,
          type: "parcel.cancelled",
          title: "Parcel cancelled",
          body: "The sender cancelled this parcel before pickup.",
          data: { parcelRequestId: id, status: "cancelled" }
        }, client);
      }
      await this.audit.record({
        actorUserId: userId,
        action: "parcel.cancelled",
        entityType: "parcel_request",
        entityId: id,
        requestId,
        metadata: { from: parcel.status, reason: reason?.trim() || null }
      }, client);
      return parcel.payment_status === "PAID";
    });
    let refundStatus: string | null = null;
    if (shouldRefund) {
      try {
        const refund = await this.payments.refundParcelIfUnassigned(id, reason?.trim() || "Parcel request cancelled before pickup.");
        refundStatus = typeof refund === "string" ? refund : refund.status ?? "PENDING";
      } catch (error) {
        refundStatus = "PENDING";
        this.logger.error(`Parcel cancellation refund could not be started for ${id}`, error instanceof Error ? error.stack : undefined);
      }
    }
    return { id, status: "cancelled", refundStatus };
  }

  private async getParcel(id: string): Promise<ParcelRow> {
    const result = await this.database.query<ParcelRow>(
      `SELECT pr.*, u.display_name AS courier_display_name, cdt.display_name AS delivery_type_name
       FROM parcel_requests pr LEFT JOIN users u ON u.id = pr.assigned_courier_user_id
       LEFT JOIN courier_delivery_types cdt ON cdt.slug = pr.delivery_type_slug
       WHERE pr.id = $1`,
      [id]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Parcel request not found.");
    return row;
  }

  private async quote(pickupLatitude: number, pickupLongitude: number, dropoffLatitude: number, dropoffLongitude: number, deliveryTypeSlug: string) {
    let distanceMeters = haversineMeters(
      { latitude: pickupLatitude, longitude: pickupLongitude },
      { latitude: dropoffLatitude, longitude: dropoffLongitude }
    );
    let durationSeconds = Math.max(300, Math.round((distanceMeters / 1000 / 25) * 3600));
    let distanceIsRoadNetwork = false;
    try {
      const route = await this.maps.route({
        locations: [
          { latitude: pickupLatitude, longitude: pickupLongitude },
          { latitude: dropoffLatitude, longitude: dropoffLongitude }
        ],
        profile: "auto",
        alternates: 0,
        language: "en"
      });
      if (route.distanceMeters > 0) {
        distanceMeters = route.distanceMeters;
        distanceIsRoadNetwork = route.provider === "valhalla";
      }
      if (route.durationSeconds > 0) {
        durationSeconds = route.durationSeconds;
      } else if (distanceMeters > 0) {
        durationSeconds = Math.max(300, Math.round((distanceMeters / 1000 / 25) * 3600));
      }
    } catch {
      // Keep a clearly marked straight-line estimate when routing is unavailable.
    }
    const pricing = await this.database.query<ParcelPriceRule>(
      `SELECT base_delivery_fee_minor, per_km_fee_minor, minimum_delivery_fee_minor,
              maximum_delivery_fee_minor, service_fee_minor, night_surcharge_minor, currency
       FROM pricing_rules
       WHERE is_active = true AND city_id IS NULL AND service_category_slug IN ($1, 'parcel')
         AND effective_from <= now() AND (effective_to IS NULL OR effective_to > now())
       ORDER BY CASE WHEN service_category_slug = $1 THEN 0 ELSE 1 END, effective_from DESC LIMIT 1`,
      [deliveryTypeSlug]
    );
    const rule = pricing.rows[0];
    const price = calculateDeliveryPrice({
      rule: {
        baseFeeMinor: BigInt(rule?.base_delivery_fee_minor ?? this.config.deliveryFeeMinor.toString()),
        perKilometerMinor: BigInt(rule?.per_km_fee_minor ?? "0"),
        minimumFeeMinor: BigInt(rule?.minimum_delivery_fee_minor ?? "0"),
        maximumFeeMinor: BigInt(rule?.maximum_delivery_fee_minor ?? "1000000"),
        serviceFeeMinor: BigInt(rule?.service_fee_minor ?? this.config.serviceFeeMinor.toString()),
        nightSurchargeMinor: BigInt(rule?.night_surcharge_minor ?? "0"),
        currency: rule?.currency ?? this.config.defaultCurrency
      },
      distanceMeters,
      distanceIsRoadNetwork,
      at: new Date()
    });
    return {
      distanceMeters: Math.round(distanceMeters),
      durationSeconds: Math.round(durationSeconds),
      estimatedDurationMinutes: Math.max(1, Math.round(durationSeconds / 60)),
      estimatedPriceMinor: Number(price.grandTotalMinor),
      currency: price.currency,
      distanceIsRoadNetwork
    };
  }

  private validateCoordinates(input: Pick<ParcelCreateInput, "pickupLatitude" | "pickupLongitude" | "dropoffLatitude" | "dropoffLongitude">): void {
    const coordinates = [
      input.pickupLatitude, input.pickupLongitude, input.dropoffLatitude, input.dropoffLongitude
    ];
    if (coordinates.some((value) => !Number.isFinite(value))) {
      throw new BadRequestException("Pin both pickup and drop-off locations on the map.");
    }
    if (input.pickupLatitude < -90 || input.pickupLatitude > 90 ||
        input.dropoffLatitude < -90 || input.dropoffLatitude > 90 ||
        input.pickupLongitude < -180 || input.pickupLongitude > 180 ||
        input.dropoffLongitude < -180 || input.dropoffLongitude > 180) {
      throw new BadRequestException("Pickup and drop-off coordinates are outside valid map bounds.");
    }
    const distanceMeters = haversineMeters(
      { latitude: input.pickupLatitude, longitude: input.pickupLongitude },
      { latitude: input.dropoffLatitude, longitude: input.dropoffLongitude }
    );
    if (distanceMeters < 20) {
      throw new BadRequestException("Pickup and drop-off must be different locations.");
    }
    if (distanceMeters > 250_000) {
      throw new BadRequestException("Drop-off is too far from pickup for parcel delivery.");
    }
  }

  private validateCreateInput(
    input: ParcelCreateInput,
    requestMode: ParcelRequestMode,
    normalizedPhone: string | null
  ): void {
    this.validateCoordinates(input);
    if (input.pickupAddressLine.trim().length < 3 || input.dropoffAddressLine.trim().length < 3) {
      throw new BadRequestException("Add a readable address for both pinned locations.");
    }
    const isDriverRequest = requestMode === "driver_request";
    const recipientName = input.recipientName?.trim() ?? "";
    const rawPhone = input.recipientPhoneE164?.trim() ?? "";
    const description = input.packageDescription?.trim() ?? "";

    if (isDriverRequest) {
      if (rawPhone.length > 0 && !normalizedPhone) {
        throw new BadRequestException("Enter a valid phone number, such as 0911234567 or +251911234567.");
      }
      if (recipientName.length > 120) {
        throw new BadRequestException("Contact name must be 120 characters or fewer.");
      }
      if (description.length > 500) {
        throw new BadRequestException("Description must be 500 characters or fewer.");
      }
    } else {
      if (recipientName.length < 2) {
        throw new BadRequestException("Enter the recipient's name so the courier knows who to hand the package to.");
      }
      if (!normalizedPhone) {
        throw new BadRequestException("Enter a valid recipient phone number, such as 0911234567 or +251911234567.");
      }
      if (description.length < 3 || description.length > 500) {
        throw new BadRequestException("Describe the parcel in 3 to 500 characters.");
      }
      const normalized = description.toLowerCase();
      if (RESTRICTED_TERMS.some((term) => normalized.includes(term))) {
        throw new BadRequestException("This item is restricted from the parcel network.");
      }
    }
    if (input.declaredValueMinor !== undefined && input.declaredValueMinor !== null &&
        (!Number.isInteger(input.declaredValueMinor) || input.declaredValueMinor < 0 || input.declaredValueMinor > 100_000_000)) {
      throw new BadRequestException("Declared value must be a non-negative amount within the allowed limit.");
    }
  }

  private assertRequestTransition(requestMode: string | null | undefined, from: string, to: string) {
    if ((requestMode ?? 'parcel_delivery') === 'driver_request') {
      assertDriverRequestTransition(from as DriverRequestStatus, to as DriverRequestStatus);
      return;
    }
    assertParcelTransition(from as ParcelRequestStatus, to as ParcelRequestStatus);
  }

  private async recordStatusEvent(
    client: PoolClient,
    parcelId: string,
    fromStatus: string | null,
    toStatus: string,
    actorUserId: string | null,
    metadata: Record<string, unknown>
  ): Promise<void> {
    await client.query(
      "INSERT INTO parcel_status_events (parcel_request_id, from_status, to_status, actor_user_id, metadata) VALUES ($1,$2,$3,$4,$5)",
      [parcelId, fromStatus, toStatus, actorUserId, JSON.stringify(metadata)]
    );
  }

  private deliveryCodeForParcel(parcelId: string): string {
    const secret = this.config.authTokenSecret ?? "development-parcel-code-secret";
    const digest = createHmac("sha256", secret).update(`parcel:${parcelId}`).digest();
    return (digest.readUInt32BE(0) % 1_000_000).toString().padStart(6, "0");
  }

  private hashCode(code: string): string {
    const secret = this.config.authTokenSecret ?? "development-parcel-code-secret";
    return createHmac("sha256", secret).update(`verify:${code}`).digest("hex");
  }

  private matchesCode(code: string, expectedHash: string): boolean {
    const expected = Buffer.from(expectedHash, "hex");
    const actual = Buffer.from(this.hashCode(code), "hex");
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }
}

export function courierCanServe(serviceCategorySlug: string | null, deliveryTypeSlug: string): boolean {
  return serviceCategorySlug === null || serviceCategorySlug === "courier" || serviceCategorySlug === deliveryTypeSlug;
}

