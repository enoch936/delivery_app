import assert from "node:assert/strict";
import test from "node:test";
import { shouldPushLocation, toLightLocationPayload, type ParsedLocationPayload } from "../src/modules/realtime/realtime.gateway.js";

const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ORDER_ID = "22222222-2222-4222-8222-222222222222";
const PARCEL_ID = "33333333-3333-4333-8333-333333333333";

const baseLocation: ParsedLocationPayload = {
  courierUserId: "courier-1",
  latitude: 9.012,
  longitude: 38.765,
  headingDegrees: 180,
  speedMps: 6.5,
  recordedAt: "2026-12-21T20:00:00.000Z",
  activeOrderId: ORDER_ID
};

test("order watchers only receive location ticks for their active courier and order", () => {
  assert.equal(shouldPushLocation({ kind: "order", id: ORDER_ID }, "courier-1", baseLocation), true);
  assert.equal(shouldPushLocation({ kind: "order", id: OTHER_ORDER_ID }, "courier-1", baseLocation), false);
  assert.equal(shouldPushLocation({ kind: "order", id: ORDER_ID }, "courier-2", baseLocation), false);
  assert.equal(shouldPushLocation({ kind: "order", id: ORDER_ID }, null, baseLocation), false);
  assert.equal(shouldPushLocation({ kind: "order", id: ORDER_ID }, "courier-1", { ...baseLocation, activeOrderId: null }), false);
});

test("parcel watchers only receive location ticks when courier has no active order", () => {
  assert.equal(shouldPushLocation({ kind: "parcel", id: PARCEL_ID }, "courier-1", { ...baseLocation, activeOrderId: null }), true);
  assert.equal(shouldPushLocation({ kind: "parcel", id: PARCEL_ID }, "courier-1", baseLocation), false);
});

test("light location payload strips courier and order identifiers", () => {
  assert.deepEqual(toLightLocationPayload(baseLocation), {
    latitude: 9.012,
    longitude: 38.765,
    headingDegrees: 180,
    speedMps: 6.5,
    recordedAt: "2026-12-21T20:00:00.000Z"
  });
});
