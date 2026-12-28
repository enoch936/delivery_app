import assert from "node:assert/strict";
import test from "node:test";
import {
  buildGoogleMapsNavigationUrl,
  formatRouteDistance,
  formatRouteDuration,
  resolveMapStyleUrl
} from "../dist/index.js";

test("resolveMapStyleUrl resolves relative API paths against the API origin", () => {
  assert.equal(
    resolveMapStyleUrl("/api/v1/maps/styles/standard/style.json", "https://api.example.test/api"),
    "https://api.example.test/api/v1/maps/styles/standard/style.json"
  );
  assert.equal(
    resolveMapStyleUrl("https://tiles.example.test/style.json", "https://api.example.test/api"),
    "https://tiles.example.test/style.json"
  );
  assert.equal(resolveMapStyleUrl(null, "https://api.example.test/api"), null);
  assert.equal(resolveMapStyleUrl("/api/v1/maps/styles/standard/style.json", "not-a-url"), null);
});

test("formatRouteDistance and formatRouteDuration format metric values cleanly", () => {
  assert.equal(formatRouteDistance(420), "420 m");
  assert.equal(formatRouteDistance(2340), "2.3 km");
  assert.equal(formatRouteDistance(14800), "15 km");
  assert.equal(formatRouteDistance(null), "—");
  assert.equal(formatRouteDuration(30), "1 min");
  assert.equal(formatRouteDuration(780), "13 min");
  assert.equal(formatRouteDuration(3600), "1 h");
  assert.equal(formatRouteDuration(5400), "1 h 30 min");
  assert.equal(formatRouteDuration(undefined), "—");
});

test("buildGoogleMapsNavigationUrl creates a turn-by-turn Google Maps URI", () => {
  const driving = new URL(buildGoogleMapsNavigationUrl({ latitude: 9.01, longitude: 38.76 }, { profile: "motorcycle" }));
  assert.equal(driving.origin, "https://www.google.com");
  assert.equal(driving.pathname, "/maps/dir/");
  assert.equal(driving.searchParams.get("destination"), "9.01,38.76");
  assert.equal(driving.searchParams.get("travelmode"), "driving");
  assert.equal(driving.searchParams.get("dir_action"), "navigate");
  assert.equal(driving.searchParams.get("origin"), null);

  const walking = new URL(buildGoogleMapsNavigationUrl(
    { latitude: 9.01, longitude: 38.76 },
    { profile: "pedestrian", origin: { latitude: 9.0, longitude: 38.75 } }
  ));
  assert.equal(walking.searchParams.get("travelmode"), "walking");
  assert.equal(walking.searchParams.get("origin"), "9,38.75");
});
