import { Injectable } from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CloudinaryMediaClient, readCloudinaryConfig, resourceTypeForContentType, type CloudinaryConfig } from "../../modules/social/cloudinary-media.js";

export type StoredObject = {
  storageKey: string;
  provider: "local_private" | "cloudinary";
  url?: string;
  contentType: string;
  sizeBytes: number;
  checksumSha256: string;
  fileName: string;
};

export interface StoragePutInput {
  ownerId: string;
  fileName: string;
  contentType: string;
  data: Buffer;
  folder: string;
  visibility: "private" | "public";
}

@Injectable()
export class StorageService {
  private readonly cloudinaryConfig: CloudinaryConfig | null;
  private readonly cloudinary: CloudinaryMediaClient | null;

  constructor() {
    this.cloudinaryConfig = readCloudinaryConfig();
    this.cloudinary = this.cloudinaryConfig ? new CloudinaryMediaClient(this.cloudinaryConfig) : null;
  }

  providerName(): "local_private" | "cloudinary" {
    return this.cloudinary ? "cloudinary" : "local_private";
  }

  async put(input: StoragePutInput): Promise<StoredObject> {
    const checksumSha256 = createHash("sha256").update(input.data).digest("hex");
    if (input.visibility === "public" && this.cloudinary) {
      const upload = await this.cloudinary.upload({
        data: input.data,
        contentType: input.contentType,
        resourceType: resourceTypeForContentType(input.contentType),
        folder: `${this.cloudinaryConfig?.folder ?? "delivery-media"}/${input.folder}`,
        publicId: `${input.ownerId}/${Date.now()}-${randomUUID()}`
      });
      return {
        storageKey: upload.publicId,
        provider: "cloudinary",
        url: upload.url,
        contentType: input.contentType,
        sizeBytes: input.data.length,
        checksumSha256,
        fileName: input.fileName
      };
    }

    const root = this.privateRoot();
    const dir = join(root, input.folder, input.ownerId);
    await mkdir(dir, { recursive: true });
    const safeName = input.fileName.replace(/[^A-Za-z0-9._ -]/g, "_").slice(0, 120) || "file";
    const storageKey = join(input.folder, input.ownerId, `${Date.now()}-${randomUUID()}-${safeName}`).replace(/\\/g, "/");
    await writeFile(join(root, storageKey), input.data);
    return {
      storageKey,
      provider: "local_private",
      contentType: input.contentType,
      sizeBytes: input.data.length,
      checksumSha256,
      fileName: input.fileName
    };
  }

  async read(storageKey: string, provider?: string | null, mediaUrl?: string | null): Promise<Buffer> {
    if ((provider === "cloudinary" || (!provider && /^https?:\/\//i.test(storageKey))) && mediaUrl) {
      const response = await fetch(mediaUrl);
      if (!response.ok) throw new Error("Stored object could not be read.");
      return Buffer.from(await response.arrayBuffer());
    }
    if (/^https?:\/\//i.test(storageKey)) {
      const response = await fetch(storageKey);
      if (!response.ok) throw new Error("Stored object could not be read.");
      return Buffer.from(await response.arrayBuffer());
    }
    const normalized = storageKey.replace(/\\/g, "/");
    if (normalized.includes("..") || normalized.startsWith("/") || normalized.includes(":")) {
      throw new Error("Invalid storage key.");
    }
    return readFile(join(this.privateRoot(), normalized));
  }

  private privateRoot() {
    return process.env.STORAGE_LOCAL_ROOT?.trim() || join(process.cwd(), "var", "storage");
  }
}
