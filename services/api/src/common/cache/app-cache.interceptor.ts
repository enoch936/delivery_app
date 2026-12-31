import { CallHandler, ExecutionContext, Injectable, NestInterceptor, StreamableFile } from "@nestjs/common";
import { firstValueFrom, from, Observable, switchMap, tap } from "rxjs";
import { AppCacheService } from "./app-cache.service.js";

export type CacheScope = "public" | "user" | "owner" | "auto";

export type ReadCachePolicy = Readonly<{
  ttlSeconds: number;
  swrSeconds?: number;
  scope: CacheScope;
  tags: readonly string[];
}>;

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const UUID_SEGMENT = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const OWNER_SCOPED_TAGS = new Set(["cart", "addresses", "favorites"]);

/** Path helpers that are independent of Nest DI so policies are easy to unit test. */
export function normalizeApiPath(url: string): string {
  const pathOnly = (url.split("?")[0] ?? "").trim();
  if (!pathOnly) return "/";
  const withoutPrefix = pathOnly.startsWith("/api/") ? pathOnly.slice(4) : pathOnly === "/api" ? "/" : pathOnly;
  return withoutPrefix.length > 1 && withoutPrefix.endsWith("/") ? withoutPrefix.slice(0, -1) : withoutPrefix;
}

/**
 * Explicit allowlist of safe, read-heavy GET routes. Anything not listed stays
 * uncached and keeps the global `Cache-Control: no-store` default (auth, payments,
 * checkout quotes, live courier location/tracking, chat messages, admin data, etc.).
 */
