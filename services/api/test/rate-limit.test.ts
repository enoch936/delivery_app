import assert from "node:assert/strict";
import type { ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import test from "node:test";

import { RateLimitGuard } from "../src/common/rate-limit.guard.js";
import { RedisService } from "../src/redis/redis.service.js";

function context(method: string, userId = "user-1"): ExecutionContext {
  const request = { method, ip: "127.0.0.1", authSession: { user: { id: userId } } };
  return { switchToHttp: () => ({ getRequest: () => request }), getHandler: () => ({}), getClass: () => ({}) } as unknown as ExecutionContext;
}

test("RateLimitGuard enforces default read and write budgets when no route override exists", async () => {
  const guard = new RateLimitGuard(new Reflector(), new RedisService());
  for (let i = 0; i < 300; i++) assert.equal(await guard.canActivate(context("GET")), true);
  await assert.rejects(guard.canActivate(context("GET")), (error: { status: number }) => error.status === 429);
  for (let i = 0; i < 60; i++) assert.equal(await guard.canActivate(context("POST")), true);
  await assert.rejects(guard.canActivate(context("POST")), (error: { status: number }) => error.status === 429);
  assert.equal(await guard.canActivate(context("POST", "user-2")), true);
});
