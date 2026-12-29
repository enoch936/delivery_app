import { createHash, randomUUID } from "node:crypto";

export type CloudinaryResourceType = "image" | "video" | "raw";

export interface CloudinaryConfig {
  readonly cloudName: string;
  readonly apiKey: string;
  readonly apiSecret: string;
  readonly uploadPreset?: string | undefined;
  readonly folder: string;
}

export interface CloudinaryUploadResult {
  readonly url: string;
  readonly publicId: string;
  readonly resourceType: CloudinaryResourceType;
  readonly format: string | null;
  readonly bytes: number | null;
  readonly version: string | null;
  readonly width?: number | null;
  readonly height?: number | null;
  readonly thumbnailUrl?: string | null;
  readonly hlsUrl?: string | null;
}

export interface CloudinaryMediaVariants {
  readonly thumbnailUrl: string | null;
  readonly blurPlaceholderUrl: string | null;
  readonly cardUrl: string | null;
  readonly fullUrl: string | null;
  readonly hlsUrl: string | null;
}

export interface CloudinaryUploadInput {
  readonly data: Buffer;
  readonly contentType: string;
  readonly resourceType: CloudinaryResourceType;
  readonly folder?: string;
  readonly publicId?: string;
}

export interface CloudinaryDeliveryOptions {
  readonly width?: number;
  readonly quality?: "auto" | "auto:low" | number;
  readonly format?: "auto" | "jpg" | "webp";
  readonly blur?: number;
  readonly startSecond?: number;
  readonly version?: string | number | null;
}

export function readCloudinaryConfig(
  env: Readonly<Record<string, string | undefined>> = process.env
): CloudinaryConfig | null {
  const cloudName = env.CLOUDINARY_CLOUD_NAME?.trim();
  const apiKey = env.CLOUDINARY_API_KEY?.trim();
  const apiSecret = env.CLOUDINARY_API_SECRET?.trim();
  if (!cloudName && !apiKey && !apiSecret) return null;
  if (!cloudName || !apiKey || !apiSecret) {
    throw new Error("CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET must be set together.");
  }
  if (!/^[a-z0-9_-]+$/i.test(cloudName)) throw new Error("CLOUDINARY_CLOUD_NAME is invalid.");
  if (!/^[a-z0-9]+$/i.test(apiKey)) throw new Error("CLOUDINARY_API_KEY is invalid.");
  return {
    cloudName,
    apiKey,
    apiSecret,
    uploadPreset: env.CLOUDINARY_UPLOAD_PRESET?.trim() || undefined,
    folder: env.CLOUDINARY_FOLDER?.trim() || "delivery-media"
  };
}

export function resourceTypeForContentType(contentType: string): CloudinaryResourceType {
  if (contentType.startsWith("image/")) return "image";
  if (contentType.startsWith("video/") || contentType.startsWith("audio/")) return "video";
  return "raw";
}

export function signCloudinaryParams(
  params: Readonly<Record<string, string | number>>,
  apiSecret: string
): string {
  const canonical = Object.keys(params)
    .filter((key) => params[key] !== undefined && params[key] !== "")
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join("&");
  return createHash("sha1").update(`${canonical}${apiSecret}`).digest("hex");
}

export function cloudinaryDeliveryUrl(
  config: CloudinaryConfig,
  publicId: string,
  resourceType: CloudinaryResourceType,
  options: CloudinaryDeliveryOptions = {}
): string {
  const transforms = ["f_auto", "q_auto"];
  if (options.width !== undefined) {
    if (!Number.isInteger(options.width) || options.width < 1 || options.width > 4096) {
      throw new Error("Cloudinary width must be between 1 and 4096.");
    }
    transforms.push(`w_${options.width}`, "c_limit");
  }
  if (options.quality !== undefined && options.quality !== "auto") {
    transforms[1] = `q_${options.quality}`;
  }
  if (options.format !== undefined && options.format !== "auto") {
    transforms[0] = `f_${options.format}`;
  }
  if (options.blur !== undefined && Number.isInteger(options.blur) && options.blur > 0) {
    transforms.push(`e_blur:${options.blur}`);
  }
  if (options.startSecond !== undefined) transforms.push(`so_${options.startSecond}`);
  const rawVersion = options.version === undefined || options.version === null ? "" : String(options.version).trim();
  const versionSegment = /^\d+$/.test(rawVersion) ? `v${rawVersion}/` : "";
  const encodedId = publicId.split("/").map(encodeURIComponent).join("/");
  return `https://res.cloudinary.com/${encodeURIComponent(config.cloudName)}/${resourceType}/upload/${transforms.join(",")}/${versionSegment}${encodedId}`;
}

