import assert from "node:assert/strict";
import test from "node:test";
import { DispatchService } from "../src/modules/dispatch/dispatch.service.js";

test("listOffers returns only a coarse drop-off area before acceptance", async () => {
  const queries: string[] = [];
  const db = {
    query: async (sql: string) => {
      queries.push(sql);
      if (sql.includes("FROM dispatch_offers o")) {
        return {
          rows: [{
            offer_id: "offer-1", assignment_id: "assign-1", order_id: "order-1", order_number: "ORD-100",
            merchant_name: "Sunrise Kitchen", pickup_address: "Bole Road, Addis Ababa",
            delivery_address: "Building 7, Street 12, Bole, Addis Ababa", delivery_zone: "Bole",
            pickup_lat: 9.02, pickup_lng: 38.74, dropoff_area_lat: 9.01, dropoff_area_lng: 38.75,
            distance_meters: 1200, distance_to_delivery: 2600, delivery_estimate_minutes: 12,
            delivery_fee_minor: "5000", tip_minor: "500", currency: "ETB",
            expires_at: new Date(Date.now() + 45_000), created_at: new Date()
          }],
          rowCount: 1
        };
      }
      return { rows: [], rowCount: 0 };
    }
  };
  const service = new DispatchService(db as never, {} as never, {} as never, undefined, {} as never);
  const { items } = await service.listOffers("courier-1");
  assert.equal(items.length, 1);
  const offer = items[0]!;
  assert.equal(offer.deliveryArea, "Bole");
  assert.equal(offer.deliveryAddress, "Bole");
  assert.ok(!offer.deliveryAddress?.includes("Building 7"));
  assert.equal(offer.pickupLatitude, 9.02);
  assert.equal(offer.dropoffAreaLatitude, 9.01);
  assert.ok(queries.some((sql) => sql.includes("round(ST_Y(ca.location::geometry)::numeric, 2)")));
});

test("coarseAddressArea falls back to the broadest address segment", async () => {
  const db = {
    query: async (sql: string) => sql.includes("FROM dispatch_offers o")
      ? {
          rows: [{
            offer_id: "offer-2", assignment_id: "assign-2", order_id: "order-2", order_number: "ORD-101",
            merchant_name: "Cafe", pickup_address: null,
            delivery_address: "House 4, Kebele 09, Kazanchis", delivery_zone: null,
            pickup_lat: null, pickup_lng: null, dropoff_area_lat: null, dropoff_area_lng: null,
            distance_meters: 600, distance_to_delivery: 1000, delivery_estimate_minutes: null,
            delivery_fee_minor: "4000", tip_minor: "0", currency: "ETB",
            expires_at: new Date(Date.now() + 45_000), created_at: new Date()
          }],
          rowCount: 1
        }
      : { rows: [], rowCount: 0 }
  };
  const service = new DispatchService(db as never, {} as never, {} as never, undefined, {} as never);
  const { items } = await service.listOffers("courier-1");
  assert.equal(items[0]?.deliveryAddress, "Kazanchis");
});
