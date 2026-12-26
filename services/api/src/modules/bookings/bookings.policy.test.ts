import { describe, it } from "node:test";
import assert from "node:assert/strict";

// Booking kind guard logic (mirrors checkout/bookings service)
const BOOKING_KINDS = new Set(["hotel", "guest_house", "pension"]);

describe("booking kind guard", () => {
  it("treats lodging businesses as booking-first", () => {
    assert.equal(BOOKING_KINDS.has("hotel"), true);
    assert.equal(BOOKING_KINDS.has("guest_house"), true);
    assert.equal(BOOKING_KINDS.has("pension"), true);
    assert.equal(BOOKING_KINDS.has("restaurant"), false);
    assert.equal(BOOKING_KINDS.has("grocery"), false);
  });
});
