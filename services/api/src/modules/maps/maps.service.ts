import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException
} from "@nestjs/common";
import { createHash } from "node:crypto";
import { readRuntimeConfig } from "../../config/runtime-config.js";
import { DatabaseService } from "../../database/database.service.js";
import { RedisService } from "../../redis/redis.service.js";
import { estimateDistanceMeters, estimateDurationSeconds, haversineMeters } from "../../geo/distance.js";
import { GeocodingService } from "../geocoding/geocoding.service.js";
import { buildMapStyle } from "./map-style.service.js";
import { mapProfileFromVehicleType, type DeliveryRouteOptions, type GeoPoint, type MapStyleName, type RouteProfile, type RouteResult } from "./maps.types.js";
import { decodePolyline } from "./polyline.js";

type Viewer = Readonly<{ userId: string; roles: readonly string[] }>;

type ValhallaLocation = Readonly<{ lat: number; lon: number }>;

type TripLeg = Readonly<{
  shape?: string;
  summary?: Readonly<{ length?: number; time?: number }>;
  maneuvers?: readonly Readonly<{
    instruction?: string;
    verbal_pre_transition_instruction?: string;
    type?: number;
    street_names?: readonly string[];
    length?: number;
    time?: number;
    begin_shape_index?: number;
    end_shape_index?: number;
    roundabout_exit_count?: number;
  }>[];
}>;

type Trip = Readonly<{
  summary?: Readonly<{ length?: number; time?: number }>;
  legs?: readonly TripLeg[];
}>;

type ValhallaRoutePayload = Readonly<{ trip?: Trip; alternates?: readonly Readonly<{ trip?: Trip }>[] }>;

@Injectable()
export class MapsService {
  private readonly logger = new Logger(MapsService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly redis: RedisService,
    private readonly geocoding: GeocodingService
  ) {}

  config() {
    const config = readRuntimeConfig();
    const tileTemplate = config.mapTilesDatabaseUrl
      ? `${config.publicApiBaseUrl.replace(/\/$/, "")}/api/v1/maps/tiles/{z}/{x}/{y}.pbf`
      : config.mapTileServerUrl ? `${config.mapTileServerUrl}/${config.mapTileSet}/{z}/{x}/{y}` : undefined;
    const roadRouting = shouldUseValhalla(config);
    const routingAvailable = config.mapsProvider !== "disabled" && (config.mapsProvider === "estimate" ? true : roadRouting);
    const routingProvider = roadRouting ? "valhalla" : "estimate";
    const routingMode = config.mapsProvider === "disabled" ? "disabled" : roadRouting ? "valhalla" : "estimate";
    return {
      defaultStyle: config.mapDefaultStyle,
      styles: [{ id: "standard", label: "Standard" }],
      styleUrls: {
        standard: "/api/v1/maps/styles/standard/style.json"
      },
      tiles: {
        url: tileTemplate,
        format: tileTemplate ? "xyz" : null,
        tileset: config.mapTileSet,
        template: tileTemplate ?? null,
        attribution: config.mapAttribution
      },
      capabilities: {
        tiles: Boolean(tileTemplate),
        search: config.geocodingProvider !== "none",
        routing: routingAvailable,
        glyphs: Boolean(config.mapGlyphsUrl)
      },
      routing: {
        provider: routingProvider,
        mode: routingMode,
        available: routingAvailable,
        roadRouting,
        profiles: ["auto", "motorcycle", "pedestrian", "bicycle"],
        detourFactor: config.routeDetourFactor
      },
      navigation: {
        inAppSupported: true,
        externalProvider: "google_maps"
      },
      geocoding: { provider: config.geocodingProvider, countryCode: config.launchCountryCode },
      tracking: {
        activeIntervalSeconds: config.trackingActiveIntervalSeconds,
        idleIntervalSeconds: config.trackingIdleIntervalSeconds,
        locationTtlSeconds: config.trackingLocationTtlSeconds,
        historyRetentionDays: config.trackingHistoryRetentionDays
      }
    };
  }

  style(name: string) {
    if (name !== "standard" && name !== "satellite" && name !== "hybrid") {
      throw new NotFoundException("Unknown map style.");
    }
    const config = readRuntimeConfig();
    if (!config.mapTilesDatabaseUrl && !config.mapTileServerUrl) {
      throw new ServiceUnavailableException("No vector map tiles are configured.");
    }
    if (!config.mapGlyphsUrl) {
      throw new ServiceUnavailableException("Map glyphs are not configured.");
    }
    // Keep old mobile app URLs working while serving the single standard style.
    return readStyle("standard");
  }

