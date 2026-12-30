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
  const effective = vars.NODE_ENV === "test" && vars.OTP_PROVIDER === undefined
    ? { ...vars, OTP_PROVIDER: "disabled" }
    : vars;
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(effective)) {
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

test("builds a dark map style with dark palette and Amharic labels", () => {
  const style = buildMapStyle(settings, "dark");
  assert.equal(style.name, "delivery_app dark");
  const layers = style.layers as Record<string, unknown>[];
  const bg = layers.find((layer) => layer.id === "background");
  assert.equal((bg?.paint as Record<string, unknown>)?.["background-color"], "#121815");
  const placeLabels = layers.find((layer) => layer.id === "place-labels");
  assert.equal((placeLabels?.paint as Record<string, unknown>)?.["text-color"], "#e6ece7");
  assert.deepEqual((placeLabels?.layout as Record<string, unknown>)?.["text-font"], ["Noto Sans Ethiopic Regular"]);
});

test("MapsService.config exposes standard and dark styles plus search defaults", () => {
  withEnv({ NODE_ENV: "test", GEOCODING_PROVIDER: "nominatim_self" }, () => {
    const { service } = createMapsService();
    const config = service.config();
    assert.equal(config.styleUrls.standard, "/api/v1/maps/styles/standard/style.json");
    assert.equal(config.styleUrls.dark, "/api/v1/maps/styles/dark/style.json");
    assert.equal(config.search.minChars, 2);
    assert.equal(config.search.defaultLimit, 10);
    assert.equal(config.search.supportsAutocomplete, true);
    assert.equal(config.search.supportsProximity, true);
  });
});

function createSearchHarness(options: {
  savedByUser?: Record<string, readonly Record<string, unknown>[]>;
  merchants?: readonly Record<string, unknown>[];
  buildings?: readonly Record<string, unknown>[];
  accessPoints?: readonly Record<string, unknown>[];
  geocoderResults?: readonly Record<string, unknown>[];
}) {
  const redis = createRedisStub();
  let dbCalls = 0;
  let geoCalls = 0;
  let lastGeoQuery: Record<string, unknown> | null = null;
  const database = {
    async query(sql: string, params: readonly unknown[] = []) {
      dbCalls += 1;
      if (sql.includes("FROM customer_addresses")) {
        const userId = String(params[0] ?? "");
        const rows = options.savedByUser?.[userId] ?? [];
        return { rows, rowCount: rows.length };
      }
      if (sql.includes("FROM merchant_locations")) {
        const rows = options.merchants ?? [];
        return { rows, rowCount: rows.length };
      }
      if (sql.includes("FROM building_footprints")) {
        const rows = options.buildings ?? [];
        return { rows, rowCount: rows.length };
      }
      if (sql.includes("FROM delivery_access_points")) {
        const rows = options.accessPoints ?? [];
        return { rows, rowCount: rows.length };
      }
      return { rows: [], rowCount: 0 };
    }
  } as unknown as DatabaseService;
  const geocoding = {
    async forward(input: Record<string, unknown>) {
      geoCalls += 1;
      lastGeoQuery = input;
      return { provider: "nominatim_self", results: options.geocoderResults ?? [], cached: false };
    },
    async reverse() {
      return {
        provider: "nominatim_self",
        cached: false,
        result: {
          latitude: 9.01,
          longitude: 38.76,
          formattedAddress: "Africa Avenue, Bole, Addis Ababa",
          primaryText: "Africa Avenue",
          secondaryText: "Bole, Addis Ababa",
          confidence: 0.7,
          source: "nominatim_self",
          category: "highway",
          type: "primary",
          boundingBox: null
        }
      };
    }
  } as unknown as GeocodingService;
  return {
    service: new MapsService(database, redis, geocoding),
    redis,
    stats: () => ({ dbCalls, geoCalls, lastGeoQuery })
  };
}

test("MapsService.search skips queries shorter than 2 characters", async () => {
  await withEnv({ NODE_ENV: "test", GEOCODING_PROVIDER: "nominatim_self" }, async () => {
    const { service, stats } = createSearchHarness({
      merchants: [{ id: "m1", merchant_id: "m1", name: "Bole Cafe", merchant_name: "Bole Cafe", address_line: "Bole", latitude: 9.0, longitude: 38.78 }]
    });
    const res = await service.search("B", 10);
    assert.equal(res.results.length, 0);
    assert.equal(res.count, 0);
    assert.equal(stats().dbCalls, 0);
    assert.equal(stats().geoCalls, 0);
    assert.ok(res.durationMs >= 0);
  });
});

test("MapsService.search ranks saved addresses, merchants, buildings/access points, then geocoder results", async () => {
  await withEnv({ NODE_ENV: "test", GEOCODING_PROVIDER: "nominatim_self", LAUNCH_COUNTRY_CODE: "ET" }, async () => {
    const { service, stats } = createSearchHarness({
      savedByUser: {
        "user-1": [
          {
            id: "addr-1",
            label: "Bole Home",
            address_type: "home",
            address_line: "Near Bole Medhanialem",
            landmark: "Edna Mall",
            latitude: 9.0005,
            longitude: 38.786
          }
        ]
      },
      merchants: [
        {
          id: "ml-1",
          merchant_id: "m-1",
          name: "Bole Branch",
          merchant_name: "Bole Coffee",
          address_line: "Cameroon Street, Bole",
          latitude: 9.001,
          longitude: 38.787
        }
      ],
      accessPoints: [
        {
          id: "ap-1",
          label: "Bole Gate A",
          entrance_type: "gate",
          access_instructions: "Main security gate",
          latitude: 9.002,
          longitude: 38.788
        }
      ],
      buildings: [
        {
          id: "b-1",
          name: "Bole Plaza",
          building_type: "commercial",
          latitude: 9.003,
          longitude: 38.789
        }
      ],
      geocoderResults: [
        {
          latitude: 9.004,
          longitude: 38.79,
          formattedAddress: "Bole International Airport, Addis Ababa, Ethiopia",
          primaryText: "Bole International Airport",
          secondaryText: "Addis Ababa",
          confidence: 0.9,
          source: "nominatim_self",
          category: "aeroway",
          type: "aerodrome",
          boundingBox: [8.97, 8.99, 38.78, 38.82]
        }
      ]
    });

    const proximity = { latitude: 9.0, longitude: 38.785 };
    const full = await service.search("Bole", 10, undefined, { userId: "user-1", proximity, mode: "full" });
    assert.deepEqual(
      full.results.map((item) => item.type),
      ["saved_address", "merchant", "access_point", "building", "place"]
    );
    assert.equal(full.results[0]?.primaryText, "Bole Home");
    assert.ok(typeof full.results[0]?.distanceMeters === "number");
    assert.equal(full.results[4]?.boundingBox?.[0], 8.97);
    assert.equal(stats().geoCalls, 1);
    assert.deepEqual(stats().lastGeoQuery?.proximity, proximity);
    assert.equal(stats().lastGeoQuery?.countryCode, "ET");

    const autocomplete = await service.search("Bole", 10, undefined, { userId: "user-1", proximity, mode: "autocomplete" });
    assert.equal(autocomplete.mode, "autocomplete");
    assert.equal("boundingBox" in autocomplete.results[4]!, false);
  });
});

test("MapsService.search skips external geocoder when local DB fills the limit", async () => {
  await withEnv({ NODE_ENV: "test", GEOCODING_PROVIDER: "nominatim_self" }, async () => {
    const merchants = Array.from({ length: 10 }, (_, index) => ({
      id: `ml-${index}`,
      merchant_id: `m-${index}`,
      name: `Bole Shop ${index}`,
      merchant_name: `Bole Shop ${index}`,
      address_line: "Bole, Addis Ababa",
      latitude: 9.0 + index * 0.001,
      longitude: 38.78 + index * 0.001
    }));
    const { service, stats } = createSearchHarness({ merchants });
    const res = await service.search("Bole", 10, undefined, { proximity: { latitude: 9.0, longitude: 38.78 } });
    assert.equal(res.results.length, 10);
    assert.equal(res.provider, "local");
    assert.equal(stats().geoCalls, 0);
  });
});

test("MapsService.search caches shared results in Redis without leaking private saved addresses", async () => {
  await withEnv({ NODE_ENV: "test", GEOCODING_PROVIDER: "nominatim_self" }, async () => {
    const { service, stats } = createSearchHarness({
      savedByUser: {
        "user-a": [
          {
            id: "addr-a",
            label: "Kazanchis Secret Home",
            address_type: "home",
            address_line: "Kazanchis",
            landmark: null,
            latitude: 9.018,
            longitude: 38.765
          }
        ]
      },
      merchants: [
        {
          id: "ml-k1",
          merchant_id: "m-k1",
          name: "Kazanchis Bakery",
          merchant_name: "Kazanchis Bakery",
          address_line: "Kazanchis",
          latitude: 9.017,
          longitude: 38.764
        }
      ],
      geocoderResults: []
    });

    const first = await service.search("Kazanchis", 10, undefined, { userId: "user-a" });
    assert.equal(first.cached, false);
    assert.equal(first.results.some((r) => r.primaryText === "Kazanchis Secret Home"), true);
    const geoAfterFirst = stats().geoCalls;

    const second = await service.search("Kazanchis", 10, undefined, { userId: "user-b" });
    assert.equal(second.cached, true);
    assert.equal(second.results.some((r) => r.primaryText === "Kazanchis Secret Home"), false);
    assert.equal(second.results.some((r) => r.primaryText === "Kazanchis Bakery"), true);
    assert.equal(stats().geoCalls, geoAfterFirst);
  });
});

test("MapsService.search supports Amharic queries and typo tolerance", async () => {
  await withEnv({ NODE_ENV: "test", GEOCODING_PROVIDER: "nominatim_self" }, async () => {
    const { service } = createSearchHarness({
      savedByUser: {
        "user-1": [
          {
            id: "addr-am",
            label: "ቦሌ መድኃኔዓለም",
            address_type: "home",
            address_line: "አዲስ አበባ",
            landmark: null,
            latitude: 9.0002,
            longitude: 38.786
          },
          {
            id: "addr-en",
            label: "Bole Medhanialem",
            address_type: "work",
            address_line: "Addis Ababa",
            landmark: null,
            latitude: 9.0003,
            longitude: 38.787
          }
        ]
      }
    });

    const am = await service.search("ቦሌ", 10, undefined, { userId: "user-1" });
    assert.equal(am.results[0]?.primaryText, "ቦሌ መድኃኔዓለም");

    const typo = await service.search("bole medhanilem", 10, undefined, { userId: "user-1" });
    assert.equal(typo.results[0]?.primaryText, "Bole Medhanialem");
  });
});

test("MapsService.reverse enriches results with nearby local landmark", async () => {
  await withEnv({ NODE_ENV: "test", GEOCODING_PROVIDER: "nominatim_self" }, async () => {
    const { service } = createSearchHarness({
      accessPoints: [
        {
          id: "ap-near",
          label: "Edna Mall Main Gate",
          entrance_type: "mall",
          access_instructions: "North gate",
          latitude: 9.0101,
          longitude: 38.7601
        }
      ]
    });
    const res = await service.reverse(9.01, 38.76);
    assert.equal(res.landmark, "Edna Mall Main Gate");
    assert.equal(res.result?.landmark, "Edna Mall Main Gate");
    assert.ok(res.durationMs >= 0);
  });
});
