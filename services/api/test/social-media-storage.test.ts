import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { ServiceUnavailableException } from "@nestjs/common";
import { MediaObjectNotFoundError, SocialMediaStorage } from "../src/modules/social/social-media-storage.js";

const uploadId = "4d58eebd-4896-4ca7-aa54-b971dd74bb23";

test("local storage fallback works for development and maps missing files to not-found", async () => {
  const root = await mkdtemp(join(tmpdir(), "delivery-media-local-"));
  const storage = new SocialMediaStorage({ env: { NODE_ENV: "test", SOCIAL_MEDIA_STORAGE_DIR: root } });
  try {
    assert.equal(storage.storageMode, "local");
    await assert.rejects(storage.get(`${uploadId}/missing.webp`), MediaObjectNotFoundError);
    await storage.put(`${uploadId}/chunks/0.part`, Buffer.from("chunk"));
    await storage.put(`${uploadId}/media.webp`, Buffer.from("image"), "image/webp");
    assert.equal((await storage.get(`${uploadId}/media.webp`)).toString(), "image");
    await storage.deleteMany([`${uploadId}/chunks/0.part`]);
    await storage.deletePrefix(uploadId);
    await assert.rejects(storage.get(`${uploadId}/media.webp`), MediaObjectNotFoundError);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("production storage fails closed when Neon S3 credentials are missing or incomplete", async () => {
  const storage = new SocialMediaStorage({ env: { NODE_ENV: "production" } });
  assert.equal(storage.storageMode, "unavailable");
  await assert.rejects(storage.put(`${uploadId}/media.webp`, Buffer.from("image")), ServiceUnavailableException);

  const partial = new SocialMediaStorage({ env: { NODE_ENV: "production", AWS_REGION: "us-east-2" } });
  assert.equal(partial.storageMode, "unavailable");
  await assert.rejects(partial.get(`${uploadId}/media.webp`), ServiceUnavailableException);
});

test("Neon S3 storage uses the private bucket, preserves object bytes, and cleans an upload prefix", async () => {
  const objects = new Map<string, Buffer>();
  const commands: Array<{ name: string; input: Record<string, unknown> }> = [];
  const client = {
    async send(command: unknown) {
      const value = command as { input: Record<string, unknown>; constructor: { name: string } };
      const name = value.constructor.name;
      const input = value.input;
      commands.push({ name, input });
      const key = `${String(input.Bucket)}/${String(input.Key ?? "")}`;
      if (name === "PutObjectCommand") {
        objects.set(key, Buffer.from(input.Body as Uint8Array));
        return {};
      }
      if (name === "GetObjectCommand") {
        const body = objects.get(key);
        if (!body) throw Object.assign(new Error("missing"), { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } });
        return { Body: { transformToByteArray: async () => Uint8Array.from(body) } };
      }
      if (name === "ListObjectsV2Command") {
        const prefix = `${String(input.Bucket)}/${String(input.Prefix)}`;
        return { Contents: [...objects.keys()].filter((storedKey) => storedKey.startsWith(prefix)).map((storedKey) => ({ Key: storedKey.slice(String(input.Bucket).length + 1) })), IsTruncated: false };
      }
      if (name === "DeleteObjectsCommand") {
        const deletion = input.Delete as { Objects?: Array<{ Key?: string }> };
        for (const item of deletion.Objects ?? []) objects.delete(`${String(input.Bucket)}/${String(item.Key)}`);
        return { Errors: [] };
      }
      throw new Error(`Unexpected S3 command: ${name}`);
    }
  };
  const env = {
    NODE_ENV: "production",
    AWS_ACCESS_KEY_ID: "test-access-key",
    AWS_SECRET_ACCESS_KEY: "test-secret-key",
    AWS_ENDPOINT_URL_S3: "https://branch.storage.c-7.us-east-2.aws.neon.tech",
    AWS_REGION: "us-east-2"
  };
  const storage = new SocialMediaStorage({ env, client: client as never });
  const body = Buffer.from("secure image object");
  assert.equal(storage.storageMode, "s3");
  await storage.put(`${uploadId}/chunks/0.part`, body);
  await storage.put(`${uploadId}/media.webp`, body, "image/webp");
  assert.deepEqual(await storage.get(`${uploadId}/media.webp`), body);
  await assert.rejects(storage.get(`${uploadId}/missing.webp`), MediaObjectNotFoundError);
  await storage.delete(`${uploadId}/chunks/0.part`);
  await storage.deletePrefix(uploadId);
  assert.equal(objects.size, 0);
  assert.equal(commands[0]?.name, PutObjectCommand.name);
  assert.equal(commands[0]?.input.Bucket, "delivery-media");
  assert.equal(commands[1]?.input.ContentType, "image/webp");
  assert.equal(commands.some((command) => command.name === GetObjectCommand.name), true);
  assert.equal(commands.some((command) => command.name === "ListObjectsV2Command"), true);
});
