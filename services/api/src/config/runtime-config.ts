export type PaymentProviderName = "disabled" | "sandbox" | "chapa" | "stripe" | "telebirr";
export type TelebirrEnvironment = "test" | "production";

export type RuntimeConfig = Readonly<{
  nodeEnv: "development" | "test" | "staging" | "production";
  port: number;
  corsOrigins: readonly string[];
  launchCountryCode: string;
  launchCitySlug: string;
  defaultCurrency: string;
  databaseUrl: string | undefined;
  mapTilesDatabaseUrl: string | undefined;
  authTokenSecret: string | undefined;
  otpProvider: "disabled" | "development";
  otpDevelopmentCode: string | undefined;
  emailProvider: "disabled" | "development";
  otpRequestLimit: number;
  deliveryFeeMinor: bigint;
  serviceFeeMinor: bigint;
  quoteValiditySeconds: number;
  accessTokenLifetimeSeconds: number;
  refreshTokenLifetimeSeconds: number;
  paymentsProvider: PaymentProviderName;
  paymentWebhookSecret: string | undefined;
  chapaSecretKey: string | undefined;
  chapaWebhookSecret: string | undefined;
  chapaBaseUrl: string;
  stripeSecretKey: string | undefined;
  stripeWebhookSecret: string | undefined;
  telebirrEnvironment: TelebirrEnvironment;
  telebirrBaseUrl: string;
  telebirrWebBaseUrl: string;
  telebirrFabricAppId: string | undefined;
  telebirrAppSecret: string | undefined;
  telebirrMerchantAppId: string | undefined;
  telebirrMerchantCode: string | undefined;
  telebirrPrivateKey: string | undefined;
  telebirrPublicKey: string | undefined;
  telebirrNotifyUrl: string;
  telebirrRedirectUrl: string | undefined;
  paymentReturnUrl: string | undefined;
  paymentCancelUrl: string | undefined;
  courierOfferTimeoutSeconds: number;
  dispatchRadiusMeters: number;
  maxPendingOffersPerCourier: number;
  dispatchHardAssignmentEnabled: boolean;
  dispatchHardAssignmentRoles: string[];
  deliveryProofOtpRequired: boolean;
  taxRateBps: number;
  mapsProvider: "disabled" | "estimate" | "valhalla" | "configured";
  pushProvider: "disabled" | "fcm";
  firebaseServiceAccountJson: string | undefined;
  publicApiBaseUrl: string;
  publicStorefrontBaseUrl?: string;
  geocodingProvider: "none" | "nominatim_public" | "nominatim_self";
  mapDefaultStyle: "standard";
  mapTileServerUrl: string | undefined;
  mapTileSet: string;
  mapGlyphsUrl: string | undefined;
  mapSpriteUrl: string | undefined;
  mapAttribution: string;
  mapBuildingsSourceLayer: string;
  valhallaUrl: string | undefined;
  nominatimUrl: string;
  nominatimUserAgent: string;
  titilerUrl: string;
  redisUrl: string | undefined;
  aiProvider?: "disabled" | "configured" | undefined;
  aiBaseUrl?: string | undefined;
  aiApiKey?: string | undefined;
  aiModel?: string | undefined;
  aiTimeoutMs?: number | undefined;
  trackingActiveIntervalSeconds: number;
  trackingIdleIntervalSeconds: number;
  trackingLocationTtlSeconds: number;
  trackingHistoryRetentionDays: number;
  routeCacheTtlSeconds: number;
  geocodeCacheTtlSeconds: number;
  routeDetourFactor: number;
  routeAverageSpeedKph: Readonly<{
    auto: number;
    motorcycle: number;
    pedestrian: number;
    bicycle: number;
  }>;
}>;

const allowedEnvironments = ["development", "test", "staging", "production"] as const;
const telebirrUrls = {
  test: {
    baseUrl: "https://developerportal.ethiotelebirr.et:38443/apiaccess/payment/gateway",
    webBaseUrl: "https://developerportal.ethiotelebirr.et:38443/payment/web/paygate?"
  },
  production: {
    baseUrl: "https://superapp.ethiomobilemoney.et:38443/apiaccess/payment/gateway",
    webBaseUrl: "https://superapp.ethiomobilemoney.et:38443/payment/web/paygate?"
  }
} as const;