  async route(input: Readonly<{
    locations: readonly GeoPoint[];
    profile: RouteProfile;
    alternates: number;
    language: string;
  }>): Promise<RouteResult> {
    if (input.locations.length < 2) throw new BadRequestException("At least two locations are required.");
    const body: Record<string, unknown> = {
      locations: input.locations.map((point) => ({ lat: point.latitude, lon: point.longitude })),
      costing: input.profile,
      directions_options: { units: "kilometers", language: input.language }
    };
    if (input.alternates > 0) body.alternates = Math.min(input.alternates, 2);
    const config = readRuntimeConfig();
    const useValhalla = shouldUseValhalla(config);
    const cacheKey = routeCacheKey(useValhalla ? "route" : "route-estimate", input.profile, body);
    const cached = await this.redis.getJson<RouteResult>(cacheKey);
    if (cached) return cached;
    if (!useValhalla) {
      const result = estimateRoute(input.locations, input.profile, config.routeDetourFactor, config.routeAverageSpeedKph[input.profile]);
      await this.redis.setJson(cacheKey, result, config.routeCacheTtlSeconds);
      return result;
    }
    try {
      const payload = await this.valhalla<ValhallaRoutePayload>("/route", body);
      if (!payload.trip) throw new ServiceUnavailableException("Routing provider returned no route.");
      const result = parseRoute(payload, input.profile);
      await this.redis.setJson(cacheKey, result, config.routeCacheTtlSeconds);
      return result;
    } catch (error) {
      if (!(error instanceof ServiceUnavailableException)) throw error;
      this.logger.warn(`Falling back to estimated route because Valhalla failed: ${error.message}`);
      return estimateRoute(input.locations, input.profile, config.routeDetourFactor, config.routeAverageSpeedKph[input.profile], true);
    }
  }

  async matrix(input: Readonly<{
    sources: readonly GeoPoint[];
    targets: readonly GeoPoint[];
    profile: RouteProfile;
  }>) {
    if (input.sources.length === 0 || input.targets.length === 0) {
      throw new BadRequestException("Sources and targets are required.");
    }
    const body = {
      sources: input.sources.map((point) => ({ lat: point.latitude, lon: point.longitude })),
      targets: input.targets.map((point) => ({ lat: point.latitude, lon: point.longitude })),
      costing: input.profile
    };
    const config = readRuntimeConfig();
    const useValhalla = shouldUseValhalla(config);
    const cacheKey = routeCacheKey(useValhalla ? "matrix" : "matrix-estimate", input.profile, body);
    const cached = await this.redis.getJson<unknown>(cacheKey);
    if (cached) return cached;
    const buildEstimate = (fallback = false) => ({
      provider: "estimate" as const,
      profile: input.profile,
      sources: input.sources.length,
      targets: input.targets.length,
      distancesMeters: input.sources.map((source) => input.targets.map((target) => estimateDistanceMeters([source, target], config.routeDetourFactor))),
      durationsSeconds: input.sources.map((source) => input.targets.map((target) => estimateDurationSeconds(
        estimateDistanceMeters([source, target], config.routeDetourFactor),
        config.routeAverageSpeedKph[input.profile]
      ))),
      ...(fallback ? { fallback: true, fallbackReason: "routing_service_unavailable" } : {})
    });
    if (!useValhalla) {
      const result = buildEstimate(false);
      await this.redis.setJson(cacheKey, result, config.routeCacheTtlSeconds);
      return result;
    }
    try {
      const payload = await this.valhalla<{
        sources_to_targets?: readonly (readonly Readonly<{
          distance?: number;
          time?: number;
          from_index?: number;
          to_index?: number;
        }>[])[];
      }>("/matrix", body);
      const rows = payload.sources_to_targets ?? [];
      const result = {
        provider: "valhalla",
        profile: input.profile,
        sources: input.sources.length,
        targets: input.targets.length,
        distancesMeters: rows.map((row) => row.map((cell) => Math.round((cell.distance ?? 0) * 1000))),
        durationsSeconds: rows.map((row) => row.map((cell) => Math.round(cell.time ?? 0)))
      };
      await this.redis.setJson(cacheKey, result, config.routeCacheTtlSeconds);
      return result;
    } catch (error) {
      if (!(error instanceof ServiceUnavailableException)) throw error;
      this.logger.warn(`Falling back to estimated matrix because Valhalla failed: ${error.message}`);
      return buildEstimate(true);
    }
  }

