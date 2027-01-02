import { createHash, randomUUID } from "node:crypto";
import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { DatabaseService } from "../../database/database.service.js";
import {
  CloudinaryMediaClient,
  type CloudinaryConfig,
  type CloudinaryResourceType,
  readCloudinaryConfig,
} from "../social/cloudinary-media.js";
import { MediaObjectNotFoundError, SocialMediaStorage } from "../social/social-media-storage.js";

export const CHAT_MEDIA_MAX_BYTES = 10 * 1024 * 1024; // 10 MiB (matches attachments.size_bytes CHECK)
export const CHAT_MEDIA_CHUNK_BYTES = 512 * 1024;
export const CHAT_MEDIA_MAX_CHUNKS = Math.ceil(CHAT_MEDIA_MAX_BYTES / CHAT_MEDIA_CHUNK_BYTES);

const EXT_MIME: Readonly<Record<string, string>> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  aac: "audio/aac",
  pdf: "application/pdf",
  txt: "text/plain",
  csv: "text/csv",
  json: "application/json",
  zip: "application/zip",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

const MIME_ALIASES: Readonly<Record<string, string>> = {
  "image/jpg": "image/jpeg",
  "audio/x-m4a": "audio/mp4",
  "audio/m4a": "audio/mp4",
  "audio/mp3": "audio/mpeg",
  "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav",
  "audio/x-ogg": "audio/ogg",
  "application/x-zip-compressed": "application/zip",
};

const ALLOWED_MIMES = new Set<string>(Object.values(EXT_MIME));
const ALLOWED_AUDIO_MIMES = new Set([
  "audio/mp4",
  "audio/mpeg",
  "audio/wav",
  "audio/ogg",
  "audio/webm",
  "audio/aac",
  "audio/x-aac",
]);

const DEFAULT_EXT: Readonly<Record<string, string>> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
  "audio/mp4": ".m4a",
  "audio/mpeg": ".mp3",
  "audio/wav": ".wav",
  "audio/ogg": ".ogg",
  "audio/webm": ".webm",
  "audio/aac": ".aac",
  "application/pdf": ".pdf",
  "text/plain": ".txt",
  "text/csv": ".csv",
  "application/json": ".json",
  "application/zip": ".zip",
  "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.ms-excel": ".xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "application/vnd.ms-powerpoint": ".ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
};

