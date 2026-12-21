import assert from "node:assert/strict";
import test from "node:test";
import { readRuntimeConfig } from "../src/config/runtime-config.js";

test("reads a configurable Ethiopian launch profile", () => {
  const config = readRuntimeConfig({ NODE_ENV: "test", API_PORT: "3333", LAUNCH_COUNTRY_CODE: "ET", LAUNCH_CITY_SLUG: "adama", DEFAULT_CURRENCY: "ETB" });
  assert.equal(config.port, 3333);
  assert.equal(config.launchCitySlug, "adama");
  assert.equal(config.defaultCurrency, "ETB");
});

test("rejects invalid public configuration", () => {
  assert.throws(() => readRuntimeConfig({ NODE_ENV: "production", API_PORT: "0" }));
  assert.throws(() => readRuntimeConfig({ NODE_ENV: "development", DEFAULT_CURRENCY: "etb" }));
});

test("requires Stripe credentials when Stripe is enabled", () => {
  assert.throws(() => readRuntimeConfig({ NODE_ENV: "development", PAYMENTS_PROVIDER: "stripe" }));
  const config = readRuntimeConfig({
    NODE_ENV: "development",
    PAYMENTS_PROVIDER: "stripe",
    STRIPE_SECRET_KEY: "rk_test_example",
    STRIPE_WEBHOOK_SECRET: "whsec_example"
  });
  assert.equal(config.paymentsProvider, "stripe");
  assert.equal(config.stripeSecretKey, "rk_test_example");
});

test("requires Telebirr credentials and derives the notification URL", () => {
  assert.throws(() => readRuntimeConfig({ NODE_ENV: "development", PAYMENTS_PROVIDER: "telebirr" }));
  const config = readRuntimeConfig({
    NODE_ENV: "development",
    PAYMENTS_PROVIDER: "telebirr",
    PUBLIC_API_BASE_URL: "https://api.example.test",
    TELEBIRR_ENVIRONMENT: "test",
    TELEBIRR_FABRIC_APP_ID: "fabric-id",
    TELEBIRR_APP_SECRET: "app-secret",
    TELEBIRR_MERCHANT_APP_ID: "merchant-app-id",
    TELEBIRR_MERCHANT_CODE: "123456",
    TELEBIRR_PRIVATE_KEY: "private-key",
    TELEBIRR_PUBLIC_KEY: "public-key"
  });
  assert.equal(config.paymentsProvider, "telebirr");
  assert.equal(config.telebirrEnvironment, "test");
  assert.equal(config.telebirrNotifyUrl, "https://api.example.test/api/v1/payments/webhooks/telebirr");
  assert.equal(config.telebirrBaseUrl, "https://developerportal.ethiotelebirr.et:38443/apiaccess/payment/gateway");
});

test("rejects the Telebirr test gateway outside development and test", () => {
  assert.throws(() => readRuntimeConfig({
    NODE_ENV: "production",
    PAYMENTS_PROVIDER: "telebirr",
    AUTH_TOKEN_SECRET: "a-production-secret-that-is-longer-than-thirty-two-characters",
    TELEBIRR_ENVIRONMENT: "test",
    TELEBIRR_FABRIC_APP_ID: "fabric-id",
    TELEBIRR_APP_SECRET: "app-secret",
    TELEBIRR_MERCHANT_APP_ID: "merchant-app-id",
    TELEBIRR_MERCHANT_CODE: "123456",
    TELEBIRR_PRIVATE_KEY: "private-key",
    TELEBIRR_PUBLIC_KEY: "public-key"
  }));
});

test("derives optional AI gateway configuration and rejects unsafe endpoints", () => {
  const disabled = readRuntimeConfig({ NODE_ENV: "test" });
  assert.equal(disabled.aiProvider, "disabled");
  const configured = readRuntimeConfig({
    NODE_ENV: "test",
    NEON_AI_GATEWAY_BASE_URL: "https://ai.example.test/",
    NEON_AI_GATEWAY_TOKEN: "gateway-token",
    AI_MODEL: "gpt-5-mini"
  });
  assert.equal(configured.aiProvider, "configured");
  assert.equal(configured.aiBaseUrl, "https://ai.example.test");
  assert.equal(configured.aiModel, "gpt-5-mini");
  assert.throws(() => readRuntimeConfig({ NODE_ENV: "test", AI_BASE_URL: "http://ai.example.test", AI_API_KEY: "token" }));
  assert.throws(() => readRuntimeConfig({ NODE_ENV: "test", AI_BASE_URL: "https://ai.example.test", AI_API_KEY: "token", AI_MODEL: "bad model!" }));
});

