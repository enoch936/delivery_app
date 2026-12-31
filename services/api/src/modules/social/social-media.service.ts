import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, Optional, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import type { PoolClient, QueryResult, QueryResultRow } from "pg";
import { AuditService } from "../../common/audit.service.js";
import { DatabaseService } from "../../database/database.service.js";
import { inspectRasterImage, MAX_AVATAR_EDGE, MAX_AVATAR_PIXELS } from "../users/avatar-image.js";
import { encodeWebp } from "../../common/image-optimizer.js";
import { SocialService } from "./social.service.js";
import { MediaObjectNotFoundError, SocialMediaStorage } from "./social-media-storage.js";
import {
  CloudinaryMediaClient,
  cloudinaryDeliveryUrl,
  readCloudinaryConfig,
  resourceTypeForContentType,
  type CloudinaryResourceType
} from "./cloudinary-media.js";

const CHUNK_BYTES = 512 * 1024;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_VIDEO_BYTES = 25 * 1024 * 1024;
const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const MAX_ACTIVE_UPLOADS = 5;
const TYPES = new Map<string, { extension: string; maxBytes: number }>([
  ["image/jpeg", { extension: "jpg", maxBytes: MAX_IMAGE_BYTES }],
  ["image/png", { extension: "png", maxBytes: MAX_IMAGE_BYTES }],
  ["image/webp", { extension: "webp", maxBytes: MAX_IMAGE_BYTES }],
  ["video/mp4", { extension: "mp4", maxBytes: MAX_VIDEO_BYTES }],
  ["video/webm", { extension: "webm", maxBytes: MAX_VIDEO_BYTES }],
  ["audio/mpeg", { extension: "mp3", maxBytes: MAX_AUDIO_BYTES }],
  ["audio/mp4", { extension: "m4a", maxBytes: MAX_AUDIO_BYTES }],
  ["audio/ogg", { extension: "ogg", maxBytes: MAX_AUDIO_BYTES }],
  ["audio/wav", { extension: "wav", maxBytes: MAX_AUDIO_BYTES }],
  ["audio/webm", { extension: "webm", maxBytes: MAX_AUDIO_BYTES }]
]);

type Query = <T extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]) => Promise<QueryResult<T>>;
const asQuery = (executor: Pick<PoolClient, "query">): Query => executor.query.bind(executor) as Query;
const PUBLIC_POST_MEDIA_ELIGIBILITY = `EXISTS (
  SELECT 1 FROM social_post_media pm JOIN social_posts p ON p.id=pm.post_id
  LEFT JOIN social_profiles sp ON sp.user_id=p.author_user_id
  LEFT JOIN merchants m ON m.id=p.author_merchant_id
  LEFT JOIN social_merchant_profiles mp ON mp.merchant_id=p.author_merchant_id
  LEFT JOIN business_accounts ba ON ba.id=p.author_business_account_id
  LEFT JOIN social_business_profiles bp ON bp.business_account_id=p.author_business_account_id
  LEFT JOIN social_communities c ON c.id=p.community_id
  WHERE pm.upload_id=u.id AND p.visibility='public' AND p.is_hidden=false
    AND (p.author_merchant_id IS NULL OR (m.status='active' AND COALESCE(mp.visibility,'public')='public'))
    AND (p.author_business_account_id IS NULL OR (ba.status='active' AND COALESCE(bp.visibility,'public')='public'))
    AND (p.author_merchant_id IS NOT NULL OR p.author_business_account_id IS NOT NULL OR COALESCE(sp.visibility,'public')='public')
    AND (p.community_id IS NULL OR c.visibility='public')
)`;

@Injectable()
export class SocialMediaService implements OnModuleInit, OnModuleDestroy {
  private cleanupTimer: NodeJS.Timeout | undefined;

  private readonly cloudinary: CloudinaryMediaClient | null;

  constructor(
    private readonly database: DatabaseService,
    private readonly audit: AuditService,
    private readonly social: SocialService,
    private readonly storage: SocialMediaStorage = new SocialMediaStorage(),
    @Optional() @Inject("CLOUDINARY_MEDIA_CLIENT") cloudinary?: CloudinaryMediaClient | null
  ) {
    const config = readCloudinaryConfig();
    this.cloudinary = cloudinary === undefined
      ? (config ? new CloudinaryMediaClient(config) : null)
      : cloudinary;
  }

  onModuleInit() {
    this.cleanupTimer = setInterval(() => { void this.cleanupExpiredUploads(); }, 60 * 60 * 1000);
    this.cleanupTimer.unref();
    void this.cleanupExpiredUploads();
  }

