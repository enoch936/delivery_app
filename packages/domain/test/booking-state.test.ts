import assert from "node:assert/strict";
import test from "node:test";
import { assertBookingTransition, canTransitionBooking } from "../src/booking-state.js";

test("booking state machine allows requested -> confirmed/cancelled only", () => {
  assert.equal(canTransitionBooking("requested", "confirmed"), true);
  assert.equal(canTransitionBooking("requested", "cancelled"), true);
  assert.equal(canTransitionBooking("requested", "completed"), false);
  assert.throws(() => assertBookingTransition("cancelled", "confirmed"));
});