export function resolveReadCachePolicy(rawPath: string): ReadCachePolicy | null {
  const path = normalizeApiPath(rawPath);
  if (!path.startsWith("/v1/")) return null;

  // Static reference / app configuration.
  if (path === "/v1/service-categories" || path === "/v1/catalog-categories") {
    return { ttlSeconds: 60, swrSeconds: 120, scope: "public", tags: ["discovery", "catalog"] };
  }
  if (path === "/v1/parcel-requests/delivery-types") {
    return { ttlSeconds: 120, swrSeconds: 120, scope: "public", tags: ["parcel-config"] };
  }
  if (path === "/v1/maps/config" || path === "/v1/config" || path === "/v1/platform/configuration" || path === "/v1/support/categories") {
    return { ttlSeconds: 60, swrSeconds: 60, scope: "public", tags: ["app-config"] };
  }
  if (path === "/v1/zones") {
    return { ttlSeconds: 60, swrSeconds: 60, scope: "public", tags: ["zones"] };
  }
  if (path === "/v1/subscriptions/plans") {
    return { ttlSeconds: 60, swrSeconds: 60, scope: "public", tags: ["subscriptions"] };
  }
  if (path === "/v1/promotions") {
    return { ttlSeconds: 20, swrSeconds: 30, scope: "auto", tags: ["promotions"] };
  }

  // Discovery, merchants, storefronts, products, search.
  if (path === "/v1/discovery/home") {
    return { ttlSeconds: 15, swrSeconds: 30, scope: "auto", tags: ["discovery"] };
  }
  if (path === "/v1/discovery/products") {
    return { ttlSeconds: 20, swrSeconds: 30, scope: "auto", tags: ["discovery", "products"] };
  }
  if (path === "/v1/merchants" || new RegExp(`^/v1/merchants/[^/]+(?:/products)?$`).test(path)) {
    return { ttlSeconds: 20, swrSeconds: 30, scope: "auto", tags: ["discovery", "merchants", "products"] };
  }
  if (/^\/v1\/storefronts\/[^/]+(?:\/products)?$/.test(path) || new RegExp(`^/v1/storefronts/id/${UUID_SEGMENT}(?:/products)?$`).test(path)) {
    return { ttlSeconds: 20, swrSeconds: 30, scope: "auto", tags: ["discovery", "merchants", "products"] };
  }
  if (path === "/v1/search") {
    return { ttlSeconds: 15, swrSeconds: 20, scope: "auto", tags: ["discovery", "products", "merchants"] };
  }
  if (path === "/v1/search/suggestions") {
    return { ttlSeconds: 20, swrSeconds: 30, scope: "public", tags: ["discovery"] };
  }
  if (path === "/v1/favorites" || path === "/v1/favorites/products") {
    return { ttlSeconds: 15, scope: "owner", tags: ["favorites"] };
  }

  // Reviews.
  if (/^\/v1\/reviews\/(?:merchant|user)\/[^/]+$/.test(path)) {
    return { ttlSeconds: 15, scope: "public", tags: ["reviews", "merchants"] };
  }
  if (path === "/v1/reviews/me" || path === "/v1/reviews/pending" || /^\/v1\/reviews\/order\/[^/]+$/.test(path)) {
    return { ttlSeconds: 10, scope: "user", tags: ["reviews"] };
  }

  // Public storefront social feed (viewer-independent payload).
  if (/^\/v1\/social\/public\/merchants\/[^/]+\/feed$/.test(path)) {
    return { ttlSeconds: 20, swrSeconds: 30, scope: "public", tags: ["social-feed", "social-posts"] };
  }

  // Authenticated social reads (viewer-specific flags such as viewerLiked -> user scope).
  if (path.startsWith("/v1/social/")) {
    if (path.includes("/conversations") || path.includes("/media/") || path.includes("/admin/")) return null;
    if (
      path === "/v1/social/feed" ||
      path === "/v1/social/bookmarks" ||
      /^\/v1\/social\/communities\/[^/]+\/posts$/.test(path) ||
      /^\/v1\/social\/(?:merchants|businesses)\/[^/]+\/(?:studio\/)?posts$/.test(path) ||
      /^\/v1\/social\/profiles\/[^/]+\/posts$/.test(path)
    ) {
      return { ttlSeconds: 10, swrSeconds: 15, scope: "user", tags: ["social-feed", "social-posts"] };
    }
    if (path === "/v1/social/discover") {
      return { ttlSeconds: 15, swrSeconds: 30, scope: "user", tags: ["social-discover", "social-feed"] };
    }
    if (path === "/v1/social/trending") {
      return { ttlSeconds: 20, swrSeconds: 30, scope: "user", tags: ["social-trending", "social-feed"] };
    }
    if (path === "/v1/social/communities" || path === "/v1/social/communities/mine") {
      return { ttlSeconds: 15, scope: "user", tags: ["social-communities"] };
    }
    if (/^\/v1\/social\/communities\/[^/]+\/requests$/.test(path)) {
      return { ttlSeconds: 10, scope: "user", tags: ["social-communities"] };
    }
    if (/^\/v1\/social\/posts\/[^/]+\/comments$/.test(path)) {
      return { ttlSeconds: 8, scope: "user", tags: ["social-comments"] };
    }
    if (/^\/v1\/social\/posts\/[^/]+$/.test(path)) {
      return { ttlSeconds: 10, scope: "user", tags: ["social-posts", "social-feed"] };
    }
    if (
      path === "/v1/social/profile/me" ||
      path === "/v1/social/actors/me" ||
      path === "/v1/social/follow-requests" ||
      path === "/v1/social/blocks" ||
      /^\/v1\/social\/profiles\/[^/]+(?:\/(?:followers|following))?$/.test(path) ||
      /^\/v1\/social\/(?:merchants|businesses)\/[^/]+\/(?:(?:studio\/)?profile|followers|follow-requests)$/.test(path)
    ) {
      return { ttlSeconds: 15, scope: "user", tags: ["social-profiles"] };
    }
    return null;
  }

  // Community management reads (messages/events/mutes/typing/read stay live).
  if (path.startsWith("/v1/communities/")) {
    if (/^\/v1\/communities\/invites\/[^/]+$/.test(path)) {
      return { ttlSeconds: 15, scope: "user", tags: ["communities"] };
    }
    if (/^\/v1\/communities\/[^/]+$/.test(path) || /^\/v1\/communities\/[^/]+\/(?:members|channels)$/.test(path)) {
      return { ttlSeconds: 5, scope: "user", tags: ["communities"] };
    }
    return null;
  }

  // Cart (owner scoped by userId or anonymous x-device-id).
  if (path === "/v1/cart" || path === "/v1/cart/all") {
    return { ttlSeconds: 10, scope: "owner", tags: ["cart"] };
  }

  // Orders & parcels: never cached longer than a few seconds (order/parcel status).
  if (path === "/v1/orders" || new RegExp(`^/v1/orders/${UUID_SEGMENT}$`).test(path)) {
    return { ttlSeconds: 3, scope: "user", tags: ["orders"] };
  }
  if (path === "/v1/parcel-requests" || new RegExp(`^/v1/parcel-requests/${UUID_SEGMENT}$`).test(path)) {
    return { ttlSeconds: 3, scope: "user", tags: ["parcels"] };
  }
  if (path === "/v1/parcel-requests/courier/history") {
    return { ttlSeconds: 15, scope: "user", tags: ["parcels"] };
  }

  // Courier profile/earnings + short-lived active delivery reads.
  if (path === "/v1/courier/me" || path === "/v1/courier/verification/requirements") {
    return { ttlSeconds: 15, scope: "user", tags: ["courier-profile"] };
  }
  if (path === "/v1/courier/earnings") {
    return { ttlSeconds: 10, scope: "user", tags: ["courier-earnings"] };
  }
  if (path === "/v1/courier/deliveries" || path === "/v1/courier/deliveries/active" || new RegExp(`^/v1/courier/deliveries/${UUID_SEGMENT}$`).test(path)) {
    return { ttlSeconds: 3, scope: "user", tags: ["courier-deliveries", "orders"] };
  }

  // User profile & addresses.
  if (path === "/v1/users/me") {
    return { ttlSeconds: 15, scope: "user", tags: ["users"] };
  }
  if (/^\/v1\/users\/[^/]+\/public$/.test(path)) {
    return { ttlSeconds: 20, scope: "user", tags: ["users", "social-profiles"] };
  }
  if (path === "/v1/addresses") {
    return { ttlSeconds: 20, scope: "owner", tags: ["addresses"] };
  }
  if (path === "/v1/business/accounts" || new RegExp(`^/v1/business/accounts/${UUID_SEGMENT}$`).test(path)) {
    return { ttlSeconds: 15, scope: "user", tags: ["business"] };
  }

  return null;
}

