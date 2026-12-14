import assert from "node:assert/strict";
import test from "node:test";
import { StreamableFile } from "@nestjs/common";
import { UsersAvatarController } from "../src/modules/users/users.controller.js";
import type { UsersService } from "../src/modules/users/users.service.js";

test("avatar route writes headers through the Fastify reply API", async () => {
  const headers: Array<[string, string]> = [];
  const controller = new UsersAvatarController({
    avatarFile: async () => ({ buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]), contentType: "image/png" })
  } as unknown as UsersService);

  // Fastify replies expose header(); setHeader() does not exist and used to 500 every photo.
  const reply = {
    header: (name: string, value: string) => {
      headers.push([name, value]);
    }
  };

  const file = await controller.avatar("8f0e2e4c-1f0b-4a6a-9d1e-6c2f5f9a0b11", reply as never);

  assert.ok(file instanceof StreamableFile);
  assert.deepEqual(headers, [
    ["Content-Type", "image/png"],
    ["Cache-Control", "public, max-age=300"]
  ]);
});
