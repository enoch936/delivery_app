import { describe, it } from "node:test";
import assert from "node:assert/strict";

function canCourierSeeParcelRequest(requestMode: string, driverEnabled: boolean): boolean {
  return requestMode !== "driver_request" || driverEnabled;
}

describe("parcel driver request routing", () => {
  it("allows normal package requests for any approved courier", () => {
    assert.equal(canCourierSeeParcelRequest("send_package", false), true);
    assert.equal(canCourierSeeParcelRequest("send_package", true), true);
  });

  it("allows driver requests only for driver-enabled couriers", () => {
    assert.equal(canCourierSeeParcelRequest("driver_request", true), true);
    assert.equal(canCourierSeeParcelRequest("driver_request", false), false);
  });
});