/** Tags invalidated after a successful mutating request. */
export function resolveInvalidationTags(method: string, rawPath: string, ownerIdentity = "anonymous"): string[] {
  const verb = method.toUpperCase();
  if (!MUTATING_METHODS.has(verb)) return [];
  const path = normalizeApiPath(rawPath);

  if (path.startsWith("/v1/cart")) return ownerTags(["cart"], ownerIdentity);
  if (path.startsWith("/v1/addresses")) return ownerTags(["addresses"], ownerIdentity);
  if (path.startsWith("/v1/favorites")) return ownerTags(["favorites"], ownerIdentity);

  if (path.startsWith("/v1/auth") || path.startsWith("/v1/payments") || path.startsWith("/v1/checkout")) return [];

  // Live courier location pings & typing indicators must not flush read caches.
  if (path === "/v1/courier/location" || path.endsWith("/typing")) return [];

  // Parcel quote estimation has no side effects on parcel state.
  if (path === "/v1/parcel-requests/quote") return [];

  if (path.startsWith("/v1/parcel-requests")) {
    const tags = ["parcels", "orders", "courier-deliveries", "courier-earnings"];
    if (path.includes("/delivery-types")) tags.push("parcel-config");
    return tags;
  }

  if (path.startsWith("/v1/courier")) {
    if (path.includes("/deliveries")) return ["courier-deliveries", "orders", "courier-earnings", "parcels"];
    if (path.includes("/earnings")) return ["courier-earnings"];
    return ["courier-profile"];
  }

  if (path.startsWith("/v1/orders")) {
    return ["orders", "courier-deliveries", "parcels", "courier-earnings"];
  }

  if (path.startsWith("/v1/social")) {
    if (path.startsWith("/v1/social/media/uploads")) return [];
    if (path.includes("/conversations") || path.endsWith("/messages")) return [];
    if (path.startsWith("/v1/social/comments/") || /\/posts\/[^/]+\/comments/.test(path)) {
      return ["social-comments", "social-posts", "social-feed"];
    }
    if (path.startsWith("/v1/social/public/")) return ["social-feed", "social-posts"];
    return ["social-feed", "social-posts", "social-comments", "social-discover", "social-trending", "social-profiles", "social-communities"];
  }

  if (path.startsWith("/v1/communities")) {
    return ["communities", "social-communities"];
  }

  if (path.startsWith("/v1/reviews")) {
    return ["reviews", "merchants", "discovery"];
  }

  if (path.startsWith("/v1/merchant")) {
    const tags = ["discovery", "merchants", "products", "reviews", "promotions"];
    if (path.includes("/orders")) tags.push("orders", "courier-deliveries", "parcels", "courier-earnings");
    if (path.startsWith("/v1/merchant/me") || path.includes("/profile")) tags.push("social-profiles");
    return tags;
  }

  if (path.startsWith("/v1/admin")) {
    return ["discovery", "catalog", "merchants", "products", "reviews", "promotions", "parcel-config", "app-config", "zones", "subscriptions", "users", "social-profiles", "courier-profile", "orders"];
  }

  if (path.startsWith("/v1/users")) {
    return ["users", "social-profiles"];
  }

  if (path.startsWith("/v1/business")) {
    return ["business", "social-profiles"];
  }

  if (path.startsWith("/v1/promotions")) return ["promotions"];
  if (path.startsWith("/v1/zones")) return ["zones"];
  if (path.startsWith("/v1/subscriptions")) return ["subscriptions"];
  if (path.startsWith("/v1/support")) return ["app-config"];

  return [];
}

