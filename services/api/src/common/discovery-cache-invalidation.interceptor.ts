import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from "@nestjs/common";
import { Observable, tap } from "rxjs";
import { DiscoveryCacheService } from "../redis/discovery-cache.service.js";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const DISCOVERY_WRITE_PATH = /^\/api\/v1\/(?:merchant|admin)\//i;

/**
 * Merchant/admin writes change data served by discovery (menus, categories,
 * products, offers, hours). Bump the shared cache version after a successful
 * response so the next discovery read bypasses stale cached entries.
 */
@Injectable()
export class DiscoveryCacheInvalidationInterceptor implements NestInterceptor {
  constructor(private readonly cache: DiscoveryCacheService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<{ method?: string; originalUrl?: string; url?: string }>();
    if (!MUTATING_METHODS.has(String(request.method ?? "").toUpperCase())) return next.handle();
    const path = (request.originalUrl ?? request.url ?? "").split("?")[0] ?? "";
    if (!DISCOVERY_WRITE_PATH.test(path)) return next.handle();
    return next.handle().pipe(tap(() => { void this.cache.invalidate(); }));
  }
}