export function extractCloudinaryPublicId(
  url: string | null | undefined,
  config: CloudinaryConfig,
  resourceType: CloudinaryResourceType = "image"
): string | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== "res.cloudinary.com") return null;
  const prefix = `/${encodeURIComponent(config.cloudName)}/${resourceType}/upload/`;
  if (!parsed.pathname.startsWith(prefix)) return null;
  const remainder = parsed.pathname.slice(prefix.length);
  const parts = remainder.split("/").filter(Boolean);
  if (parts.length === 0) return null;
  // Drop optional transform segment(s) and optional v<digits> version segment.
  let index = 0;
  if (parts[index]?.includes("_") || parts[index]?.includes(",")) index += 1;
  if (parts[index] && /^v\d+$/.test(parts[index]!)) index += 1;
  const idParts = parts.slice(index);
  if (idParts.length === 0) return null;
  const decoded = idParts.map((part) => {
    try { return decodeURIComponent(part); } catch { return part; }
  }).join("/");
  return decoded.replace(/\.[a-z0-9]{2,5}$/i, "") || null;
}

export function cloudinaryVideoThumbnailUrl(
  config: CloudinaryConfig,
  publicId: string,
  width = 640
): string {
  return cloudinaryDeliveryUrl(config, publicId, "video", {
    width,
    format: "jpg",
    startSecond: 0
  });
}

export function cloudinaryVideoHlsUrl(
  config: CloudinaryConfig,
  publicId: string,
  version?: string | number | null
): string {
  const rawVersion = version === undefined || version === null ? "" : String(version).trim();
  const versionSegment = /^\d+$/.test(rawVersion) ? `v${rawVersion}/` : "";
  const encodedId = publicId.split("/").map(encodeURIComponent).join("/");
  return `https://res.cloudinary.com/${encodeURIComponent(config.cloudName)}/video/upload/sp_auto/${versionSegment}${encodedId}.m3u8`;
}

export function deriveCloudinaryMediaVariants(
  url: string | null | undefined,
  contentType: string
): CloudinaryMediaVariants {
  const normalizedType = contentType.toLowerCase();
  const isImage = normalizedType.startsWith("image/");
  const isVideo = normalizedType.startsWith("video/");
  const fallback: CloudinaryMediaVariants = {
    thumbnailUrl: isImage ? (url ?? null) : null,
    blurPlaceholderUrl: null,
    cardUrl: url ?? null,
    fullUrl: url ?? null,
    hlsUrl: null
  };
  if (!url || (!isImage && !isVideo)) return fallback;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return fallback;
  }
  if (parsed.hostname.toLowerCase() !== "res.cloudinary.com") return fallback;
  const match = /^\/([^/]+)\/(image|video)\/upload\/(.+)$/.exec(parsed.pathname);
  if (!match) return fallback;
  const cloud = match[1]!;
  const resource = match[2]!;
  const parts = match[3]!.split("/").filter(Boolean);
  let idx = 0;
  if (parts[idx] && (parts[idx]!.includes(",") || /^[a-z]{1,3}_[^/]+$/i.test(parts[idx]!))) {
    idx += 1;
  }
  const versionSegment = parts[idx] && /^v\d+$/.test(parts[idx]!) ? `${parts[idx]!}/` : "";
  if (versionSegment) idx += 1;
  const publicIdPath = parts.slice(idx).join("/");
  if (!publicIdPath) return fallback;
  const baseNoExt = publicIdPath.replace(/\.[a-z0-9]{2,5}$/i, "");
  const build = (transform: string, path: string) =>
    `https://res.cloudinary.com/${cloud}/${resource}/upload/${transform}/${versionSegment}${path}`;

  if (isVideo && resource === "video") {
    return {
      thumbnailUrl: build("f_jpg,q_auto,w_720,c_limit,so_0", `${baseNoExt}.jpg`),
      blurPlaceholderUrl: build("f_jpg,q_auto:low,w_32,c_limit,e_blur:600,so_0", `${baseNoExt}.jpg`),
      cardUrl: url,
      fullUrl: url,
      hlsUrl: build("sp_auto", `${baseNoExt}.m3u8`)
    };
  }
  return {
    thumbnailUrl: build("f_auto,q_auto,w_480,c_limit", publicIdPath),
    blurPlaceholderUrl: build("f_auto,q_auto:low,w_32,c_limit,e_blur:600", publicIdPath),
    cardUrl: build("f_auto,q_auto,w_720,c_limit", publicIdPath),
    fullUrl: build("f_auto,q_auto,w_1440,c_limit", publicIdPath),
    hlsUrl: null
  };
}