function extensionForUpload(fileName: string, contentType: string): string {
  const baseName = fileName.split(/[\\/]/).pop() ?? fileName;
  const dot = baseName.lastIndexOf(".");
  const ext = dot >= 0 ? baseName.slice(dot + 1).toLowerCase() : "";
  if (/^[a-z0-9]{1,5}$/.test(ext)) return `.${ext}`;
  return DEFAULT_EXT[contentType] ?? ".bin";
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function formatChatSizeMb(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

export function cleanChatMime(contentType: string | null | undefined): string {
  const raw = (contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  return MIME_ALIASES[raw] ?? raw;
}

export function resolveChatMediaType(
  fileName: string,
  contentType: string | null | undefined,
): { contentType: string; extension: string } {
  const baseName = fileName.split(/[\\/]/).pop() ?? fileName;
  const dot = baseName.lastIndexOf(".");
  const ext = dot >= 0 ? baseName.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, "") : "";
  const cleanMime = cleanChatMime(contentType);
  const allowedHint =
    "Allowed types: photos (JPG, PNG, WebP, GIF), videos (MP4, WebM, MOV), voice/audio (M4A, MP3, WAV, OGG, WebM, AAC), and documents (PDF, Word, Excel, PowerPoint, TXT, CSV, JSON, ZIP).";

  let resolved: string | null = null;
  if (ext === "webm") {
    resolved = cleanMime.startsWith("audio/") ? "audio/webm" : "video/webm";
  } else if (ext === "mp4" && cleanMime.startsWith("audio/")) {
    resolved = "audio/mp4";
  } else if (ext && EXT_MIME[ext]) {
    resolved = EXT_MIME[ext]!;
  } else if (ALLOWED_MIMES.has(cleanMime)) {
    resolved = cleanMime;
  } else if (ALLOWED_AUDIO_MIMES.has(cleanMime)) {
    resolved = cleanMime === "audio/x-aac" ? "audio/aac" : cleanMime;
  }

  if (!resolved) {
    const shown = ext ? `.${ext}` : cleanMime || "unknown";
    throw new BadRequestException(`Unsupported file type (${shown}). ${allowedHint}`);
  }

  const defaultExt = DEFAULT_EXT[resolved] ?? (ext ? `.${ext}` : ".bin");
  const safeExt = ext && ext.length <= 5 ? `.${ext}` : defaultExt;
  return { contentType: resolved, extension: safeExt };
}

export function chatMediaSignatureError(bytes: Buffer, contentType: string): string | null {
  const startsWith = (hex: string) => bytes.length >= hex.length / 2 && bytes.subarray(0, hex.length / 2).toString("hex").toUpperCase() === hex;
  switch (contentType) {
    case "image/jpeg":
      return startsWith("FFD8FF") ? null : "The file content is not a valid JPG image.";
    case "image/png":
      return startsWith("89504E470D0A1A0A") ? null : "The file content is not a valid PNG image.";
    case "image/gif":
      return bytes.length >= 4 && bytes.toString("ascii", 0, 4) === "GIF8" ? null : "The file content is not a valid GIF image.";
    case "image/webp":
      return bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP"
        ? null
        : "The file content is not a valid WebP image.";
    case "application/pdf":
      return bytes.length >= 5 && bytes.toString("latin1", 0, 5) === "%PDF-" ? null : "The file content is not a valid PDF document.";
    default:
      return null;
  }
}

export type ChatMediaRange = {
  partial: boolean;
  sizeBytes: number;
  totalBytes: number;
  start: number;
  end: number;
  contentRange: string | null;
  rangeNotSatisfiable: boolean;
};

export function parseChatMediaRange(range: string | undefined, totalBytes: number): ChatMediaRange {
  if (!range) {
    return {
      partial: false,
      sizeBytes: totalBytes,
      totalBytes,
      start: 0,
      end: Math.max(0, totalBytes - 1),
      contentRange: null,
      rangeNotSatisfiable: false,
    };
  }
  const invalid = (): ChatMediaRange => ({
    partial: false,
    sizeBytes: 0,
    totalBytes,
    start: 0,
    end: 0,
    contentRange: null,
    rangeNotSatisfiable: true,
  });
  const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (!match || range.includes(",") || totalBytes < 1) return invalid();
  const first = match[1] ?? "";
  const last = match[2] ?? "";
  const start = first ? Number(first) : Math.max(totalBytes - Number(last), 0);
  let end = last && first ? Number(last) : totalBytes - 1;
  if (!first && !last) return invalid();
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= totalBytes || end < start) return invalid();
  end = Math.min(end, totalBytes - 1);
  return {
    partial: true,
    sizeBytes: end - start + 1,
    totalBytes,
    start,
    end,
    contentRange: `bytes ${start}-${end}/${totalBytes}`,
    rangeNotSatisfiable: false,
  };
}

export function isChatUploadUuid(value: string): boolean {
  return UUID_RE.test(value);
}

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS public.chat_media_uploads (
     id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
     owner_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
     file_name text NOT NULL,
     content_type text NOT NULL,
     size_bytes integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10485760),
     checksum_sha256 text,
     status text NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'ready', 'aborted')),
     provider text CHECK (provider IN ('s3', 'cloudinary', 'local')),
     object_key text,
     resource_type text,
     url text,
     created_at timestamptz NOT NULL DEFAULT now(),
     completed_at timestamptz,
     expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours')
   )`,
  `CREATE TABLE IF NOT EXISTS public.chat_media_upload_chunks (
     upload_id uuid NOT NULL REFERENCES public.chat_media_uploads(id) ON DELETE CASCADE,
     chunk_index integer NOT NULL CHECK (chunk_index >= 0),
     data bytea NOT NULL,
     sha256 text NOT NULL,
     PRIMARY KEY (upload_id, chunk_index)
   )`,
  `CREATE INDEX IF NOT EXISTS chat_media_uploads_owner_idx ON public.chat_media_uploads (owner_user_id, status)`,
  `CREATE INDEX IF NOT EXISTS chat_media_uploads_expires_idx ON public.chat_media_uploads (expires_at) WHERE status = 'uploading'`,
];

const schemaPromises = new WeakMap<object, Promise<void>>();

export function ensureChatMediaTables(database: DatabaseService): Promise<void> {
  const existing = schemaPromises.get(database);
  if (existing) return existing;
  const pending = (async () => {
    for (const sql of SCHEMA_STATEMENTS) await database.query(sql);
  })().catch((error) => {
    schemaPromises.delete(database);
    throw error;
  });
  schemaPromises.set(database, pending);
  return pending;
}

type UploadRow = {
  id: string;
  owner_user_id: string;
  file_name: string;
  content_type: string;
  size_bytes: number;
  checksum_sha256: string | null;
  status: string;
  provider: string | null;
  object_key: string | null;
  url: string | null;
  resource_type: string | null;
};

export type StoredChatTarget = {
  provider: "s3" | "local" | "cloudinary";
  objectKey: string | null;
  url: string | null;
  resourceType: string | null;
};

export class ChatMediaService {
  private readonly storage: SocialMediaStorage;
  private cloudinaryResolved = false;
  private cloudinaryClient: CloudinaryMediaClient | null = null;
  private cloudinaryConfig: CloudinaryConfig | null = null;
  private cloudinaryError: string | null = null;

  constructor(private readonly database: DatabaseService, storage?: SocialMediaStorage) {
    this.storage = storage ?? new SocialMediaStorage();
  }

  async ensureSchema(): Promise<void> {
    return ensureChatMediaTables(this.database);
  }

  private cloudinary(): { client: CloudinaryMediaClient | null; config: CloudinaryConfig | null } {
    if (!this.cloudinaryResolved) {
      this.cloudinaryResolved = true;
      try {
        this.cloudinaryConfig = readCloudinaryConfig();
        this.cloudinaryClient = this.cloudinaryConfig ? new CloudinaryMediaClient(this.cloudinaryConfig) : null;
      } catch (error) {
        this.cloudinaryError = error instanceof Error ? error.message : String(error);
      }
    }
    return { client: this.cloudinaryClient, config: this.cloudinaryConfig };
  }

  async startUpload(
    userId: string,
    input: { fileName: string; contentType?: string; sizeBytes: number; checksumSha256?: string },
  ) {
    await this.ensureSchema();
    const cleanName = input.fileName.replace(/[\r\n"]/g, "_").trim().slice(0, 255) || "attachment";
    const size = Number(input.sizeBytes);
    if (!Number.isInteger(size) || size <= 0) {
      throw new BadRequestException(`"${cleanName}" is empty. Choose a non-empty file.`);
    }
    if (size > CHAT_MEDIA_MAX_BYTES) {
      throw new BadRequestException(
        `"${cleanName}" is ${formatChatSizeMb(size)} MB. Chat attachments must be 10 MB or smaller.`,
      );
    }
    const type = resolveChatMediaType(cleanName, input.contentType);
    const checksum = input.checksumSha256?.trim().toLowerCase() || null;
    if (checksum && !/^[a-f0-9]{64}$/.test(checksum)) {
      throw new BadRequestException("The upload checksum is invalid. Please retry the upload.");
    }

    // Only unfinished uploads expire; completed ('ready') chat files are durable and never TTL-cleaned.
    await this.database.query(
      "DELETE FROM chat_media_uploads WHERE status IN ('uploading', 'aborted') AND created_at < now() - interval '24 hours'",
    );
    const active = await this.database.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM chat_media_uploads WHERE owner_user_id = $1 AND status = 'uploading'",
      [userId],
    );
    if (Number(active.rows[0]?.count ?? "0") >= 30) {
      throw new HttpException("You have too many unfinished uploads. Wait a moment or retry an upload.", 429);
    }

    const inserted = await this.database.query<{ id: string; created_at: Date }>(
      `INSERT INTO chat_media_uploads (owner_user_id, file_name, content_type, size_bytes, checksum_sha256, expires_at)
       VALUES ($1,$2,$3,$4,$5, now() + interval '24 hours') RETURNING id, created_at`,
      [userId, cleanName, type.contentType, size, checksum],
    );
    const id = inserted.rows[0]!.id;
    return {
      uploadId: id,
      chunkSizeBytes: CHAT_MEDIA_CHUNK_BYTES,
      sizeBytes: size,
      contentType: type.contentType,
      fileName: cleanName,
      url: `/v1/conversations/media/${id}`,
    };
  }

  async uploadChunk(
    userId: string,
    uploadId: string,
    chunkIndex: number,
    input: { dataBase64: string; checksumSha256?: string },
  ) {
    await this.ensureSchema();
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= CHAT_MEDIA_MAX_CHUNKS) {
      throw new BadRequestException(`Invalid chunk number (${chunkIndex}).`);
    }
    const row = await this.getOwnedUpload(uploadId, userId);
    if (row.status === "ready") {
      return { uploaded: true, alreadyCompleted: true, chunkIndex, uploadId };
    }
    if (row.status !== "uploading") {
      throw new BadRequestException("This upload session is closed. Please start a new upload.");
    }

    const compactBase64 = input.dataBase64.replace(/\s+/g, "");
    if (!compactBase64 || !/^[A-Za-z0-9+/]*={0,2}$/.test(compactBase64) || compactBase64.length % 4 !== 0) {
      throw new BadRequestException("The upload chunk encoding is invalid. Please retry the upload.");
    }
    const data = Buffer.from(compactBase64, "base64");
    const total = Number(row.size_bytes);
    const expectedChunks = Math.ceil(total / CHAT_MEDIA_CHUNK_BYTES);
    const offset = chunkIndex * CHAT_MEDIA_CHUNK_BYTES;
    if (chunkIndex >= expectedChunks || data.length === 0 || offset + data.length > total) {
      throw new BadRequestException(
        `Chunk ${chunkIndex + 1} does not fit the expected file size (${total} bytes).`,
      );
    }
    if (chunkIndex < expectedChunks - 1 && data.length !== CHAT_MEDIA_CHUNK_BYTES) {
      throw new BadRequestException(
        `Chunk ${chunkIndex + 1} is incomplete (${data.length} of ${CHAT_MEDIA_CHUNK_BYTES} bytes). Please retry it.`,
      );
    }
    if (data.length > CHAT_MEDIA_CHUNK_BYTES) {
      throw new BadRequestException(`Chunk ${chunkIndex + 1} is too large.`);
    }
    const digest = createHash("sha256").update(data).digest("hex");
    const expectedChunkHash = input.checksumSha256?.trim().toLowerCase();
    if (expectedChunkHash && expectedChunkHash !== digest) {
      throw new BadRequestException(`Chunk ${chunkIndex + 1} failed its checksum check. Please retry this part.`);
    }

    await this.database.query(
      `INSERT INTO chat_media_upload_chunks (upload_id, chunk_index, data, sha256)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (upload_id, chunk_index) DO UPDATE SET data = EXCLUDED.data, sha256 = EXCLUDED.sha256`,
      [uploadId, chunkIndex, data, digest],
    );
    const received = await this.database.query<{ received: string }>(
      "SELECT COALESCE(sum(octet_length(data)), 0)::text AS received FROM chat_media_upload_chunks WHERE upload_id = $1",
      [uploadId],
    );
    return {
      uploaded: true,
      chunkIndex,
      uploadId,
      receivedBytes: Number(received.rows[0]?.received ?? data.length),
      sizeBytes: total,
    };
  }

  async completeUpload(userId: string, uploadId: string) {
    await this.ensureSchema();
    const row = await this.getOwnedUpload(uploadId, userId);
    if (row.status === "ready") return this.completedResponse(row);

    const total = Number(row.size_bytes);
    const expectedChunks = Math.ceil(total / CHAT_MEDIA_CHUNK_BYTES);
    const chunkRows = await this.database.query<{ chunk_index: number; data: Buffer }>(
      "SELECT chunk_index, data FROM chat_media_upload_chunks WHERE upload_id = $1 ORDER BY chunk_index ASC",
      [uploadId],
    );
    const receivedBytes = chunkRows.rows.reduce((sum, r) => sum + r.data.length, 0);
    const contiguous = chunkRows.rows.length === expectedChunks && chunkRows.rows.every((r, idx) => Number(r.chunk_index) === idx);
    if (!contiguous || receivedBytes !== total) {
      throw new BadRequestException(
        `"${row.file_name}" upload is incomplete (${receivedBytes} of ${total} bytes received). Please retry uploading it.`,
      );
    }

    const full = Buffer.concat(chunkRows.rows.map((r) => Buffer.from(r.data)));
    if (row.checksum_sha256 && createHash("sha256").update(full).digest("hex") !== row.checksum_sha256) {
      throw new BadRequestException(`"${row.file_name}" failed its integrity check. Please retry the upload.`);
    }
    const signatureError = chatMediaSignatureError(full, row.content_type);
    if (signatureError) throw new BadRequestException(signatureError);

    const stored = await this.storeBuffer(uploadId, userId, row, full);
    await this.database.withTransaction(async (client) => {
      await client.query(
        `UPDATE chat_media_uploads
         SET status = 'ready', provider = $2, object_key = $3, url = $4, resource_type = $5, completed_at = now(), expires_at = now() + interval '100 years'
         WHERE id = $1`,
        [uploadId, stored.provider, stored.objectKey, stored.url, stored.resourceType],
      );
      await client.query("DELETE FROM chat_media_upload_chunks WHERE upload_id = $1", [uploadId]);
    });

    return {
      uploadId,
      contentType: row.content_type,
      sizeBytes: total,
      fileName: row.file_name,
      url: `/v1/conversations/media/${uploadId}`,
    };
  }

  async abortUpload(userId: string, uploadId: string) {
    await this.ensureSchema();
    await this.database.query(
      "DELETE FROM chat_media_uploads WHERE id = $1 AND owner_user_id = $2 AND status <> 'ready'",
      [uploadId, userId],
    );
    return { aborted: true };
  }

  async prepareDownload(userId: string, uploadId: string, range: string | undefined) {
    await this.ensureSchema();
    const result = await this.database.query<UploadRow>(
      "SELECT * FROM chat_media_uploads WHERE id = $1 AND status = 'ready'",
      [uploadId],
    );
    const media = result.rows[0];
    if (!media) throw new NotFoundException("Attachment not found or upload is not complete.");

    if (media.owner_user_id !== userId) {
      const access = await this.database.query(
        `SELECT 1
         FROM attachments a
         JOIN messages m ON m.id = a.message_id
         JOIN conversation_members cm ON cm.conversation_id = m.conversation_id
         WHERE a.storage_key = $1 AND cm.user_id = $2
         LIMIT 1`,
        [uploadId, userId],
      );
      if ((access.rowCount ?? 0) === 0) {
        throw new ForbiddenException("You do not have access to this attachment.");
      }
    }

    const body = await this.loadBytes(media);
    const rangeSpec = parseChatMediaRange(range, body.byteLength);
    const slice = rangeSpec.partial ? body.subarray(rangeSpec.start, rangeSpec.end + 1) : rangeSpec.rangeNotSatisfiable ? Buffer.alloc(0) : body;
    return {
      fileName: media.file_name,
      contentType: media.content_type,
      body: slice,
      sizeBytes: rangeSpec.sizeBytes,
      totalBytes: rangeSpec.totalBytes,
      partial: rangeSpec.partial,
      contentRange: rangeSpec.contentRange,
      rangeNotSatisfiable: rangeSpec.rangeNotSatisfiable,
    };
  }

  private completedResponse(row: UploadRow) {
    return {
      uploadId: row.id,
      contentType: row.content_type,
      sizeBytes: Number(row.size_bytes),
      fileName: row.file_name,
      url: `/v1/conversations/media/${row.id}`,
    };
  }

  private async getOwnedUpload(uploadId: string, userId: string): Promise<UploadRow> {
    const result = await this.database.query<UploadRow>(
      "SELECT * FROM chat_media_uploads WHERE id = $1 AND owner_user_id = $2",
      [uploadId, userId],
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Upload session not found. Please start the upload again.");
    return row;
  }

  private async storeBuffer(uploadId: string, userId: string, row: UploadRow, full: Buffer): Promise<StoredChatTarget> {
    const errors: string[] = [];
    const ext = extensionForUpload(row.file_name, row.content_type);
    if (this.storage.storageMode === "s3") {
      const objectKey = `chat-media/${userId}/${uploadId}${ext}`;
      try {
        await this.storage.put(objectKey, full, row.content_type);
        return { provider: "s3", objectKey, url: null, resourceType: null };
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }

    const { client, config } = this.cloudinary();
    if (client && config) {
      const resourceType: CloudinaryResourceType = row.content_type.startsWith("image/")
        ? "image"
        : row.content_type.startsWith("audio/") || row.content_type.startsWith("video/")
          ? "video"
          : "raw";
      // For raw assets Cloudinary's public_id carries the extension; folder is passed separately.
      const publicId = resourceType === "raw" ? `${randomUUID()}${ext}` : randomUUID();
      try {
        const result = await client.upload({
          data: full,
          contentType: row.content_type,
          resourceType,
          folder: "chat-attachments",
          publicId,
        });
        const versionPart = result.version && /^\d+$/.test(result.version) ? `v${result.version}/` : "";
        const encodedId = result.publicId.split("/").map(encodeURIComponent).join("/");
        const suffix = resourceType === "raw" ? "" : result.format ? `.${result.format.replace(/[^a-z0-9]/gi, "")}` : ext;
        const url = `https://res.cloudinary.com/${encodeURIComponent(config.cloudName)}/${resourceType}/upload/${versionPart}${encodedId}${suffix}`;
        return { provider: "cloudinary", objectKey: result.publicId, url, resourceType };
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }

    if (this.storage.storageMode === "local") {
      const objectKey = `chat-media/${userId}/${uploadId}${ext}`;
      try {
        await this.storage.put(objectKey, full, row.content_type);
        return { provider: "local", objectKey, url: null, resourceType: null };
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }

    const reason = errors[0] ?? this.cloudinaryError ?? "No durable storage (S3 or Cloudinary) is configured.";
    throw new ServiceUnavailableException(`Chat file storage is unavailable: ${reason.slice(0, 180)}`);
  }

  private async loadBytes(media: UploadRow): Promise<Buffer> {
    try {
      if (media.provider === "cloudinary") {
        if (!media.url || !media.url.startsWith("https://")) throw new Error("Missing media URL.");
        const response = await fetch(media.url, { signal: AbortSignal.timeout(30_000) });
        if (!response.ok) throw new Error(`Storage download returned ${response.status}.`);
        return Buffer.from(await response.arrayBuffer());
      }
      if (media.provider === "s3" || media.provider === "local") {
        if (!media.object_key) throw new Error("Missing storage object key.");
        return await this.storage.get(media.object_key);
      }
      throw new Error(`Unknown storage provider "${media.provider ?? ""}".`);
    } catch (error) {
      if (error instanceof MediaObjectNotFoundError || error instanceof NotFoundException) {
        throw new NotFoundException("The attachment file is missing from storage.");
      }
      throw new BadGatewayException("Could not load the attachment from storage. Please try again.");
    }
  }
}