function positivePort(value: string | undefined): number {
  const port = Number(value ?? "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("API_PORT must be a valid TCP port.");
  return port;
}

export function readRuntimeConfig(environment: NodeJS.ProcessEnv = process.env): RuntimeConfig {
  const nodeEnv = environment.NODE_ENV ?? "development";
  if (!allowedEnvironments.includes(nodeEnv as RuntimeConfig["nodeEnv"])) {
    throw new Error("NODE_ENV must be development, test, staging, or production.");
  }
  const defaultCurrency = environment.DEFAULT_CURRENCY ?? "ETB";
  if (!/^[A-Z]{3}$/.test(defaultCurrency)) throw new Error("DEFAULT_CURRENCY must be a three-letter ISO code.");
  const launchCountryCode = environment.LAUNCH_COUNTRY_CODE ?? "ET";
  if (!/^[A-Z]{2}$/.test(launchCountryCode)) throw new Error("LAUNCH_COUNTRY_CODE must be a two-letter ISO code.");
  const launchCitySlug = environment.LAUNCH_CITY_SLUG ?? "launch-city";
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(launchCitySlug)) throw new Error("LAUNCH_CITY_SLUG must be a lowercase slug.");
  const otpProvider = environment.OTP_PROVIDER ?? "disabled";
  if (otpProvider !== "disabled" && otpProvider !== "development") throw new Error("OTP_PROVIDER must be disabled or development until a verified provider is configured.");
  const otpDevelopmentCode = environment.OTP_DEVELOPMENT_CODE;
  if (otpProvider === "development") {
    if (nodeEnv !== "development") throw new Error("The development OTP provider can only run in development.");
    if (!/^\d{6}$/.test(otpDevelopmentCode ?? "")) throw new Error("OTP_DEVELOPMENT_CODE must be six digits when the development provider is enabled.");
  }
  const emailProvider = environment.EMAIL_PROVIDER ?? "disabled";
  if (emailProvider !== "disabled" && emailProvider !== "development") throw new Error("EMAIL_PROVIDER must be disabled or development until a verified provider is configured.");
  if (emailProvider === "development" && nodeEnv !== "development" && nodeEnv !== "test") throw new Error("The development email provider can only run in development or test.");
  const authTokenSecret = environment.AUTH_TOKEN_SECRET;
  if ((nodeEnv === "staging" || nodeEnv === "production") && (!authTokenSecret || authTokenSecret.length < 32)) {
    throw new Error("AUTH_TOKEN_SECRET must be at least 32 characters outside local development.");
  }
  if ((nodeEnv === "staging" || nodeEnv === "production") && !environment.DATABASE_URL?.trim()) {
    throw new Error("DATABASE_URL is required outside local development.");
  }
  const deliveryFeeMinor = parseMinorUnits(environment.DELIVERY_FEE_MINOR, "5000");
  const serviceFeeMinor = parseMinorUnits(environment.SERVICE_FEE_MINOR, "300");
  const quoteValiditySeconds = positiveInteger(environment.QUOTE_VALIDITY_SECONDS, 900);
  const accessTokenLifetimeSeconds = positiveInteger(environment.ACCESS_TOKEN_LIFETIME_SECONDS, 900);
  const refreshTokenLifetimeSeconds = positiveInteger(environment.REFRESH_TOKEN_LIFETIME_SECONDS, 2_592_000);
  const publicApiBaseUrl = httpUrl(environment.PUBLIC_API_BASE_URL, "http://localhost:3000", "PUBLIC_API_BASE_URL").replace(/\/$/, "");
  if ((nodeEnv === "staging" || nodeEnv === "production") && !publicApiBaseUrl.startsWith("https://")) {
    throw new Error("PUBLIC_API_BASE_URL must use HTTPS outside local development.");
  }
  const publicStorefrontBaseUrl = httpUrl(
    environment.PUBLIC_STOREFRONT_BASE_URL,
    "https://delivery-merchant-azure.vercel.app",
    "PUBLIC_STOREFRONT_BASE_URL"
  ).replace(/\/$/, "");
  if ((nodeEnv === "staging" || nodeEnv === "production") && !publicStorefrontBaseUrl.startsWith("https://")) {
    throw new Error("PUBLIC_STOREFRONT_BASE_URL must use HTTPS outside local development.");
  }
  const paymentsProvider = environment.PAYMENTS_PROVIDER ?? "disabled";
  if (paymentsProvider !== "disabled" && paymentsProvider !== "sandbox" && paymentsProvider !== "chapa" && paymentsProvider !== "stripe" && paymentsProvider !== "telebirr") {
    throw new Error("PAYMENTS_PROVIDER must be disabled, sandbox, chapa, stripe, or telebirr.");
  }
  const telebirrEnvironmentValue = environment.TELEBIRR_ENVIRONMENT ?? (nodeEnv === "production" ? "production" : "test");
  if (telebirrEnvironmentValue !== "test" && telebirrEnvironmentValue !== "production") {
    throw new Error("TELEBIRR_ENVIRONMENT must be test or production.");
  }
  const telebirrEnvironment: TelebirrEnvironment = telebirrEnvironmentValue;
  const telebirrFabricAppId = environment.TELEBIRR_FABRIC_APP_ID?.trim() || undefined;
  const telebirrAppSecret = environment.TELEBIRR_APP_SECRET?.trim() || undefined;
  const telebirrMerchantAppId = environment.TELEBIRR_MERCHANT_APP_ID?.trim() || undefined;
  const telebirrMerchantCode = environment.TELEBIRR_MERCHANT_CODE?.trim() || undefined;
  const telebirrPrivateKey = environment.TELEBIRR_PRIVATE_KEY?.trim() || undefined;
  const telebirrPublicKey = environment.TELEBIRR_PUBLIC_KEY?.trim() || undefined;
  const telebirrNotifyUrl = environment.TELEBIRR_NOTIFY_URL?.trim()
    || `${publicApiBaseUrl.replace(/\/$/, "")}/api/v1/payments/webhooks/telebirr`;
  const telebirrRedirectUrl = environment.TELEBIRR_REDIRECT_URL?.trim() || undefined;
  if (paymentsProvider === "telebirr") {
    const missing = [
      ["TELEBIRR_FABRIC_APP_ID", telebirrFabricAppId],
      ["TELEBIRR_APP_SECRET", telebirrAppSecret],
      ["TELEBIRR_MERCHANT_APP_ID", telebirrMerchantAppId],
      ["TELEBIRR_MERCHANT_CODE", telebirrMerchantCode],
      ["TELEBIRR_PRIVATE_KEY", telebirrPrivateKey],
      ["TELEBIRR_PUBLIC_KEY", telebirrPublicKey]
    ].filter(([, value]) => !value).map(([name]) => name);
    if (missing.length > 0) throw new Error(`${missing.join(", ")} are required when the telebirr provider is enabled.`);
    if (telebirrEnvironment === "test" && nodeEnv !== "development" && nodeEnv !== "test") {
      throw new Error("The Telebirr test environment can only run in development or test.");
    }
  }
  if (paymentsProvider === "sandbox" && nodeEnv !== "development" && nodeEnv !== "test") {
    throw new Error("The sandbox payment provider can only run in development or test.");
  }
  const chapaBaseUrl = (environment.CHAPA_BASE_URL ?? "https://api.chapa.global").replace(/\/$/, "");
  let chapaBase: URL;
  try {
    chapaBase = new URL(chapaBaseUrl);
  } catch {
    throw new Error("CHAPA_BASE_URL must be a valid absolute URL.");
  }
  if (chapaBase.protocol !== "https:") throw new Error("CHAPA_BASE_URL must use HTTPS.");
  if (paymentsProvider === "chapa" && (!environment.CHAPA_SECRET_KEY || !environment.CHAPA_WEBHOOK_SECRET)) {
    throw new Error("CHAPA_SECRET_KEY and CHAPA_WEBHOOK_SECRET are required when the chapa provider is enabled.");
  }
  if (paymentsProvider === "stripe" && (!environment.STRIPE_SECRET_KEY || !environment.STRIPE_WEBHOOK_SECRET)) {
    throw new Error("STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET are required when the stripe provider is enabled.");
  }
  const rawMapsProvider = (environment.MAPS_PROVIDER ?? "").trim().toLowerCase();
  const mapsProvider = rawMapsProvider === "valhalla"
    ? "valhalla"
    : rawMapsProvider === "estimate"
      ? "estimate"
      : rawMapsProvider === "configured"
        ? "configured"
        : "disabled";
  const pushProvider = environment.PUSH_PROVIDER === "fcm" ? "fcm" : "disabled";
  const aiBaseUrl = (environment.AI_BASE_URL?.trim() || environment.NEON_AI_GATEWAY_BASE_URL?.trim() || "").replace(/\/$/, "") || undefined;
  const aiApiKey = environment.AI_API_KEY?.trim() || environment.NEON_AI_GATEWAY_TOKEN?.trim() || undefined;
  const aiProvider = aiBaseUrl && aiApiKey ? "configured" : "disabled";
  const aiModel = environment.AI_MODEL?.trim() || "gpt-5-mini";
  const aiTimeoutMs = positiveInteger(environment.AI_TIMEOUT_MS, 15_000);
  if (aiBaseUrl && !/^https:\/\/[A-Za-z0-9.-]+(?::\d+)?(?:\/[^\s]*)?$/.test(aiBaseUrl)) {
    throw new Error("AI_BASE_URL must be an absolute HTTPS URL.");
  }
  if (aiProvider === "configured" && !/^[A-Za-z0-9._:-]{1,120}$/.test(aiModel)) {
    throw new Error("AI_MODEL must be a simple model identifier.");
  }
  const firebaseServiceAccountJson = environment.FIREBASE_SERVICE_ACCOUNT_JSON?.trim() || undefined;
  if (pushProvider === "fcm" && !firebaseServiceAccountJson && !environment.GOOGLE_APPLICATION_CREDENTIALS) {
    throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON or GOOGLE_APPLICATION_CREDENTIALS is required when PUSH_PROVIDER=fcm.");
  }
  const geocodingProvider = environment.GEOCODING_PROVIDER ?? "none";
  if (geocodingProvider !== "none" && geocodingProvider !== "nominatim_public" && geocodingProvider !== "nominatim_self") {
    throw new Error("GEOCODING_PROVIDER must be none, nominatim_public, or nominatim_self.");
  }
  const mapDefaultStyleValue = environment.MAP_DEFAULT_STYLE ?? "standard";
  if (mapDefaultStyleValue !== "standard" && mapDefaultStyleValue !== "hybrid" && mapDefaultStyleValue !== "satellite") {
    throw new Error("MAP_DEFAULT_STYLE must be standard.");
  }
  // Legacy local .env files may still say hybrid/satellite; the only served map is standard.
  const normalizedMapDefaultStyle = "standard" as const;
  const mapTilesDatabaseUrl = environment.MAP_TILES_DATABASE_URL?.trim() || undefined;
  if (mapTilesDatabaseUrl) {
    try {
      const url = new URL(mapTilesDatabaseUrl);
      if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") throw new Error();
    } catch {
      throw new Error("MAP_TILES_DATABASE_URL must be a valid PostgreSQL URL.");
    }
  }
  const mapTileServerValue = environment.MAP_TILE_SERVER_URL?.trim()
    || (nodeEnv === "development" || nodeEnv === "test" ? "http://localhost:8080" : undefined);
  const mapTileServerUrl = mapTileServerValue ? httpUrl(mapTileServerValue, "", "MAP_TILE_SERVER_URL") : undefined;
  const mapTileSet = environment.MAP_TILE_SET?.trim() || "ethiopia";
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(mapTileSet)) throw new Error("MAP_TILE_SET must be a simple tileset name.");
  const mapGlyphsUrl = mapTilesDatabaseUrl
    ? `${publicApiBaseUrl.replace(/\/$/, "")}/api/v1/maps/fonts/{fontstack}/{range}.pbf`
    : mapTileServerUrl ? `${mapTileServerUrl}/fonts/{fontstack}/{range}.pbf` : undefined;
  const mapSpriteUrl = mapTilesDatabaseUrl
    ? `${publicApiBaseUrl.replace(/\/$/, "")}/api/v1/maps/sprites/map`
    : undefined;
  const valhallaUrl = environment.VALHALLA_URL?.trim()
    ? httpUrl(environment.VALHALLA_URL, "", "VALHALLA_URL")
    : undefined;
  const nominatimUrl = httpUrl(environment.NOMINATIM_URL, "http://localhost:8081", "NOMINATIM_URL");
  const nominatimUserAgent = environment.NOMINATIM_USER_AGENT?.trim() || "delivery-app/1.0 (local development)";
  if (geocodingProvider === "nominatim_public") {
    if (!environment.NOMINATIM_USER_AGENT?.trim() || !/[A-Za-z0-9._+-]+\/\d/.test(nominatimUserAgent) || !/(?:https?:\/\/|mailto:|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,})/i.test(nominatimUserAgent)) {
      throw new Error("NOMINATIM_USER_AGENT must identify the app version and include a real contact URL or email for nominatim_public.");
    }
    if (!environment.REDIS_URL?.trim()) {
      throw new Error("REDIS_URL is required for nominatim_public so caching and the shared request limit are enforced.");
    }
  }
  const geocodeCacheTtlSeconds = positiveInteger(
    environment.GEOCODE_CACHE_TTL_SECONDS,
    geocodingProvider === "nominatim_public" ? 2_592_000 : 86_400
  );
  if (geocodingProvider === "nominatim_public" && geocodeCacheTtlSeconds < 2_592_000) {
    throw new Error("GEOCODE_CACHE_TTL_SECONDS must be at least 2592000 with nominatim_public.");
  }
  const titilerUrl = httpUrl(environment.TITILER_URL, "http://localhost:8000", "TITILER_URL");
  const corsOrigins = (environment.API_CORS_ORIGINS ?? "http://localhost:3001,http://localhost:3002,http://localhost:8085,http://127.0.0.1:8085")
    .split(",").map((origin) => origin.trim()).filter(Boolean);
  if ((nodeEnv === "staging" || nodeEnv === "production")) {
    if (corsOrigins.length === 0) throw new Error("API_CORS_ORIGINS must be set outside local development.");
    for (const origin of corsOrigins) {
      const url = new URL(origin);
      if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("API_CORS_ORIGINS must contain valid http(s) origins.");
      if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
        throw new Error("API_CORS_ORIGINS must not include localhost outside local development.");
      }
    }
  }
  const paymentReturnUrl = optionalHttpUrl(environment.PAYMENT_RETURN_URL, "PAYMENT_RETURN_URL");
  const paymentCancelUrl = optionalHttpUrl(environment.PAYMENT_CANCEL_URL, "PAYMENT_CANCEL_URL");
  if ((nodeEnv === "staging" || nodeEnv === "production")) {
    if (paymentReturnUrl && !paymentReturnUrl.startsWith("https://")) throw new Error("PAYMENT_RETURN_URL must use HTTPS outside local development.");
    if (paymentCancelUrl && !paymentCancelUrl.startsWith("https://")) throw new Error("PAYMENT_CANCEL_URL must use HTTPS outside local development.");
  }

  return Object.freeze({
    nodeEnv: nodeEnv as RuntimeConfig["nodeEnv"],
    port: positivePort(environment.API_PORT ?? environment.PORT),
    corsOrigins,
    launchCountryCode,
    launchCitySlug,
    defaultCurrency,
    databaseUrl: environment.DATABASE_URL,
    mapTilesDatabaseUrl,
    authTokenSecret,
    otpProvider,
    otpDevelopmentCode,
    emailProvider,
    otpRequestLimit: positiveInteger(environment.OTP_REQUEST_LIMIT, 3),
    deliveryFeeMinor,
    serviceFeeMinor,
    quoteValiditySeconds,
    accessTokenLifetimeSeconds,
    refreshTokenLifetimeSeconds,
    paymentsProvider,
    paymentWebhookSecret: environment.PAYMENT_WEBHOOK_SECRET,
    chapaSecretKey: environment.CHAPA_SECRET_KEY,
    chapaWebhookSecret: environment.CHAPA_WEBHOOK_SECRET,
    chapaBaseUrl,
    stripeSecretKey: environment.STRIPE_SECRET_KEY,
    stripeWebhookSecret: environment.STRIPE_WEBHOOK_SECRET,
    telebirrEnvironment,
    telebirrBaseUrl: telebirrUrls[telebirrEnvironment].baseUrl,
    telebirrWebBaseUrl: telebirrUrls[telebirrEnvironment].webBaseUrl,
    telebirrFabricAppId,
    telebirrAppSecret,
    telebirrMerchantAppId,
    telebirrMerchantCode,
    telebirrPrivateKey,
    telebirrPublicKey,
    telebirrNotifyUrl,
    telebirrRedirectUrl,
    paymentReturnUrl,
    paymentCancelUrl,
    courierOfferTimeoutSeconds: positiveInteger(environment.COURIER_OFFER_TIMEOUT_SECONDS, 45),
    dispatchRadiusMeters: positiveInteger(environment.DISPATCH_RADIUS_METERS, 8000),
    maxPendingOffersPerCourier: positiveInteger(environment.MAX_PENDING_OFFERS_PER_COURIER, 3),
    dispatchHardAssignmentEnabled: (environment.DISPATCH_HARD_ASSIGNMENT_ENABLED ?? 'true').toLowerCase() !== 'false',
    dispatchHardAssignmentRoles: (environment.DISPATCH_HARD_ASSIGNMENT_ROLES ?? 'admin,operations').split(',').map((v) => v.trim()).filter(Boolean),
    deliveryProofOtpRequired: (environment.DELIVERY_PROOF_OTP_REQUIRED ?? "true") === "true",
    taxRateBps: parseBasisPoints(environment.TAX_RATE_BPS, 0),
    mapsProvider,
    pushProvider,
    firebaseServiceAccountJson,
    publicApiBaseUrl,
    publicStorefrontBaseUrl,
    geocodingProvider,
    mapDefaultStyle: normalizedMapDefaultStyle,
    mapTileServerUrl,
    mapTileSet,
    mapGlyphsUrl,
    mapSpriteUrl,
    mapAttribution: environment.MAP_ATTRIBUTION?.trim() || "© OpenStreetMap contributors",
    mapBuildingsSourceLayer: environment.MAP_BUILDINGS_SOURCE_LAYER?.trim() || "building",
    valhallaUrl,
    nominatimUrl,
    nominatimUserAgent,
    titilerUrl,
    redisUrl: environment.REDIS_URL?.trim() || undefined,
    aiProvider,
    aiBaseUrl,
    aiApiKey,
    aiModel,
    aiTimeoutMs,
    trackingActiveIntervalSeconds: positiveInteger(environment.TRACKING_ACTIVE_INTERVAL_SECONDS, 5),
    trackingIdleIntervalSeconds: positiveInteger(environment.TRACKING_IDLE_INTERVAL_SECONDS, 20),
    trackingLocationTtlSeconds: positiveInteger(environment.TRACKING_LOCATION_TTL_SECONDS, 120),
    trackingHistoryRetentionDays: positiveInteger(environment.TRACKING_HISTORY_RETENTION_DAYS, 30),
    routeCacheTtlSeconds: positiveInteger(environment.ROUTE_CACHE_TTL_SECONDS, 30),
    geocodeCacheTtlSeconds,
    routeDetourFactor: positiveNumber(environment.ROUTE_DETOUR_FACTOR, 1.3, 1, 5, "ROUTE_DETOUR_FACTOR"),
    routeAverageSpeedKph: Object.freeze({
      auto: positiveNumber(environment.ROUTE_AVERAGE_SPEED_KPH_AUTO, 25, 1, 150, "ROUTE_AVERAGE_SPEED_KPH_AUTO"),
      motorcycle: positiveNumber(environment.ROUTE_AVERAGE_SPEED_KPH_MOTORCYCLE, 30, 1, 150, "ROUTE_AVERAGE_SPEED_KPH_MOTORCYCLE"),
      pedestrian: positiveNumber(environment.ROUTE_AVERAGE_SPEED_KPH_PEDESTRIAN, 5, 1, 20, "ROUTE_AVERAGE_SPEED_KPH_PEDESTRIAN"),
      bicycle: positiveNumber(environment.ROUTE_AVERAGE_SPEED_KPH_BICYCLE, 15, 1, 80, "ROUTE_AVERAGE_SPEED_KPH_BICYCLE")
    })
  });
}

