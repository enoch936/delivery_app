import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { AuditService } from "../src/common/audit.service.js";
import { DatabaseService } from "../src/database/database.service.js";
import { decodeAvatarImage, MAX_AVATAR_BYTES, optimizeAvatarImage } from "../src/modules/users/avatar-image.js";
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
