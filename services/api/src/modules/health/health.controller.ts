import { Controller, Get, ServiceUnavailableException, UseGuards } from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { DatabaseService } from "../../database/database.service.js";
import { RedisService } from "../../redis/redis.service.js";
import { RateLimitGuard } from "../../common/rate-limit.guard.js";

@ApiTags("health")
@Controller("health")
export class HealthController {
  constructor(
    private readonly database: DatabaseService,
    private readonly redis: RedisService
  ) {}

  @Get("live")
  @ApiOkResponse({ description: "The API process is running." })
  live(): { status: "ok"; timestamp: string } {
    return { status: "ok", timestamp: new Date().toISOString() };
  }

  @UseGuards(RateLimitGuard)
  @Get("ready")
  @ApiOkResponse({ description: "The API process can serve persisted requests." })
  async ready(): Promise<{
    status: "ok";
    checks: { database: "ok"; redis: "ok" | "degraded" | "not_configured" };
    timestamp: string;
  }> {
    const db = (this as any).database ?? (this as any).db;
    if (!db || typeof db.isReady !== "function") throw new ServiceUnavailableException("Readiness checks failed.");
    if (!(await db.isReady())) throw new ServiceUnavailableException("Readiness checks failed.");
    const redis = (this as any).redis;
    const redisConfigured = redis && typeof redis === "object" ? (redis as any).configured === true : false;
    const redisReady = redisConfigured && typeof redis.isReady === "function" ? await redis.isReady() : false;
    return {
      status: "ok",
      checks: {
        database: "ok",
        redis: !redisConfigured ? "not_configured" : redisReady ? "ok" : "degraded",
      },
      timestamp: new Date().toISOString()
    };
  }
}
