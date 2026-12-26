import assert from "node:assert/strict";
import test from "node:test";
import { api, createSession, createTestApp, databaseUrl, randomPhone } from "./support.js";

test("parcel request: quote and create succeed with valid input", { skip: !databaseUrl }, async (t) => {
  const { app } = await createTestApp();
  t.after(async () => { await app.close(); });

  const session = await createSession(app, randomPhone());
  const quote = await api(app, "POST", "/api/v1/parcel-requests/quote", {
    token: session.accessToken,
    payload: {
      pickupLatitude: 8.9806,
      pickupLongitude: 38.7578,
      dropoffLatitude: 9.0054,
      dropoffLongitude: 38.7636,
      deliveryTypeSlug: "parcel"
    }
  });
  assert.equal(quote.statusCode, 200, quote.body);
  const quoteBody = quote.json();
  assert.equal(typeof quoteBody.estimatedPriceMinor, "number");

  const created = await api(app, "POST", "/api/v1/parcel-requests", {
    token: session.accessToken,
    headers: { "idempotency-key": "parceltest0000000000000001" },
    payload: {
      pickupAddressLine: "Bole Atlas, Addis Ababa",
      pickupLatitude: 8.9806,
      pickupLongitude: 38.7578,
      dropoffAddressLine: "Kazanchis, Addis Ababa",
      dropoffLatitude: 9.0054,
      dropoffLongitude: 38.7636,
      recipientName: "Test Recipient",
      recipientPhoneE164: "+251911000111",
      packageDescription: "Small documents envelope",
      deliveryTypeSlug: "parcel",
      packageSize: "small"
    }
  });
  assert.equal(created.statusCode, 201, created.body);
  const body = created.json();
  assert.equal(body.status, "quoted");
  assert.equal(typeof body.id, "string");
  assert.equal(typeof body.estimatedPriceMinor, "number");
});

test("parcel request: invalid coordinates return 400", { skip: !databaseUrl }, async (t) => {
  const { app } = await createTestApp();
  t.after(async () => { await app.close(); });
  const session = await createSession(app, randomPhone());
  const bad = await api(app, "POST", "/api/v1/parcel-requests/quote", {
    token: session.accessToken,
    payload: { pickupLatitude: 200, pickupLongitude: 38.7578, dropoffLatitude: 9.0054, dropoffLongitude: 38.7636 }
  });
  assert.equal(bad.statusCode, 400, bad.body);
});
