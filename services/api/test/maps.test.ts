import assert from "node:assert/strict";
import test from "node:test";
import { buildMapStyle } from "../src/modules/maps/map-style.service.js";
import { decodePolyline } from "../src/modules/maps/polyline.js";
import { xyzToTmsRow } from "../src/modules/maps/map-tile-database.service.js";
import { MapsService } from "../src/modules/maps/maps.service.js";
import { encodeEmptyGlyphStack } from "../src/modules/maps/maps.controller.js";
import { mapProfileFromVehicleType, type MapRuntimeSettings } from "../src/modules/maps/maps.types.js";
import type { DatabaseService } from "../src/database/database.service.js";
import type { RedisService } from "../src/redis/redis.service.js";
import type { GeocodingService } from "../src/modules/geocoding/geocoding.service.js";

const settings: MapRuntimeSettings = {
  tilesUrlTemplate: "https://maps.example.test/api/v1/maps/tiles/{z}/{x}/{y}.pbf",
  glyphsUrl: "http://tiles.test/fonts/{fontstack}/{range}.pbf",
  spriteUrl: undefined,
  attribution: "© OpenStreetMap contributors",
  buildingsSourceLayer: "building"
};

function createRedisStub() {
  const store = new Map<string, unknown>();
  return {
    store,
    async getJson<T>(key: string): Promise<T | null> {
      return (store.get(key) as T | undefined) ?? null;
    },
    async setJson(key: string, value: unknown): Promise<void> {
      store.set(key, value);
    }
  } as unknown as RedisService & { store: Map<string, unknown> };
}

function createMapsService(queryRows: readonly Record<string, unknown>[] = []) {
  const redis = createRedisStub();
  const database = {
    async query() {
      return { rows: queryRows, rowCount: queryRows.length };
    }
  } as unknown as DatabaseService;
  const geocoding = {
    async forward() {
      return { provider: "none", results: [] };
    },
    async reverse() {
      return { provider: "none", result: null };
    }
  } as unknown as GeocodingService;
  return { service: new MapsService(database, redis, geocoding), redis };
}

