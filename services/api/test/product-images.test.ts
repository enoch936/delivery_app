import assert from "node:assert/strict";
import test from "node:test";
import { BadRequestException, StreamableFile } from "@nestjs/common";
import sharp from "sharp";
import { ProductImagesController } from "../src/modules/merchant/merchant.controller.js";
import type { MerchantService } from "../src/modules/merchant/merchant.service.js";
import { OPTIMIZED_PRODUCT_IMAGE_EDGE, optimizeProductImage } from "../src/modules/merchant/product-images.js";

test("product photo optimization caps the long edge and re-encodes to WebP", async () => {
  const source = await sharp({
    create: { width: 2200, height: 1200, channels: 3, background: { r: 10, g: 80, b: 150 } }
  })
    .jpeg({ quality: 96 })
    .withMetadata({ exif: { IFD0: { Copyright: "merchant-camera" } } })
    .toBuffer();

  const optimized = await optimizeProductImage({ contentType: "image/jpeg", dataBase64: source.toString("base64") });
  assert.equal(optimized.contentType, "image/webp");
  assert.equal(optimized.width, OPTIMIZED_PRODUCT_IMAGE_EDGE);
  assert.equal(optimized.height, Math.round((1200 / 2200) * OPTIMIZED_PRODUCT_IMAGE_EDGE));
  assert.ok(optimized.data.length < source.length);

  const metadata = await sharp(optimized.data).metadata();
  assert.equal(metadata.format, "webp");
  assert.equal(metadata.exif, undefined, "EXIF metadata must not survive optimization");
});

test("product photo optimization rejects a mismatched type and tiny images", async () => {
  const png = await sharp({ create: { width: 400, height: 400, channels: 3, background: { r: 1, g: 2, b: 3 } } }).png().toBuffer();
  await assert.rejects(
    () => optimizeProductImage({ contentType: "image/jpeg", dataBase64: png.toString("base64") }),
    BadRequestException
  );
  const tiny = await sharp({ create: { width: 32, height: 32, channels: 3, background: { r: 1, g: 2, b: 3 } } }).png().toBuffer();
  await assert.rejects(
    () => optimizeProductImage({ contentType: "image/png", dataBase64: tiny.toString("base64") }),
    /at least/
  );
});

test("product image route serves stored bytes with long-lived caching", async () => {
  const headers: Array<[string, string]> = [];
  const controller = new ProductImagesController({
    productImageFile: async () => ({ buffer: Buffer.from([1, 2, 3]), contentType: "image/webp" })
  } as unknown as MerchantService);

  const file = await controller.image("8f0e2e4c-1f0b-4a6a-9d1e-6c2f5f9a0b11", {
    header: (name: string, value: string) => headers.push([name, value])
  } as never);

  assert.ok(file instanceof StreamableFile);
  assert.deepEqual(headers, [
    ["Content-Type", "image/webp"],
    ["Cache-Control", "public, max-age=86400, immutable"]
  ]);
});
