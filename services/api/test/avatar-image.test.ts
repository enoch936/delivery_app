import assert from "node:assert/strict";
import test from "node:test";
import { decodeAvatarImage, MAX_AVATAR_BYTES } from "../src/modules/users/avatar-image.js";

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