  async match(input: Readonly<{ shape: readonly GeoPoint[]; profile: RouteProfile }>) {
    if (input.shape.length < 2) throw new BadRequestException("At least two shape points are required.");
    const config = readRuntimeConfig();
    const useValhalla = shouldUseValhalla(config);
    const buildEstimate = (fallback = false) => {
      const distanceMeters = estimateDistanceMeters(input.shape, config.routeDetourFactor);
      return {
        provider: "estimate" as const,
        profile: input.profile,
        distanceMeters,
        durationSeconds: estimateDurationSeconds(distanceMeters, config.routeAverageSpeedKph[input.profile]),
        points: input.shape.map((point) => ({ ...point, type: "unmatched" })),
        ...(fallback ? { fallback: true, fallbackReason: "routing_service_unavailable" } : {})
      };
    };
    if (!useValhalla) {
      return buildEstimate(false);
    }
    const body = {
      shape: input.shape.map((point) => ({ lat: point.latitude, lon: point.longitude })),
      costing: input.profile,
      shape_match: "map_snap"
    };
    try {
      const payload = await this.valhalla<{
        matched_points?: readonly Readonly<{ lat?: number; lon?: number; type?: string; distance_along_edge?: number }>[];
      }>("/trace_route", body);
      const points = (payload.matched_points ?? [])
        .filter((point) => typeof point.lat === "number" && typeof point.lon === "number")
        .map((point) => ({ latitude: point.lat as number, longitude: point.lon as number, type: point.type ?? null }));
      return { provider: "valhalla", profile: input.profile, points };
    } catch (error) {
      if (!(error instanceof ServiceUnavailableException)) throw error;
      this.logger.warn(`Falling back to unmatched shape because Valhalla failed: ${error.message}`);
      return buildEstimate(true);
    }
  }

  async nearby(input: Readonly<{
    latitude: number;
    longitude: number;
    radiusMeters: number;
    limit: number;
    kinds: readonly ("merchant" | "building" | "access_point")[];
  }>) {
    const kinds = new Set(input.kinds);
    const pointGeom = `ST_SetSRID(ST_MakePoint($1, $2), 4326)`;
    const point = `${pointGeom}::geography`;
    const queries: Promise<readonly Record<string, unknown>[]>[] = [];
    if (kinds.has("merchant")) {
      queries.push(
        this.database
          .query<Record<string, unknown>>(
            `SELECT ml.id, ml.merchant_id, COALESCE(ml.name, m.display_name) AS name,
                    ST_Y(ml.location::geometry) AS latitude, ST_X(ml.location::geometry) AS longitude,
                    ST_Distance(ml.location::geography, ${point}) AS distance_meters
             FROM merchant_locations ml
             JOIN merchants m ON m.id = ml.merchant_id
             WHERE ml.is_active = true
               AND ST_DWithin(ml.location::geography, ${point}, $3)
             ORDER BY distance_meters ASC
             LIMIT $4`,
            [input.longitude, input.latitude, input.radiusMeters, input.limit]
          )
          .then((result) => result.rows.map((row) => ({ kind: "merchant", ...row })))
      );
    }
    if (kinds.has("building")) {
      queries.push(
        this.database
          .query<Record<string, unknown>>(
            `SELECT b.id, b.name, b.building_type, b.verification_status,
                    ST_Y(ST_Centroid(b.geometry)::geometry) AS latitude,
                    ST_X(ST_Centroid(b.geometry)::geometry) AS longitude,
                    ST_Distance(ST_Centroid(b.geometry)::geography, ${point}) AS distance_meters
             FROM building_footprints b
             WHERE b.geometry && ST_Expand(${pointGeom}, $3 / 111320.0)
               AND ST_DWithin(b.geometry::geography, ${point}, $3)
             ORDER BY distance_meters ASC
             LIMIT $4`,
            [input.longitude, input.latitude, input.radiusMeters, input.limit]
          )
          .then((result) => result.rows.map((row) => ({ kind: "building", ...row })))
      );
    }
    if (kinds.has("access_point")) {
      queries.push(
        this.database
          .query<Record<string, unknown>>(
            `SELECT ap.id, ap.label, ap.entrance_type, ap.access_instructions, ap.verification_status,
                    ST_Y(ap.location::geometry) AS latitude, ST_X(ap.location::geometry) AS longitude,
                    ST_Distance(ap.location::geography, ${point}) AS distance_meters
             FROM delivery_access_points ap
             WHERE ap.verification_status <> 'rejected'
               AND ST_DWithin(ap.location::geography, ${point}, $3)
             ORDER BY distance_meters ASC
             LIMIT $4`,
            [input.longitude, input.latitude, input.radiusMeters, input.limit]
          )
          .then((result) => result.rows.map((row) => ({ kind: "access_point", ...row })))
      );
    }
    const results = (await Promise.all(queries)).flat().map((row) => {
      const latitude = Number(row.latitude);
      const longitude = Number(row.longitude);
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return row;
      return { ...row, distance_meters: haversineMeters(
        { latitude: input.latitude, longitude: input.longitude },
        { latitude, longitude }
      ) };
    }).sort((left, right) => Number(left.distance_meters) - Number(right.distance_meters));
    return {
      center: { latitude: input.latitude, longitude: input.longitude },
      radiusMeters: input.radiusMeters,
      results: results.slice(0, input.limit)
    };
  }

