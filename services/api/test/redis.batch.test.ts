import assert from "node:assert/strict";
import { test } from "node:test";
import { LatestLocationService, type LatestCourierLocation } from "../src/redis/latest-location.service.js";

test("latest location batch reads use one Redis batch call", async () => {
  const first: LatestCourierLocation = {
    courierUserId: "courier-1",
    latitude: 9.01,
    longitude: 38.74,
    accuracyMeters: 10,
    headingDegrees: null,
    speedMps: null,
    recordedAt: "2026-12-16T10:00:00.000Z",
    activeOrderId: null
  };
  let calls = 0;
  const redis = {
    getManyJson: async (keys: readonly string[]) => {
      calls += 1;
      assert.deepEqual(keys, ["tracking:courier:courier-1:latest", "tracking:courier:courier-2:latest"]);
      return new Map([["tracking:courier:courier-1:latest", first]]);
    },
    getJson: async () => null,
    setJson: async () => undefined,
    publish: async () => undefined,
    increment: async () => null
  };
  const service = new LatestLocationService(redis as never);
  const result = await service.getMany(["courier-1", "courier-2", "courier-1"]);
  assert.equal(calls, 1);
  assert.deepEqual([...result.keys()], ["courier-1"]);
  assert.deepEqual(result.get("courier-1"), first);
});

test("latest location batch falls back to individual reads when Redis batch is unavailable", async () => {
  const location: LatestCourierLocation = {
    courierUserId: "courier-3",
    latitude: 9.02,
    longitude: 38.75,
    accuracyMeters: 12,
    headingDegrees: null,
    speedMps: null,
    recordedAt: "2026-12-16T10:01:00.000Z",
    activeOrderId: null
  };
  let individualReads = 0;
  const redis = {
    getManyJson: async () => null,
    getJson: async () => {
      individualReads += 1;
      return location;
    },
    setJson: async () => undefined,
    publish: async () => undefined,
    increment: async () => null
  };
  const service = new LatestLocationService(redis as never);
  const result = await service.getMany(["courier-3"]);
  assert.equal(individualReads, 1);
  assert.deepEqual(result.get("courier-3"), location);
});
