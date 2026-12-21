import { Global, Module } from "@nestjs/common";
import { DiscoveryCacheService } from "./discovery-cache.service.js";
import { LatestLocationService } from "./latest-location.service.js";
import { RedisService } from "./redis.service.js";

@Global()
@Module({
  providers: [RedisService, LatestLocationService, DiscoveryCacheService],
  exports: [RedisService, LatestLocationService, DiscoveryCacheService]
})
export class RedisModule {}
