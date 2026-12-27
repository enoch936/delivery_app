import assert from "node:assert/strict";
import test from "node:test";
import { assertParcelTransition, canTransitionParcel } from "../src/parcel-state.js";

test("parcel state machine allows quoted/requested flow and rejects impossible jumps", () => {
  assert.equal(canTransitionParcel("quoted", "requested"), true);
  assert.equal(canTransitionParcel("requested", "matching"), true);
  assert.equal(canTransitionParcel("matching", "assigned"), true);
  assert.equal(canTransitionParcel("assigned", "picked_up"), true);
  assert.equal(canTransitionParcel("picked_up", "delivered"), true);
  assert.equal(canTransitionParcel("delivered", "cancelled"), false);
  assert.throws(() => assertParcelTransition("quoted", "delivered"));
});
