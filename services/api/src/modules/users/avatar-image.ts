import { BadRequestException } from "@nestjs/common";
import sharp from "sharp";

/**
 * Server-side validation for profile photos.
 *
 * Clients declare a content type, but the declaration must match the real
 * bytes. Only JPEG, PNG and WebP are accepted, the payload is bounded, and the
 * decoded pixel dimensions are checked so a tiny compressed file cannot become
 * a decompression bomb. The stored extension is derived from the detected
 * format rather than from the client-provided file name.
 */

export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
/** Stored profile photos are re-encoded to this maximum edge. */
export const OPTIMIZED_AVATAR_EDGE = 512;
export const MIN_AVATAR_EDGE = 64;
export const MAX_AVATAR_EDGE = 4096;
export const MAX_AVATAR_PIXELS = 16_000_000;

export type AvatarContentType = "image/jpeg" | "image/png" | "image/webp";

export type DecodedAvatarImage = Readonly<{
  data: Buffer;
  contentType: AvatarContentType;
  width: number;
  height: number;
}>;

export type RasterImageInfo = Readonly<{
  contentType: AvatarContentType;
  width: number;
  height: number;
}>;

/** Read image type and pixel dimensions without decoding or allocating pixels. */
export function inspectRasterImage(data: Buffer, contentType: string): RasterImageInfo | null {
  if (!isAllowedContentType(contentType)) return null;
  const detected = detectFormat(data);
  if (!detected || detected !== contentType) return null;
  const dimensions = readDimensions(data, detected);
  if (!dimensions || dimensions.width < 1 || dimensions.height < 1) return null;
  return { contentType: detected, ...dimensions };
}

export function decodeAvatarImage(input: Readonly<{ contentType: string; dataBase64: string }>): DecodedAvatarImage {
  if (!isAllowedContentType(input.contentType)) {
    throw new BadRequestException("Profile photo must be a JPEG, PNG, or WebP image.");
  }
  const base64 = stripDataUrl(input.dataBase64).replace(/\s+/g, "");
  if (base64.length === 0 || base64.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw new BadRequestException("Invalid image data.");
  }
  const data = Buffer.from(base64, "base64");
  if (data.length < MIN_AVATAR_EDGE || data.length > MAX_AVATAR_BYTES) {
    throw new BadRequestException("Profile photo must be between 64 bytes and 2 MB.");
  }

  const detected = detectFormat(data);
  if (!detected) {
    throw new BadRequestException("Profile photo is not a valid JPEG, PNG, or WebP image.");
  }
  if (detected !== input.contentType) {
    throw new BadRequestException("Profile photo content does not match its declared type.");
  }

  const dimensions = readDimensions(data, detected);
  if (!dimensions) {
    throw new BadRequestException("Profile photo dimensions could not be read.");
  }
  const { width, height } = dimensions;
  if (width < MIN_AVATAR_EDGE || height < MIN_AVATAR_EDGE) {
    throw new BadRequestException(`Profile photo must be at least ${MIN_AVATAR_EDGE}×${MIN_AVATAR_EDGE} pixels.`);
  }
  if (width > MAX_AVATAR_EDGE || height > MAX_AVATAR_EDGE || width * height > MAX_AVATAR_PIXELS) {
    throw new BadRequestException(`Profile photo must be at most ${MAX_AVATAR_EDGE}×${MAX_AVATAR_EDGE} pixels.`);
  }
  return { data, contentType: detected, width, height };
}

/**
 * Re-encode a validated photo for storage.
 *
 * The client's pixels are never stored as-is: the image is decoded with libvips
 * (bounded by the same pixel cap that guards against decompression bombs),
 * rotated using its EXIF orientation, capped at 512px, and written as WebP.
 * Sharp drops EXIF/ICC metadata unless asked to keep it, so camera make, GPS
 * coordinates and other photo metadata never reach storage or clients.
 */
export async function optimizeAvatarImage(data: Buffer): Promise<DecodedAvatarImage> {
  try {
    const { data: output, info } = await sharp(data, {
      limitInputPixels: MAX_AVATAR_PIXELS,
      failOn: "error",
      animated: false
    })
      .rotate()
      .resize({ width: OPTIMIZED_AVATAR_EDGE, height: OPTIMIZED_AVATAR_EDGE, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82, effort: 4 })
      .toBuffer({ resolveWithObject: true });
    if (output.length === 0 || output.length > MAX_AVATAR_BYTES) {
      throw new BadRequestException("Profile photo could not be optimized.");
    }
    return { data: output, contentType: "image/webp", width: info.width, height: info.height };
  } catch (cause) {
    if (cause instanceof BadRequestException) throw cause;
    throw new BadRequestException("Profile photo could not be processed as an image.");
  }
}

export function extensionForAvatarContentType(contentType: AvatarContentType): ".jpg" | ".png" | ".webp" {
  if (contentType === "image/png") return ".png";
  if (contentType === "image/webp") return ".webp";
  return ".jpg";
}

function isAllowedContentType(value: string): value is AvatarContentType {
  return value === "image/jpeg" || value === "image/png" || value === "image/webp";
}

function stripDataUrl(value: string): string {
  const comma = value.indexOf(",");
  return value.startsWith("data:") && comma !== -1 ? value.slice(comma + 1) : value;
}

function detectFormat(data: Buffer): AvatarContentType | null {
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    data.length >= 16 &&
    data.subarray(0, 4).toString("ascii") === "RIFF" &&
    data.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

function readDimensions(data: Buffer, contentType: AvatarContentType): { width: number; height: number } | null {
  if (contentType === "image/png") return readPngDimensions(data);
  if (contentType === "image/jpeg") return readJpegDimensions(data);
  return readWebpDimensions(data);
}

function readPngDimensions(data: Buffer): { width: number; height: number } | null {
  if (data.length < 24 || data.subarray(12, 16).toString("ascii") !== "IHDR") return null;
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}

function readJpegDimensions(data: Buffer): { width: number; height: number } | null {
  const startOfFrame = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
  let offset = 2;
  while (offset + 9 < data.length) {
    if (data[offset] !== 0xff) return null;
    let marker = data[offset + 1] as number;
    // Fill bytes are legal padding before a marker.
    while (marker === 0xff && offset + 2 < data.length) {
      offset += 1;
      marker = data[offset + 1] as number;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    if (offset + 4 > data.length) return null;
    const length = data.readUInt16BE(offset + 2);
    if (length < 2) return null;
    if (startOfFrame.has(marker)) {
      if (offset + 9 > data.length) return null;
      return { height: data.readUInt16BE(offset + 5), width: data.readUInt16BE(offset + 7) };
    }
    offset += 2 + length;
  }
  return null;
}

function readWebpDimensions(data: Buffer): { width: number; height: number } | null {
  if (data.length < 30) return null;
  const chunk = data.subarray(12, 16).toString("ascii");
  if (chunk === "VP8X") {
    const width = 1 + data.readUIntLE(24, 3);
    const height = 1 + data.readUIntLE(27, 3);
    return { width, height };
  }
  if (chunk === "VP8 ") {
    if (data[23] !== 0x9d || data[24] !== 0x01 || data[25] !== 0x2a) return null;
    return { width: data.readUInt16LE(26) & 0x3fff, height: data.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === "VP8L") {
    if (data[20] !== 0x2f) return null;
    const b0 = data[21] as number;
    const b1 = data[22] as number;
    const b2 = data[23] as number;
    const b3 = data[24] as number;
    const width = 1 + (((b1 & 0x3f) << 8) | b0);
    const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
    return { width, height };
  }
  return null;
}
