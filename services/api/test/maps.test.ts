import assert from "node:assert/strict";
import test from "node:test";
import { buildMapStyle } from "../src/modules/maps/map-style.service.js";
import { decodePolyline } from "../src/modules/maps/polyline.js";
import { xyzToTmsRow } from "../src/modules/maps/map-tile-database.service.js";
import type { MapRuntimeSettings } from "../src/modules/maps/maps.types.js";

const settings: MapRuntimeSettings = {
  tilesUrlTemplate: "https://maps.example.test/api/v1/maps/tiles/{z}/{x}/{y}.pbf",
  glyphsUrl: "http://tiles.test/fonts/{fontstack}/{range}.pbf",
  spriteUrl: undefined,
  attribution: "© OpenStreetMap contributors",
  buildingsSourceLayer: "building"
};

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