  onModuleDestroy() {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
  }

  async attachToParcel(client: PoolClient, ownerUserId: string, parcelRequestId: string, uploadIds: readonly string[]) {
    if (uploadIds.length > 3 || new Set(uploadIds).size !== uploadIds.length) throw new BadRequestException("Attach up to three unique package photos.");
    if (uploadIds.length === 0) return [];
    const query = asQuery(client);
    const result = await query<{ id: string; content_type: string }>(
      `SELECT id, content_type FROM social_media_uploads
       WHERE id = ANY($1::uuid[]) AND owner_user_id = $2 AND status = 'ready'
       ORDER BY id FOR UPDATE`, [uploadIds, ownerUserId]
    );
    if (result.rows.length !== uploadIds.length) throw new ForbiddenException("One or more package photos are invalid or no longer available.");
    if (result.rows.some((row) => !row.content_type.startsWith("image/"))) throw new BadRequestException("Package attachments must be images.");
    for (let sortOrder = 0; sortOrder < uploadIds.length; sortOrder++) {
      const uploadId = uploadIds[sortOrder]!;
      await query("INSERT INTO parcel_request_media (parcel_request_id, upload_id, sort_order) VALUES ($1,$2,$3)", [parcelRequestId, uploadId, sortOrder]);
      const updated = await query("UPDATE social_media_uploads SET status = 'attached' WHERE id = $1 AND owner_user_id = $2 AND status = 'ready' RETURNING id", [uploadId, ownerUserId]);
      if (!updated.rows[0]) throw new ConflictException("A package photo was already attached to another request.");
    }
    return uploadIds.map((uploadId, sortOrder) => ({ uploadId, sortOrder }));
  }

  async listParcelMedia(userId: string, parcelRequestId: string) {
    const result = await this.database.query<{ upload_id: string; content_type: string; size_bytes: number; sort_order: number; media_url: string | null }>(
      `SELECT prm.upload_id, smu.content_type, smu.size_bytes, prm.sort_order, smu.media_url
       FROM parcel_request_media prm JOIN social_media_uploads smu ON smu.id = prm.upload_id AND smu.status = 'attached'
       JOIN parcel_requests pr ON pr.id = prm.parcel_request_id
       WHERE prm.parcel_request_id = $1 AND (pr.requester_user_id = $2 OR pr.assigned_courier_user_id = $2)
       ORDER BY prm.sort_order`, [parcelRequestId, userId]
    );
    return result.rows.map((row) => ({ uploadId: row.upload_id, contentType: row.content_type, sizeBytes: Number(row.size_bytes), sortOrder: row.sort_order, url: row.media_url ?? `/v1/parcel-requests/${parcelRequestId}/media/${row.upload_id}` }));
  }

  async downloadParcelMedia(userId: string, parcelRequestId: string, uploadId: string) {
    const result = await this.database.query<{ storage_key: string; content_type: string; file_name: string; size_bytes: number; media_url: string | null; media_type: string | null }>(
      `SELECT smu.storage_key, smu.content_type, smu.file_name, smu.size_bytes, smu.media_url, smu.media_type
       FROM parcel_request_media prm JOIN social_media_uploads smu ON smu.id = prm.upload_id AND smu.status = 'attached'
       JOIN parcel_requests pr ON pr.id = prm.parcel_request_id
       WHERE prm.parcel_request_id = $1 AND prm.upload_id = $2
         AND (pr.requester_user_id = $3 OR pr.assigned_courier_user_id = $3)`, [parcelRequestId, uploadId, userId]
    );
    const media = result.rows[0];
    if (!media) throw new NotFoundException("Parcel photo not found.");
    return { body: await this.readMedia(media.storage_key, "Parcel photo not found.", media.media_url, media.media_type), contentType: media.content_type, fileName: media.file_name, sizeBytes: Number(media.size_bytes) };
  }

