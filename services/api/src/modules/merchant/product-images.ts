import { BadRequestException } from "@nestjs/common";
import { encodeWebp, MAX_IMAGE_PIXELS } from "../../common/image-optimizer.js";
import { inspectRasterImage, MAX_AVATAR_EDGE } from "../users/avatar-image.js";

/** Catalog photos are larger than avatars but still bounded and re-encoded. */
export const MAX_PRODUCT_IMAGE_BYTES = 8 * 1024 * 1024;
export const MIN_PRODUCT_IMAGE_EDGE = 64;
export const OPTIMIZED_PRODUCT_IMAGE_EDGE = 1600;

const ALLOWED = new Set(["image/jpeg", "image/png", "image/webp"]);

export type OptimizedProductImage = Readonly<{
  data: Buffer;
  contentType: "image/webp";
  width: number;
  height: number;
}>;

/**
 * Validate and re-encode a merchant catalog photo.
 *
 * Declared content type must match the real bytes; the image is decoded with
 * libvips, auto-rotated from EXIF, capped at 1600px and written as WebP with
 * metadata dropped. The client's original bytes are never stored.
 */
export async function optimizeProductImage(input: Readonly<{ contentType: string; dataBase64: string }>): Promise<OptimizedProductImage> {
  const contentType = input.contentType.trim().toLowerCase();
  if (!ALLOWED.has(contentType)) throw new BadRequestException("Product photo must be a JPEG, PNG, or WebP image.");
  const base64 = input.dataBase64.replace(/^data:[^,]*,/, "").replace(/\s+/g, "");
  if (base64.length === 0 || base64.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw new BadRequestException("Invalid image data.");
  }
  const source = Buffer.from(base64, "base64");
  if (source.length < MIN_PRODUCT_IMAGE_EDGE || source.length > MAX_PRODUCT_IMAGE_BYTES) {
    throw new BadRequestException("Product photo must be between 64 bytes and 8 MB.");
  }
  const inspected = inspectRasterImage(source, contentType);
  if (!inspected) throw new BadRequestException("Product photo content does not match its declared type.");
  if (inspected.width < MIN_PRODUCT_IMAGE_EDGE || inspected.height < MIN_PRODUCT_IMAGE_EDGE) {
    throw new BadRequestException(`Product photo must be at least ${MIN_PRODUCT_IMAGE_EDGE}×${MIN_PRODUCT_IMAGE_EDGE} pixels.`);
  }
  if (inspected.width > MAX_AVATAR_EDGE || inspected.height > MAX_AVATAR_EDGE || inspected.width * inspected.height > MAX_IMAGE_PIXELS) {
    throw new BadRequestException(`Product photo must be at most ${MAX_AVATAR_EDGE}×${MAX_AVATAR_EDGE} pixels.`);
  }

  try {
    const { data, width, height } = await encodeWebp(source, OPTIMIZED_PRODUCT_IMAGE_EDGE, 82);
    if (data.length === 0 || data.length > MAX_PRODUCT_IMAGE_BYTES) throw new BadRequestException("Product photo could not be optimized.");
    return { data, contentType: "image/webp", width, height };
  } catch (cause) {
    if (cause instanceof BadRequestException) throw cause;
    throw new BadRequestException("Product photo could not be processed as an image.");
  }
}
