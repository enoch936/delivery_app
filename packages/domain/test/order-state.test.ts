import assert from "node:assert/strict";
import test from "node:test";
import { assertOrderTransition, canTransitionOrder } from "../src/order-state.js";

test("permits a merchant's authorized preparation lifecycle", () => {
  assert.equal(canTransitionOrder("MERCHANT_DELIVERY", "CONFIRMED", "ACCEPTED_BY_MERCHANT"), true);
  assert.equal(canTransitionOrder("MERCHANT_DELIVERY", "PREPARING", "READY_FOR_PICKUP"), true);
});

test("allows merchant pickup collection without opening the courier delivery path", () => {
  assert.equal(canTransitionOrder("MERCHANT_DELIVERY", "READY_FOR_PICKUP", "DELIVERED", "pickup"), true);
  assert.equal(canTransitionOrder("MERCHANT_DELIVERY", "READY_FOR_PICKUP", "DELIVERED", "delivery"), false);
});

test("allows the merchant handoff to courier without cancelling the order", () => {
  assert.equal(canTransitionOrder("MERCHANT_DELIVERY", "READY_FOR_PICKUP", "PICKED_UP", "delivery"), true);
  assert.equal(canTransitionOrder("MERCHANT_DELIVERY", "COURIER_ARRIVING_PICKUP", "PICKED_UP", "delivery"), true);
  assert.equal(canTransitionOrder("MERCHANT_DELIVERY", "READY_FOR_PICKUP", "PICKED_UP", "pickup"), false);
});

test("rejects impossible and merchant-only parcel transitions", () => {
  assert.equal(canTransitionOrder("PARCEL", "CONFIRMED", "ACCEPTED_BY_MERCHANT"), false);
  assert.throws(() => assertOrderTransition("PARCEL", "IN_TRANSIT", "PREPARING"));
});