export function cloudinaryResponsiveSrcSet(
  config: CloudinaryConfig,
  publicId: string,
  resourceType: CloudinaryResourceType,
  widths: readonly number[] = [320, 640, 1080]
): string {
  return widths
    .map((width) => `${cloudinaryDeliveryUrl(config, publicId, resourceType, { width })} ${width}w`)
    .join(", ");
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class CloudinaryMediaClient {
  constructor(
    private readonly config: CloudinaryConfig,
    private readonly fetchImpl: FetchLike = (input, init) => fetch(input, init)
  ) {}

  get settings(): CloudinaryConfig {
    return this.config;
  }

  async upload(input: CloudinaryUploadInput): Promise<CloudinaryUploadResult> {
    if (!input.data.length) throw new Error("Cloudinary upload cannot be empty.");
    const resourceType = resourceTypeForContentType(input.contentType);
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const publicId = input.publicId ?? `${input.folder ?? this.config.folder}/${randomUUID()}`;
    const signed: Record<string, string> = {
      public_id: publicId,
      timestamp
    };
    if (input.folder ?? this.config.folder) signed.folder = input.folder ?? this.config.folder;
    if (this.config.uploadPreset) signed.upload_preset = this.config.uploadPreset;
    const signature = signCloudinaryParams(signed, this.config.apiSecret);

    const form = new FormData();
    form.set("file", new Blob([new Uint8Array(input.data)], { type: input.contentType }), "upload");
    form.set("api_key", this.config.apiKey);
    form.set("timestamp", timestamp);
    form.set("signature", signature);
    for (const [key, value] of Object.entries(signed)) form.set(key, value);

    const response = await this.fetchImpl(
      `https://api.cloudinary.com/v1_1/${encodeURIComponent(this.config.cloudName)}/${resourceType}/upload`,
      { method: "POST", body: form }
    );
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`Cloudinary upload failed (${response.status}): ${body.slice(0, 200)}`);
    }
    const payload = await response.json() as Record<string, unknown>;
    const secureUrl = typeof payload.secure_url === "string" ? payload.secure_url : null;
    const returnedPublicId = typeof payload.public_id === "string" ? payload.public_id : null;
    if (!secureUrl || !returnedPublicId) throw new Error("Cloudinary upload response did not include a secure URL and public id.");
    const version = payload.version === undefined || payload.version === null ? null : String(payload.version);
    const width = typeof payload.width === "number" && Number.isFinite(payload.width) && payload.width > 0 ? Math.round(payload.width) : null;
    const height = typeof payload.height === "number" && Number.isFinite(payload.height) && payload.height > 0 ? Math.round(payload.height) : null;
    return {
      url: cloudinaryDeliveryUrl(this.config, returnedPublicId, resourceType, version ? { version } : {}),
      publicId: returnedPublicId,
      resourceType,
      format: typeof payload.format === "string" ? payload.format : null,
      bytes: typeof payload.bytes === "number" ? payload.bytes : null,
      version,
      width,
      height,
      thumbnailUrl: resourceType === "video" ? cloudinaryVideoThumbnailUrl(this.config, returnedPublicId, 720) : cloudinaryDeliveryUrl(this.config, returnedPublicId, "image", { width: 480, version }),
      hlsUrl: resourceType === "video" ? cloudinaryVideoHlsUrl(this.config, returnedPublicId, version) : null
    };
  }

  async destroy(publicId: string, resourceType: CloudinaryResourceType): Promise<void> {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = signCloudinaryParams({ public_id: publicId, timestamp }, this.config.apiSecret);
    const form = new FormData();
    form.set("api_key", this.config.apiKey);
    form.set("public_id", publicId);
    form.set("timestamp", timestamp);
    form.set("signature", signature);
    const response = await this.fetchImpl(
      `https://api.cloudinary.com/v1_1/${encodeURIComponent(this.config.cloudName)}/${resourceType}/destroy`,
      { method: "POST", body: form }
    );
    if (!response.ok && response.status !== 404) {
      const body = await response.text().catch(() => "");
      throw new Error(`Cloudinary destroy failed (${response.status}): ${body.slice(0, 200)}`);
    }
  }

  async fetchAsset(url: string): Promise<{ buffer: Buffer; contentType: string | null }> {
    const response = await this.fetchImpl(url);
    if (!response.ok) throw new Error(`Cloudinary delivery failed (${response.status}).`);
    const contentType = response.headers.get("content-type")?.split(";")[0]?.trim() || null;
    return { buffer: Buffer.from(await response.arrayBuffer()), contentType };
  }

  async fetchBytes(url: string): Promise<Buffer> {
    return (await this.fetchAsset(url)).buffer;
  }
}


export async function destroyCloudinaryAssetByUrl(
  url: string | null | undefined,
  config: CloudinaryConfig | null = readCloudinaryConfig(),
  fetchImpl: (input: string, init?: RequestInit) => Promise<Response> = (input, init) => fetch(input, init)
): Promise<boolean> {
  if (!url || !config) return false;
  const imageId = extractCloudinaryPublicId(url, config, "image");
  const videoId = imageId ? null : extractCloudinaryPublicId(url, config, "video");
  const publicId = imageId ?? videoId;
  if (!publicId) return false;
  const client = new CloudinaryMediaClient(config, fetchImpl);
  await client.destroy(publicId, imageId ? "image" : "video");
  return true;
}
