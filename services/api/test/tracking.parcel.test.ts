import assert from "node:assert/strict";
import test from "node:test";
import { ForbiddenException, NotFoundException } from "@nestjs/common";
import type { DatabaseService } from "../src/database/database.service.js";
import type { LatestLocationService } from "../src/redis/latest-location.service.js";
import { TrackingService } from "../src/modules/tracking/tracking.service.js";

function service(rows: Record<string, unknown>[]) {
  return new TrackingService(
    { query: async () => ({ rows, rowCount: rows.length }) } as unknown as DatabaseService,
    {} as LatestLocationService
  );
}

const activeParcel = {
  id: "parcel-1", requester_user_id: "sender-1", assigned_courier_user_id: "courier-1",
  status: "in_transit", courier_name: "Courier One", latitude: 9.02, longitude: 38.77,
  last_seen_at: new Date(), vehicle_type: "motorcycle"
};

test("parcel tracking exposes a courier point only to sender or assigned courier", async () => {
  const result = await service([activeParcel]).trackParcel("parcel-1", { userId: "sender-1", roles: ["customer"] });
  assert.equal(result.parcelRequestId, "parcel-1");
  assert.deepEqual(result.courier?.location, { latitude: 9.02, longitude: 38.77 });
  assert.equal("phoneE164" in (result.courier ?? {}), false);
});

test("parcel tracking denies unrelated users", async () => {
  await assert.rejects(service([activeParcel]).trackParcel("parcel-1", { userId: "other", roles: ["customer"] }), ForbiddenException);
});

test("parcel tracking returns not found for unknown requests", async () => {
  await assert.rejects(service([]).trackParcel("missing", { userId: "sender-1", roles: [] }), NotFoundException);
});
