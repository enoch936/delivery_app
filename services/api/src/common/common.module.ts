import { Global, Module } from "@nestjs/common";
import { AuditService } from "./audit.service.js";
import { RateLimitGuard } from "./rate-limit.guard.js";
import { AppCacheService } from "./cache/app-cache.service.js";

@Global()
@Module({
  providers: [AuditService, RateLimitGuard, AppCacheService],
  exports: [AuditService, RateLimitGuard, AppCacheService]
})
export class CommonModule {}