type CacheableRequest = {
  method?: string;
  originalUrl?: string;
  url?: string;
  query?: Record<string, unknown>;
  headers?: Record<string, unknown>;
  authSession?: { user?: { id?: string } };
};

type CacheableReply = {
  statusCode?: number;
  header(name: string, value: string | number): unknown;
  getHeader?(name: string): unknown;
};

type CachedHttpEntry = {
  status: number;
  body: unknown;
  cacheControl: string | null;
};

export function resolveCacheIdentity(scope: CacheScope, request: CacheableRequest): string | null {
  const userId = request.authSession?.user?.id;
  const rawDevice = request.headers?.["x-device-id"];
  const deviceId = typeof rawDevice === "string" && rawDevice.trim() ? rawDevice.trim() : null;
  if (scope === "public") return "public";
  if (scope === "user") return userId ? `user:${userId}` : null;
  if (scope === "auto") return userId ? `user:${userId}` : "public";
  if (userId) return `user:${userId}`;
  if (deviceId) return `device:${deviceId}`;
  return null;
}

export function ownerTags(tags: readonly string[], ownerIdentity: string): string[] {
  return tags.map((tag) => `${tag}:${ownerIdentity}`);
}

export function tagsForPolicy(policy: ReadCachePolicy, ownerIdentity: string): string[] {
  return policy.tags.map((tag) => (OWNER_SCOPED_TAGS.has(tag) ? `${tag}:${ownerIdentity}` : tag));
}

function stableSerialize(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map((item) => stableSerialize(item)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableSerialize(v)}`).join(",")}}`;
}

