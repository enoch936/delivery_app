import { Injectable } from "@nestjs/common";
import { RedisService } from "./redis.service.js";

const VERSION_KEY = "discovery:cache:version";
const VERSION_TTL_SECONDS = 24 * 60 * 60;

/**
 * Shared read-cache version for public discovery data. Merchant and admin writes
 * bump the version so every cached discovery response becomes stale immediately,
 * without deleting keys individually (RedisService intentionally has no delete API).
 */
@Injectable()
export class DiscoveryCacheService {
  constructor(private readonly redis: RedisService) {}

  async version(): Promise<number> {
    const value = await this.redis.getJson<number>(VERSION_KEY);
    return typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : 0;
  }

  async invalidate(): Promise<void> {
    await this.redis.setJson(VERSION_KEY, Date.now(), VERSION_TTL_SECONDS);
  }
}
