import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { AuditService } from "../src/common/audit.service.js";
import { DatabaseService } from "../src/database/database.service.js";
import { decodeAvatarImage, MAX_AVATAR_BYTES, optimizeAvatarImage } from "../src/modules/users/avatar-image.js";
import { CourierService } from "../src/modules/courier/courier.service.js";
import { SocialEvents, type SocialRealtimeEvent } from "../src/modules/social/social.events.js";
import { UsersService } from "../src/modules/users/users.service.js";

function png(width: number, height: number, padding = 64): Buffer {
  const buffer = Buffer.alloc(Math.max(33, padding));
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write("IHDR", 12, "ascii");
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

function jpeg(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(96);
  buffer[0] = 0xff;
  buffer[1] = 0xd8;
  // APP0 segment (marker + 16-byte payload).
  buffer[2] = 0xff;
  buffer[3] = 0xe0;
  buffer.writeUInt16BE(16, 4);
  // Start of frame with the dimensions.
  buffer[20] = 0xff;
  buffer[21] = 0xc0;
  buffer.writeUInt16BE(17, 22);
  buffer[24] = 8;
  buffer.writeUInt16BE(height, 25);
  buffer.writeUInt16BE(width, 27);
  return buffer;
}

function webp(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(64);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write("WEBP", 8, "ascii");
  buffer.write("VP8X", 12, "ascii");
  buffer.writeUInt32LE(10, 16);
  buffer.writeUIntLE(width - 1, 24, 3);
  buffer.writeUIntLE(height - 1, 27, 3);
  return buffer;
}

const base64 = (buffer: Buffer) => buffer.toString("base64");

test("avatar validation accepts real JPEG, PNG and WebP payloads", () => {
  const jpegImage = decodeAvatarImage({ contentType: "image/jpeg", dataBase64: `data:image/jpeg;base64,${base64(jpeg(640, 480))}` });
  assert.equal(jpegImage.contentType, "image/jpeg");
  assert.deepEqual([jpegImage.width, jpegImage.height], [640, 480]);

  const pngImage = decodeAvatarImage({ contentType: "image/png", dataBase64: base64(png(512, 512)) });
  assert.equal(pngImage.contentType, "image/png");
  assert.deepEqual([pngImage.width, pngImage.height], [512, 512]);

  const webpImage = decodeAvatarImage({ contentType: "image/webp", dataBase64: base64(webp(300, 200)) });
  assert.equal(webpImage.contentType, "image/webp");
  assert.deepEqual([webpImage.width, webpImage.height], [300, 200]);
});

test("avatar validation rejects a mismatched or unreadable payload", () => {
  assert.throws(
    () => decodeAvatarImage({ contentType: "image/png", dataBase64: base64(jpeg(640, 480)) }),
    /does not match/
  );
  const script = Buffer.from(`<script>alert("x")</script>${"a".repeat(80)}`);
  assert.throws(() => decodeAvatarImage({ contentType: "image/jpeg", dataBase64: base64(script) }), /not a valid/);
  assert.throws(
    () => decodeAvatarImage({ contentType: "image/gif", dataBase64: base64(png(128, 128)) }),
    /JPEG, PNG, or WebP/
  );
});

test("avatar validation rejects undersized, oversized and malformed images", () => {
  assert.throws(() => decodeAvatarImage({ contentType: "image/png", dataBase64: base64(png(32, 32)) }), /at least/);
  assert.throws(() => decodeAvatarImage({ contentType: "image/png", dataBase64: base64(png(6000, 6000)) }), /at most/);
  assert.throws(
    () => decodeAvatarImage({ contentType: "image/png", dataBase64: base64(png(2048, 2048, MAX_AVATAR_BYTES + 1)) }),
    /2 MB/
  );
  assert.throws(() => decodeAvatarImage({ contentType: "image/png", dataBase64: "not base64!" }), /Invalid image data/);
});

test("avatar optimization caps dimensions, converts to WebP and drops EXIF metadata", async () => {
  const source = await sharp({
    create: { width: 1400, height: 900, channels: 3, background: { r: 40, g: 120, b: 90 } }
  })
    .jpeg({ quality: 95 })
    .withMetadata({ orientation: 1, exif: { IFD0: { Copyright: "camera-owner" } } })
    .toBuffer();
  const sourceMetadata = await sharp(source).metadata();
  assert.ok(sourceMetadata.exif, "the fixture must carry EXIF metadata");

  const optimized = await optimizeAvatarImage(source);
  assert.equal(optimized.contentType, "image/webp");
  assert.equal(optimized.width, 512);
  assert.equal(optimized.height, 329);
  assert.ok(optimized.data.length < source.length, "optimized output must be smaller than the original");

  const metadata = await sharp(optimized.data).metadata();
  assert.equal(metadata.format, "webp");
  assert.equal(metadata.exif, undefined, "EXIF metadata must not survive optimization");
});

test("avatar optimization never enlarges a small image", async () => {
  const source = await sharp({
    create: { width: 200, height: 150, channels: 3, background: { r: 200, g: 30, b: 30 } }
  })
    .png()
    .toBuffer();
  const optimized = await optimizeAvatarImage(source);
  assert.deepEqual([optimized.width, optimized.height], [200, 150]);
});

test("avatar optimization rejects bytes that are not a real image", async () => {
  await assert.rejects(() => optimizeAvatarImage(Buffer.from("definitely not an image")), /could not be processed/);
});

test("account avatar upload and removal clear social and courier avatar overrides", async () => {
  const queries: string[] = [];
  const database = {
    query: async (sql: string) => {
      queries.push(sql);
      if (sql.startsWith("SELECT avatar_storage_key")) {
        return { rowCount: 1, rows: [{ avatar_storage_key: null }] };
      }
      return { rowCount: 0, rows: [] };
    }
  } as unknown as DatabaseService;
  const service = new UsersService(database, { record: async () => {} } as unknown as AuditService);
  Object.defineProperty(service, "profile", { value: async () => ({ avatarUrl: "/v1/users/me/avatar?v=1" }) });

  const source = await sharp({
    create: { width: 320, height: 320, channels: 3, background: { r: 232, g: 97, b: 61 } }
  })
    .png()
    .toBuffer();

  await service.uploadAvatar("8f0e2e4c-1f0b-4a6a-9d1e-6c2f5f9a0b11", {
    fileName: "me.png",
    contentType: "image/png",
    dataBase64: source.toString("base64")
  });
  assert.ok(queries.some((sql) => sql.includes("UPDATE social_profiles SET avatar_url = NULL")));
  assert.ok(queries.some((sql) => sql.includes("UPDATE courier_profiles SET avatar_url = NULL")));

  queries.length = 0;
  await service.removeAvatar("8f0e2e4c-1f0b-4a6a-9d1e-6c2f5f9a0b11");
  assert.ok(queries.some((sql) => sql.includes("UPDATE social_profiles SET avatar_url = NULL")));
  assert.ok(queries.some((sql) => sql.includes("UPDATE courier_profiles SET avatar_url = NULL")));
});

test("courier avatar upload persists versioned Cloudinary URL, emits realtime event, and is returned by user and courier APIs", async () => {
  const userId = "8f0e2e4c-1f0b-4a6a-9d1e-6c2f5f9a0b11";
  let storedAvatarUrl: string | null = "https://res.cloudinary.com/demo/image/upload/f_auto,q_auto/v1/delivery-media/avatars/old";
  let storedStorageKey: string | null = "cloudinary:image:delivery-media/avatars/old";
  const destroyed: string[] = [];
  const emitted: SocialRealtimeEvent[] = [];
  const events = new SocialEvents();
  events.on((event) => emitted.push(event));
  const cloudinary = {
    settings: { cloudName: "demo", apiKey: "123", apiSecret: "sec", folder: "delivery-media" },
    upload: async () => ({
      url: "https://res.cloudinary.com/demo/image/upload/f_auto,q_auto/v1735000099/delivery-media/avatars/new",
      publicId: "delivery-media/avatars/new",
      resourceType: "image" as const,
      format: "webp",
      bytes: 1200,
      version: "1735000099"
    }),
    destroy: async (publicId: string) => { destroyed.push(publicId); }
  };
  const database = {
    query: async (sql: string, args: unknown[] = []) => {
      if (sql.startsWith("SELECT avatar_storage_key")) {
        return { rowCount: 1, rows: [{ avatar_storage_key: storedStorageKey, avatar_url: storedAvatarUrl }] };
      }
      if (sql.startsWith("UPDATE users") && sql.includes("SET avatar_url = $2")) {
        storedAvatarUrl = args[1] as string;
        storedStorageKey = args[4] as string;
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes("FROM users u LEFT JOIN user_profiles")) {
        return {
          rowCount: 1,
          rows: [{
            id: userId, phone_e164: "+251911000001", email: null, display_name: "Abebe",
            avatar_url: storedAvatarUrl, avatar_updated_at: new Date("2026-12-28T10:00:00Z"),
            account_status: "active", created_at: new Date("2026-01-01T00:00:00Z"),
            email_verified_at: null, rating_average: "4.9", rating_count: 10,
            preferred_locale: "en", marketing_consent: false, analytics_consent: false,
            deletion_requested_at: null, text_scale: "1", reduce_motion: false,
            high_contrast: false, screen_reader_hints: true, terms_accepted_at: null, privacy_accepted_at: null
          }]
        };
      }
      if (sql.includes("FROM favorites") || sql.includes("FROM user_sessions")) {
        return { rowCount: 1, rows: [{ count: 0 }] };
      }
      if (sql.includes("FROM account_deletion_requests")) {
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes("FROM courier_profiles cp") && sql.includes("JOIN users u ON u.id = cp.user_id")) {
        assert.match(sql, /COALESCE\(u\.avatar_url,\s*cp\.avatar_url\)\s+AS\s+avatar_url/);
        return {
          rowCount: 1,
          rows: [{
            user_id: userId, status: "approved", full_name: "Abebe Courier", email: null,
            avatar_url: storedAvatarUrl, vehicle_type: "motorbike", vehicle_model: null,
            vehicle_plate: "AA-123", license_number: null, service_zone_id: null, city_id: null,
            service_category_slug: null, capacity_units: 1, rating_average: "4.8", completed_deliveries: 12,
            rejection_reason: null, last_decision_reason: null, availability_preferences: {},
            verification_submitted_at: null, suspended_at: null, reactivated_at: null,
            work_area_label: null, work_address_line: null, work_latitude: null, work_longitude: null,
            work_radius_meters: null, work_area_updated_at: null, is_online: true, accepting_offers: true,
            last_seen_at: null, active_order_id: null, latitude: null, longitude: null,
            created_at: new Date("2026-01-01T00:00:00Z")
          }]
        };
      }
      if (sql.includes("FROM courier_documents") || sql.includes("FROM courier_vehicles") || sql.includes("FROM payout_accounts")) {
        return { rowCount: 0, rows: [] };
      }
      return { rowCount: 0, rows: [] };
    }
  } as unknown as DatabaseService;

  const usersService = new UsersService(database, { record: async () => {} } as unknown as AuditService, cloudinary as never, events);
  const source = await sharp({
    create: { width: 320, height: 320, channels: 3, background: { r: 47, g: 107, b: 79 } }
  }).png().toBuffer();

  const updated = await usersService.uploadAvatar(userId, {
    fileName: "courier.png",
    contentType: "image/png",
    dataBase64: source.toString("base64")
  });
  assert.equal(updated.avatarUrl, "https://res.cloudinary.com/demo/image/upload/f_auto,q_auto/v1735000099/delivery-media/avatars/new");
  assert.deepEqual(destroyed, ["delivery-media/avatars/old"]);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0]?.type, "profile.avatar.updated");
  if (emitted[0]?.type === "profile.avatar.updated") {
    assert.equal(emitted[0].userId, userId);
    assert.equal(emitted[0].avatarUrl, updated.avatarUrl);
  }

  const courierService = new CourierService(database, {} as never, {} as never, {} as never, {} as never, {} as never);
  Object.defineProperty(courierService, "requirements", { value: async () => ({ items: [] }) });
  const courierProfile = await courierService.profile(userId);
  assert.equal(courierProfile.avatarUrl, updated.avatarUrl);
});
