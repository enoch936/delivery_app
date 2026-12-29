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
import { mapProfileFromVehicleType, type DeliveryRouteOptions, type GeoPoint, type MapSearchItem, type MapSearchItemType, type MapSearchMode, type MapSearchResponse, type MapStyleName, type RouteProfile, type RouteResult } from "./maps.types.js";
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
      styles: [
        { id: "standard", label: "Standard" },
        { id: "dark", label: "Dark" }
      ],
      styleUrls: {
        standard: "/api/v1/maps/styles/standard/style.json",
        dark: "/api/v1/maps/styles/dark/style.json"
      },
      search: {
        minChars: 2,
        defaultLimit: 10,
        maxLimit: 20,
        supportsAutocomplete: true,
        supportsProximity: true,
        countryCode: config.launchCountryCode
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
    if (name !== "standard" && name !== "dark" && name !== "satellite" && name !== "hybrid") {
      throw new NotFoundException("Unknown map style.");
    }
    const config = readRuntimeConfig();
    if (!config.mapTilesDatabaseUrl && !config.mapTileServerUrl) {
      throw new ServiceUnavailableException("No vector map tiles are configured.");
    }
    if (!config.mapGlyphsUrl) {
      throw new ServiceUnavailableException("Map glyphs are not configured.");
    }
    // Keep old mobile app URLs working while serving standard and dark vector styles.
    return readStyle(name === "dark" ? "dark" : "standard");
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

  async search(
    query: string,
    limit = 10,
    countryCode?: string,
    options: Readonly<{
      userId?: string | null;
      proximity?: GeoPoint | null;
      mode?: MapSearchMode;
      language?: string;
    }> = {}
  ): Promise<MapSearchResponse> {
    const startedAt = performance.now();
    const config = readRuntimeConfig();
    const mode: MapSearchMode = options.mode === "autocomplete" ? "autocomplete" : "full";
    const clampedLimit = Math.max(1, Math.min(20, Math.round(limit)));
    const q = query.trim();
    if (q.length < 2) {
      return {
        results: [],
        provider: config.geocodingProvider,
        geocodingProvider: config.geocodingProvider,
        cached: false,
        mode,
        count: 0,
        durationMs: roundMs(performance.now() - startedAt)
      };
    }

    const country = (countryCode ?? config.launchCountryCode).toUpperCase();
    const proximity = options.proximity ?? null;
    const normalizedQuery = normalizeSearchText(q);
    const proxGrid = proximity
      ? `${proximity.latitude.toFixed(3)}:${proximity.longitude.toFixed(3)}`
      : "none";
    const sharedCacheKey = `maps:search:v2:${mode}:${country}:${proxGrid}:${clampedLimit}:${(options.language ?? "am").toLowerCase()}:${createHash("sha256").update(normalizedQuery).digest("hex")}`;

    // Always query user-private saved addresses directly (never stored in shared Redis cache).
    const savedPromise = options.userId
      ? this.searchSavedAddresses(options.userId, q, proximity)
      : Promise.resolve<MapSearchItem[]>([]);

    const cachedShared = await this.redis.getJson<{ results: MapSearchItem[]; provider: string }>(sharedCacheKey);
    let sharedResults: MapSearchItem[];
    let provider: string;
    let cached = false;

    if (cachedShared) {
      sharedResults = cachedShared.results;
      provider = cachedShared.provider;
      cached = true;
    } else {
      const localShared = await this.searchLocalPlaces(q, clampedLimit, proximity);
      const enoughLocal = localShared.length >= clampedLimit
        || (mode === "autocomplete" && localShared.filter((item) => item.confidence >= 0.65).length >= Math.min(clampedLimit, 5));

      let geocoderItems: MapSearchItem[] = [];
      let geocoderProvider: string = config.geocodingProvider;
      if (!enoughLocal && config.geocodingProvider !== "none") {
        const remaining = Math.max(3, clampedLimit - localShared.length);
        const geo = await this.geocoding.forward({
          q,
          limit: remaining,
          countryCode: country,
          ...(proximity ? { proximity } : {}),
          ...(options.language ? { language: options.language } : {})
        });
        geocoderProvider = geo.provider;
        geocoderItems = geo.results.map((item, index) => {
          const distanceMeters = proximity
            ? Math.round(haversineMeters(proximity, { latitude: item.latitude, longitude: item.longitude }))
            : null;
          const parts = item.formattedAddress.split(",").map((part) => part.trim()).filter(Boolean);
          const primaryText = (item.primaryText ?? parts[0] ?? item.formattedAddress).trim();
          const secondaryText = (item.secondaryText ?? parts.slice(1, 3).join(", ")).trim();
          return {
            id: `geo:${item.source}:${item.latitude.toFixed(5)}:${item.longitude.toFixed(5)}:${index}`,
            primaryText,
            secondaryText,
            formattedAddress: item.formattedAddress,
            latitude: item.latitude,
            longitude: item.longitude,
            type: "place" as const,
            category: item.category ?? item.type ?? null,
            source: item.source,
            distanceMeters,
            confidence: scoreTextAndDistance(primaryText, item.formattedAddress, q, distanceMeters, item.confidence),
            ...(mode === "full" ? { boundingBox: item.boundingBox } : {})
          };
        });
      }

      sharedResults = dedupeAndRankPlaces([...localShared, ...geocoderItems], q, proximity, clampedLimit, mode);
      provider = sharedResults.length === 0
        ? (config.geocodingProvider === "none" ? "none" : geocoderProvider)
        : localShared.length > 0 && geocoderItems.length > 0
          ? `local+${geocoderProvider}`
          : localShared.length > 0
            ? "local"
            : geocoderProvider;

      // Cache frequent public/shared queries in Redis for 60 seconds.
      await this.redis.setJson(sharedCacheKey, { results: sharedResults, provider }, 60);
    }

    const savedItems = await savedPromise;
    const merged = dedupeAndRankPlaces([...savedItems, ...sharedResults], q, proximity, clampedLimit, mode);
    const durationMs = roundMs(performance.now() - startedAt);
    this.logger.debug(`maps.search q_len=${q.length} mode=${mode} cached=${cached} results=${merged.length} provider=${provider} duration_ms=${durationMs}`);
    return {
      results: merged,
      provider: merged.some((item) => item.type === "saved_address") && provider === "none" ? "local" : provider,
      geocodingProvider: config.geocodingProvider,
      cached,
      mode,
      count: merged.length,
      durationMs
    };
  }

  async reverse(latitude: number, longitude: number, language?: string) {
    const startedAt = performance.now();
    const [geo, landmark] = await Promise.all([
      this.geocoding.reverse({ latitude, longitude, ...(language ? { language } : {}) }),
      this.findNearestLandmark(latitude, longitude)
    ]);
    const enriched = geo.result
      ? {
          ...geo.result,
          landmark: landmark ?? geo.result.landmark ?? null
        }
      : landmark
        ? {
            latitude,
            longitude,
            formattedAddress: landmark,
            primaryText: landmark,
            secondaryText: `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`,
            landmark,
            confidence: 0.4,
            source: "local",
            category: "landmark",
            type: "landmark",
            boundingBox: null
          }
        : null;
    return {
      result: enriched,
      landmark: landmark ?? geo.result?.landmark ?? null,
      provider: geo.provider,
      cached: geo.cached,
      durationMs: roundMs(performance.now() - startedAt)
    };
  }

  private async searchSavedAddresses(userId: string, q: string, proximity: GeoPoint | null): Promise<MapSearchItem[]> {
    try {
      const result = await this.database.query<{
        id: string;
        label: string;
        address_type: string | null;
        address_line: string;
        landmark: string | null;
        latitude: number | null;
        longitude: number | null;
      }>(
        `SELECT id, label, address_type, address_line, landmark,
                ST_Y(location::geometry) AS latitude, ST_X(location::geometry) AS longitude
         FROM customer_addresses
         WHERE user_id = $1 AND location IS NOT NULL
         ORDER BY is_default DESC, updated_at DESC
         LIMIT 20`,
        [userId]
      );
      const items: MapSearchItem[] = [];
      for (const row of result.rows) {
        const lat = Number(row.latitude);
        const lng = Number(row.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
        const primary = (row.label || "Saved address").trim();
        const secondary = [row.address_line, row.landmark].filter((v): v is string => Boolean(v && v.trim())).join(" · ");
        const matchScore = fuzzyMatchScore(q, `${primary} ${secondary}`);
        if (matchScore < 0.25) continue;
        const distanceMeters = proximity ? Math.round(haversineMeters(proximity, { latitude: lat, longitude: lng })) : null;
        items.push({
          id: `saved:${row.id}`,
          primaryText: primary,
          secondaryText: row.address_line ?? "",
          formattedAddress: secondary ? `${primary}, ${secondary}` : primary,
          latitude: lat,
          longitude: lng,
          type: "saved_address",
          category: row.address_type ?? "saved_address",
          source: "saved_address",
          distanceMeters,
          confidence: matchScore
        });
      }
      return items;
    } catch (error) {
      this.logger.warn(`Saved address search failed: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  private async searchLocalPlaces(q: string, limit: number, proximity: GeoPoint | null): Promise<MapSearchItem[]> {
    const like = `%${escapeLike(q)}%`;
    const fetchLimit = Math.min(20, Math.max(limit, 10));
    const hasProx = proximity !== null;
    const lng = proximity?.longitude ?? 38.7578;
    const lat = proximity?.latitude ?? 9.0192;

    const queryMerchants = async (): Promise<MapSearchItem[]> => {
      const sql = hasProx
        ? `SELECT ml.id, ml.merchant_id,
                  COALESCE(NULLIF(trim(ml.name), ''), m.display_name) AS name,
                  m.display_name AS merchant_name,
                  ml.address_line,
                  ST_Y(ml.location::geometry) AS latitude,
                  ST_X(ml.location::geometry) AS longitude,
                  ST_Distance(ml.location::geography, ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography) AS distance_meters
           FROM merchant_locations ml
           JOIN merchants m ON m.id = ml.merchant_id
           WHERE m.status = 'active' AND ml.is_active = true AND ml.location IS NOT NULL
             AND (
               m.display_name ILIKE $1
               OR ml.name ILIKE $1
               OR ml.address_line ILIKE $1
               OR m.tags::text ILIKE $1
               OR similarity(m.display_name, $4) >= 0.22
               OR similarity(COALESCE(ml.name, ''), $4) >= 0.22
               OR similarity(COALESCE(ml.address_line, ''), $4) >= 0.22
             )
           ORDER BY GREATEST(
             similarity(m.display_name, $4),
             similarity(COALESCE(ml.name, ''), $4),
             CASE WHEN m.display_name ILIKE $1 OR ml.name ILIKE $1 THEN 0.7 ELSE 0 END
           ) DESC, distance_meters ASC
           LIMIT $5`
        : `SELECT ml.id, ml.merchant_id,
                  COALESCE(NULLIF(trim(ml.name), ''), m.display_name) AS name,
                  m.display_name AS merchant_name,
                  ml.address_line,
                  ST_Y(ml.location::geometry) AS latitude,
                  ST_X(ml.location::geometry) AS longitude,
                  NULL::double precision AS distance_meters
           FROM merchant_locations ml
           JOIN merchants m ON m.id = ml.merchant_id
           WHERE m.status = 'active' AND ml.is_active = true AND ml.location IS NOT NULL
             AND (
               m.display_name ILIKE $1
               OR ml.name ILIKE $1
               OR ml.address_line ILIKE $1
               OR m.tags::text ILIKE $1
               OR similarity(m.display_name, $2) >= 0.22
               OR similarity(COALESCE(ml.name, ''), $2) >= 0.22
               OR similarity(COALESCE(ml.address_line, ''), $2) >= 0.22
             )
           ORDER BY GREATEST(
             similarity(m.display_name, $2),
             similarity(COALESCE(ml.name, ''), $2),
             CASE WHEN m.display_name ILIKE $1 OR ml.name ILIKE $1 THEN 0.7 ELSE 0 END
           ) DESC
           LIMIT $3`;
      const rows = await this.queryWithTrgmFallback<{
        id: string;
        merchant_id: string;
        name: string;
        merchant_name: string | null;
        address_line: string | null;
        latitude: number;
        longitude: number;
        distance_meters: number | null;
      }>(
        sql,
        hasProx ? [like, lng, lat, q, fetchLimit] : [like, q, fetchLimit],
        hasProx
          ? `SELECT ml.id, ml.merchant_id,
                    COALESCE(NULLIF(trim(ml.name), ''), m.display_name) AS name,
                    m.display_name AS merchant_name,
                    ml.address_line,
                    ST_Y(ml.location::geometry) AS latitude,
                    ST_X(ml.location::geometry) AS longitude,
                    ST_Distance(ml.location::geography, ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography) AS distance_meters
             FROM merchant_locations ml
             JOIN merchants m ON m.id = ml.merchant_id
             WHERE m.status = 'active' AND ml.is_active = true AND ml.location IS NOT NULL
               AND (m.display_name ILIKE $1 OR ml.name ILIKE $1 OR ml.address_line ILIKE $1 OR m.tags::text ILIKE $1)
             ORDER BY distance_meters ASC
             LIMIT $4`
          : `SELECT ml.id, ml.merchant_id,
                    COALESCE(NULLIF(trim(ml.name), ''), m.display_name) AS name,
                    m.display_name AS merchant_name,
                    ml.address_line,
                    ST_Y(ml.location::geometry) AS latitude,
                    ST_X(ml.location::geometry) AS longitude,
                    NULL::double precision AS distance_meters
             FROM merchant_locations ml
             JOIN merchants m ON m.id = ml.merchant_id
             WHERE m.status = 'active' AND ml.is_active = true AND ml.location IS NOT NULL
               AND (m.display_name ILIKE $1 OR ml.name ILIKE $1 OR ml.address_line ILIKE $1 OR m.tags::text ILIKE $1)
             LIMIT $2`,
        hasProx ? [like, lng, lat, fetchLimit] : [like, fetchLimit]
      );
      return rows
        .map((row): MapSearchItem | null => {
          const rLat = Number(row.latitude);
          const rLng = Number(row.longitude);
          if (!Number.isFinite(rLat) || !Number.isFinite(rLng)) return null;
          const primary = (row.merchant_name?.trim() || row.name?.trim() || "Merchant").trim();
          const secondary = [
            row.name && row.name.trim() !== primary ? row.name.trim() : undefined,
            row.address_line?.trim()
          ].filter((part): part is string => Boolean(part)).join(", ");
          const dist = proximity ? Math.round(haversineMeters(proximity, { latitude: rLat, longitude: rLng })) : null;
          const formatted = secondary ? `${primary}, ${secondary}` : primary;
          return {
            id: `merchant:${row.id}`,
            primaryText: primary,
            secondaryText: secondary,
            formattedAddress: formatted,
            latitude: rLat,
            longitude: rLng,
            type: "merchant",
            category: "merchant",
            source: "merchant_db",
            distanceMeters: dist,
            confidence: scoreTextAndDistance(primary, formatted, q, dist, 0.85)
          };
        })
        .filter((item): item is MapSearchItem => item !== null);
    };

    const queryBuildings = async (): Promise<MapSearchItem[]> => {
      const rows = await this.queryWithTrgmFallback<{
        id: string;
        name: string;
        building_type: string | null;
        latitude: number;
        longitude: number;
      }>(
        `SELECT b.id, b.name, b.building_type,
                ST_Y(ST_Centroid(b.geometry)::geometry) AS latitude,
                ST_X(ST_Centroid(b.geometry)::geometry) AS longitude
         FROM building_footprints b
         WHERE b.name IS NOT NULL AND b.name <> ''
           AND (b.name ILIKE $1 OR similarity(b.name, $2) >= 0.28)
         ORDER BY similarity(b.name, $2) DESC
         LIMIT $3`,
        [like, q, Math.min(8, fetchLimit)],
        `SELECT b.id, b.name, b.building_type,
                ST_Y(ST_Centroid(b.geometry)::geometry) AS latitude,
                ST_X(ST_Centroid(b.geometry)::geometry) AS longitude
         FROM building_footprints b
         WHERE b.name IS NOT NULL AND b.name <> '' AND b.name ILIKE $1
         LIMIT $2`,
        [like, Math.min(8, fetchLimit)]
      );
      return rows
        .map((row): MapSearchItem | null => {
          const rLat = Number(row.latitude);
          const rLng = Number(row.longitude);
          if (!Number.isFinite(rLat) || !Number.isFinite(rLng)) return null;
          const dist = proximity ? Math.round(haversineMeters(proximity, { latitude: rLat, longitude: rLng })) : null;
          const secondary = row.building_type ? row.building_type.replaceAll("_", " ") : "Building";
          return {
            id: `building:${row.id}`,
            primaryText: row.name.trim(),
            secondaryText: secondary,
            formattedAddress: `${row.name.trim()}, ${secondary}`,
            latitude: rLat,
            longitude: rLng,
            type: "building",
            category: row.building_type ?? "building",
            source: "building_db",
            distanceMeters: dist,
            confidence: scoreTextAndDistance(row.name, secondary, q, dist, 0.7)
          };
        })
        .filter((item): item is MapSearchItem => item !== null);
    };

    const queryAccessPoints = async (): Promise<MapSearchItem[]> => {
      const rows = await this.queryWithTrgmFallback<{
        id: string;
        label: string;
        entrance_type: string | null;
        access_instructions: string | null;
        latitude: number;
        longitude: number;
      }>(
        `SELECT ap.id, ap.label, ap.entrance_type, ap.access_instructions,
                ST_Y(ap.location::geometry) AS latitude,
                ST_X(ap.location::geometry) AS longitude
         FROM delivery_access_points ap
         WHERE ap.verification_status <> 'rejected'
           AND (ap.label ILIKE $1 OR ap.access_instructions ILIKE $1 OR similarity(ap.label, $2) >= 0.28)
         ORDER BY similarity(ap.label, $2) DESC
         LIMIT $3`,
        [like, q, Math.min(8, fetchLimit)],
        `SELECT ap.id, ap.label, ap.entrance_type, ap.access_instructions,
                ST_Y(ap.location::geometry) AS latitude,
                ST_X(ap.location::geometry) AS longitude
         FROM delivery_access_points ap
         WHERE ap.verification_status <> 'rejected'
           AND (ap.label ILIKE $1 OR ap.access_instructions ILIKE $1)
         LIMIT $2`,
        [like, Math.min(8, fetchLimit)]
      );
      return rows
        .map((row): MapSearchItem | null => {
          const rLat = Number(row.latitude);
          const rLng = Number(row.longitude);
          if (!Number.isFinite(rLat) || !Number.isFinite(rLng)) return null;
          const dist = proximity ? Math.round(haversineMeters(proximity, { latitude: rLat, longitude: rLng })) : null;
          const secondary = row.access_instructions?.trim() || (row.entrance_type ? `${row.entrance_type} entrance` : "Landmark");
          return {
            id: `access:${row.id}`,
            primaryText: row.label.trim(),
            secondaryText: secondary,
            formattedAddress: `${row.label.trim()}, ${secondary}`,
            latitude: rLat,
            longitude: rLng,
            type: "access_point",
            category: row.entrance_type ?? "access_point",
            source: "access_point_db",
            distanceMeters: dist,
            confidence: scoreTextAndDistance(row.label, secondary, q, dist, 0.72)
          };
        })
        .filter((item): item is MapSearchItem => item !== null);
    };

    const settled = await Promise.allSettled([queryMerchants(), queryAccessPoints(), queryBuildings()]);
    const combined: MapSearchItem[] = [];
    for (const outcome of settled) {
      if (outcome.status === "fulfilled") combined.push(...outcome.value);
      else this.logger.warn(`Local map search source failed: ${String(outcome.reason)}`);
    }
    return combined;
  }

  private async queryWithTrgmFallback<T extends object>(
    primarySql: string,
    primaryParams: readonly unknown[],
    fallbackSql: string,
    fallbackParams: readonly unknown[]
  ): Promise<readonly T[]> {
    try {
      const result = await this.database.query<T>(primarySql, [...primaryParams]);
      return result.rows;
    } catch {
      const result = await this.database.query<T>(fallbackSql, [...fallbackParams]);
      return result.rows;
    }
  }

  private async findNearestLandmark(latitude: number, longitude: number): Promise<string | null> {
    try {
      const nearby = await this.nearby({
        latitude,
        longitude,
        radiusMeters: 150,
        limit: 3,
        kinds: ["access_point", "merchant", "building"]
      });
      for (const row of nearby.results) {
        const label = (row.name ?? row.label)?.toString().trim();
        if (label) return label;
      }
      return null;
    } catch {
      return null;
    }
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

const SEARCH_TYPE_PRIORITY: Record<MapSearchItemType, number> = {
  saved_address: 4,
  merchant: 3,
  access_point: 2,
  building: 2,
  place: 1
};

function roundMs(value: number): number {
  return Math.round(value * 10) / 10;
}

function escapeLike(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

function normalizeSearchText(value: string): string {
  return value.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
}

function bigramDice(a: string, b: string): number {
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const bigrams = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i += 1) {
    const gram = a.slice(i, i + 2);
    bigrams.set(gram, (bigrams.get(gram) ?? 0) + 1);
  }
  let matches = 0;
  for (let i = 0; i < b.length - 1; i += 1) {
    const gram = b.slice(i, i + 2);
    const count = bigrams.get(gram) ?? 0;
    if (count > 0) {
      matches += 1;
      bigrams.set(gram, count - 1);
    }
  }
  return (2 * matches) / (a.length + b.length - 2);
}

function fuzzyMatchScore(rawQuery: string, rawTarget: string): number {
  const q = normalizeSearchText(rawQuery);
  const t = normalizeSearchText(rawTarget);
  if (!q || !t) return 0;
  if (t === q) return 1;
  if (t.startsWith(q)) return 0.94;
  if (t.includes(` ${q}`)) return 0.88;
  if (t.includes(q)) return 0.8;
  const tokens = t.split(/[\s,·/-]+/).filter(Boolean);
  let best = bigramDice(q, t);
  for (const token of tokens) {
    if (token.startsWith(q)) best = Math.max(best, 0.86);
    else best = Math.max(best, bigramDice(q, token));
  }
  const qTokens = q.split(/[\s,·/-]+/).filter(Boolean);
  if (qTokens.length > 1) {
    const tokenHits = qTokens.map((qt) => {
      let bestToken = 0;
      for (const tt of tokens) {
        if (tt.startsWith(qt)) bestToken = Math.max(bestToken, 0.95);
        else if (tt.includes(qt)) bestToken = Math.max(bestToken, 0.82);
        else bestToken = Math.max(bestToken, bigramDice(qt, tt));
      }
      return bestToken;
    });
    const avg = tokenHits.reduce((sum, score) => sum + score, 0) / tokenHits.length;
    best = Math.max(best, avg);
  }
  return Math.min(1, Math.max(0, best));
}

function scoreTextAndDistance(
  primary: string,
  full: string,
  query: string,
  distanceMeters: number | null,
  basePrior: number
): number {
  const textScore = Math.max(fuzzyMatchScore(query, primary), fuzzyMatchScore(query, full) * 0.92);
  const proximityBoost = distanceMeters === null
    ? 0
    : Math.max(0, 1 - distanceMeters / 25_000) * 0.15;
  return Math.min(1, Math.max(0, textScore * 0.72 + basePrior * 0.13 + proximityBoost));
}

function dedupeAndRankPlaces(
  items: readonly MapSearchItem[],
  query: string,
  proximity: GeoPoint | null,
  limit: number,
  mode: MapSearchMode
): MapSearchItem[] {
  const ranked = [...items].sort((left, right) => {
    const priorityDiff = SEARCH_TYPE_PRIORITY[right.type] - SEARCH_TYPE_PRIORITY[left.type];
    if (priorityDiff !== 0) return priorityDiff;
    const scoreDiff = right.confidence - left.confidence;
    if (Math.abs(scoreDiff) > 0.05) return scoreDiff;
    if (left.distanceMeters !== null && right.distanceMeters !== null && left.distanceMeters !== right.distanceMeters) {
      return left.distanceMeters - right.distanceMeters;
    }
    return normalizeSearchText(left.primaryText).localeCompare(normalizeSearchText(right.primaryText));
  });

  const kept: MapSearchItem[] = [];
  for (const item of ranked) {
    const normPrimary = normalizeSearchText(item.primaryText);
    const duplicate = kept.some((existing) => {
      if (existing.id === item.id) return true;
      if (normalizeSearchText(existing.primaryText) !== normPrimary) return false;
      return haversineMeters(
        { latitude: existing.latitude, longitude: existing.longitude },
        { latitude: item.latitude, longitude: item.longitude }
      ) < 40;
    });
    if (duplicate) continue;
    const distanceMeters = item.distanceMeters !== null
      ? item.distanceMeters
      : proximity
        ? Math.round(haversineMeters(proximity, { latitude: item.latitude, longitude: item.longitude }))
        : null;
    const base: MapSearchItem = {
      id: item.id,
      primaryText: item.primaryText,
      secondaryText: item.secondaryText,
      formattedAddress: item.formattedAddress,
      latitude: item.latitude,
      longitude: item.longitude,
      type: item.type,
      category: item.category,
      source: item.source,
      distanceMeters,
      confidence: item.confidence > 0 ? Math.round(item.confidence * 1000) / 1000 : Math.round(fuzzyMatchScore(query, item.primaryText) * 1000) / 1000,
      ...(mode === "full" && item.boundingBox !== undefined ? { boundingBox: item.boundingBox } : {})
    };
    kept.push(base);
    if (kept.length >= limit) break;
  }
  return kept;
}
