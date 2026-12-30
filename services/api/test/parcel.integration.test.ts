import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import sharp from "sharp";
import { api, createSession, createTestApp, databaseUrl, randomPhone } from "./support.js";

test("parcel request: full quote, image upload and create succeed", { skip: !databaseUrl }, async (t) => {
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
  assert.equal(quote.statusCode, 201, quote.body);
  assert.equal(typeof quote.json().estimatedPriceMinor, "number");

  const bytes = await sharp({
    create: { width: 128, height: 128, channels: 3, background: { r: 96, g: 128, b: 160 } }
  }).png().toBuffer();
  const checksumSha256 = createHash("sha256").update(bytes).digest("hex");
  const start = await api(app, "POST", "/api/v1/social/media/uploads", {
    token: session.accessToken,
    payload: { fileName: "parcel-photo.png", contentType: "image/png", sizeBytes: bytes.length, checksumSha256 }
  });
  assert.equal(start.statusCode, 201, start.body);
  const uploadId = start.json().uploadId as string;
  assert.ok(uploadId);

  const put = await api(app, "PUT", `/api/v1/social/media/uploads/${uploadId}/chunks/0`, {
    token: session.accessToken,
    payload: { dataBase64: bytes.toString("base64"), checksumSha256 }
  });
  assert.equal(put.statusCode, 200, put.body);

  const complete = await api(app, "POST", `/api/v1/social/media/uploads/${uploadId}/complete`, {
    token: session.accessToken,
    payload: {}
  });
  assert.equal(complete.statusCode, 201, complete.body);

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
      packageSize: "small",
      mediaUploadIds: [uploadId]
    }
  });
  assert.equal(created.statusCode, 201, created.body);
  const body = created.json();
  assert.equal(body.status, "quoted");
  assert.equal(typeof body.id, "string");
  assert.equal(body.imageCount, 1);

  const detail = await api(app, "GET", `/api/v1/parcel-requests/${body.id}`, { token: session.accessToken });
  assert.equal(detail.statusCode, 200, detail.body);
  assert.equal(detail.json().id, body.id);
});

test("parcel request: bad input returns 4xx (not 500)", { skip: !databaseUrl }, async (t) => {
  const { app } = await createTestApp();
  t.after(async () => { await app.close(); });
  const session = await createSession(app, randomPhone());

  const badCoords = await api(app, "POST", "/api/v1/parcel-requests/quote", {
    token: session.accessToken,
    payload: { pickupLatitude: 200, pickupLongitude: 38.7578, dropoffLatitude: 9.0054, dropoffLongitude: 38.7636 }
  });
  assert.equal(badCoords.statusCode, 400, badCoords.body);

  const badCreate = await api(app, "POST", "/api/v1/parcel-requests", {
    token: session.accessToken,
    headers: { "idempotency-key": "parceltest0000000000000002" },
    payload: {
      pickupAddressLine: "Bole Atlas, Addis Ababa",
      pickupLatitude: 8.9806,
      pickupLongitude: 38.7578,
      dropoffAddressLine: "Kazanchis, Addis Ababa",
      dropoffLatitude: 9.0054,
      dropoffLongitude: 38.7636,
      recipientName: "T",
      recipientPhoneE164: "bad-phone",
      packageDescription: "ok",
      deliveryTypeSlug: "parcel",
      packageSize: "small"
    }
  });
  assert.ok(badCreate.statusCode >= 400 && badCreate.statusCode < 500, badCreate.body);
});
