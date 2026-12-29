import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import {
  CloudinaryMediaClient,
  cloudinaryDeliveryUrl,
  cloudinaryResponsiveSrcSet,
  cloudinaryVideoHlsUrl,
  cloudinaryVideoThumbnailUrl,
  deriveCloudinaryMediaVariants,
  extractCloudinaryPublicId,
  readCloudinaryConfig,
  resourceTypeForContentType,
  signCloudinaryParams
} from "../src/modules/social/cloudinary-media.js";

const env = {
  CLOUDINARY_CLOUD_NAME: "demo-cloud",
  CLOUDINARY_API_KEY: "123456789012345",
  CLOUDINARY_API_SECRET: "server-side-secret",
  CLOUDINARY_UPLOAD_PRESET: "delivery_signed",
  CLOUDINARY_FOLDER: "delivery-media"
};

test("Cloudinary configuration requires credentials together and never defaults to a secret", () => {
  assert.equal(readCloudinaryConfig({}), null);
  assert.throws(() => readCloudinaryConfig({ CLOUDINARY_CLOUD_NAME: "demo-cloud" }), /must be set together/);
  assert.throws(() => readCloudinaryConfig({ ...env, CLOUDINARY_CLOUD_NAME: "bad name!" }), /invalid/);
  assert.deepEqual(readCloudinaryConfig(env), {
    cloudName: "demo-cloud",
    apiKey: "123456789012345",
    apiSecret: "server-side-secret",
    uploadPreset: "delivery_signed",
    folder: "delivery-media"
  });
});

test("Cloudinary signatures and delivery URLs apply optimizations", () => {
  const params = { timestamp: "1700000000", public_id: "delivery-media/a", folder: "delivery-media" };
  const expected = createHash("sha1")
    .update("folder=delivery-media&public_id=delivery-media/a&timestamp=1700000000server-side-secret")
    .digest("hex");
  assert.equal(signCloudinaryParams(params, "server-side-secret"), expected);

  const config = readCloudinaryConfig(env)!;
  assert.equal(resourceTypeForContentType("image/webp"), "image");
  assert.equal(resourceTypeForContentType("video/mp4"), "video");
  assert.equal(resourceTypeForContentType("audio/mpeg"), "video");
  assert.equal(
    cloudinaryDeliveryUrl(config, "delivery-media/photo 1", "image", { width: 640 }),
    "https://res.cloudinary.com/demo-cloud/image/upload/f_auto,q_auto,w_640,c_limit/delivery-media/photo%201"
  );
  assert.equal(
    cloudinaryVideoThumbnailUrl(config, "delivery-media/clip"),
    "https://res.cloudinary.com/demo-cloud/video/upload/f_jpg,q_auto,w_640,c_limit,so_0/delivery-media/clip"
  );
  assert.ok(cloudinaryResponsiveSrcSet(config, "delivery-media/photo", "image").includes("1080w"));
});

test("Cloudinary upload signs parameters server-side and returns the optimized URL", async () => {
  const config = readCloudinaryConfig(env)!;
  let calledUrl = "";
  let form: FormData | undefined;
  const client = new CloudinaryMediaClient(config, async (input, init) => {
    calledUrl = input;
    form = init?.body as FormData;
    return new Response(JSON.stringify({
      secure_url: "https://res.cloudinary.com/demo-cloud/image/upload/v1/delivery-media/photo.webp",
      public_id: "delivery-media/photo",
      format: "webp",
      bytes: 24,
      version: 1
    }), { status: 200, headers: { "content-type": "application/json" } });
  });

  const result = await client.upload({
    data: Buffer.from("fake-image-bytes"),
    contentType: "image/webp",
    resourceType: "image",
    publicId: "delivery-media/photo"
  });
  assert.equal(calledUrl, "https://api.cloudinary.com/v1_1/demo-cloud/image/upload");
  assert.ok(form?.get("signature"));
  assert.equal(form?.get("api_key"), env.CLOUDINARY_API_KEY);
  assert.equal(form?.get("upload_preset"), env.CLOUDINARY_UPLOAD_PRESET);
  assert.equal(result.publicId, "delivery-media/photo");
  assert.equal(result.resourceType, "image");
  assert.equal(result.version, "1");
  assert.equal(result.url, "https://res.cloudinary.com/demo-cloud/image/upload/f_auto,q_auto/v1/delivery-media/photo");
  assert.equal(
    cloudinaryDeliveryUrl(config, "delivery-media/photo", "image", { version: 1735000009 }),
    "https://res.cloudinary.com/demo-cloud/image/upload/f_auto,q_auto/v1735000009/delivery-media/photo"
  );
  assert.equal(
    extractCloudinaryPublicId(result.url, config, "image"),
    "delivery-media/photo"
  );
  assert.equal(
    extractCloudinaryPublicId("https://res.cloudinary.com/demo-cloud/image/upload/f_auto,q_auto/v42/delivery-media/merchants/m1/logo/123.webp", config, "image"),
    "delivery-media/merchants/m1/logo/123"
  );
  assert.equal(extractCloudinaryPublicId("https://other.cdn.example.com/logo.png", config, "image"), null);
});

test("Cloudinary derives card, full, blur placeholder, thumbnail, and HLS variants", () => {
  const config = readCloudinaryConfig(env)!;
  const imageVariants = deriveCloudinaryMediaVariants(
    "https://res.cloudinary.com/demo-cloud/image/upload/f_auto,q_auto/v7/delivery-media/photo.webp",
    "image/webp"
  );
  assert.equal(imageVariants.thumbnailUrl, "https://res.cloudinary.com/demo-cloud/image/upload/f_auto,q_auto,w_480,c_limit/v7/delivery-media/photo.webp");
  assert.equal(imageVariants.blurPlaceholderUrl, "https://res.cloudinary.com/demo-cloud/image/upload/f_auto,q_auto:low,w_32,c_limit,e_blur:600/v7/delivery-media/photo.webp");
  assert.equal(imageVariants.cardUrl, "https://res.cloudinary.com/demo-cloud/image/upload/f_auto,q_auto,w_720,c_limit/v7/delivery-media/photo.webp");
  assert.equal(imageVariants.fullUrl, "https://res.cloudinary.com/demo-cloud/image/upload/f_auto,q_auto,w_1440,c_limit/v7/delivery-media/photo.webp");
  assert.equal(imageVariants.hlsUrl, null);

  const videoVariants = deriveCloudinaryMediaVariants(
    "https://res.cloudinary.com/demo-cloud/video/upload/f_auto,q_auto/v9/delivery-media/clip.mp4",
    "video/mp4"
  );
  assert.equal(videoVariants.thumbnailUrl, "https://res.cloudinary.com/demo-cloud/video/upload/f_jpg,q_auto,w_720,c_limit,so_0/v9/delivery-media/clip.jpg");
  assert.equal(videoVariants.blurPlaceholderUrl, "https://res.cloudinary.com/demo-cloud/video/upload/f_jpg,q_auto:low,w_32,c_limit,e_blur:600,so_0/v9/delivery-media/clip.jpg");
  assert.equal(videoVariants.hlsUrl, "https://res.cloudinary.com/demo-cloud/video/upload/sp_auto/v9/delivery-media/clip.m3u8");
  assert.equal(
    cloudinaryVideoHlsUrl(config, "delivery-media/clip", 9),
    "https://res.cloudinary.com/demo-cloud/video/upload/sp_auto/v9/delivery-media/clip.m3u8"
  );
});