function httpUrl(value: string | undefined, fallback: string, name: string): string {
  const raw = (value?.trim() || fallback).replace(/\/$/, "");
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${name} must be a valid absolute URL.`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${name} must use http or https.`);
  }
  return raw;
}

function optionalHttpUrl(value: string | undefined, name: string): string | undefined {
  const raw = value?.trim();
  return raw ? httpUrl(raw, "", name) : undefined;
}

function parseMinorUnits(value: string | undefined, fallback: string): bigint {
  const raw = value ?? fallback;
  if (!/^\d+$/.test(raw)) throw new Error("Fee environment variables must be non-negative integers in minor units.");
  return BigInt(raw);
}

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value ?? String(fallback));
  if (!Number.isInteger(parsed) || parsed < 1) throw new Error("Lifetime and quote settings must be positive integers.");
  return parsed;
}

function positiveNumber(value: string | undefined, fallback: number, min: number, max: number, name: string): number {
  const parsed = Number(value ?? String(fallback));
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be a number between ${min} and ${max}.`);
  }
  return parsed;
}

function parseBasisPoints(value: string | undefined, fallback: number): number {
  const parsed = Number(value ?? String(fallback));
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 10_000) throw new Error("TAX_RATE_BPS must be an integer between 0 and 10000.");
  return parsed;
}

export const RUNTIME_CONFIG = Symbol("RUNTIME_CONFIG");

