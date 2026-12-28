import assert from "node:assert/strict";
import test from "node:test";
import { BadRequestException, StreamableFile } from "@nestjs/common";
import sharp from "sharp";
import { MerchantProfileImagesController, ProductImagesController, UpdateMerchantDto } from "../src/modules/merchant/merchant.controller.js";
import { MerchantService } from "../src/modules/merchant/merchant.service.js";
import { SocialEvents, type SocialRealtimeEvent } from "../src/modules/social/social.events.js";
import type { DatabaseService } from "../src/database/database.service.js";
import type { AuditService } from "../src/common/audit.service.js";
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

test("merchant logo upload propagates to the public profile image endpoint", async () => {
  const merchantId = "8f0e2e4c-1f0b-4a6a-9d1e-6c2f5f9a0b11";
  const queries: string[] = [];
  let storedImage: Buffer | null = null;
  let storedContentType: string | null = null;
  const transactionClient = {
    query: async (sql: string, args: unknown[]) => {
      queries.push(sql);
      if (sql.includes("INSERT INTO merchant_profile_images")) {
        storedImage = args[2] as Buffer;
        storedContentType = args[3] as string;
      }
      return { rowCount: 1, rows: [] };
    }
  };
  const database = {
    query: async (sql: string, args: unknown[]) => {
      queries.push(sql);
      if (sql.includes("SELECT image_data, content_type FROM merchant_profile_images")) {
        return {
          rowCount: storedImage ? 1 : 0,
          rows: storedImage ? [{ image_data: storedImage, content_type: storedContentType }] : []
        };
      }
      return { rowCount: 0, rows: [] };
    },
    withTransaction: async (fn: (client: typeof transactionClient) => Promise<unknown>) =>
      fn(transactionClient)
  } as unknown as DatabaseService;
  const service = new MerchantService(
    database,
    {} as never,
    { record: async () => {} } as unknown as AuditService,
    {} as never,
    {} as never,
    {} as never
  );
  Object.defineProperty(service, "requireManager", {
    value: async () => ({ merchantId, role: "owner" })
  });

  const source = await sharp({
    create: { width: 400, height: 400, channels: 3, background: { r: 232, g: 97, b: 61 } }
  })
    .png()
    .toBuffer();
  const uploaded = await service.uploadProfileImage(
    "courier-or-merchant-user",
    "logo",
    { contentType: "image/png", dataBase64: source.toString("base64") },
    null
  );

  assert.match(uploaded.imageUrl, new RegExp(`^/v1/merchant/profile-images/${merchantId}/logo\\?v=\\d+$`));
  assert.equal(uploaded.contentType, "image/webp");
  assert.ok(queries.some((sql) => sql.includes("INSERT INTO merchant_profile_images")));
  assert.ok(queries.some((sql) => sql.includes("UPDATE merchants SET logo_url = $2")));

  const headers: Array<[string, string]> = [];
  const controller = new MerchantProfileImagesController(service);
  const file = await controller.image(merchantId, "logo", {
    header: (name: string, value: string) => headers.push([name, value])
  } as never, "123456");
  assert.ok(file instanceof StreamableFile);
  assert.deepEqual(headers, [
    ["Content-Type", "image/webp"],
    ["Cache-Control", "public, max-age=86400"]
  ]);

  const unversionedHeaders: Array<[string, string]> = [];
  await controller.image(merchantId, "logo", {
    header: (name: string, value: string) => unversionedHeaders.push([name, value])
  } as never);
  assert.deepEqual(unversionedHeaders, [
    ["Content-Type", "image/webp"],
    ["Cache-Control", "public, max-age=60, must-revalidate"]
  ]);
});

