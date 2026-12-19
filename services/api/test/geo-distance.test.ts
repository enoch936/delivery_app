import assert from "node:assert/strict";
import test from "node:test";
import { estimateDistanceMeters, estimateDurationSeconds, haversineMeters } from "../src/geo/distance.js";

test("haversine distance returns zero for matching coordinates", () => {
  assert.equal(haversineMeters({ latitude: 9.03, longitude: 38.74 }, { latitude: 9.03, longitude: 38.74 }), 0);
});

test("haversine distance measures one degree of longitude at the equator", () => {
  const distance = haversineMeters({ latitude: 0, longitude: 0 }, { latitude: 0, longitude: 1 });
  assert.ok(Math.abs(distance - 111_195) < 5);
});

test("route estimates apply the configurable detour factor and speed", () => {
  const distance = estimateDistanceMeters(
    [{ latitude: 0, longitude: 0 }, { latitude: 0, longitude: 1 }],
    1.3
  );
  assert.equal(distance, 144_553);
  assert.equal(estimateDurationSeconds(1_000, 30), 120);
});

test("distance helpers reject invalid coordinates and estimate settings", () => {
  assert.throws(() => haversineMeters({ latitude: 91, longitude: 0 }, { latitude: 0, longitude: 0 }), RangeError);
  assert.throws(() => estimateDistanceMeters([{ latitude: 0, longitude: 0 }], 1.3), RangeError);
  assert.throws(() => estimateDurationSeconds(100, 0), RangeError);
});