test("derives self-hosted map endpoints and validates map configuration", () => {
  const config = readRuntimeConfig({
    NODE_ENV: "test",
    MAP_TILE_SERVER_URL: "https://maps.example.test/",
    MAP_TILE_SET: "ethiopia",
    MAP_DEFAULT_STYLE: "hybrid"
  });
  assert.equal(config.mapTileServerUrl, "https://maps.example.test");
  assert.equal(config.mapGlyphsUrl, "https://maps.example.test/fonts/{fontstack}/{range}.pbf");
  assert.equal(config.mapDefaultStyle, "standard");
  assert.equal(config.valhallaUrl, undefined);
  assert.equal(config.routeDetourFactor, 1.3);
  assert.deepEqual(config.routeAverageSpeedKph, { auto: 25, motorcycle: 30, pedestrian: 5, bicycle: 15 });
  const routed = readRuntimeConfig({ NODE_ENV: "test", VALHALLA_URL: "https://routing.example.test", ROUTE_DETOUR_FACTOR: "1.5" });
  assert.equal(routed.valhallaUrl, "https://routing.example.test");
  assert.equal(routed.routeDetourFactor, 1.5);
  assert.throws(() => readRuntimeConfig({ NODE_ENV: "test", MAP_DEFAULT_STYLE: "terrain" }));
  assert.throws(() => readRuntimeConfig({ NODE_ENV: "test", MAP_TILE_SERVER_URL: "ftp://maps.example.test" }));
  assert.throws(() => readRuntimeConfig({ NODE_ENV: "test", MAP_TILE_SET: "bad tileset!" }));
  assert.throws(() => readRuntimeConfig({ NODE_ENV: "test", ROUTE_DETOUR_FACTOR: "0.9" }));
  assert.throws(() => readRuntimeConfig({ NODE_ENV: "test", ROUTE_AVERAGE_SPEED_KPH_AUTO: "fast" }));
});

test("derives tile, glyph and sprite URLs from the dedicated map PostgreSQL connection", () => {
  const config = readRuntimeConfig({
    NODE_ENV: "test",
    PUBLIC_API_BASE_URL: "https://api.example.test/",
    MAP_TILES_DATABASE_URL: "postgresql://map:pass@db.example.test/maps?sslmode=require"
  });
  assert.equal(config.mapTilesDatabaseUrl, "postgresql://map:pass@db.example.test/maps?sslmode=require");
  assert.equal(config.mapGlyphsUrl, "https://api.example.test/api/v1/maps/fonts/{fontstack}/{range}.pbf");
  assert.equal(config.mapSpriteUrl, "https://api.example.test/api/v1/maps/sprites/map");
  assert.throws(() => readRuntimeConfig({ NODE_ENV: "test", MAP_TILES_DATABASE_URL: "https://db.example.test" }));
});

test("uses no geocoder by default and validates public Nominatim safeguards", () => {
  const disabled = readRuntimeConfig({ NODE_ENV: "test" });
  assert.equal(disabled.geocodingProvider, "none");

  const publicProvider = readRuntimeConfig({
    NODE_ENV: "test",
    GEOCODING_PROVIDER: "nominatim_public",
    REDIS_URL: "redis://localhost:6380",
    NOMINATIM_USER_AGENT: "DeliveryApp/1.0 (https://example.test/contact; maps@example.test)"
  });
  assert.equal(publicProvider.geocodingProvider, "nominatim_public");
  assert.equal(publicProvider.geocodeCacheTtlSeconds, 2_592_000);

  const selfHosted = readRuntimeConfig({
    NODE_ENV: "test",
    GEOCODING_PROVIDER: "nominatim_self",
    NOMINATIM_URL: "https://nominatim.example.test"
  });
  assert.equal(selfHosted.geocodingProvider, "nominatim_self");
  assert.equal(selfHosted.nominatimUrl, "https://nominatim.example.test");

  assert.throws(() => readRuntimeConfig({ NODE_ENV: "test", GEOCODING_PROVIDER: "nominatim_public" }));
  assert.throws(() => readRuntimeConfig({
    NODE_ENV: "test",
    GEOCODING_PROVIDER: "nominatim_public",
    REDIS_URL: "redis://localhost:6380",
    NOMINATIM_USER_AGENT: "delivery-app/1.0"
  }));
  assert.throws(() => readRuntimeConfig({
    NODE_ENV: "test",
    GEOCODING_PROVIDER: "nominatim_public",
    REDIS_URL: "redis://localhost:6380",
    NOMINATIM_USER_AGENT: "DeliveryApp/1.0 (maps@example.test)",
    GEOCODE_CACHE_TTL_SECONDS: "86400"
  }));
});
