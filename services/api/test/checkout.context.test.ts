import assert from "node:assert/strict";
import test from "node:test";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { resolveCheckoutContext } from "../src/modules/checkout/checkout.context.js";

const qr = { id: "qr-id", merchantId: "merchant-a", locationId: "location-a" };

test("legacy checkout remains on the app channel without QR context", () => {
  assert.deepEqual(resolveCheckoutContext({
    hasMenuQrCode: false,
    qrCode: null,
    cartMerchantId: "merchant-a",
    fulfillmentType: "delivery"
  }), { channel: "app", menuQrCodeId: null, tableReference: null });
});

test("QR pickup channel is derived only from a valid matching QR context", () => {
  assert.deepEqual(resolveCheckoutContext({
    requestedChannel: "app",
    hasMenuQrCode: true,
    qrCode: qr,
    cartMerchantId: "merchant-a",
    fulfillmentType: "pickup",
    pickupLocationId: "location-a"
  }), { channel: "qr_pickup", menuQrCodeId: "qr-id", tableReference: null });
});

test("table QR context is server-derived and tied to its location and table label", () => {
  assert.deepEqual(resolveCheckoutContext({
    requestedChannel: "qr_table",
    hasMenuQrCode: true,
    qrCode: { ...qr, fulfillmentMode: "table", tableLabel: "A-12" },
    cartMerchantId: "merchant-a",
    fulfillmentType: "pickup",
    pickupLocationId: "location-a"
  }), { channel: "qr_table", menuQrCodeId: "qr-id", tableReference: "A-12" });
  assert.throws(() => resolveCheckoutContext({
    requestedChannel: "qr_table",
    hasMenuQrCode: true,
    qrCode: { ...qr, fulfillmentMode: "table", tableLabel: " " },
    cartMerchantId: "merchant-a",
    fulfillmentType: "pickup",
    pickupLocationId: "location-a"
  }), ConflictException);
  assert.throws(() => resolveCheckoutContext({
    requestedChannel: "qr_pickup",
    hasMenuQrCode: true,
    qrCode: { ...qr, fulfillmentMode: "table", tableLabel: "A-12" },
    cartMerchantId: "merchant-a",
    fulfillmentType: "pickup",
    pickupLocationId: "location-a"
  }), BadRequestException);
});

test("QR checkout rejects missing, foreign, locationless, or mismatched context", () => {
  const base = { hasMenuQrCode: true, cartMerchantId: "merchant-a", fulfillmentType: "pickup" as const, pickupLocationId: "location-a" };
  assert.throws(() => resolveCheckoutContext({ ...base, qrCode: null }), NotFoundException);
  assert.throws(() => resolveCheckoutContext({ ...base, qrCode: { ...qr, merchantId: "merchant-b" } }), ConflictException);
  assert.throws(() => resolveCheckoutContext({ ...base, qrCode: { ...qr, locationId: null } }), ConflictException);
  assert.throws(() => resolveCheckoutContext({ ...base, qrCode: qr, pickupLocationId: "location-b" }), ConflictException);
  assert.throws(() => resolveCheckoutContext({ ...base, qrCode: qr, fulfillmentType: "delivery" }), ConflictException);
});

test("QR channel cannot be claimed without the corresponding workflow", () => {
  const base = { qrCode: null, cartMerchantId: "merchant-a", fulfillmentType: "pickup" as const, pickupLocationId: "location-a" };
  assert.throws(() => resolveCheckoutContext({ ...base, hasMenuQrCode: false, requestedChannel: "qr_pickup" }), BadRequestException);
  assert.throws(() => resolveCheckoutContext({ ...base, hasMenuQrCode: false, requestedChannel: "qr_table" }), BadRequestException);
});