test("merchant logo upload uses Cloudinary versioned URL, emits realtime event, and cleans up old asset", async () => {
  const merchantId = "8f0e2e4c-1f0b-4a6a-9d1e-6c2f5f9a0b11";
  let storedLogoUrl: string | null = "https://res.cloudinary.com/demo/image/upload/f_auto,q_auto/v1/delivery-media/merchants/old";
  const destroyed: string[] = [];
  const emitted: SocialRealtimeEvent[] = [];
  const events = new SocialEvents();
  events.on((event) => emitted.push(event));
  const cloudinary = {
    settings: { cloudName: "demo", apiKey: "123", apiSecret: "sec", folder: "delivery-media" },
    upload: async () => ({
      url: "https://res.cloudinary.com/demo/image/upload/f_auto,q_auto/v1735000123/delivery-media/merchants/new-logo",
      publicId: "delivery-media/merchants/new-logo",
      resourceType: "image" as const,
      format: "webp",
      bytes: 1800,
      version: "1735000123"
    }),
    destroy: async (publicId: string) => { destroyed.push(publicId); }
  };
  const database = {
    query: async (sql: string) => {
      if (sql.includes("AS previous_url FROM merchants")) {
        return { rowCount: 1, rows: [{ previous_url: storedLogoUrl }] };
      }
      if (sql.includes("SELECT * FROM merchants")) {
        return {
          rowCount: 1,
          rows: [{ id: merchantId, slug: "demo", display_name: "Demo Shop", logo_url: storedLogoUrl, cover_image_url: null, status: "active" }]
        };
      }
      if (sql.includes("FROM merchant_members")) {
        return { rowCount: 1, rows: [{ merchant_id: merchantId, role: "owner", permissions: [], is_active: true, display_name: "Demo Shop", commission_bps: 500 }] };
      }
      return { rowCount: 0, rows: [] };
    },
    withTransaction: async (fn: (client: { query: (sql: string, args?: unknown[]) => Promise<unknown> }) => Promise<unknown>) =>
      fn({
        query: async (sql: string, args: unknown[] = []) => {
          if (sql.includes("UPDATE merchants SET logo_url = $2")) {
            storedLogoUrl = args[1] as string;
          }
          return { rowCount: 1, rows: [] };
        }
      })
  } as unknown as DatabaseService;

  const service = new MerchantService(
    database,
    {} as never,
    { record: async () => {} } as unknown as AuditService,
    {} as never,
    {} as never,
    {} as never,
    cloudinary as never,
    events
  );
  Object.defineProperty(service, "requireManager", { value: async () => ({ merchantId, role: "owner" }) });

  const source = await sharp({
    create: { width: 400, height: 400, channels: 3, background: { r: 232, g: 97, b: 61 } }
  }).png().toBuffer();

  const uploaded = await service.uploadProfileImage(
    "merchant-owner-1",
    "logo",
    { contentType: "image/png", dataBase64: source.toString("base64") },
    null
  );
  assert.equal(uploaded.imageUrl, "https://res.cloudinary.com/demo/image/upload/f_auto,q_auto/v1735000123/delivery-media/merchants/new-logo");
  assert.equal(uploaded.storage, "cloudinary");
  assert.equal(uploaded.publicId, "delivery-media/merchants/new-logo");
  assert.deepEqual(destroyed, ["delivery-media/merchants/old"]);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0]?.type, "merchant.profile.updated");

  const me = await service.me("merchant-owner-1");
  assert.equal(me.merchant.logoUrl, uploaded.imageUrl);
});

test("merchant profile update validation accepts server-relative uploaded logo paths", async () => {
  const { ValidationPipe } = await import("@nestjs/common");
  const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
  const relativePath = "/v1/merchant/profile-images/8f0e2e4c-1f0b-4a6a-9d1e-6c2f5f9a0b11/logo?v=1735000123";
  const validated = await pipe.transform(
    { displayName: "Demo Shop", logoUrl: relativePath, coverImageUrl: "https://res.cloudinary.com/demo/image/upload/f_auto,q_auto/v2/cover" },
    { type: "body", metatype: UpdateMerchantDto }
  ) as { logoUrl?: string | null; coverImageUrl?: string | null };
  assert.equal(validated.logoUrl, relativePath);
  await assert.rejects(() =>
    pipe.transform({ logoUrl: "javascript:alert(1)" }, { type: "body", metatype: UpdateMerchantDto })
  );
});