function queryForKey(request: CacheableRequest): Record<string, unknown> {
  if (request.query && typeof request.query === "object" && Object.keys(request.query).length > 0) return request.query;
  const rawUrl = request.originalUrl ?? request.url ?? "";
  const queryIndex = rawUrl.indexOf("?");
  if (queryIndex < 0) return {};
  const params = new URLSearchParams(rawUrl.slice(queryIndex + 1));
  const result: Record<string, unknown> = {};
  for (const key of new Set(params.keys())) {
    const all = params.getAll(key);
    result[key] = all.length > 1 ? all : all[0];
  }
  return result;
}

function isCacheableBody(value: unknown): boolean {
  if (value === undefined) return false;
  if (value === null) return true;
  if (value instanceof StreamableFile || Buffer.isBuffer(value)) return false;
  if (typeof value === "object" && typeof (value as { getStream?: unknown }).getStream === "function") return false;
  return true;
}

/**
 * Global read-through HTTP cache backed by AppCacheService (in-memory by default,
 * Redis-ready). Only allowlisted GET routes with 200 JSON responses are cached;
 * mutations invalidate domain tags on success.
 */
@Injectable()
export class AppCacheInterceptor implements NestInterceptor {
  constructor(private readonly cache: AppCacheService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<CacheableRequest>();
    const reply = http.getResponse<CacheableReply>();
    const method = String(request.method ?? "GET").toUpperCase();
    const rawUrl = String(request.originalUrl ?? request.url ?? "");
    const path = normalizeApiPath(rawUrl);

    if (MUTATING_METHODS.has(method)) {
      const ownerIdentity = resolveCacheIdentity("owner", request) ?? "anonymous";
      const tags = resolveInvalidationTags(method, path, ownerIdentity);
      if (tags.length === 0) return next.handle();
      return next.handle().pipe(
        tap({
          next: () => {
            this.cache.invalidateTags(...tags);
          }
        })
      );
    }

    if (method !== "GET") return next.handle();
    if (request.headers?.range || request.headers?.upgrade) return next.handle();
    const accept = request.headers?.accept;
    if (typeof accept === "string" && accept.includes("text/event-stream")) return next.handle();

    const policy = resolveReadCachePolicy(path);
    if (!policy) return next.handle();

    const identity = resolveCacheIdentity(policy.scope, request);
    if (!identity) return next.handle();

    const key = `http:v1:${path}?${stableSerialize(queryForKey(request))}|${identity}`;
    const tags = tagsForPolicy(policy, identity);
    let cacheHit = false;

    return from(
      this.cache.remember<CachedHttpEntry>(
        key,
        async () => {
          const body = await firstValueFrom(next.handle());
          const status = typeof reply.statusCode === "number" ? reply.statusCode : 200;
          const rawHeader = reply.getHeader?.("Cache-Control") ?? reply.getHeader?.("cache-control");
          const cacheControl = rawHeader === undefined || rawHeader === null ? null : String(rawHeader);
          return { status, body, cacheControl };
        },
        {
          ttlSeconds: policy.ttlSeconds,
          ...(policy.swrSeconds !== undefined ? { swrSeconds: policy.swrSeconds } : {}),
          tags,
          shouldCache: (entry) => entry.status === 200 && isCacheableBody(entry.body) && !entry.cacheControl?.includes("no-store"),
          onHit: (stale) => {
            cacheHit = true;
            reply.header("X-Cache", stale ? "HIT-STALE" : "HIT");
          }
        }
      )
    ).pipe(
      switchMap((entry) => {
        if (entry.cacheControl && !reply.getHeader?.("Cache-Control") && !reply.getHeader?.("cache-control")) {
          reply.header("Cache-Control", entry.cacheControl);
        }
        if (!cacheHit) reply.header("X-Cache", "MISS");
        return Promise.resolve(entry.body);
      })
    );
  }
}
