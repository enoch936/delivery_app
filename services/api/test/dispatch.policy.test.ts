import assert from "node:assert/strict";
import test from "node:test";
import { canDispatchOrderToCourier, canOperatorAssignCourier } from "../src/modules/dispatch/dispatch.policy.js";

test("courier dispatch accepts only delivery orders ready for courier pickup", () => {
  assert.equal(canDispatchOrderToCourier("delivery", "READY_FOR_PICKUP"), true);
  assert.equal(canDispatchOrderToCourier("pickup", "READY_FOR_PICKUP"), false);
  assert.equal(canDispatchOrderToCourier("delivery", "PREPARING"), false);
});

test("operator assignment and reassignment never include merchant pickup orders", () => {
  assert.equal(canOperatorAssignCourier("delivery", "CONFIRMED"), true);
  assert.equal(canOperatorAssignCourier("delivery", "COURIER_ASSIGNED", true), true);
  assert.equal(canOperatorAssignCourier("delivery", "COURIER_ASSIGNED"), false);
  assert.equal(canOperatorAssignCourier("pickup", "READY_FOR_PICKUP"), false);
  assert.equal(canOperatorAssignCourier("pickup", "COURIER_ASSIGNED", true), false);
});
