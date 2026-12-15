import sharp from "sharp";

/** Shared guard against decompression bombs, whatever the image is used for. */
export const MAX_IMAGE_PIXELS = 16_000_000;

export type EncodedImage = Readonly<{ data: Buffer; width: number; height: number }>;

/**
 * Shared server-side image encoding.
 *
 * Decodes with libvips (bounded by the pixel cap), applies EXIF orientation,
 * fits within `maxEdge` without enlarging, and writes WebP. Sharp drops EXIF/ICC
 * metadata unless asked to keep it, so camera and GPS details do not survive.
 */
export async function encodeWebp(source: Buffer, maxEdge: number, quality = 82): Promise<EncodedImage> {
  const { data, info } = await sharp(source, { limitInputPixels: MAX_IMAGE_PIXELS, failOn: "error", animated: false })
    .rotate()
    .resize({ width: maxEdge, height: maxEdge, fit: "inside", withoutEnlargement: true })
    .webp({ quality, effort: 4 })
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}
