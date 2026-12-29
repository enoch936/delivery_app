import { HttpException, HttpStatus, Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { readRuntimeConfig } from "../../config/runtime-config.js";
import { RedisService } from "../../redis/redis.service.js";

export type GeocodeResult = Readonly<{
  latitude: number;
  longitude: number;
  formattedAddress: string;
  primaryText?: string;
  secondaryText?: string;
  landmark?: string | null;
  confidence: number;
  source: string;
  category: string | null;
  type: string | null;
  boundingBox: readonly [number, number, number, number] | null;
}>;

type NominatimRow = {
  lat: string;
  lon: string;
  name?: string;
  display_name?: string;
  importance?: number;
  category?: string;
  class?: string;
  type?: string;
  boundingbox?: [string, string, string, string];
  address?: Record<string, string | undefined>;
};

const PUBLIC_NOMINATIM_URL = "https://nominatim.openstreetmap.org";
const PUBLIC_REQUEST_INTERVAL_MS = 1_100;
const PUBLIC_REQUEST_WAIT_LIMIT_MS = 30_000;

@Injectable()
export class GeocodingService {
  private readonly logger = new Logger(GeocodingService.name);

  constructor(private readonly redis: RedisService) {}

  async forward(query: Readonly<{
    q: string;
    countryCode?: string;
    limit?: number;
    proximity?: Readonly<{ latitude: number; longitude: number }>;
    language?: string;
  }>): Promise<{ results: GeocodeResult[]; provider: string; cached: boolean }> {
    const q = query.q.trim();
    if (!q) return { results: [], provider: "none", cached: false };
    const config = readRuntimeConfig();
    const provider = config.geocodingProvider;
    if (provider === "none") return { results: [], provider, cached: false };

    const country = (query.countryCode ?? config.launchCountryCode).toLowerCase();
    const limit = query.limit ?? 10;
    const proxKey = query.proximity
      ? `${query.proximity.latitude.toFixed(2)}:${query.proximity.longitude.toFixed(2)}`
      : "none";
    const langKey = (query.language ?? "am,en").toLowerCase();
    const cacheKey = `geocode:${provider}:forward:${hash(JSON.stringify({ q: q.toLowerCase(), c: country, l: limit, p: proxKey, lang: langKey }))}`;
    const cached = await this.redis.getJson<GeocodeResult[]>(cacheKey);
    if (cached) return { results: cached, provider, cached: true };

    if (provider === "nominatim_public") await this.acquirePublicPermit();
    const url = new URL("/search", `${endpoint(provider, config.nominatimUrl)}/`);
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("q", q);
    url.searchParams.set("countrycodes", country);
    url.searchParams.set("limit", String(limit));
    url.searchParams.set("addressdetails", "1");
    if (query.proximity) {
      const deltaLat = 0.25;
      const deltaLng = 0.25;
      const left = Math.max(-180, query.proximity.longitude - deltaLng).toFixed(4);
      const right = Math.min(180, query.proximity.longitude + deltaLng).toFixed(4);
      const top = Math.min(90, query.proximity.latitude + deltaLat).toFixed(4);
      const bottom = Math.max(-90, query.proximity.latitude - deltaLat).toFixed(4);
      url.searchParams.set("viewbox", `${left},${top},${right},${bottom}`);
      url.searchParams.set("bounded", "0");
    }
    const acceptLanguage = query.language === "am" ? "am,en" : query.language === "en" ? "en,am" : "am,en";
    const rows = await this.request<NominatimRow[]>(url, config.nominatimUserAgent, acceptLanguage);
    if (!rows) return { results: [], provider, cached: false };
    const results = rows
      .map((row) => toResult(row, provider))
      .filter((row): row is GeocodeResult => row !== null);
    const stored = await this.redis.setJson(cacheKey, results, config.geocodeCacheTtlSeconds);
    if (provider === "nominatim_public" && !stored) throw new ServiceUnavailableException("Public geocoding cache is unavailable.");
    return { results, provider, cached: false };
  }

  async reverse(input: Readonly<{ latitude: number; longitude: number; language?: string }>): Promise<{ result: GeocodeResult | null; provider: string; cached: boolean }> {
    const config = readRuntimeConfig();
    const provider = config.geocodingProvider;
    if (provider === "none") return { result: null, provider, cached: false };

    const cacheKey = `geocode:${provider}:reverse:${input.latitude.toFixed(5)}:${input.longitude.toFixed(5)}`;
    const cached = await this.redis.getJson<{ result: GeocodeResult | null }>(cacheKey);
    if (cached) return { result: cached.result, provider, cached: true };

    if (provider === "nominatim_public") await this.acquirePublicPermit();
    const url = new URL("/reverse", `${endpoint(provider, config.nominatimUrl)}/`);
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("lat", String(input.latitude));
    url.searchParams.set("lon", String(input.longitude));
    url.searchParams.set("zoom", "18");
    url.searchParams.set("addressdetails", "1");
    const acceptLanguage = input.language === "am" ? "am,en" : input.language === "en" ? "en,am" : "am,en";
    const row = await this.request<NominatimRow & { error?: string }>(url, config.nominatimUserAgent, acceptLanguage);
    if (!row) return { result: null, provider, cached: false };
    const result = row.error ? null : toResult(row, provider);
    const stored = await this.redis.setJson(cacheKey, { result }, config.geocodeCacheTtlSeconds);
    if (provider === "nominatim_public" && !stored) throw new ServiceUnavailableException("Public geocoding cache is unavailable.");
    return { result, provider, cached: false };
  }

  private async acquirePublicPermit(): Promise<void> {
    const startedAt = Date.now();
    while (Date.now() - startedAt < PUBLIC_REQUEST_WAIT_LIMIT_MS) {
      const acquired = await this.redis.setIfAbsent("geocode:nominatim-public:request", PUBLIC_REQUEST_INTERVAL_MS);
      if (acquired === true) return;
      if (acquired === null) throw new ServiceUnavailableException("Public geocoding requires the shared Redis rate limiter.");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new HttpException("Public geocoding is busy. Please retry shortly.", HttpStatus.TOO_MANY_REQUESTS);
  }

  private async request<T>(url: URL, userAgent: string, acceptLanguage = "am,en"): Promise<T | null> {
    try {
      const response = await fetch(url, {
        headers: {
          "User-Agent": userAgent,
          Accept: "application/json",
          "Accept-Language": acceptLanguage
        },
        signal: AbortSignal.timeout(4_500)
      });
      if (!response.ok) {
        this.logger.warn(`Nominatim returned ${response.status} for ${url.pathname}.`);
        return null;
      }
      return (await response.json()) as T;
    } catch (error) {
      this.logger.warn(`Nominatim request failed: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }
}

function endpoint(provider: "nominatim_public" | "nominatim_self", selfHostedUrl: string): string {
  return provider === "nominatim_public" ? PUBLIC_NOMINATIM_URL : selfHostedUrl.replace(/\/$/, "");
}

function toResult(row: NominatimRow, source: string): GeocodeResult | null {
  const latitude = Number(row.lat);
  const longitude = Number(row.lon);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  const boundingBox = row.boundingbox?.map(Number);
  const validBox = boundingBox && boundingBox.length === 4 && boundingBox.every(Number.isFinite)
    ? (boundingBox as [number, number, number, number])
    : null;
  const formattedAddress = row.display_name ?? `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
  const addr = row.address ?? {};
  const parts = formattedAddress.split(",").map((part) => part.trim()).filter(Boolean);
  const primaryText = (row.name?.trim()
    || addr.amenity
    || addr.shop
    || addr.building
    || addr.office
    || addr.tourism
    || addr.road
    || parts[0]
    || formattedAddress).trim();
  const secondaryCandidates = [
    addr.road && addr.road !== primaryText ? addr.road : undefined,
    addr.neighbourhood ?? addr.quarter,
    addr.suburb ?? addr.city_district,
    addr.city ?? addr.town ?? addr.village ?? addr.state
  ].filter((part): part is string => Boolean(part && part.trim() && part.trim() !== primaryText));
  const secondaryText = secondaryCandidates.length > 0
    ? [...new Set(secondaryCandidates)].slice(0, 3).join(", ")
    : parts.slice(1, 3).join(", ");
  const landmark = addr.amenity ?? addr.shop ?? addr.building ?? addr.tourism ?? addr.historic ?? null;
  return {
    latitude,
    longitude,
    formattedAddress,
    primaryText,
    secondaryText,
    landmark,
    confidence: typeof row.importance === "number" ? Math.min(1, Math.max(0, row.importance)) : 0,
    source,
    category: row.category ?? row.class ?? null,
    type: row.type ?? null,
    boundingBox: validBox
  };
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