function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void> | void) {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(vars)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  const restore = () => {
    for (const [key, value] of previous.entries()) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  try {
    const result = fn();
    if (result instanceof Promise) return result.finally(restore);
    restore();
    return result;
  } catch (error) {
    restore();
    throw error;
  }
}

test("decodes Valhalla polyline shapes into longitude/latitude pairs", () => {
  const points = decodePolyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@", 5);
  assert.deepEqual(points, [
    [-120.2, 38.5],
    [-120.95, 40.7],
    [-126.453, 43.252]
  ]);
});

test("builds a PostgreSQL-backed XYZ style with Amharic labels and an arrowed route layer", () => {
  const style = buildMapStyle(settings, "standard");
  const sources = style.sources as Record<string, Record<string, unknown>>;
  const layers = style.layers as Record<string, unknown>[];
  assert.deepEqual(sources.base?.tiles, [settings.tilesUrlTemplate]);
  assert.equal(sources.base?.attribution, settings.attribution);
  assert.ok(layers.some((layer) => layer.id === "delivery-route-arrows"));
  assert.ok(layers.some((layer) => layer.id === "participant-points"));
  const placeLabels = layers.find((layer) => layer.id === "place-labels");
  assert.deepEqual((placeLabels?.layout as Record<string, unknown>)?.["text-font"], ["Noto Sans Ethiopic Regular"]);
  assert.equal(style.glyphs, settings.glyphsUrl);
});

test("standard style contains no satellite imagery", () => {
  const style = buildMapStyle(settings, "standard");
  const sources = style.sources as Record<string, Record<string, unknown>>;
  assert.deepEqual(Object.keys(sources), ["base", "participants", "delivery-route", "delivery-route-completed", "delivery-route-alternative"]);
});

test("converts XYZ tile rows to the MBTiles TMS row convention", () => {
  assert.equal(xyzToTmsRow(0, 0), 0);
  assert.equal(xyzToTmsRow(1, 0), 1);
  assert.equal(xyzToTmsRow(1, 1), 0);
  assert.equal(xyzToTmsRow(14, 4321), 12_062);
});

test("maps courier vehicle types to routing profiles", () => {
  assert.equal(mapProfileFromVehicleType("motorcycle"), "motorcycle");
  assert.equal(mapProfileFromVehicleType("bicycle"), "bicycle");
  assert.equal(mapProfileFromVehicleType("walking"), "pedestrian");
  assert.equal(mapProfileFromVehicleType("van"), "auto");
  assert.equal(mapProfileFromVehicleType(null), "auto");
});

test("MapsService.config keeps capabilities.routing aligned with routing.available", () => {
  withEnv({ NODE_ENV: "test", MAPS_PROVIDER: "disabled", VALHALLA_URL: "http://routing.test:8002" }, () => {
    const { service } = createMapsService();
    const config = service.config();
    assert.equal(config.capabilities.routing, false);
    assert.equal(config.routing.available, false);
    assert.equal(config.routing.mode, "disabled");
    assert.equal(config.routing.roadRouting, false);
    assert.deepEqual(config.navigation, { inAppSupported: true, externalProvider: "google_maps" });
  });

  withEnv({ NODE_ENV: "test", MAPS_PROVIDER: "estimate", VALHALLA_URL: undefined }, () => {
    const { service } = createMapsService();
    const config = service.config();
    assert.equal(config.capabilities.routing, true);
    assert.equal(config.routing.available, true);
    assert.equal(config.routing.mode, "estimate");
    assert.equal(config.routing.roadRouting, false);
  });

  withEnv({ NODE_ENV: "test", MAPS_PROVIDER: "valhalla", VALHALLA_URL: "http://routing.test:8002" }, () => {
    const { service } = createMapsService();
    const config = service.config();
    assert.equal(config.capabilities.routing, true);
    assert.equal(config.routing.available, true);
    assert.equal(config.routing.mode, "valhalla");
    assert.equal(config.routing.roadRouting, true);
  });
});

test("MapsService.route falls back to an uncached estimate when Valhalla is unreachable", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new TypeError("fetch failed");
  };
  try {
    await withEnv({ NODE_ENV: "test", MAPS_PROVIDER: "valhalla", VALHALLA_URL: "http://unreachable.invalid" }, async () => {
      const { service, redis } = createMapsService();
      const route = await service.route({
        locations: [
          { latitude: 9.01, longitude: 38.74 },
          { latitude: 9.03, longitude: 38.76 }
        ],
        profile: "motorcycle",
        alternates: 0,
        language: "en"
      });
      assert.equal(route.provider, "estimate");
      assert.equal(route.fallback, true);
      assert.equal(route.fallbackReason, "routing_service_unavailable");
      assert.ok(route.distanceMeters > 0);
      assert.ok(route.durationSeconds > 0);
      assert.equal(redis.store.size, 0);
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("MapsService.deliveryRoute supports live courier origin, target legs, and vehicle profile", async () => {
  await withEnv({ NODE_ENV: "test", MAPS_PROVIDER: "estimate", VALHALLA_URL: undefined }, async () => {
    const orderRow = {
      id: "order-1",
      user_id: "customer-1",
      merchant_id: "merchant-1",
      courier_user_id: "courier-1",
      status: "IN_TRANSIT",
      delivery_lat: 9.04,
      delivery_lng: 38.78,
      dropoff_address: "Bole Medhanialem",
      pickup_id: "pickup-1",
      pickup_name: "Sunrise Kitchen",
      pickup_address: "Kazanchis",
      pickup_lat: 9.015,
      pickup_lng: 38.76,
      courier_vehicle_type: "motorcycle"
    };
    const { service } = createMapsService([orderRow]);
    const viewer = { userId: "courier-1", roles: ["courier"] };

    const defaultRoute = await service.deliveryRoute("order-1", viewer);
    assert.equal(defaultRoute.available, true);
    assert.equal(defaultRoute.leg, "delivery");
    assert.equal(defaultRoute.profile, "motorcycle");
    assert.equal(defaultRoute.origin, null);
    assert.ok(defaultRoute.etaAt);

    const liveDropoff = await service.deliveryRoute("order-1", viewer, {
      origin: { latitude: 9.025, longitude: 38.768 },
      target: "auto"
    });
    assert.equal(liveDropoff.available, true);
    assert.equal(liveDropoff.leg, "dropoff");
    assert.deepEqual(liveDropoff.origin, { latitude: 9.025, longitude: 38.768 });
    assert.equal(liveDropoff.destination?.latitude, 9.04);
    assert.ok((liveDropoff.route?.distanceMeters ?? 0) > 0);
    assert.ok((liveDropoff.route?.durationSeconds ?? 0) > 0);

    const explicitPickup = await service.deliveryRoute("order-1", viewer, {
      origin: { latitude: 9.01, longitude: 38.75 },
      target: "pickup",
      profile: "bicycle"
    });
    assert.equal(explicitPickup.leg, "pickup");
    assert.equal(explicitPickup.profile, "bicycle");
    assert.equal(explicitPickup.destination?.latitude, 9.015);
  });
});

test("encodeEmptyGlyphStack produces a valid empty MapLibre glyphs protobuf", () => {
  const buf = encodeEmptyGlyphStack("Noto Sans Ethiopic Regular", "8192-8447");
  assert.equal(buf[0], 0x0a);
  assert.equal(buf[1], buf.length - 2);
  assert.equal(buf[2], 0x0a);
  assert.equal(buf[3], 26);
  assert.equal(buf.subarray(4, 30).toString("utf8"), "Noto Sans Ethiopic Regular");
  assert.equal(buf[30], 0x12);
  assert.equal(buf[31], 9);
  assert.equal(buf.subarray(32, 41).toString("utf8"), "8192-8447");
});