  async buildings(bbox: readonly [number, number, number, number], limit: number, simplify: number) {
    const [minLng, minLat, maxLng, maxLat] = bbox;
    if (minLng >= maxLng || minLat >= maxLat) throw new BadRequestException("Invalid bounding box.");
    const result = await this.database.query<{
      id: string;
      name: string | null;
      building_type: string | null;
      verification_status: string;
      geometry: string;
    }>(
      `SELECT id, name, building_type, verification_status,
              ST_AsGeoJSON(ST_SimplifyPreserveTopology(geometry, $5)) AS geometry
       FROM building_footprints
       WHERE geometry && ST_MakeEnvelope($1, $2, $3, $4, 4326)
         AND ST_Intersects(geometry, ST_MakeEnvelope($1, $2, $3, $4, 4326))
       ORDER BY area_sqm DESC NULLS LAST
       LIMIT $6`,
      [minLng, minLat, maxLng, maxLat, simplify, limit]
    );
    return {
      type: "FeatureCollection",
      features: result.rows.map((row) => ({
        type: "Feature",
        id: row.id,
        geometry: JSON.parse(row.geometry) as Record<string, unknown>,
        properties: {
          name: row.name,
          buildingType: row.building_type,
          verificationStatus: row.verification_status
        }
      }))
    };
  }

  async search(query: string, limit: number, countryCode?: string) {
    return this.geocoding.forward({ q: query, limit, ...(countryCode ? { countryCode } : {}) });
  }

  async reverse(latitude: number, longitude: number) {
    return this.geocoding.reverse({ latitude, longitude });
  }