  async startUpload(userId: string, input: Readonly<{ fileName: string; contentType: string; sizeBytes: number; checksumSha256: string }>, requestId: string | null) {
    const contentType = input.contentType.trim().toLowerCase();
    const type = TYPES.get(contentType);
    if (!type) throw new BadRequestException("Use a JPEG, PNG, WebP image, MP4/WebM video, or supported audio clip.");
    if (!Number.isSafeInteger(input.sizeBytes) || input.sizeBytes < 1 || input.sizeBytes > type.maxBytes) {
      throw new BadRequestException(`File must be between 1 byte and ${Math.floor(type.maxBytes / 1024 / 1024)} MB.`);
    }
    if (!/^[a-f0-9]{64}$/i.test(input.checksumSha256)) throw new BadRequestException("A valid SHA-256 checksum is required.");
    const fileName = this.sanitizeFileName(input.fileName, type.extension);
    const totalChunks = Math.ceil(input.sizeBytes / CHUNK_BYTES);
    const { row } = await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      // Serialize per-owner quota checks so concurrent requests cannot reserve
      // more uploads or disk space than the configured limits.
      await query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`social-media-upload:${userId}`]);
      const active = await query<{ count: string; bytes: string }>(
        `SELECT count(*)::text AS count,COALESCE(sum(size_bytes),0)::text AS bytes FROM social_media_uploads
         WHERE owner_user_id=$1 AND status IN ('uploading','ready') AND expires_at>now()`, [userId]
      );
      if (Number(active.rows[0]?.count ?? 0) >= MAX_ACTIVE_UPLOADS || Number(active.rows[0]?.bytes ?? 0) + input.sizeBytes > MAX_VIDEO_BYTES * 2) {
        throw new ConflictException("Finish or discard your existing uploads before adding more media.");
      }
      const expired = await query<{ id: string }>(
        `SELECT id FROM social_media_uploads
         WHERE owner_user_id=$1 AND status IN ('uploading','ready') AND expires_at<=now()
         ORDER BY created_at FOR UPDATE`, [userId]
      );
      if (expired.rows.length > 0) {
        const expiredIds = expired.rows.map((entry) => entry.id);
        for (const expiredId of expiredIds) await this.storage.deletePrefix(expiredId);
        await query("UPDATE social_media_uploads SET status='expired',storage_key=NULL WHERE id=ANY($1::uuid[])", [expiredIds]);
        await query("DELETE FROM social_media_upload_chunks WHERE upload_id=ANY($1::uuid[])", [expiredIds]);
      }
      const result = await query<{ id: string; expires_at: Date }>(
        `INSERT INTO social_media_uploads (owner_user_id,file_name,content_type,size_bytes,checksum_sha256,total_chunks)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,expires_at`,
        [userId,fileName,contentType,input.sizeBytes,input.checksumSha256.toLowerCase(),totalChunks]
      );
      const row = result.rows[0];
      if (!row) throw new Error("Media upload could not be started.");
      await this.audit.record({ actorUserId: userId, action: "social.media_upload_started", entityType: "social_media_upload", entityId: row.id, requestId, metadata: { contentType, sizeBytes: input.sizeBytes, chunkCount: totalChunks } }, client);
      return { row };
    });
    if (!row) throw new Error("Media upload could not be started.");
    return { uploadId: row.id, chunkSizeBytes: CHUNK_BYTES, totalChunks, expiresAt: row.expires_at.toISOString() };
  }

  async uploadChunk(userId: string, uploadId: string, chunkIndex: number, dataBase64: string, checksumSha256: string) {
    if (!Number.isSafeInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= 64) throw new BadRequestException("Chunk number is invalid.");
    if (!/^[a-f0-9]{64}$/i.test(checksumSha256)) throw new BadRequestException("A valid chunk SHA-256 checksum is required.");
    if (dataBase64.length > Math.ceil(CHUNK_BYTES / 3) * 4 + 8 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(dataBase64)) {
      throw new BadRequestException("Chunk data is not valid base64 or exceeds the chunk limit.");
    }
    const bytes = Buffer.from(dataBase64, "base64");
    if (bytes.toString("base64") !== dataBase64 || bytes.length < 1 || bytes.length > CHUNK_BYTES) throw new BadRequestException("Chunk data is invalid.");
    const checksum = createHash("sha256").update(bytes).digest("hex");
    if (checksum !== checksumSha256.toLowerCase()) throw new BadRequestException("Chunk checksum does not match its contents.");
    const storageKey = `${uploadId}/chunks/${chunkIndex}.part`;
    let wroteObject = false;
    try {
      return await this.database.withTransaction(async (client) => {
        const query = asQuery(client);
        const uploadResult = await query<{ id: string; size_bytes: number; total_chunks: number; status: string; expires_at: Date }>(
          "SELECT id,size_bytes,total_chunks,status,expires_at FROM social_media_uploads WHERE id=$1 AND owner_user_id=$2 FOR UPDATE", [uploadId,userId]
        );
        const upload = uploadResult.rows[0];
        if (!upload || upload.expires_at <= new Date()) throw new NotFoundException("Upload not found or expired.");
        if (upload.status !== "uploading") throw new ConflictException("This upload no longer accepts chunks.");
        if (chunkIndex >= upload.total_chunks) throw new BadRequestException("Chunk number is outside this upload.");
        const expectedBytes = chunkIndex === upload.total_chunks - 1 ? upload.size_bytes - CHUNK_BYTES * (upload.total_chunks - 1) : CHUNK_BYTES;
        if (bytes.length !== expectedBytes) throw new BadRequestException("Chunk size does not match the upload manifest.");
        const existing = await query<{ checksum_sha256: string; size_bytes: number }>("SELECT checksum_sha256,size_bytes FROM social_media_upload_chunks WHERE upload_id=$1 AND chunk_index=$2", [uploadId,chunkIndex]);
        if (existing.rows[0]) {
          if (existing.rows[0].checksum_sha256.trim() === checksum && Number(existing.rows[0].size_bytes) === bytes.length) return { uploadId, chunkIndex, accepted: true, replayed: true };
          throw new ConflictException("A different chunk already occupies this position.");
        }
        await this.storage.put(storageKey, bytes);
        wroteObject = true;
        await query("INSERT INTO social_media_upload_chunks (upload_id,chunk_index,size_bytes,checksum_sha256,storage_key) VALUES ($1,$2,$3,$4,$5)", [uploadId,chunkIndex,bytes.length,checksum,storageKey]);
        return { uploadId, chunkIndex, accepted: true, replayed: false };
      });
    } catch (error) {
      if (wroteObject) await this.storage.delete(storageKey).catch(() => undefined);
      throw error;
    }
  }

  async completeUpload(userId: string, uploadId: string, requestId: string | null) {
    let finalizedKey: string | null = null;
    let finalizedContentType: string | null = null;
    let chunkKeys: string[] = [];
    let result: Awaited<ReturnType<SocialMediaService["completeUploadTransaction"]>>;
    try {
      result = await this.completeUploadTransaction(userId,uploadId,requestId,(storageKey,keys,contentType) => {
        finalizedKey = storageKey;
        chunkKeys = keys;
        finalizedContentType = contentType;
      });
    } catch (cause) {
      if (finalizedKey) {
        if (this.cloudinary && finalizedContentType) {
          await this.cloudinary.destroy(finalizedKey, resourceTypeForContentType(finalizedContentType)).catch(() => undefined);
        } else {
          await this.storage.delete(finalizedKey).catch(() => undefined);
        }
      }
      throw cause;
    }
    if (chunkKeys.length > 0) await this.cleanupFinalizedChunks(uploadId, chunkKeys).catch(() => undefined);
    return result;
  }

  private async completeUploadTransaction(userId: string, uploadId: string, requestId: string | null, onPaths: (storageKey: string, chunkKeys: string[], contentType: string) => void) {
    const result = await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      const uploadResult = await query<{ id: string; content_type: string; size_bytes: number; checksum_sha256: string; total_chunks: number; status: string; expires_at: Date; file_name: string }>(
        "SELECT id,content_type,size_bytes,checksum_sha256,total_chunks,status,expires_at,file_name FROM social_media_uploads WHERE id=$1 AND owner_user_id=$2 FOR UPDATE", [uploadId,userId]
      );
      const upload = uploadResult.rows[0];
      if (!upload || upload.expires_at <= new Date()) throw new NotFoundException("Upload not found or expired.");
      if (upload.status === "ready") return { uploadId, contentType: upload.content_type, sizeBytes: Number(upload.size_bytes), status: "ready" };
      if (upload.status !== "uploading") throw new ConflictException("This upload cannot be completed.");
      const chunks = await query<{ chunk_index: number; size_bytes: number; storage_key: string }>(
        "SELECT chunk_index,size_bytes,storage_key FROM social_media_upload_chunks WHERE upload_id=$1 ORDER BY chunk_index", [uploadId]
      );
      if (chunks.rows.length !== upload.total_chunks || chunks.rows.some((row, index) => Number(row.chunk_index) !== index)) throw new ConflictException("Upload is missing one or more chunks.");
      const parts: Buffer[] = [];
      for (const chunk of chunks.rows) {
        let bytes: Buffer;
        try {
          bytes = await this.storage.get(chunk.storage_key);
        } catch (error) {
          if (error instanceof MediaObjectNotFoundError) throw new ConflictException("An upload chunk is unavailable. Upload that chunk again.");
          throw error;
        }
        if (bytes.length !== Number(chunk.size_bytes)) throw new ConflictException("A stored chunk failed its size check.");
        parts.push(bytes);
      }
      let file: Buffer = Buffer.concat(parts);
      if (file.length !== Number(upload.size_bytes)) throw new ConflictException("The assembled file size does not match its upload manifest.");
      const sourceChecksum = createHash("sha256").update(file).digest("hex");
      if (sourceChecksum !== upload.checksum_sha256.trim()) throw new BadRequestException("The uploaded file checksum does not match its manifest.");
      let contentType = upload.content_type;
      let fileName = upload.file_name;
      let width: number | null = null;
      let height: number | null = null;
      if (upload.content_type.startsWith("image/")) {
        const image = inspectRasterImage(file, upload.content_type);
        if (!image) throw new BadRequestException("The media file signature does not match the selected image type.");
        if (image.width > MAX_AVATAR_EDGE || image.height > MAX_AVATAR_EDGE || image.width * image.height > MAX_AVATAR_PIXELS) {
          throw new BadRequestException("Image dimensions exceed the safe upload limit.");
        }
        // Store the optimized copy, not the client's original bytes.
        let optimized: Awaited<ReturnType<typeof encodeWebp>>;
        try {
          optimized = await encodeWebp(file, 2048, 82);
        } catch {
          throw new BadRequestException("Image could not be processed.");
        }
        if (optimized.data.length === 0) throw new BadRequestException("Image could not be optimized.");
        file = optimized.data;
        width = optimized.width;
        height = optimized.height;
        contentType = "image/webp";
        fileName = this.sanitizeFileName(upload.file_name, "webp");
      } else if (!this.detectContentType(file, upload.content_type)) {
        throw new BadRequestException("The media file signature does not match the selected video type.");
      }
      const extension = TYPES.get(contentType)?.extension;
      if (!extension) throw new BadRequestException("Unsupported media type.");
      const chunkKeys = chunks.rows.map((chunk) => chunk.storage_key);
      let storageKey = `${uploadId}/media.${extension}`;
      let mediaUrl: string | null = null;
      let mediaType: CloudinaryResourceType | null = null;
      let publicId: string | null = null;
      let version: string | null = null;
      let thumbnailUrl: string | null = null;
      let hlsUrl: string | null = null;
      if (this.cloudinary) {
        const uploaded = await this.cloudinary.upload({
          data: file,
          contentType,
          resourceType: resourceTypeForContentType(contentType),
          publicId: `${this.cloudinary.settings.folder}/${uploadId}/media`
        });
        storageKey = uploaded.publicId;
        mediaUrl = uploaded.url;
        mediaType = uploaded.resourceType;
        publicId = uploaded.publicId;
        version = uploaded.version;
        width = uploaded.width ?? width;
        height = uploaded.height ?? height;
        thumbnailUrl = uploaded.thumbnailUrl ?? null;
        hlsUrl = uploaded.hlsUrl ?? null;
      } else {
        await this.storage.put(storageKey, file, contentType);
      }
      onPaths(storageKey,chunkKeys,contentType);
      const updated = await query(
        `UPDATE social_media_uploads SET storage_key=$2,status='ready',content_type=$3,size_bytes=$4,file_name=$5,
             media_url=$6,media_type=$7,cloudinary_public_id=$8,cloudinary_version=$9,
             width=$10,height=$11,thumbnail_url=$12,hls_url=$13
         WHERE id=$1 AND status='uploading' RETURNING id`,
        [uploadId,storageKey,contentType,file.length,fileName,mediaUrl,mediaType,publicId,version,width,height,thumbnailUrl,hlsUrl]
      );
      if (!updated.rows[0]) throw new ConflictException("Upload state changed before finalization.");
      await this.audit.record({ actorUserId: userId, action: "social.media_upload_completed", entityType: "social_media_upload", entityId: uploadId, requestId, metadata: { sourceContentType: upload.content_type, contentType, sourceBytes: Number(upload.size_bytes), sizeBytes: file.length } }, client);
      return { uploadId, contentType, sizeBytes: file.length, status: "ready" };
    });
    return result;
  }

  private async cleanupExpiredUploads() {
    try {
      await this.database.withTransaction(async (client) => {
        const query = asQuery(client);
        const expired = await query<{ id: string; cloudinary_public_id: string | null; media_type: string | null }>(
          `SELECT id,cloudinary_public_id,media_type FROM social_media_uploads WHERE status IN ('uploading','ready') AND expires_at<=now()
           ORDER BY expires_at LIMIT 50 FOR UPDATE SKIP LOCKED`
        );
        const expiredIds = expired.rows.map((row) => row.id);
        for (const row of expired.rows) {
          if (this.cloudinary && row.cloudinary_public_id && row.media_type) {
            await this.cloudinary.destroy(row.cloudinary_public_id, row.media_type as CloudinaryResourceType).catch(() => undefined);
          }
          await this.storage.deletePrefix(row.id);
        }
        if (expiredIds.length > 0) {
          await query("UPDATE social_media_uploads SET status='expired',storage_key=NULL WHERE id=ANY($1::uuid[])", [expiredIds]);
          await query("DELETE FROM social_media_upload_chunks WHERE upload_id=ANY($1::uuid[])", [expiredIds]);
        }
      });
      const readyChunks = await this.database.query<{ upload_id: string; storage_key: string }>(
        `SELECT c.upload_id,c.storage_key FROM social_media_upload_chunks c
         JOIN social_media_uploads u ON u.id=c.upload_id WHERE u.status IN ('ready','attached')
         ORDER BY c.upload_id,c.chunk_index LIMIT 500`
      );
      const byUpload = new Map<string, string[]>();
      for (const row of readyChunks.rows) byUpload.set(row.upload_id, [...(byUpload.get(row.upload_id) ?? []), row.storage_key]);
      for (const [uploadId, keys] of byUpload) await this.cleanupFinalizedChunks(uploadId, keys);
    } catch {
      // Expiry cleanup is best effort; an upload request can safely retry it.
    }
  }

  private async cleanupFinalizedChunks(uploadId: string, chunkKeys: readonly string[]): Promise<void> {
    await this.storage.deleteMany(chunkKeys);
    await this.database.query("DELETE FROM social_media_upload_chunks WHERE upload_id=$1 AND storage_key=ANY($2::text[])", [uploadId, chunkKeys]);
  }

  async abortUpload(userId: string, uploadId: string, requestId: string | null) {
    await this.database.withTransaction(async (client) => {
      const query = asQuery(client);
      const found = await query<{ status: string }>(
        "SELECT status FROM social_media_uploads WHERE id=$1 AND owner_user_id=$2 FOR UPDATE", [uploadId,userId]
      );
      const upload = found.rows[0];
      if (!upload) throw new NotFoundException("Upload not found.");
      if (upload.status === "attached") throw new ConflictException("Media attached to a published post cannot be removed here.");
      if (upload.status === "expired") return;
      await this.storage.deletePrefix(uploadId);
      await query("UPDATE social_media_uploads SET status='expired',storage_key=NULL WHERE id=$1", [uploadId]);
      await query("DELETE FROM social_media_upload_chunks WHERE upload_id=$1", [uploadId]);
      await this.audit.record({ actorUserId: userId, action: "social.media_upload_aborted", entityType: "social_media_upload", entityId: uploadId, requestId, metadata: {} }, client);
    });
    return { aborted: true };
  }

  async download(userId: string, uploadId: string, range?: string) {
    const result = await this.database.query<{ post_id: string; storage_key: string; content_type: string; file_name: string; size_bytes: number; media_url: string | null; media_type: string | null }>(
      `SELECT COALESCE(pm.post_id, c.post_id) AS post_id,u.storage_key,u.content_type,u.file_name,u.size_bytes,u.media_url,u.media_type
       FROM social_media_uploads u
       LEFT JOIN social_post_media pm ON pm.upload_id = u.id
       LEFT JOIN social_comment_media cm ON cm.upload_id = u.id
       LEFT JOIN social_post_comments c ON c.id = cm.comment_id
       WHERE u.id=$1 AND u.status='attached' AND (pm.post_id IS NOT NULL OR c.post_id IS NOT NULL)`, [uploadId]
    );
    const media = result.rows[0];
    if (!media) throw new NotFoundException("Media not found.");
    await this.social.assertPostVisible(userId, media.post_id);
    const body = await this.readMedia(media.storage_key, "Media file not found.", media.media_url, media.media_type);
    const sizeBytes = Number(media.size_bytes);
    if (!range) return { body, fileName: media.file_name, contentType: media.content_type, sizeBytes, partial: false, contentRange: null, rangeNotSatisfiable: false };
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match || range.includes(",") || sizeBytes < 1) return { body: Buffer.alloc(0), fileName: media.file_name, contentType: media.content_type, sizeBytes, partial: false, contentRange: null, rangeNotSatisfiable: true };
    const first = match[1] ?? ""; const last = match[2] ?? "";
    let start = first ? Number(first) : Math.max(sizeBytes - Number(last), 0);
    let end = last && first ? Number(last) : sizeBytes - 1;
    if (!first && !last) return { body: Buffer.alloc(0), fileName: media.file_name, contentType: media.content_type, sizeBytes, partial: false, contentRange: null, rangeNotSatisfiable: true };
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= sizeBytes || end < start) {
      return { body: Buffer.alloc(0), fileName: media.file_name, contentType: media.content_type, sizeBytes, partial: false, contentRange: null, rangeNotSatisfiable: true };
    }
    end = Math.min(end,sizeBytes - 1);
    return { body: body.subarray(start,end + 1), fileName: media.file_name, contentType: media.content_type, sizeBytes: end - start + 1, partial: true, contentRange: `bytes ${start}-${end}/${sizeBytes}`, rangeNotSatisfiable: false };
  }

  async downloadPublicMerchantMedia(uploadId: string, range?: string) {
    const result = await this.database.query<{ storage_key: string; content_type: string; file_name: string; size_bytes: number; media_url: string | null; media_type: string | null }>(
      `SELECT u.storage_key,u.content_type,u.file_name,u.size_bytes,u.media_url,u.media_type
       FROM social_media_uploads u
       WHERE u.id=$1 AND u.status='attached' AND ${PUBLIC_POST_MEDIA_ELIGIBILITY}`, [uploadId]
    );
    const media = result.rows[0];
    if (!media) throw new NotFoundException("Public media not found.");
    const body = await this.readMedia(media.storage_key, "Public media not found.", media.media_url, media.media_type);
    const sizeBytes = Number(media.size_bytes);
    if (!range) return { body, fileName: media.file_name, contentType: media.content_type, sizeBytes, partial: false, contentRange: null, rangeNotSatisfiable: false };
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match || range.includes(",") || sizeBytes < 1) return { body: Buffer.alloc(0), fileName: media.file_name, contentType: media.content_type, sizeBytes, partial: false, contentRange: null, rangeNotSatisfiable: true };
    const first = match[1] ?? "";
    const last = match[2] ?? "";
    let start = first ? Number(first) : Math.max(sizeBytes - Number(last), 0);
    let end = last && first ? Number(last) : sizeBytes - 1;
    if (!first && !last) return { body: Buffer.alloc(0), fileName: media.file_name, contentType: media.content_type, sizeBytes, partial: false, contentRange: null, rangeNotSatisfiable: true };
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= sizeBytes || end < start) return { body: Buffer.alloc(0), fileName: media.file_name, contentType: media.content_type, sizeBytes, partial: false, contentRange: null, rangeNotSatisfiable: true };
    end = Math.min(end, sizeBytes - 1);
    return { body: body.subarray(start, end + 1), fileName: media.file_name, contentType: media.content_type, sizeBytes: end - start + 1, partial: true, contentRange: `bytes ${start}-${end}/${sizeBytes}`, rangeNotSatisfiable: false };
  }

  /**
   * Lightweight delivery descriptor for controllers. Cloudinary-hosted uploads
   * redirect to their CDN URL (offloading range requests + CDN caching from the
   * API); local/object-storage uploads stream bytes with immutable cache headers.
   */
  async mediaDelivery(userId: string, uploadId: string, range?: string) {
    const result = await this.database.query<{ post_id: string; storage_key: string; content_type: string; file_name: string; size_bytes: number; media_url: string | null; media_type: string | null }>(
      `SELECT COALESCE(pm.post_id, c.post_id) AS post_id,u.storage_key,u.content_type,u.file_name,u.size_bytes,u.media_url,u.media_type
       FROM social_media_uploads u
       LEFT JOIN social_post_media pm ON pm.upload_id = u.id
       LEFT JOIN social_comment_media cm ON cm.upload_id = u.id
       LEFT JOIN social_post_comments c ON c.id = cm.comment_id
       WHERE u.id=$1 AND u.status='attached' AND (pm.post_id IS NOT NULL OR c.post_id IS NOT NULL)`, [uploadId]
    );
    const media = result.rows[0];
    if (!media) throw new NotFoundException("Media not found.");
    await this.social.assertPostVisible(userId, media.post_id);
    return this.buildDelivery(media, "Media file not found.", range);
  }

  async publicMediaDelivery(uploadId: string, range?: string) {
    const result = await this.database.query<{ storage_key: string; content_type: string; file_name: string; size_bytes: number; media_url: string | null; media_type: string | null }>(
      `SELECT u.storage_key,u.content_type,u.file_name,u.size_bytes,u.media_url,u.media_type
       FROM social_media_uploads u
       WHERE u.id=$1 AND u.status='attached' AND ${PUBLIC_POST_MEDIA_ELIGIBILITY}`, [uploadId]
    );
    const media = result.rows[0];
    if (!media) throw new NotFoundException("Public media not found.");
    return this.buildDelivery(media, "Public media not found.", range);
  }

  private async buildDelivery(
    media: { storage_key: string; content_type: string; file_name: string; size_bytes: number; media_url: string | null },
    notFoundMessage: string,
    range?: string
  ) {
    const redirectUrl = typeof media.media_url === "string" && media.media_url.startsWith("https://") ? media.media_url : null;
    if (redirectUrl) return { kind: "redirect" as const, url: redirectUrl, contentType: media.content_type };
    let body: Buffer;
    try {
      body = await this.storage.get(media.storage_key);
    } catch (error) {
      if (error instanceof MediaObjectNotFoundError) throw new NotFoundException(notFoundMessage);
      throw error;
    }
    const totalBytes = Number(media.size_bytes) || body.byteLength;
    const base = { kind: "bytes" as const, fileName: media.file_name, contentType: media.content_type };
    if (!range) {
      return { ...base, body, sizeBytes: body.byteLength, totalBytes, partial: false, contentRange: null as string | null, rangeNotSatisfiable: false };
    }
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    const invalid = () => ({ ...base, body: Buffer.alloc(0), sizeBytes: 0, totalBytes, partial: false, contentRange: null as string | null, rangeNotSatisfiable: true });
    if (!match || range.includes(",") || totalBytes < 1) return invalid();
    const first = match[1] ?? "";
    const last = match[2] ?? "";
    const start = first ? Number(first) : Math.max(totalBytes - Number(last), 0);
    let end = last && first ? Number(last) : totalBytes - 1;
    if (!first && !last) return invalid();
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= totalBytes || end < start) return invalid();
    end = Math.min(end, totalBytes - 1);
    return {
      ...base,
      body: body.subarray(start, end + 1),
      sizeBytes: end - start + 1,
      totalBytes,
      partial: true,
      contentRange: `bytes ${start}-${end}/${totalBytes}`,
      rangeNotSatisfiable: false
    };
  }

  private detectContentType(buffer: Buffer, contentType: string) {
    if (contentType === "video/mp4" || contentType === "audio/mp4") return buffer.length >= 12 && buffer.toString("ascii",4,8) === "ftyp";
    if (contentType === "video/webm" || contentType === "audio/webm") return buffer.length >= 4 && buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3;
    if (contentType === "audio/mpeg") return buffer.length >= 3 && (buffer.toString("ascii",0,3) === "ID3" || (buffer[0] === 0xff && ((buffer[1] ?? 0) & 0xe0) === 0xe0));
    if (contentType === "audio/ogg") return buffer.length >= 4 && buffer.toString("ascii",0,4) === "OggS";
    if (contentType === "audio/wav") return buffer.length >= 12 && buffer.toString("ascii",0,4) === "RIFF" && buffer.toString("ascii",8,12) === "WAVE";
    return false;
  }

  private sanitizeFileName(value: string, extension: string) {
    const cleaned = value.replace(/[^A-Za-z0-9._ -]/g,"_").trim().slice(0,140);
    return cleaned.toLowerCase().endsWith(`.${extension}`) ? cleaned : `${cleaned || "upload"}.${extension}`;
  }

  private async readMedia(
    storageKey: string,
    notFoundMessage: string,
    mediaUrl?: string | null,
    mediaType?: string | null
  ): Promise<Buffer> {
    if (this.cloudinary && mediaUrl) {
      try {
        const url = mediaType
          ? cloudinaryDeliveryUrl(this.cloudinary.settings, storageKey, mediaType as CloudinaryResourceType)
          : mediaUrl;
        return await this.cloudinary.fetchBytes(url);
      } catch {
        throw new NotFoundException(notFoundMessage);
      }
    }
    try {
      return await this.storage.get(storageKey);
    } catch (error) {
      if (error instanceof MediaObjectNotFoundError) throw new NotFoundException(notFoundMessage);
      throw error;
    }
  }
}
