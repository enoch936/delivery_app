import { DeleteObjectsCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { ForbiddenException, ServiceUnavailableException } from "@nestjs/common";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

export const SOCIAL_MEDIA_BUCKET = "delivery-media";

export class MediaObjectNotFoundError extends Error {
  constructor(key: string, options?: ErrorOptions) {
    super(`Media object not found: ${key}`, options);
    this.name = "MediaObjectNotFoundError";
  }
}

type StorageEnvironment = Readonly<Record<string, string | undefined>>;
type S3Like = Pick<S3Client, "send">;

export class SocialMediaStorage {
  private readonly driver: "s3" | "local" | "unavailable";
  private readonly client?: S3Like;
  private readonly bucket: string;
  private readonly root: string;

  constructor(options: Readonly<{ env?: StorageEnvironment; client?: S3Like }> = {}) {
    const env = options.env ?? process.env;
    this.bucket = env.SOCIAL_MEDIA_STORAGE_BUCKET?.trim() || SOCIAL_MEDIA_BUCKET;
    this.root = resolve(env.SOCIAL_MEDIA_STORAGE_DIR?.trim() || join(process.cwd(), "var", "social-media"));

    const accessKeyId = env.AWS_ACCESS_KEY_ID?.trim();
    const secretAccessKey = env.AWS_SECRET_ACCESS_KEY?.trim();
    const endpoint = env.AWS_ENDPOINT_URL_S3?.trim();
    const region = env.AWS_REGION?.trim();
    const hasAnyS3Setting = Boolean(accessKeyId || secretAccessKey || endpoint || region);
    const hasFullS3Settings = Boolean(accessKeyId && secretAccessKey && endpoint && region);

    if (hasAnyS3Setting && !hasFullS3Settings) {
      this.driver = "unavailable";
      return;
    }
    if (hasFullS3Settings) {
      let parsedEndpoint: URL;
      try {
        parsedEndpoint = new URL(endpoint!);
      } catch {
        this.driver = "unavailable";
        return;
      }
      if (parsedEndpoint.protocol !== "https:" || !this.bucket) {
        this.driver = "unavailable";
        return;
      }
      this.client = options.client ?? new S3Client({
        region: region!,
        endpoint: parsedEndpoint.toString().replace(/\/$/, ""),
        forcePathStyle: true,
        credentials: { accessKeyId: accessKeyId!, secretAccessKey: secretAccessKey! }
      });
      this.driver = "s3";
      return;
    }

    // Ephemeral local storage is allowed only for explicit development/test runs.
    this.driver = env.NODE_ENV === "development" || env.NODE_ENV === "test" ? "local" : "unavailable";
  }

  get storageMode(): "s3" | "local" | "unavailable" {
    return this.driver;
  }

  async put(key: string, body: Buffer, contentType = "application/octet-stream"): Promise<void> {
    const storageKey = this.normalizeKey(key);
    this.requireAvailable();
    if (this.driver === "local") {
      const path = this.localPath(storageKey);
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeFile(path, body, { mode: 0o600 });
      return;
    }
    await this.client!.send(new PutObjectCommand({
      Bucket: this.bucket,
      Key: storageKey,
      Body: body,
      ContentType: contentType
    }));
  }

  async get(key: string): Promise<Buffer> {
    const storageKey = this.normalizeKey(key);
    this.requireAvailable();
    if (this.driver === "local") {
      try {
        return await readFile(this.localPath(storageKey));
      } catch (error) {
        if (isMissingFile(error)) throw new MediaObjectNotFoundError(storageKey, { cause: error });
        throw error;
      }
    }
    try {
      const response = await this.client!.send(new GetObjectCommand({ Bucket: this.bucket, Key: storageKey }));
      if (!response.Body) throw new MediaObjectNotFoundError(storageKey);
      return Buffer.from(await response.Body.transformToByteArray());
    } catch (error) {
      if (isMissingObject(error)) throw new MediaObjectNotFoundError(storageKey, { cause: error });
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    const storageKey = this.normalizeKey(key);
    this.requireAvailable();
    if (this.driver === "local") {
      await rm(this.localPath(storageKey), { force: true });
      return;
    }
    await this.client!.send(new DeleteObjectsCommand({
      Bucket: this.bucket,
      Delete: { Objects: [{ Key: storageKey }], Quiet: true }
    }));
  }

  async deleteMany(keys: readonly string[]): Promise<void> {
    const storageKeys = [...new Set(keys)].map((key) => this.normalizeKey(key));
    if (storageKeys.length === 0) return;
    this.requireAvailable();
    if (this.driver === "local") {
      await Promise.all(storageKeys.map((key) => rm(this.localPath(key), { force: true })));
      return;
    }
    for (let offset = 0; offset < storageKeys.length; offset += 1000) {
      const objects = storageKeys.slice(offset, offset + 1000).map((Key) => ({ Key }));
      const deleted = await this.client!.send(new DeleteObjectsCommand({
        Bucket: this.bucket,
        Delete: { Objects: objects, Quiet: true }
      }));
      if (deleted.Errors?.length) throw new Error("One or more media objects could not be deleted.");
    }
  }

  async deletePrefix(prefix: string): Promise<void> {
    const safePrefix = this.normalizeKey(prefix.endsWith("/") ? prefix.slice(0, -1) : prefix);
    this.requireAvailable();
    if (this.driver === "local") {
      await rm(this.localPath(safePrefix), { recursive: true, force: true });
      return;
    }

    let continuationToken: string | undefined;
    do {
      const page = await this.client!.send(new ListObjectsV2Command({
        Bucket: this.bucket,
        Prefix: `${safePrefix}/`,
        ContinuationToken: continuationToken
      }));
      const keys = (page.Contents ?? []).flatMap((item) => item.Key ? [{ Key: item.Key }] : []);
      if (keys.length > 0) {
        const deleted = await this.client!.send(new DeleteObjectsCommand({
          Bucket: this.bucket,
          Delete: { Objects: keys, Quiet: true }
        }));
        if (deleted.Errors?.length) throw new Error("One or more media objects could not be deleted.");
      }
      continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (continuationToken);
  }

  private requireAvailable(): void {
    if (this.driver === "unavailable") {
      throw new ServiceUnavailableException("Durable media storage is not configured for this environment.");
    }
  }

  private normalizeKey(key: string): string {
    const normalized = key.replace(/\\/g, "/");
    if (!normalized || normalized.length > 512 || normalized.startsWith("/") || normalized.includes(":") || normalized.split("/").some((part) => part === ".." || part === "")) {
      throw new ForbiddenException("Invalid media path.");
    }
    return normalized;
  }

  private localPath(key: string): string {
    const path = resolve(this.root, key);
    if (!path.startsWith(`${this.root}/`) && !path.startsWith(`${this.root}\\`)) throw new ForbiddenException("Invalid media path.");
    return path;
  }
}

function isMissingObject(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const value = error as { name?: unknown; $metadata?: { httpStatusCode?: unknown } };
  return value.name === "NoSuchKey" || value.name === "NotFound" || value.$metadata?.httpStatusCode === 404;
}

function isMissingFile(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOENT");
}