  async deliveryRoute(orderId: string, viewer: Viewer, options: DeliveryRouteOptions = {}) {
    const result = await this.database.query<{
      id: string;
      user_id: string;
      merchant_id: string;
      courier_user_id: string | null;
      status: string;
      delivery_lat: number | null;
      delivery_lng: number | null;
      dropoff_address: string | null;
      pickup_id: string | null;
      pickup_name: string | null;
      pickup_address: string | null;
      pickup_lat: number | null;
      pickup_lng: number | null;
      courier_vehicle_type: string | null;
    }>(
      `SELECT o.id, o.user_id, o.merchant_id, o.courier_user_id, o.status,
              o.delivery_lat, o.delivery_lng, o.delivery_address_snapshot->>'formattedAddress' AS dropoff_address,
              ml.id AS pickup_id, ml.name AS pickup_name, ml.address_line AS pickup_address,
              ST_Y(ml.location::geometry) AS pickup_lat, ST_X(ml.location::geometry) AS pickup_lng,
              cp.vehicle_type AS courier_vehicle_type
       FROM orders o
       LEFT JOIN courier_profiles cp ON cp.user_id = o.courier_user_id
       LEFT JOIN LATERAL (
         SELECT ml.id, ml.name, ml.address_line, ml.location
         FROM merchant_locations ml
         WHERE ml.merchant_id = o.merchant_id AND ml.location IS NOT NULL
         ORDER BY ml.is_active DESC, ml.created_at ASC
         LIMIT 1
       ) ml ON true
       WHERE o.id = $1`,
      [orderId]
    );
    const order = result.rows[0];
    if (!order) throw new NotFoundException("Order not found.");
    await this.authorize(order, viewer);

    const pickup = order.pickup_lat !== null && order.pickup_lng !== null
      ? { latitude: Number(order.pickup_lat), longitude: Number(order.pickup_lng), name: order.pickup_name, address: order.pickup_address, id: order.pickup_id }
      : null;
    const dropoff = order.delivery_lat !== null && order.delivery_lng !== null
      ? { latitude: Number(order.delivery_lat), longitude: Number(order.delivery_lng), name: null, address: order.dropoff_address, id: null }
      : null;
    const profile = options.profile ?? mapProfileFromVehicleType(order.courier_vehicle_type);
    const origin = options.origin ?? null;
    const target = options.target ?? "auto";
    const postPickupStatuses = new Set(["PICKED_UP", "IN_TRANSIT", "DELIVERED"]);

    let leg: "pickup" | "dropoff" | "delivery" = "delivery";
    let routeFrom: { latitude: number; longitude: number; name: string | null; address: string | null; id: string | null } | null = pickup;
    let routeTo: { latitude: number; longitude: number; name: string | null; address: string | null; id: string | null } | null = dropoff;
    let missingReason: string | null = null;

    if (origin) {
      routeFrom = { latitude: origin.latitude, longitude: origin.longitude, name: null, address: null, id: null };
      if (target === "pickup") {
        leg = "pickup";
        routeTo = pickup;
        if (!pickup) missingReason = "missing_merchant_location";
      } else if (target === "dropoff") {
        leg = "dropoff";
        routeTo = dropoff;
        if (!dropoff) missingReason = "missing_delivery_location";
      } else if (postPickupStatuses.has(order.status) || !pickup) {
        leg = "dropoff";
        routeTo = dropoff;
        if (!dropoff) missingReason = "missing_delivery_location";
      } else {
        leg = "pickup";
        routeTo = pickup;
      }
    } else if (!pickup) {
      missingReason = "missing_merchant_location";
    } else if (!dropoff) {
      missingReason = "missing_delivery_location";
    }

    if (missingReason || !routeFrom || !routeTo) {
      return {
        orderId: order.id,
        status: order.status,
        available: false,
        reason: missingReason ?? (!pickup ? "missing_merchant_location" : "missing_delivery_location"),
        leg,
        profile,
        etaAt: null,
        origin,
        destination: routeTo,
        pickup,
        dropoff,
        route: null,
        alternatives: []
      };
    }

    const route = await this.route({
      locations: [routeFrom, routeTo],
      profile,
      alternates: options.alternates ?? 0,
      language: options.language ?? "en"
    });
    const etaAt = new Date(Date.now() + route.durationSeconds * 1000).toISOString();
    return {
      orderId: order.id,
      status: order.status,
      available: true,
      reason: null,
      leg,
      profile,
      etaAt,
      origin,
      destination: routeTo,
      pickup,
      dropoff,
      route,
      alternatives: route.alternatives
    };
  }

  private async valhalla<T>(path: string, body: unknown): Promise<T> {
    const config = readRuntimeConfig();
    if (!config.valhallaUrl) throw new ServiceUnavailableException("Road routing is not configured.");
    const url = `${config.valhallaUrl.replace(/\/$/, "")}${path}`;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8_000)
      });
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        this.logger.warn(`Valhalla ${path} returned ${response.status}: ${text.slice(0, 200)}`);
        throw new ServiceUnavailableException("Routing service is temporarily unavailable.");
      }
      return (await response.json()) as T;
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      this.logger.warn(`Valhalla ${path} request failed: ${error instanceof Error ? error.message : String(error)}`);
      throw new ServiceUnavailableException("Routing service is unreachable. Check VALHALLA_URL.");
    }
  }

  private async authorize(
    order: Readonly<{ user_id: string; merchant_id: string; courier_user_id: string | null }>,
    viewer: Viewer
  ): Promise<void> {
    const roles = Array.isArray(viewer.roles) ? viewer.roles : [];
    const allowed = order.user_id === viewer.userId
      || roles.some((role) => ["admin", "support", "operations"].includes(role));
    if (allowed) return;
    const merchant = await this.database.query(
      "SELECT 1 FROM merchant_members WHERE merchant_id = $1 AND user_id = $2 AND is_active = true",
      [order.merchant_id, viewer.userId]
    );
    if ((merchant.rowCount ?? 0) === 0 && order.courier_user_id !== viewer.userId) {
      throw new ForbiddenException("You cannot view this delivery route.");
    }
  }
}

