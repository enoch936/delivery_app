import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { StorageService } from "../../common/storage/storage.service.js";
import {
  allowedCourierActions,
  effectiveProofMode,
  failureReason,
  type CourierAction,
  type FailureReasonCode
} from "@delivery-app/domain";
import { readRuntimeConfig } from "../../config/runtime-config.js";
import { DatabaseService } from "../../database/database.service.js";
import { haversineMeters } from "../../geo/distance.js";
import { COURIER_AVAILABILITY_TTL_SECONDS, courierAvailabilityKey, LatestLocationService } from "../../redis/latest-location.service.js";
import { RedisService } from "../../redis/redis.service.js";
import { OrdersService } from "../orders/orders.service.js";
import { SupportService } from "../support/support.service.js";

type CourierDeliveryRow = {
  assignment_id: string; assignment_status: string; accepted_at: Date | null; arrived_at: Date | null;
  picked_up_at: Date | null; delivered_at: Date | null;
  failure_reason_code: string | null; failure_notes: string | null; return_required: boolean;
  return_status: string; return_confirmed_at: Date | null; return_notes: string | null;
  order_id: string; order_number: string; order_status: string; order_kind: string; payment_status: string;
  total_minor: string; currency: string; delivery_fee_minor: string; tip_minor: string;
  delivery_estimate_minutes: number | null; delivery_address_snapshot: Record<string, unknown> | null;
  delivery_instructions: string | null; delivery_proof_required: boolean; delivery_proof_mode: string | null;
  delivery_lat: number | null; delivery_lng: number | null;
  merchant_name: string; pickup_address: string | null;
  merchant_contact_name: string | null; merchant_contact_phone: string | null;
  pickup_lat: number | null; pickup_lng: number | null;
  delivery_address: string | null; delivery_recipient_name: string | null; delivery_contact_phone: string | null;
  customer_name: string | null; customer_first_name: string | null; customer_last_name: string | null;
  customer_phone: string | null; customer_email: string | null;
};

type CourierProfileRow = {
  user_id: string; status: string; full_name: string | null; email: string | null; avatar_url: string | null; vehicle_type: string; vehicle_plate: string | null;
  vehicle_model: string | null; license_number: string | null; service_zone_id: string | null; city_id: string | null;
  service_category_slug: string | null; capacity_units: number; rating_average: string; completed_deliveries: number;
  rejection_reason: string | null; last_decision_reason: string | null; availability_preferences: Record<string, unknown> | null;
  verification_submitted_at: Date | null; suspended_at: Date | null; reactivated_at: Date | null; created_at: Date;
  is_online: boolean | null; accepting_offers: boolean | null; last_seen_at: Date | null;
  latitude: number | null; longitude: number | null; active_order_id: string | null;
};

const LOCATION_RETENTION_BATCH_SIZE = 1_000;
const LOCATION_RETENTION_MAX_BATCHES = 100;
const LOCATION_FLUSH_INTERVAL_MS = 3_000;
const LOCATION_BUFFER_LIMIT = 2_000;
const SAMPLE_MIN_INTERVAL_MS = 10_000;
const SAMPLE_MIN_DISTANCE_METERS = 10;

type CachedCourierAvailability = Readonly<{ isOnline: boolean; activeOrderId: string | null }>;
type PendingLocationWrite = Readonly<{
  courierUserId: string;
  activeOrderId: string | null;
  latitude: number;
  longitude: number;
  accuracyMeters: number | null;
  headingDegrees: number | null;
  speedMps: number | null;
  recordedAt: string;
  idempotencyKey: string | null;
}>;

const DELIVERY_SELECT = `
  SELECT da.id AS assignment_id, da.status AS assignment_status, da.accepted_at, da.arrived_at,
         da.picked_up_at, da.delivered_at,
         da.failure_reason_code, da.failure_notes, da.return_required, da.return_status,
         da.return_confirmed_at, da.return_notes,
         o.id AS order_id, o.order_number, o.status AS order_status, o.kind AS order_kind,
         o.payment_status, o.total_minor, o.currency, o.delivery_fee_minor, o.tip_minor,
         o.delivery_estimate_minutes, o.delivery_address_snapshot, o.delivery_instructions,
         o.delivery_proof_required, o.delivery_proof_mode, o.delivery_lat, o.delivery_lng,
         COALESCE(o.merchant_name_snapshot, m.display_name) AS merchant_name,
         ml.address_line AS pickup_address,
         ml.contact_name AS merchant_contact_name, ml.contact_phone_e164 AS merchant_contact_phone,
         ST_Y(ml.location::geometry) AS pickup_lat, ST_X(ml.location::geometry) AS pickup_lng,
         COALESCE(o.delivery_address_snapshot->>'addressLine', ca.address_line) AS delivery_address,
         COALESCE(o.delivery_address_snapshot->>'recipientName', ca.recipient_name) AS delivery_recipient_name,
         COALESCE(o.delivery_address_snapshot->>'phoneE164', ca.phone_e164) AS delivery_contact_phone,
         cusr.display_name AS customer_name,
         to_jsonb(cusr)->>'first_name' AS customer_first_name, to_jsonb(cusr)->>'last_name' AS customer_last_name,
         cusr.phone_e164 AS customer_phone, cusr.email AS customer_email
  FROM delivery_assignments da
  JOIN orders o ON o.id = da.order_id
  JOIN merchants m ON m.id = o.merchant_id
  LEFT JOIN merchant_locations ml ON ml.id = o.merchant_location_id
  LEFT JOIN customer_addresses ca ON ca.id = o.delivery_address_id
  LEFT JOIN users cusr ON cusr.id = o.user_id
`;

@Injectable()
export class CourierService implements OnModuleInit, OnModuleDestroy {
  private retentionTimer: NodeJS.Timeout | undefined;
  private flushTimer: NodeJS.Timeout | undefined;
  private flushingLocations = false;
  private readonly pendingAvailability = new Map<string, PendingLocationWrite>();
  private readonly pendingSamples: PendingLocationWrite[] = [];
  private readonly lastBufferedSample = new Map<string, { latitude: number; longitude: number; recordedAtMs: number }>();

  constructor(
    private readonly database: DatabaseService,
    private readonly orders: OrdersService,
    private readonly support: SupportService,
    private readonly latestLocation: LatestLocationService,
    private readonly redis: RedisService,
    private readonly storage: StorageService
  ) {}