/** Validates chat attachments before they are linked to a message; keeps metadata authoritative for chat uploads. */
export async function sanitizeChatAttachmentsForSend(
  database: DatabaseService,
  userId: string,
  attachments: readonly { storageKey: string; contentType: string; sizeBytes: number; fileName?: string | null }[],
): Promise<{ storageKey: string; contentType: string; sizeBytes: number; fileName: string | null }[]> {
  const clean = attachments
    .filter((a) => a && typeof a.storageKey === "string" && a.storageKey.trim().length > 0)
    .slice(0, 10)
    .map((a) => ({
      storageKey: a.storageKey.trim().slice(0, 500),
      contentType: (a.contentType || "application/octet-stream").split(";")[0]!.trim().toLowerCase().slice(0, 120) || "application/octet-stream",
      sizeBytes: Number(a.sizeBytes),
      fileName: (a.fileName ?? null)?.toString().trim().slice(0, 255) || null,
    }));
  for (const a of clean) {
    if (!Number.isFinite(a.sizeBytes) || a.sizeBytes < 1 || a.sizeBytes > CHAT_MEDIA_MAX_BYTES) {
      throw new BadRequestException(`"${a.fileName ?? "Attachment"}" must be between 1 byte and 10 MB.`);
    }
  }
  const uploadIds = clean.map((a) => a.storageKey).filter(isChatUploadUuid);
  if (uploadIds.length === 0) return clean;

  await ensureChatMediaTables(database);
  const found = await database.query<{
    id: string;
    owner_user_id: string;
    file_name: string;
    content_type: string;
    size_bytes: number;
    status: string;
  }>("SELECT id::text AS id, owner_user_id, file_name, content_type, size_bytes, status FROM chat_media_uploads WHERE id = ANY($1::uuid[])", [uploadIds]);
  const byId = new Map(found.rows.map((row) => [row.id.toLowerCase(), row]));
  return clean.map((a) => {
    if (!isChatUploadUuid(a.storageKey)) return a;
    const row = byId.get(a.storageKey.toLowerCase());
    if (!row || row.status !== "ready") {
      throw new BadRequestException("Attachment upload is not complete. Please retry sending the file.");
    }
    if (row.owner_user_id !== userId) {
      throw new ForbiddenException("You can only attach files that you uploaded.");
    }
    return {
      storageKey: a.storageKey,
      contentType: row.content_type,
      sizeBytes: Number(row.size_bytes),
      fileName: row.file_name,
    };
  });
}
