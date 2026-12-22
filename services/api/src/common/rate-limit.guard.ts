import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable, SetMetadata } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { createHash } from "node:crypto";
import type { FastifyRequest } from "fastify";
import { RedisService } from "../redis/redis.service.js";

export const RATE_LIMIT_KEY = "rateLimit";

export type RateLimitConfig = {
  points: number;
  durationSeconds: number;
  keyPrefix?: string;
};

export const RateLimit = (config: RateLimitConfig) => SetMetadata(RATE_LIMIT_KEY, config);

const defaultPolicies = {
  read: { points: 300, durationSeconds: 60, keyPrefix: "default-read" },
  write: { points: 60, durationSeconds: 60, keyPrefix: "default-write" }
} as const satisfies Record<string, RateLimitConfig>;

type Entry = {
  count: number;
  resetAt: number;
};

@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly store = new Map<string, Entry>();
  constructor(private readonly reflector: Reflector, private readonly redis: RedisService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<FastifyRequest & { authSession?: { user: { id: string } }; integration?: { keyId: string } }>();
    const config = this.reflector.getAllAndOverride<RateLimitConfig | undefined>(RATE_LIMIT_KEY, [context.getHandler(), context.getClass()]) ??
      (request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS" ? defaultPolicies.read : defaultPolicies.write);
    const actor = request.authSession?.user.id ?? request.integration?.keyId ?? request.ip ?? "anon";
    const route = `${context.getClass().name}.${context.getHandler().name}`;
    const key = `${config.keyPrefix ?? "rl"}:${actor}:${route}`;
    const count = await this.redis.increment(`ratelimit:${this.hash(key)}`, config.durationSeconds);
    if (count !== null) {
      if (count > config.points) this.reject();
      return true;
    }
    return this.checkMemory(key, config);
  }

  private checkMemory(key: string, config: RateLimitConfig): boolean {
    const now = Date.now();
    if (this.store.size > 5000) this.prune(now);
    const entry = this.store.get(key);
    if (!entry || entry.resetAt <= now) {
      this.store.set(key, { count: 1, resetAt: now + config.durationSeconds * 1000 });
      return true;
    }
    if (entry.count >= config.points) this.reject();
    entry.count += 1;
    return true;
  }

  private prune(now: number): void {
    for (const [key, entry] of this.store) if (entry.resetAt <= now) this.store.delete(key);
  }

  private hash(value: string): string {
    return createHash("sha256").update(value).digest("hex");
  }

  private reject(): never {
    throw new HttpException(
      { statusCode: HttpStatus.TOO_MANY_REQUESTS, message: "Too many requests. Please retry later.", error: "RateLimitExceeded" },
      HttpStatus.TOO_MANY_REQUESTS
    );
  }
}