  onModuleInit(): void {
    this.retentionTimer = setInterval(() => { void this.cleanupLocationHistory(); }, 60 * 60 * 1000);
    this.retentionTimer.unref();
    this.flushTimer = setInterval(() => { void this.flushLocationBuffer(); }, LOCATION_FLUSH_INTERVAL_MS);
    this.flushTimer.unref();
    void this.cleanupLocationHistory();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.retentionTimer) clearInterval(this.retentionTimer);
    if (this.flushTimer) clearInterval(this.flushTimer);
    await this.flushLocationBuffer();
  }

  private async getCachedAvailability(userId: string): Promise<CachedCourierAvailability> {
    const cacheKey = courierAvailabilityKey(userId);
    const cached = await this.redis.getJson<CachedCourierAvailability>(cacheKey);
    if (cached) return cached;
    const result = await this.database.query<{ active_order_id: string | null; is_online: boolean }>(
      "SELECT active_order_id, is_online FROM courier_availability WHERE courier_user_id = $1",
      [userId]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Courier availability not initialized.");
    const state: CachedCourierAvailability = { isOnline: row.is_online, activeOrderId: row.active_order_id };
    void this.redis.setJson(cacheKey, state, COURIER_AVAILABILITY_TTL_SECONDS);
    return state;
  }

  private bufferLocationWrite(entry: PendingLocationWrite): void {
    if (this.pendingAvailability.size >= LOCATION_BUFFER_LIMIT && !this.pendingAvailability.has(entry.courierUserId)) {
      const oldest = this.pendingAvailability.keys().next().value;
      if (oldest) this.pendingAvailability.delete(oldest);
    }
    this.pendingAvailability.set(entry.courierUserId, entry);
    if (entry.activeOrderId) {
      const sampleKey = `${entry.courierUserId}:${entry.activeOrderId}`;
      const recordedAtMs = Date.parse(entry.recordedAt);
      const prev = this.lastBufferedSample.get(sampleKey);
      const moved = !prev || haversineMeters({ latitude: prev.latitude, longitude: prev.longitude }, { latitude: entry.latitude, longitude: entry.longitude }) >= SAMPLE_MIN_DISTANCE_METERS;
      const elapsed = !prev || recordedAtMs - prev.recordedAtMs >= SAMPLE_MIN_INTERVAL_MS;
      if (entry.idempotencyKey || moved || elapsed) {
        if (this.pendingSamples.length >= LOCATION_BUFFER_LIMIT) this.pendingSamples.shift();
        this.pendingSamples.push(entry);
        this.lastBufferedSample.set(sampleKey, { latitude: entry.latitude, longitude: entry.longitude, recordedAtMs });
      }
    }
    if (this.pendingSamples.length >= 250 || this.pendingAvailability.size >= 250) {
      void this.flushLocationBuffer();
    }
  }

  async flushLocationBuffer(): Promise<void> {
    if (this.flushingLocations) return;
    if (this.pendingAvailability.size === 0 && this.pendingSamples.length === 0) return;
    this.flushingLocations = true;
    const availabilityBatch = [...this.pendingAvailability.values()];
    const sampleBatch = this.pendingSamples.splice(0, this.pendingSamples.length);
    this.pendingAvailability.clear();
    try {
      if (availabilityBatch.length > 0) {
        await this.database.query(
          `UPDATE courier_availability ca SET
             last_location = ST_SetSRID(ST_MakePoint(b.lng, b.lat), 4326),
             last_seen_at = b.recorded_at,
             location_recorded_at = b.recorded_at,
             accuracy_meters = b.accuracy_meters,
             heading_degrees = b.heading_degrees,
             speed_mps = b.speed_mps,
             updated_at = now()
           FROM unnest($1::uuid[], $2::float8[], $3::float8[], $4::float8[], $5::float8[], $6::float8[], $7::timestamptz[])
             AS b(courier_user_id, lng, lat, accuracy_meters, heading_degrees, speed_mps, recorded_at)
           WHERE ca.courier_user_id = b.courier_user_id`,
          [
            availabilityBatch.map((e) => e.courierUserId),
            availabilityBatch.map((e) => e.longitude),
            availabilityBatch.map((e) => e.latitude),
            availabilityBatch.map((e) => e.accuracyMeters),
            availabilityBatch.map((e) => e.headingDegrees),
            availabilityBatch.map((e) => e.speedMps),
            availabilityBatch.map((e) => e.recordedAt)
          ]
        );
      }
      if (sampleBatch.length > 0) {
        await this.database.query(
          `INSERT INTO courier_location_samples (courier_user_id, order_id, assignment_id, location, accuracy_meters, heading_degrees, speed_mps, client_operation_id, recorded_at)
           SELECT b.courier_user_id, b.order_id, da.id, ST_SetSRID(ST_MakePoint(b.lng, b.lat), 4326),
                  b.accuracy_meters, b.heading_degrees, b.speed_mps, b.client_operation_id, b.recorded_at
           FROM unnest($1::uuid[], $2::uuid[], $3::float8[], $4::float8[], $5::float8[], $6::float8[], $7::float8[], $8::text[], $9::timestamptz[])
             AS b(courier_user_id, order_id, lng, lat, accuracy_meters, heading_degrees, speed_mps, client_operation_id, recorded_at)
           LEFT JOIN LATERAL (
             SELECT id FROM delivery_assignments
              WHERE order_id = b.order_id AND courier_user_id = b.courier_user_id
                AND status IN ('accepted','arrived_pickup','picked_up')
              ORDER BY created_at DESC LIMIT 1
           ) da ON true
           ON CONFLICT DO NOTHING`,
          [
            sampleBatch.map((e) => e.courierUserId),
            sampleBatch.map((e) => e.activeOrderId),
            sampleBatch.map((e) => e.longitude),
            sampleBatch.map((e) => e.latitude),
            sampleBatch.map((e) => e.accuracyMeters),
            sampleBatch.map((e) => e.headingDegrees),
            sampleBatch.map((e) => e.speedMps),
            sampleBatch.map((e) => e.idempotencyKey),
            sampleBatch.map((e) => e.recordedAt)
          ]
        );
      }
      if (this.lastBufferedSample.size > LOCATION_BUFFER_LIMIT) this.lastBufferedSample.clear();
    } catch {
      for (const entry of availabilityBatch) {
        if (!this.pendingAvailability.has(entry.courierUserId) && this.pendingAvailability.size < LOCATION_BUFFER_LIMIT) {
          this.pendingAvailability.set(entry.courierUserId, entry);
        }
      }
      const room = Math.max(0, LOCATION_BUFFER_LIMIT - this.pendingSamples.length);
      if (room > 0) this.pendingSamples.unshift(...sampleBatch.slice(-room));
    } finally {
      this.flushingLocations = false;
    }
  }

  private async cleanupLocationHistory(): Promise<void> {
    const retentionDays = readRuntimeConfig().trackingHistoryRetentionDays;
    try {
      for (let batch = 0; batch < LOCATION_RETENTION_MAX_BATCHES; batch += 1) {
        const result = await this.database.query<{ id: number }>(
          `WITH expired AS (
             SELECT id FROM courier_location_samples
             WHERE recorded_at < now() - make_interval(days => $2)
             ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED
           )
           DELETE FROM courier_location_samples WHERE id IN (SELECT id FROM expired)`,
          [LOCATION_RETENTION_BATCH_SIZE, retentionDays]
        );
        if ((result.rowCount ?? 0) < LOCATION_RETENTION_BATCH_SIZE) return;
      }
    } catch {
      return;
    }
  }

  async profile(userId: string) {
    const result = await this.database.query<CourierProfileRow & { work_address_line: string | null; work_area_label: string | null; work_latitude: number | null; work_longitude: number | null; work_radius_meters: number | null; work_area_updated_at: Date | null }>(
      `SELECT cp.*, COALESCE(u.avatar_url, cp.avatar_url) AS avatar_url,
              ca.is_online, ca.accepting_offers, ca.last_seen_at, ca.active_order_id,
              ST_Y(ca.last_location::geometry) AS latitude, ST_X(ca.last_location::geometry) AS longitude,
              cp.work_address_line, cp.work_area_label,
              COALESCE(cp.work_latitude, ST_Y(cp.work_location::geometry)) AS work_latitude,
              COALESCE(cp.work_longitude, ST_X(cp.work_location::geometry)) AS work_longitude,
              cp.work_radius_meters, cp.work_area_updated_at
       FROM courier_profiles cp
       JOIN users u ON u.id = cp.user_id
       LEFT JOIN courier_availability ca ON ca.courier_user_id = cp.user_id
       WHERE cp.user_id = $1`,
      [userId]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Courier profile not found. Complete courier registration first.");
    const [documents, vehicles, requirementSet, payoutAccounts] = await Promise.all([
      this.database.query("SELECT id, document_type, status, review_notes, original_name, content_type, size_bytes, expires_at, created_at FROM courier_documents WHERE courier_user_id = $1 ORDER BY created_at DESC", [userId]),
      this.database.query("SELECT id, vehicle_type, plate_number, make_model, is_active FROM courier_vehicles WHERE courier_user_id = $1 ORDER BY created_at DESC", [userId]),
      this.requirements(userId),
      this.database.query("SELECT 1 FROM payout_accounts WHERE owner_type = 'courier' AND owner_id = $1 AND status = 'VERIFIED' LIMIT 1", [userId])
    ]);
    const labelForType = (type: string) =>
      type.split("_").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
    const approvedTypes = new Set(documents.rows.filter((doc) => doc.status === "approved").map((doc) => doc.document_type));
    const missingDocs = requirementSet.items.filter((item) => item.required && !approvedTypes.has(item.documentType));
    const hasVehicle = vehicles.rows.length > 0 || Boolean(row.vehicle_plate);
    const hasPayoutAccount = (payoutAccounts.rowCount ?? 0) > 0;
    const trainingCompletedAt = (row.availability_preferences as { onboarding?: { trainingCompletedAt?: string } } | null)?.onboarding?.trainingCompletedAt;
    const steps = [
      {
        key: "documents",
        label: "Verification documents",
        done: missingDocs.length === 0,
        missing: missingDocs.map((item) => labelForType(item.documentType)),
        fixAction: missingDocs[0] ? `upload_document:${missingDocs[0].documentType}` : null
      },
      {
        key: "vehicle",
        label: "Vehicle details",
        done: hasVehicle,
        missing: hasVehicle ? [] : ["Vehicle type and plate number"],
        fixAction: hasVehicle ? null : "edit_vehicle"
      },
      {
        key: "payout",
        label: "Bank or wallet",
        done: hasPayoutAccount,
        missing: hasPayoutAccount ? [] : ["Verified bank or mobile money account"],
        fixAction: hasPayoutAccount ? null : "add_payout"
      },
      {
        key: "training",
        label: "Safety training",
        done: Boolean(trainingCompletedAt),
        missing: trainingCompletedAt ? [] : ["Complete safety training"],
        fixAction: trainingCompletedAt ? null : "complete_training"
      }
    ];
    const completedSteps = steps.filter((step) => step.done).length;
    const verificationProgress = {
      completed: completedSteps,
      total: steps.length,
      percent: Math.round((completedSteps / steps.length) * 100),
      steps
    };
    return {
      userId: row.user_id, status: row.status, fullName: row.full_name, email: row.email, avatarUrl: row.avatar_url ?? null, vehicleType: row.vehicle_type,
      vehicleModel: row.vehicle_model, vehiclePlate: row.vehicle_plate, licenseNumber: row.license_number,
      serviceZoneId: row.service_zone_id, cityId: row.city_id, serviceCategorySlug: row.service_category_slug,
      capacityUnits: row.capacity_units, ratingAverage: Number(row.rating_average), completedDeliveries: row.completed_deliveries,
      rejectionReason: row.rejection_reason, lastDecisionReason: row.last_decision_reason,
      availabilityPreferences: row.availability_preferences ?? {},
      verificationSubmittedAt: row.verification_submitted_at?.toISOString() ?? null,
      verificationProgress,
      suspendedAt: row.suspended_at?.toISOString() ?? null, reactivatedAt: row.reactivated_at?.toISOString() ?? null,
      workArea: {
        label: row.work_area_label ?? null,
        addressLine: row.work_address_line ?? null,
        latitude: row.work_latitude === null || row.work_latitude === undefined ? null : Number(row.work_latitude),
        longitude: row.work_longitude === null || row.work_longitude === undefined ? null : Number(row.work_longitude),
        radiusMeters: row.work_radius_meters === null || row.work_radius_meters === undefined ? null : Number(row.work_radius_meters),
        updatedAt: row.work_area_updated_at?.toISOString() ?? null
      },
      availability: {
        isOnline: row.is_online ?? false, acceptingOffers: row.accepting_offers ?? false,
        lastSeenAt: row.last_seen_at?.toISOString() ?? null, activeOrderId: row.active_order_id,
        latitude: row.latitude === null ? null : Number(row.latitude), longitude: row.longitude === null ? null : Number(row.longitude)
      },
      documents: documents.rows.map((doc) => ({ id: doc.id, documentType: doc.document_type, status: doc.status, reviewNotes: doc.review_notes, originalName: doc.original_name, contentType: doc.content_type, sizeBytes: doc.size_bytes, expiresAt: (doc.expires_at as Date | null)?.toISOString() ?? null, createdAt: (doc.created_at as Date).toISOString() })),
      vehicles: vehicles.rows.map((vehicle) => ({ id: vehicle.id, vehicleType: vehicle.vehicle_type, plateNumber: vehicle.plate_number, makeModel: vehicle.make_model, isActive: vehicle.is_active })),
      createdAt: row.created_at.toISOString()
    };
  }

  async register(userId: string, input: Readonly<{ fullName: string; email?: string | undefined; cityId?: string | undefined; serviceCategorySlug?: string | undefined; vehicleType: string; vehicleModel?: string | undefined; vehiclePlate?: string | undefined; licenseNumber?: string | undefined; serviceZoneId?: string | undefined; capacityUnits?: number | undefined; availabilityPreferences?: Record<string, unknown> | undefined; driverEnabled?: boolean | undefined }>) {
    return this.database.withTransaction(async (client) => {
      const existing = await client.query("SELECT 1 FROM courier_profiles WHERE user_id = $1", [userId]);
      if ((existing.rowCount ?? 0) > 0) throw new ConflictException("A courier profile already exists.");
      await client.query(
        `INSERT INTO courier_profiles (user_id, full_name, email, city_id, service_category_slug, vehicle_type, vehicle_model, vehicle_plate, license_number, service_zone_id, capacity_units, availability_preferences)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [userId, input.fullName, input.email ?? null, input.cityId ?? null, input.serviceCategorySlug ?? null, input.vehicleType, input.vehicleModel ?? null, input.vehiclePlate ?? null, input.licenseNumber ?? null, input.serviceZoneId ?? null, input.capacityUnits ?? 1, JSON.stringify(input.availabilityPreferences ?? {})]
      );
      await client.query("INSERT INTO courier_availability (courier_user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
      await client.query("INSERT INTO user_role_assignments (user_id, role) VALUES ($1,'courier') ON CONFLICT DO NOTHING", [userId]);
      await client.query("INSERT INTO courier_verification_events (courier_user_id, actor_user_id, to_status, reason) VALUES ($1,$1,'pending','Courier registration created')", [userId]);
    });
    return this.profile(userId);
  }

  async updateProfile(userId: string, input: Readonly<{ fullName?: string | undefined; email?: string | undefined; cityId?: string | undefined; serviceCategorySlug?: string | undefined; vehicleType?: string | undefined; vehicleModel?: string | undefined; vehiclePlate?: string | undefined; licenseNumber?: string | undefined; serviceZoneId?: string | undefined; capacityUnits?: number | undefined; availabilityPreferences?: Record<string, unknown> | undefined; driverEnabled?: boolean | undefined }>) {
    const result = await this.database.query(
      `UPDATE courier_profiles SET
         full_name = COALESCE($2, full_name),
         email = COALESCE($3, email),
         city_id = COALESCE($4, city_id),
         service_category_slug = COALESCE($5, service_category_slug),
         vehicle_type = COALESCE($6, vehicle_type),
         vehicle_model = COALESCE($7, vehicle_model),
         vehicle_plate = COALESCE($8, vehicle_plate),
         license_number = COALESCE($9, license_number),
         service_zone_id = COALESCE($10, service_zone_id),
         capacity_units = COALESCE($11, capacity_units),
         availability_preferences = COALESCE($12, availability_preferences),
         updated_at = now()
       WHERE user_id = $1`,
      [userId, input.fullName ?? null, input.email ?? null, input.cityId ?? null, input.serviceCategorySlug ?? null, input.vehicleType ?? null, input.vehicleModel ?? null, input.vehiclePlate ?? null, input.licenseNumber ?? null, input.serviceZoneId ?? null, input.capacityUnits ?? null, input.availabilityPreferences ? JSON.stringify(input.availabilityPreferences) : null]
    );
    if (result.rowCount === 0) throw new NotFoundException("Courier profile not found.");
    return this.profile(userId);
  }

  async addDocument(userId: string, input: Readonly<{ documentType: string; storageKey: string }>) {
    const profile = await this.database.query("SELECT 1 FROM courier_profiles WHERE user_id = $1", [userId]);
    if ((profile.rowCount ?? 0) === 0) throw new NotFoundException("Courier profile not found.");
    const result = await this.database.query<{ id: string }>(
      "INSERT INTO courier_documents (courier_user_id, document_type, storage_key) VALUES ($1,$2,$3) RETURNING id",
      [userId, input.documentType, input.storageKey]
    );
    return { id: result.rows[0]?.id, status: "pending" };
  }

  async requirements(userId: string, cityId?: string, serviceCategorySlug?: string, vehicleType?: string) {
    const profile = await this.database.query<{ city_id: string | null; service_category_slug: string | null; vehicle_type: string }>("SELECT city_id, service_category_slug, vehicle_type FROM courier_profiles WHERE user_id = $1", [userId]);
    const resolvedCityId = cityId ?? profile.rows[0]?.city_id ?? null;
    const resolvedCategory = serviceCategorySlug ?? profile.rows[0]?.service_category_slug ?? null;
    const resolvedVehicle = vehicleType ?? profile.rows[0]?.vehicle_type ?? null;
    const result = await this.database.query<{ document_type: string; is_required: boolean; requires_expiry: boolean; max_age_days: number | null; sort_order: number }>(
      `SELECT document_type, is_required, requires_expiry, max_age_days, sort_order
       FROM courier_verification_requirements
       WHERE is_active = true
         AND (city_id IS NULL OR city_id = $1)
         AND (service_category_slug IS NULL OR service_category_slug = $2)
         AND (vehicle_type IS NULL OR vehicle_type = $3)
       ORDER BY sort_order ASC, document_type ASC`,
      [resolvedCityId, resolvedCategory, resolvedVehicle]
    );
    const deduped = new Map<string, { documentType: string; required: boolean; requiresExpiry: boolean; maxAgeDays: number | null; sortOrder: number }>();
    for (const row of result.rows) {
      if (!deduped.has(row.document_type)) {
        deduped.set(row.document_type, { documentType: row.document_type, required: row.is_required, requiresExpiry: row.requires_expiry, maxAgeDays: row.max_age_days, sortOrder: row.sort_order });
      }
    }
    return { cityId: resolvedCityId, serviceCategorySlug: resolvedCategory, vehicleType: resolvedVehicle, items: [...deduped.values()] };
  }

  async uploadDocument(userId: string, input: Readonly<{ documentType: string; fileName: string; contentType: string; dataBase64: string; expiresAt?: string | undefined; replacesDocumentId?: string | undefined }>) {
    const profile = await this.database.query("SELECT 1 FROM courier_profiles WHERE user_id = $1", [userId]);
    if ((profile.rowCount ?? 0) === 0) throw new NotFoundException("Courier profile not found.");
    const base64 = input.dataBase64.includes(",") ? input.dataBase64.split(",").pop() ?? "" : input.dataBase64;
    let buffer: Buffer;
    try { buffer = Buffer.from(base64, "base64"); } catch { throw new BadRequestException("Invalid document data."); }
    if (buffer.length === 0 || buffer.length > 5 * 1024 * 1024) throw new BadRequestException("Document must be between 1 byte and 5 MB.");
    const safeName = input.fileName.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120);
    const stored = await this.storage.put({
      ownerId: userId,
      fileName: safeName,
      contentType: input.contentType,
      data: buffer,
      folder: "courier-documents",
      visibility: "private"
    });
    const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
    if (expiresAt && Number.isNaN(expiresAt.getTime())) throw new BadRequestException("Invalid document expiry date.");
    const result = await this.database.query<{ id: string }>(
      `INSERT INTO courier_documents
        (courier_user_id, document_type, storage_key, storage_provider, original_name, content_type, size_bytes, checksum_sha256, expires_at, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending')
       RETURNING id`,
      [userId, input.documentType, stored.url ?? stored.storageKey, stored.provider, safeName, input.contentType, buffer.length, stored.checksumSha256, expiresAt]
    );
    const documentId = result.rows[0]?.id;
    if (!documentId) throw new NotFoundException("Document upload failed.");
    if (input.replacesDocumentId) {
      await this.database.query("UPDATE courier_documents SET status = 'rejected', review_notes = COALESCE(review_notes, 'Superseded by a newer upload.'), reviewed_at = COALESCE(reviewed_at, now()) WHERE id = $1 AND courier_user_id = $2 AND id <> $3", [input.replacesDocumentId, userId, documentId]);
    }
    await this.database.query("INSERT INTO courier_verification_events (courier_user_id, document_id, actor_user_id, to_status, reason, metadata) VALUES ($1,$2,$3,'pending','Document uploaded',$4)", [userId, documentId, userId, JSON.stringify({ documentType: input.documentType, sizeBytes: buffer.length, contentType: input.contentType })]);
    return { id: documentId, documentType: input.documentType, status: "pending", originalName: safeName, contentType: input.contentType, sizeBytes: buffer.length, expiresAt: expiresAt?.toISOString() ?? null };
  }

  async documentFile(actorUserId: string, documentId: string, roles: readonly string[]) {
    const result = await this.database.query<{ id: string; courier_user_id: string; storage_key: string; content_type: string | null; original_name: string | null; storage_provider: string }>(
      "SELECT id, courier_user_id, storage_key, content_type, original_name, storage_provider FROM courier_documents WHERE id = $1",
      [documentId]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Document not found.");
    const isAdmin = roles.includes("admin") || roles.includes("operations") || roles.includes("support");
    if (!isAdmin && row.courier_user_id !== actorUserId) throw new ForbiddenException("You cannot access this document.");
    const file = await this.storage.read(row.storage_key, row.storage_provider, row.storage_key.startsWith("http") ? row.storage_key : null);
    return { id: row.id, courierUserId: row.courier_user_id, fileName: row.original_name, contentType: row.content_type ?? "application/octet-stream", dataBase64: file.toString("base64") };
  }

  async completeTraining(userId: string, _input: Readonly<{ trainingAcknowledged: boolean }>) {
    const result = await this.database.query<{ status: string }>(
      `UPDATE courier_profiles
       SET availability_preferences = jsonb_set(
             COALESCE(availability_preferences, '{}'::jsonb),
             '{onboarding,trainingCompletedAt}',
             to_jsonb(now()::text),
             true
           ),
           updated_at = now()
       WHERE user_id = $1
       RETURNING status`,
      [userId]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Courier profile not found.");
    await this.database.query(
      "INSERT INTO courier_verification_events (courier_user_id, actor_user_id, from_status, to_status, reason) VALUES ($1,$1,$2,$2,'Courier completed safety training')",
      [userId, row.status]
    );
    return this.profile(userId);
  }

  async submitVerification(userId: string) {
    const profile = await this.database.query<{ status: string; city_id: string | null; service_category_slug: string | null; vehicle_type: string }>("SELECT status, city_id, service_category_slug, vehicle_type FROM courier_profiles WHERE user_id = $1", [userId]);
    const row = profile.rows[0];
    if (!row) throw new NotFoundException("Courier profile not found.");
    const requirements = await this.requirements(userId, row.city_id ?? undefined, row.service_category_slug ?? undefined, row.vehicle_type);
    const required = requirements.items.filter((item) => item.required).map((item) => item.documentType);
    const documents = await this.database.query<{ document_type: string; status: string }>("SELECT document_type, status FROM courier_documents WHERE courier_user_id = $1", [userId]);
    const approvedTypes = new Set(documents.rows.filter((doc) => doc.status === "approved").map((doc) => doc.document_type));
    const missing = required.filter((type) => !approvedTypes.has(type));
    if (missing.length > 0) throw new ConflictException(`Upload and receive approval for: ${missing.join(", ")}.`);
    await this.database.query("UPDATE courier_profiles SET status = 'pending', verification_submitted_at = now(), last_decision_reason = NULL, updated_at = now() WHERE user_id = $1", [userId]);
    await this.database.query("INSERT INTO courier_verification_events (courier_user_id, actor_user_id, from_status, to_status, reason) VALUES ($1,$1,$2,'pending','Verification submitted with all required documents')", [userId, row.status]);
    return this.profile(userId);
  }

  async setAvailability(userId: string, input: Readonly<{ isOnline: boolean; acceptingOffers?: boolean | undefined; latitude?: number | undefined; longitude?: number | undefined }>) {
    const profile = await this.database.query<{ status: string }>("SELECT status FROM courier_profiles WHERE user_id = $1", [userId]);
    if (!profile.rows[0]) throw new NotFoundException("Courier profile not found.");
    if (input.isOnline && profile.rows[0].status !== "approved") throw new ConflictException("Your courier account has not been approved yet.");
    await this.database.withTransaction(async (client) => {
      await client.query(
        `INSERT INTO courier_availability (courier_user_id, is_online, accepting_offers, last_location, last_seen_at)
         VALUES ($1,$2,$3, CASE WHEN $4::float8 IS NULL THEN NULL ELSE ST_SetSRID(ST_MakePoint($5,$4),4326) END, now())
         ON CONFLICT (courier_user_id) DO UPDATE SET
           is_online = $2, accepting_offers = COALESCE($3, courier_availability.accepting_offers),
           last_location = CASE WHEN $4::float8 IS NULL THEN courier_availability.last_location ELSE ST_SetSRID(ST_MakePoint($5,$4),4326) END,
           last_seen_at = now(), updated_at = now()`,
        [userId, input.isOnline, input.acceptingOffers ?? true, input.latitude ?? null, input.longitude ?? null]
      );
      if (!input.isOnline) {
        await client.query("UPDATE dispatch_offers SET status = 'cancelled', responded_at = now() WHERE courier_user_id = $1 AND status = 'pending'", [userId]);
        await client.query("UPDATE courier_availability SET accepting_offers = false WHERE courier_user_id = $1", [userId]);
      }
      if (input.latitude !== undefined && input.longitude !== undefined) {
        await client.query(
          `INSERT INTO courier_location_samples (courier_user_id, order_id, assignment_id, location)
           SELECT $1, ca.active_order_id, da.id, ST_SetSRID(ST_MakePoint($3,$2),4326)
           FROM courier_availability ca LEFT JOIN delivery_assignments da ON da.order_id = ca.active_order_id AND da.courier_user_id = $1 AND da.status IN ('accepted','arrived_pickup','picked_up')
           WHERE ca.courier_user_id = $1`,
          [userId, input.latitude, input.longitude]
        );
      }
    });
    await this.redis.del(courierAvailabilityKey(userId));
    return { isOnline: input.isOnline, acceptingOffers: input.acceptingOffers ?? true };
  }

  async setWorkArea(userId: string, input: Readonly<{ latitude: number; longitude: number; radiusMeters?: number | undefined; addressLine?: string | undefined; label?: string | undefined }>) {
    const profile = await this.database.query("SELECT 1 FROM courier_profiles WHERE user_id = $1", [userId]);
    if ((profile.rowCount ?? 0) === 0) throw new NotFoundException("Courier profile not found.");
    const radius = input.radiusMeters ?? 3000;
    const label = input.label?.trim() || "My work area";
    const addressLine = input.addressLine?.trim() || null;
    await this.database.query(
      `UPDATE courier_profiles
       SET work_latitude = $2,
           work_longitude = $3,
           work_radius_meters = $4,
           work_address_line = $5,
           work_area_label = $6,
           work_location = ST_SetSRID(ST_MakePoint($3, $2), 4326)::geography,
           work_area_updated_at = now(),
           updated_at = now()
       WHERE user_id = $1`,
      [userId, input.latitude, input.longitude, radius, addressLine, label]
    );
    return {
      workArea: {
        label,
        addressLine,
        latitude: input.latitude,
        longitude: input.longitude,
        radiusMeters: radius,
        updatedAt: new Date().toISOString()
      }
    };
  }

  async recordLocation(userId: string, input: Readonly<{ latitude: number; longitude: number; accuracyMeters?: number | undefined; headingDegrees?: number | undefined; speedMps?: number | undefined }>, idempotencyKey: string | undefined) {
    if (idempotencyKey && !/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey)) {
      throw new BadRequestException("A valid Idempotency-Key header is required.");
    }
    const recordedAt = new Date().toISOString();
    const idemRedisKey = idempotencyKey ? `courier:loc:idem:${userId}:${idempotencyKey}` : null;
    let redisIdemClaimed = false;
    if (idemRedisKey) {
      const claimed = await this.redis.setIfAbsent(idemRedisKey, 86_400_000);
      if (claimed === false) return { recorded: true };
      redisIdemClaimed = claimed === true;
    }

    // Fast path when Redis is healthy: verify cached availability, publish live
    // location first, and batch PostgreSQL availability/history writes asynchronously.
    if (!idemRedisKey || redisIdemClaimed) {
      try {
        const state = await this.getCachedAvailability(userId);
        if (!state.isOnline && !state.activeOrderId) {
          if (redisIdemClaimed && idemRedisKey) void this.redis.del(idemRedisKey);
          throw new ForbiddenException("Location updates are only accepted while online or on an active delivery.");
        }
        const storedInRedis = await this.latestLocation.record({
          courierUserId: userId,
          latitude: input.latitude,
          longitude: input.longitude,
          accuracyMeters: input.accuracyMeters ?? null,
          headingDegrees: input.headingDegrees ?? null,
          speedMps: input.speedMps ?? null,
          recordedAt,
          activeOrderId: state.activeOrderId
        });
        if (storedInRedis) {
          this.bufferLocationWrite({
            courierUserId: userId,
            activeOrderId: state.activeOrderId,
            latitude: input.latitude,
            longitude: input.longitude,
            accuracyMeters: input.accuracyMeters ?? null,
            headingDegrees: input.headingDegrees ?? null,
            speedMps: input.speedMps ?? null,
            recordedAt,
            idempotencyKey: idempotencyKey ?? null
          });
          return { recorded: true };
        }
      } catch (error) {
        if (error instanceof ForbiddenException || error instanceof NotFoundException) {
          if (redisIdemClaimed && idemRedisKey) void this.redis.del(idemRedisKey);
          throw error;
        }
      }
    }

    let recorded: { recorded: boolean; activeOrderId: string | null; duplicate: boolean };
    try {
      recorded = await this.database.withTransaction(async (client) => {
        if (idempotencyKey) {
          const existing = await client.query(
            "SELECT 1 FROM courier_location_samples WHERE courier_user_id = $1 AND client_operation_id = $2",
            [userId, idempotencyKey]
          );
          if ((existing.rowCount ?? 0) > 0) return { recorded: true, activeOrderId: null, duplicate: true };
        }
        const availability = await client.query<{ active_order_id: string | null; is_online: boolean }>("SELECT active_order_id, is_online FROM courier_availability WHERE courier_user_id = $1", [userId]);
        const state = availability.rows[0];
        if (!state) throw new NotFoundException("Courier availability not initialized.");
        if (!state.is_online && !state.active_order_id) {
          throw new ForbiddenException("Location updates are only accepted while online or on an active delivery.");
        }
        await client.query(
          `UPDATE courier_availability SET
             last_location = ST_SetSRID(ST_MakePoint($2,$3),4326),
             last_seen_at = now(),
             location_recorded_at = now(),
             accuracy_meters = $4,
             heading_degrees = $5,
             speed_mps = $6,
             updated_at = now()
           WHERE courier_user_id = $1`,
          [userId, input.longitude, input.latitude, input.accuracyMeters ?? null, input.headingDegrees ?? null, input.speedMps ?? null]
        );
        if (state.active_order_id) {
          const assignment = await client.query<{ id: string }>(
            "SELECT id FROM delivery_assignments WHERE order_id = $1 AND courier_user_id = $2 AND status IN ('accepted','arrived_pickup','picked_up') ORDER BY created_at DESC LIMIT 1",
            [state.active_order_id, userId]
          );
          await client.query(
            `INSERT INTO courier_location_samples (courier_user_id, order_id, assignment_id, location, accuracy_meters, heading_degrees, speed_mps, client_operation_id)
             SELECT $1,$2,$3,ST_SetSRID(ST_MakePoint($5,$4),4326),$6,$7,$8,$9
             WHERE $9::text IS NOT NULL
                OR NOT EXISTS (
                  SELECT 1 FROM courier_location_samples s
                   WHERE s.courier_user_id = $1
                     AND s.order_id = $2
                     AND s.recorded_at > now() - interval '10 seconds'
                     AND ST_DWithin(s.location::geography, ST_SetSRID(ST_MakePoint($5,$4),4326)::geography, 10)
                )
             ON CONFLICT DO NOTHING`,
            [userId, state.active_order_id, assignment.rows[0]?.id ?? null, input.latitude, input.longitude, input.accuracyMeters ?? null, input.headingDegrees ?? null, input.speedMps ?? null, idempotencyKey ?? null]
          );
        }
        return { recorded: true, activeOrderId: state.active_order_id, duplicate: false };
      });
    } catch (error) {
      if (redisIdemClaimed && idemRedisKey) void this.redis.del(idemRedisKey);
      throw error;
    }

    if (idemRedisKey && !redisIdemClaimed) {
      void this.redis.setJson(idemRedisKey, true, 86_400);
    }
    if (!recorded.duplicate) {
      await this.latestLocation.record({
        courierUserId: userId,
        latitude: input.latitude,
        longitude: input.longitude,
        accuracyMeters: input.accuracyMeters ?? null,
        headingDegrees: input.headingDegrees ?? null,
        speedMps: input.speedMps ?? null,
        recordedAt,
        activeOrderId: recorded.activeOrderId
      });
    }
    return { recorded: recorded.recorded };
  }

  async deliveries(userId: string, scope: "active" | "history", limit: number, offset: number) {
    const result = await this.database.query<CourierDeliveryRow>(
      `${DELIVERY_SELECT}
       WHERE da.courier_user_id = $1 AND da.status = ANY($2::text[])
       ORDER BY da.created_at DESC LIMIT $3 OFFSET $4`,
      [userId, scope === "active" ? ["accepted", "arrived_pickup", "picked_up"] : ["delivered", "cancelled", "failed"], limit, offset]
    );
    // Contact details are only exposed while the delivery is live.
    return { items: result.rows.map((row) => this.mapDelivery(row, scope === "active")) };
  }

  async activeDelivery(userId: string) {
    const result = await this.deliveries(userId, "active", 1, 0);
    return { delivery: result.items[0] ?? null };
  }

  /**
   * Full execution view for one assigned delivery. Only the courier holding the
   * assignment may read it, so customer and merchant contact data stay scoped.
   */
  async delivery(userId: string, orderId: string) {
    const result = await this.database.query<CourierDeliveryRow>(
      `${DELIVERY_SELECT}
       WHERE da.courier_user_id = $1 AND o.id = $2
       ORDER BY da.created_at DESC LIMIT 1`,
      [userId, orderId]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Delivery not found.");
    const events = await this.database.query<{ from_status: string | null; to_status: string; note: string | null; created_at: Date }>(
      `SELECT from_status, to_status, metadata->>'note' AS note, created_at
       FROM order_status_events WHERE order_id = $1 ORDER BY created_at ASC, id ASC LIMIT 100`,
      [orderId]
    );
    const includeContact = ["accepted", "arrived_pickup", "picked_up"].includes(row.assignment_status)
      || row.return_status === "pending";
    const delivery = this.mapDelivery(row, includeContact);
    return {
      delivery,
      allowedActions: allowedCourierActions({
        assignmentStatus: row.assignment_status,
        orderStatus: row.order_status,
        returnRequired: row.return_required,
        returnStatus: row.return_status
      }),
      timeline: events.rows.map((event) => ({
        fromStatus: event.from_status,
        toStatus: event.to_status,
        note: event.note,
        at: event.created_at.toISOString()
      }))
    };
  }

  /** Failed deliveries whose goods must be returned to the merchant. */
  async pendingReturns(userId: string) {
    const result = await this.database.query<CourierDeliveryRow>(
      `${DELIVERY_SELECT}
       WHERE da.courier_user_id = $1 AND da.status = 'failed'
         AND da.return_required = true AND da.return_status = 'pending'
       ORDER BY da.cancelled_at DESC NULLS LAST, da.created_at DESC LIMIT 50`,
      [userId]
    );
    return { items: result.rows.map((row) => this.mapDelivery(row, false)) };
  }

  async transition(
    userId: string,
    orderId: string,
    action: CourierAction,
    input: Readonly<{
      proofCode?: string | undefined;
      proofStorageKey?: string | undefined;
      recipientName?: string | undefined;
      notes?: string | undefined;
      failureReason?: FailureReasonCode | undefined;
      returnRequired?: boolean | undefined;
    }>,
    requestIdValue: string | null,
    idempotencyKey: string | undefined
  ) {
    if (idempotencyKey && !/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey)) {
      throw new BadRequestException("A valid Idempotency-Key header is required.");
    }
    const profile = await this.database.query<{ status: string }>("SELECT status FROM courier_profiles WHERE user_id = $1", [userId]);
    if (!profile.rows[0] || profile.rows[0].status !== "approved") throw new ForbiddenException("Your courier account has not been approved yet.");
    return this.orders.courierTransition({
      orderId,
      courierUserId: userId,
      action,
      proofCode: input.proofCode,
      proofStorageKey: input.proofStorageKey,
      recipientName: input.recipientName,
      notes: input.notes,
      failureReason: input.failureReason,
      returnRequired: input.returnRequired,
      requestId: requestIdValue,
      ipHash: null,
      idempotencyKey
    });
  }

  private mapDelivery(row: CourierDeliveryRow, includeContact = true) {
    const proofMode = effectiveProofMode({
      proofMode: row.delivery_proof_mode,
      proofRequired: row.delivery_proof_required
    });
    const reason = row.failure_reason_code ? failureReason(row.failure_reason_code) : undefined;
    const customerName = resolveCustomerName({
      displayName: row.customer_name,
      firstName: row.customer_first_name,
      lastName: row.customer_last_name,
      addressName: row.delivery_recipient_name,
      phone: row.customer_phone,
      email: row.customer_email
    });
    return {
      assignmentId: row.assignment_id,
      assignmentStatus: row.assignment_status,
      orderId: row.order_id,
      orderNumber: row.order_number,
      orderStatus: row.order_status,
      orderKind: row.order_kind,
      paymentStatus: row.payment_status,
      totalMinor: Number(row.total_minor),
      currency: row.currency,
      courierEarningMinor: Number(row.delivery_fee_minor) + Number(row.tip_minor),
      tipMinor: Number(row.tip_minor),
      merchantName: row.merchant_name,
      pickupAddress: row.pickup_address,
      deliveryAddress: row.delivery_address,
      deliveryAddressSnapshot: row.delivery_address_snapshot,
      deliveryInstructions: includeContact ? row.delivery_instructions : null,
      customerName,
      customerPhone: includeContact ? row.customer_phone : null,
      deliveryProofRequired: row.delivery_proof_required,
      deliveryProofMode: proofMode,
      deliveryEstimateMinutes: row.delivery_estimate_minutes,
      pickup: {
        name: row.merchant_name,
        address: row.pickup_address,
        latitude: row.pickup_lat === null ? null : Number(row.pickup_lat),
        longitude: row.pickup_lng === null ? null : Number(row.pickup_lng),
        contactName: includeContact ? row.merchant_contact_name : null,
        contactPhone: includeContact ? row.merchant_contact_phone : null
      },
      dropoff: {
        name: row.delivery_recipient_name ?? customerName,
        address: row.delivery_address,
        latitude: row.delivery_lat === null ? null : Number(row.delivery_lat),
        longitude: row.delivery_lng === null ? null : Number(row.delivery_lng),
        contactName: includeContact ? row.customer_name : null,
        contactPhone: includeContact ? row.delivery_contact_phone ?? row.customer_phone : null,
        instructions: includeContact ? row.delivery_instructions : null
      },
      failure: row.failure_reason_code === null ? null : {
        reasonCode: row.failure_reason_code,
        reasonLabel: reason?.label ?? row.failure_reason_code,
        notes: row.failure_notes,
        returnRequired: row.return_required,
        returnStatus: row.return_status,
        returnConfirmedAt: row.return_confirmed_at?.toISOString() ?? null,
        returnNotes: row.return_notes
      },
      acceptedAt: row.accepted_at?.toISOString() ?? null,
      arrivedAt: row.arrived_at?.toISOString() ?? null,
      pickedUpAt: row.picked_up_at?.toISOString() ?? null,
      deliveredAt: row.delivered_at?.toISOString() ?? null
    };
  }

  async earnings(userId: string) {
    const [summary, payouts, recent, performance, activity, cash] = await Promise.all([
      this.database.query<{ delivered: number; gross: string; tips: string }>(
        `SELECT
           ((SELECT count(*) FROM delivery_assignments da JOIN order_financials f ON f.order_id = da.order_id
             WHERE da.courier_user_id = $1 AND da.status = 'delivered')
            + (SELECT count(*) FROM parcel_financials pf JOIN parcel_requests pr ON pr.id = pf.parcel_request_id
               WHERE pf.courier_user_id = $1 AND pf.delivered_at IS NOT NULL AND pf.courier_earning_minor IS NOT NULL
                 AND pr.status = 'delivered' AND pr.payment_status = 'PAID'))::int AS delivered,
           (COALESCE((SELECT sum(f.courier_earning_minor) FROM delivery_assignments da JOIN order_financials f ON f.order_id = da.order_id
             WHERE da.courier_user_id = $1 AND da.status = 'delivered'),0)
            + COALESCE((SELECT sum(pf.courier_earning_minor) FROM parcel_financials pf JOIN parcel_requests pr ON pr.id = pf.parcel_request_id
               WHERE pf.courier_user_id = $1 AND pf.delivered_at IS NOT NULL AND pf.courier_earning_minor IS NOT NULL
                 AND pr.status = 'delivered' AND pr.payment_status = 'PAID'),0))::text AS gross,
           COALESCE((SELECT sum(f.tip_minor) FROM delivery_assignments da JOIN order_financials f ON f.order_id = da.order_id
             WHERE da.courier_user_id = $1 AND da.status = 'delivered'),0)::text AS tips`, [userId]
      ),
      this.database.query("SELECT id, period_start, period_end, gross_earnings_minor, deductions_minor, tips_minor, net_payable_minor, currency, status, paid_at FROM courier_payouts WHERE courier_user_id = $1 ORDER BY period_end DESC LIMIT 20", [userId]),
      this.database.query(
        `SELECT source_type, order_number, parcel_request_id, delivered_at, courier_earning_minor, tip_minor, currency, payment_method
         FROM (
           SELECT 'order'::text AS source_type, o.order_number, NULL::uuid AS parcel_request_id, o.delivered_at,
                  f.courier_earning_minor, f.tip_minor, f.currency, o.payment_method
           FROM delivery_assignments da JOIN orders o ON o.id = da.order_id JOIN order_financials f ON f.order_id = o.id
           WHERE da.courier_user_id = $1 AND da.status = 'delivered'
           UNION ALL
           SELECT 'parcel'::text AS source_type, 'P-' || upper(left(pr.id::text, 8)) AS order_number, pr.id AS parcel_request_id,
                  pf.delivered_at, pf.courier_earning_minor, 0::bigint AS tip_minor, pf.currency, NULL::text AS payment_method
           FROM parcel_financials pf JOIN parcel_requests pr ON pr.id = pf.parcel_request_id
           WHERE pf.courier_user_id = $1 AND pf.delivered_at IS NOT NULL AND pf.courier_earning_minor IS NOT NULL
             AND pr.status = 'delivered' AND pr.payment_status = 'PAID'
         ) delivered_rows ORDER BY delivered_at DESC LIMIT 20`, [userId]
      ),
      this.database.query<{ rating_average: string; acceptance_rate: number }>(
        `SELECT cp.rating_average::text AS rating_average,
                COALESCE((SELECT count(*) FILTER (WHERE o.status = 'accepted')::float8 / NULLIF(count(*) FILTER (WHERE o.status IN ('accepted','rejected')), 0)
                          FROM dispatch_offers o WHERE o.courier_user_id = cp.user_id AND o.created_at > now() - interval '30 days'), 0.75)::float8 AS acceptance_rate
         FROM courier_profiles cp WHERE cp.user_id = $1`, [userId]
      ),
      this.database.query<{ day: Date; earnings_minor: string; deliveries: number }>(
        `SELECT date_trunc('day', day) AS day, SUM(earning_minor)::text AS earnings_minor, COUNT(*)::int AS deliveries
         FROM (
           SELECT o.delivered_at AS day, f.courier_earning_minor + f.tip_minor AS earning_minor
           FROM delivery_assignments da JOIN orders o ON o.id = da.order_id JOIN order_financials f ON f.order_id = o.id
           WHERE da.courier_user_id = $1 AND da.status = 'delivered'
             AND o.delivered_at >= date_trunc('day', now()) - interval '6 days'
           UNION ALL
           SELECT pf.delivered_at AS day, pf.courier_earning_minor AS earning_minor
           FROM parcel_financials pf JOIN parcel_requests pr ON pr.id = pf.parcel_request_id
           WHERE pf.courier_user_id = $1 AND pf.delivered_at IS NOT NULL AND pf.courier_earning_minor IS NOT NULL
             AND pr.status = 'delivered' AND pr.payment_status = 'PAID'
             AND pf.delivered_at >= date_trunc('day', now()) - interval '6 days'
         ) daily_rows GROUP BY 1 ORDER BY 1`, [userId]
      ),
      this.database.query<{ amount_minor: string; currency: string; order_number: string; collected_at: Date }>(
        `SELECT c.amount_minor::text AS amount_minor, c.currency, o.order_number, c.collected_at
         FROM cod_collections c JOIN orders o ON o.id = c.order_id
         WHERE c.courier_user_id = $1 AND c.status = 'COLLECTED'
         ORDER BY c.collected_at DESC LIMIT 20`, [userId]
      ),
    ]);
    const paidOut = payouts.rows.filter((row) => row.status === "PAID").reduce((sum, row) => sum + Number(row.net_payable_minor), 0);
    const gross = Number(summary.rows[0]?.gross ?? 0);
    const tips = Number(summary.rows[0]?.tips ?? 0);
    const deductions = payouts.rows.reduce((sum, row) => sum + Number(row.deductions_minor ?? 0), 0);
    const byDay = new Map<string, { earningsMinor: number; deliveries: number }>();
    for (const row of activity.rows) {
      const day = new Date(row.day).toISOString().slice(0, 10);
      const entry = byDay.get(day) ?? { earningsMinor: 0, deliveries: 0 };
      entry.earningsMinor += Number(row.earnings_minor ?? 0);
      entry.deliveries += Number(row.deliveries ?? 0);
      byDay.set(day, entry);
    }
    const weeklyEarnings = Array.from({ length: 7 }, (_, index) => {
      const day = new Date();
      day.setUTCHours(0, 0, 0, 0);
      day.setUTCDate(day.getUTCDate() - (6 - index));
      const date = day.toISOString().slice(0, 10);
      const entry = byDay.get(date) ?? { earningsMinor: 0, deliveries: 0 };
      return { date, earningsMinor: entry.earningsMinor, deliveries: entry.deliveries };
    });
    const todayEntry = weeklyEarnings.at(-1) ?? { earningsMinor: 0, deliveries: 0 };
    const cashItems = cash.rows.map((row) => ({
      orderNumber: row.order_number as string,
      amountMinor: Number(row.amount_minor),
      currency: row.currency as string,
      collectedAt: (row.collected_at as Date).toISOString()
    }));
    return {
      todayEarningsMinor: todayEntry.earningsMinor,
      todayDeliveries: todayEntry.deliveries,
      weeklyEarnings,
      cashOnHand: {
        amountMinor: cashItems.reduce((sum, item) => sum + item.amountMinor, 0),
        currency: cashItems[0]?.currency ?? "ETB",
        itemCount: cashItems.length,
        items: cashItems
      },
      completedDeliveries: summary.rows[0]?.delivered ?? 0,
      lifetimeEarningsMinor: gross + tips,
      grossEarningsMinor: gross,
      tipsMinor: tips,
      deductionsMinor: deductions,
      settledEarningsMinor: paidOut,
      pendingPayoutMinor: Math.max(0, gross + tips - paidOut),
      ratingAverage: Number(performance.rows[0]?.rating_average ?? 0),
      acceptanceRate: performance.rows[0]?.acceptance_rate ?? 0.75,
      payouts: payouts.rows.map((row) => ({
        id: row.id as string, periodStart: (row.period_start as Date).toISOString(), periodEnd: (row.period_end as Date).toISOString(),
        grossEarningsMinor: Number(row.gross_earnings_minor), deductionsMinor: Number(row.deductions_minor), tipsMinor: Number(row.tips_minor),
        netPayableMinor: Number(row.net_payable_minor), currency: row.currency as string, status: row.status as string,
        paidAt: (row.paid_at as Date | null)?.toISOString() ?? null
      })),
      recentDeliveries: recent.rows.map((row) => ({
        orderNumber: row.order_number as string, sourceType: row.source_type as "order" | "parcel",
        parcelRequestId: row.parcel_request_id as string | null, deliveredAt: (row.delivered_at as Date | null)?.toISOString() ?? null,
        earningMinor: Number(row.courier_earning_minor), tipMinor: Number(row.tip_minor), currency: row.currency as string,
        paymentMethod: (row.payment_method as string | null) ?? null,
        breakdown: {
          baseDistanceMinor: Number(row.courier_earning_minor),
          tipMinor: Number(row.tip_minor),
          bonusMinor: 0,
          deductionsMinor: null
        }
      }))
    };
  }

  async earningsDisputes(userId: string) {
    const result = await this.database.query(
      `SELECT t.id, t.subject, t.status, t.priority, t.created_at, t.updated_at, o.order_number,
              (SELECT count(*)::int FROM support_messages sm WHERE sm.ticket_id = t.id AND sm.is_internal = false) AS message_count
       FROM support_tickets t LEFT JOIN orders o ON o.id = t.order_id
       WHERE t.user_id = $1 AND t.category = 'earnings' ORDER BY t.created_at DESC LIMIT 20`,
      [userId]
    );
    return {
      items: result.rows.map((row) => ({
        id: row.id as string, subject: row.subject as string, status: row.status as string, priority: row.priority as string,
        orderNumber: row.order_number as string | null, messageCount: row.message_count as number,
        createdAt: (row.created_at as Date).toISOString(), updatedAt: (row.updated_at as Date).toISOString()
      }))
    };
  }

  async createEarningsDispute(userId: string, input: Readonly<{ subject: string; message: string; orderId?: string | null; payoutId?: string | null }>) {
    if (input.orderId) {
      const assignment = await this.database.query(
        `SELECT 1 FROM delivery_assignments da WHERE da.courier_user_id = $1 AND da.order_id = $2 LIMIT 1`,
        [userId, input.orderId]
      );
      if ((assignment.rowCount ?? 0) === 0) throw new NotFoundException("Order not found.");
    }
    if (input.payoutId) {
      const payout = await this.database.query(
        `SELECT 1 FROM courier_payouts WHERE id = $1 AND courier_user_id = $2 LIMIT 1`,
        [input.payoutId, userId]
      );
      if ((payout.rowCount ?? 0) === 0) throw new NotFoundException("Payout not found.");
    }
    const reference = input.payoutId ? `Ref payout ${input.payoutId}. ` : "";
    return this.support.create(userId, {
      subject: input.subject,
      category: "earnings",
      subcategory: "payout_discrepancy",
      orderId: input.orderId ?? null,
      priority: "NORMAL",
      message: `${reference}${input.message}`,
      source: "app",
      requesterRole: "courier"
    });
  }

  async supportTickets(userId: string, limit: number, offset: number) {
    const result = await this.database.query(
      `SELECT t.id, t.ticket_number, t.subject, t.description, t.category, t.subcategory, t.status, t.priority, t.created_at, t.updated_at, t.last_message_at, t.rating,
              t.resolution_note, t.reopen_count, o.order_number,
              (SELECT count(*)::int FROM support_messages sm WHERE sm.ticket_id = t.id AND sm.is_internal = false) AS message_count
       FROM support_tickets t
       LEFT JOIN orders o ON o.id = t.order_id
       WHERE t.user_id = $1
       ORDER BY COALESCE(t.last_message_at, t.updated_at) DESC LIMIT $2 OFFSET $3`,
      [userId, limit, offset]
    );
    return { items: result.rows.map((row) => ({
      id: row.id as string,
      ticketNumber: row.ticket_number ? `T-${String(row.ticket_number).padStart(6, "0")}` : `T-${String(row.id).slice(0, 8).toUpperCase()}`,
      subject: row.subject as string, description: row.description as string | null,
      category: row.category as string, subcategory: row.subcategory as string | null,
      status: row.status as string, priority: row.priority as string,
      orderNumber: row.order_number as string | null, messageCount: row.message_count as number,
      rating: row.rating as number | null, resolutionNote: row.resolution_note as string | null,
      reopenCount: row.reopen_count as number,
      lastMessageAt: (row.last_message_at as Date | null)?.toISOString() ?? null,
      createdAt: (row.created_at as Date).toISOString(), updatedAt: (row.updated_at as Date).toISOString()
    })) };
  }

  async supportTicketDetail(userId: string, ticketId: string, messageLimit?: number) {
    return this.support.detail(userId, ticketId, false, messageLimit);
  }

  async createSupportTicket(userId: string, input: Readonly<{ subject: string; category: string; subcategory?: string | null; orderId: string | null; priority: string; message: string; attachmentIds?: readonly string[] }>, requestIdValue: string | null) {
    if (input.orderId) {
      const assignment = await this.database.query(
        `SELECT 1 FROM orders o WHERE o.id = $1 AND (
           EXISTS (SELECT 1 FROM delivery_assignments da WHERE da.order_id = o.id AND da.courier_user_id = $2)
           OR EXISTS (SELECT 1 FROM dispatch_offers dof WHERE dof.order_id = o.id AND dof.courier_user_id = $2)
         )`,
        [input.orderId, userId]
      );
      if ((assignment.rowCount ?? 0) === 0) throw new NotFoundException("Order not found.");
    }
    const result = await this.support.create(userId, {
      subject: input.subject,
      category: input.category,
      subcategory: input.subcategory ?? null,
      orderId: input.orderId,
      priority: input.priority,
      message: input.message,
      source: "app",
      requesterRole: "courier",
      attachmentIds: input.attachmentIds ?? []
    });
    await this.database.query(
      `INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, request_id, metadata) VALUES ($1,$2,'support_ticket',$3,$4,$5::jsonb)`,
      [userId, "courier.support_ticket_created", result.id, requestIdValue, JSON.stringify({ category: input.category, subcategory: input.subcategory ?? null, orderId: input.orderId, attachmentCount: (input.attachmentIds ?? []).length })]
    ).catch(() => undefined);
    return result;
  }

  async replySupportTicket(userId: string, ticketId: string, body: string, requestIdValue: string | null, attachmentIds: readonly string[] = []) {
    const result = await this.support.reply(userId, ticketId, body, false, false, attachmentIds);
    await this.database.query(`INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, request_id, metadata) VALUES ($1,$2,'support_ticket',$3,$4,$5::jsonb)`, [userId, "courier.support_ticket_replied", ticketId, requestIdValue, JSON.stringify({ attachmentCount: attachmentIds.length })]).catch(() => undefined);
    return result;
  }

  async reopenSupportTicket(userId: string, ticketId: string, reason: string | null, requestIdValue: string | null) {
    const result = await this.support.reopen(userId, ticketId, reason);
    await this.database.query(`INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, request_id, metadata) VALUES ($1,$2,'support_ticket',$3,$4,'{}'::jsonb)`, [userId, "courier.support_ticket_reopened", ticketId, requestIdValue]).catch(() => undefined);
    return result;
  }

  async rateSupportTicket(userId: string, ticketId: string, rating: number, comment: string | null, requestIdValue: string | null) {
    const result = await this.support.rate(userId, ticketId, rating, comment);
    await this.database.query(`INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, request_id, metadata) VALUES ($1,$2,'support_ticket',$3,$4,$5::jsonb)`, [userId, "courier.support_ticket_rated", ticketId, requestIdValue, JSON.stringify({ rating })]).catch(() => undefined);
    return result;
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
