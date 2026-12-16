import { Global, Module } from "@nestjs/common";
import { AuditService } from "./audit.service.js";
import { RateLimitGuard } from "./rate-limit.guard.js";

@Global()
@Module({
  providers: [AuditService, RateLimitGuard],
  exports: [AuditService, RateLimitGuard]
})
export class CommonModule {}


