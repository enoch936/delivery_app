import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import sharp from "sharp";
import { api, createSession, createTestApp, databaseUrl, randomPhone } from "./support.js";

function sha256(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

test("parcel request: full success with package photo, timeline and 4xx validation", { skip: !databaseUrl }, async (t) => {
  const { app } = await createTestApp();
  t.after(async () => {
    await app.close();
  });

  const session = await createSession(app, randomPhone());
  const photo = await sharp({
    create: { width: 128, height: 128, channels: 3, background: { r: 96, g: 128, b: 160 } }
  }).png().toBuffer();

  const started = await api(app, "POST", "/api/v1/social/media/uploads", {
    token: session.accessToken,
    payload: {
      fileName: "parcel-photo.png",
      contentType: "image/png",
      sizeBytes: photo.length,
      checksumSha256: sha256(photo)
    }
  });
  assert.equal(started.statusCode, 201, started.body);
  const uploadId = started.json().uploadId as string;

  const chunk = await api(app, "PUT", `/api/v1/social/media/uploads/${uploadId}/chunks/0`, {
    token: session.accessToken,
    payload: { dataBase64: photo.toString("base64"), checksumSha256: sha256(photo) }
  });
  assert.equal(chunk.statusCode, 200, chunk.body);

  const completed = await api(app, "POST", `/api/v1/social/media/uploads/${uploadId}/complete`, {
    token: session.accessToken
  });
  assert.equal(completed.statusCode, 201, completed.body);
  assert.equal(completed.json().status, "ready");

  const payload = {
    pickupAddressLine: "Bole Road, Addis Ababa",
    pickupLatitude: 9.0192,
    pickupLongitude: 38.7525,
    dropoffAddressLine: "Piassa, Addis Ababa",
    dropoffLatitude: 9.0325,
    dropoffLongitude: 38.7526,
    recipientName: "Abebe Bekele",
    recipientPhoneE164: "+251911234567",
    packageDescription: "Documents and a small gift box",
    mediaUploadIds: [uploadId]
  };

  const missingKey = await api(app, "POST", "/api/v1/parcel-requests", {
    token: session.accessToken,
    payload
  });
  assert.equal(missingKey.statusCode, 400, missingKey.body);

  const badInput = await api(app, "POST", "/api/v1/parcel-requests", {
    token: session.accessToken,
    headers: { "idempotency-key": randomUUID() },
    payload: { ...payload, recipientPhoneE164: "not-a-phone" }
  });
  assert.equal(badInput.statusCode, 400, badInput.body);

  const created = await api(app, "POST", "/api/v1/parcel-requests", {
    token: session.accessToken,
    headers: { "idempotency-key": randomUUID() },
    payload
  });
  assert.equal(created.statusCode, 201, created.body);
  const body = created.json() as {
    id: string;
    status: string;
    imageCount: number;
    estimatedPriceMinor: number;
    currency: string;
  };
  assert.equal(body.status, "quoted");
  assert.equal(body.imageCount, 1);
  assert.ok(body.estimatedPriceMinor > 0);
  assert.equal(body.currency, "ETB");

  const detail = await api(app, "GET", `/api/v1/parcel-requests/${body.id}`, { token: session.accessToken });
  assert.equal(detail.statusCode, 200, detail.body);
  assert.ok(Array.isArray(detail.json().timeline));
  assert.ok(
    (detail.json().timeline as Array<{ status: string }>).some((event) => event.status === "quoted"),
    "initial quoted status event must be recorded without violating the timeline constraint"
  );

  const media = detail.json().media as Array<{ uploadId: string; url: string }>;
  assert.equal(media.length, 1);
  assert.equal(media[0]?.uploadId, uploadId);

  const mediaFile = await api(app, "GET", `/api/v1/parcel-requests/${body.id}/media/${uploadId}`, {
    token: session.accessToken
  });
  assert.equal(mediaFile.statusCode, 200, mediaFile.body);
});