function readStyle(name: MapStyleName): Record<string, unknown> {
  const config = readRuntimeConfig();
  return buildStyle(config, name);
}

function buildStyle(config: ReturnType<typeof readRuntimeConfig>, name: MapStyleName): Record<string, unknown> {
  return buildMapStyle(
    {
      tilesUrlTemplate: config.mapTilesDatabaseUrl
        ? `${config.publicApiBaseUrl.replace(/\/$/, "")}/api/v1/maps/tiles/{z}/{x}/{y}.pbf`
        : config.mapTileServerUrl ? `${config.mapTileServerUrl}/${config.mapTileSet}/{z}/{x}/{y}` : undefined,
      glyphsUrl: config.mapGlyphsUrl,
      spriteUrl: config.mapSpriteUrl,
      attribution: config.mapAttribution,
      buildingsSourceLayer: config.mapBuildingsSourceLayer
    },
    name
  );
}

function routeCacheKey(kind: string, profile: string, body: unknown): string {
  const digest = createHash("sha256").update(JSON.stringify(body)).digest("hex");
  return `maps:${kind}:${profile}:${digest}`;
}

function shouldUseValhalla(config: ReturnType<typeof readRuntimeConfig>): boolean {
  return config.mapsProvider !== "estimate" && config.mapsProvider !== "disabled" && Boolean(config.valhallaUrl);
}

function estimateRoute(
  points: readonly GeoPoint[],
  profile: RouteProfile,
  detourFactor: number,
  averageSpeedKph: number,
  fallback = false
): RouteResult {
  const distanceMeters = estimateDistanceMeters(points, detourFactor);
  const durationSeconds = estimateDurationSeconds(distanceMeters, averageSpeedKph);
  const geometry = { type: "LineString" as const, coordinates: points.map((point) => [point.longitude, point.latitude] as const) };
  return {
    provider: "estimate",
    profile,
    distanceMeters,
    durationSeconds,
    geometry,
    legs: [{ distanceMeters, durationSeconds, maneuvers: [] }],
    alternatives: [],
    ...(fallback ? { fallback: true, fallbackReason: "routing_service_unavailable" } : {})
  };
}

function parseRoute(payload: ValhallaRoutePayload, profile: RouteProfile): RouteResult {
  const trip = payload.trip;
  if (!trip) throw new ServiceUnavailableException("Routing provider returned an empty trip.");
  const main = parseTrip(trip);
  const alternatives = (payload.alternates ?? [])
    .map((entry) => entry.trip)
    .filter((entry): entry is Trip => Boolean(entry))
    .map((entry) => {
      const parsed = parseTrip(entry);
      return {
        distanceMeters: parsed.distanceMeters,
        durationSeconds: parsed.durationSeconds,
        geometry: parsed.geometry
      };
    });
  return { provider: "valhalla", profile, ...main, alternatives };
}

function parseTrip(trip: Trip) {
  const coordinates: [number, number][] = [];
  const legs = (trip.legs ?? []).map((leg) => {
    if (leg.shape) {
      const decoded = decodePolyline(leg.shape, 6);
      for (const point of decoded) {
        const last = coordinates[coordinates.length - 1];
        if (!last || last[0] !== point[0] || last[1] !== point[1]) coordinates.push([point[0], point[1]]);
      }
    }
    return {
      distanceMeters: Math.round((leg.summary?.length ?? 0) * 1000),
      durationSeconds: Math.round(leg.summary?.time ?? 0),
      maneuvers: (leg.maneuvers ?? []).map((maneuver) => ({
        instruction: maneuver.instruction ?? "",
        spokenInstruction: maneuver.verbal_pre_transition_instruction ?? maneuver.instruction ?? "",
        type: maneuver.type ?? 0,
        streetNames: maneuver.street_names ?? [],
        distanceMeters: Math.round((maneuver.length ?? 0) * 1000),
        durationSeconds: Math.round(maneuver.time ?? 0),
        beginShapeIndex: maneuver.begin_shape_index ?? 0,
        endShapeIndex: maneuver.end_shape_index ?? 0,
        roundaboutExit: maneuver.roundabout_exit_count ?? null
      }))
    };
  });
  return {
    distanceMeters: Math.round((trip.summary?.length ?? 0) * 1000),
    durationSeconds: Math.round(trip.summary?.time ?? 0),
    geometry: { type: "LineString" as const, coordinates },
    legs
  };
}
