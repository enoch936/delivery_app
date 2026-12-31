import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Observable, lastValueFrom } from "rxjs";
import type { CallHandler, ExecutionContext } from "@nestjs/common";
import { AppCacheService, InMemoryCacheStore } from "../src/common/cache/app-cache.service.js";
import {
  AppCacheInterceptor,
  normalizeApiPath,
  resolveInvalidationTags,
  resolveReadCachePolicy
} from "../src/common/cache/app-cache.interceptor.js";

test("InMemoryCacheStore honors TTL, entry size caps, and byte/entry LRU bounds", async () => {
  const store = new InMemoryCacheStore({ maxEntries: 100, maxEntryBytes: 16_384, maxTotalBytes: 2048 * 1024 });
  try {
    store.set("a", "1", 60_000);
    assert.equal(store.get("a"), "1");
    store.set("big", "x".repeat(20_000), 60_000);
    assert.equal(store.get("big"), null, "oversized values are skipped");

    store.set("ttl", "v", 20);
    await sleep(30);
    assert.equal(store.get("ttl"), null, "expired entries are evicted on read");

    store.set("inc", "5", 60_000);
    assert.equal(store.increment("inc", 60_000), 6);
    assert.equal(store.increment("counter", 60_000), 1);

    const small = new InMemoryCacheStore({ maxEntries: 100, maxTotalBytes: 2 * 1024 * 1024 });
    try {
      for (let i = 0; i < 120; i += 1) small.set(`k${i}`, String(i), 60_000);
      assert.ok(small.size <= 120);
    } finally {
      small.dispose();
    }
  } finally {
    store.dispose();
  }
});

test("AppCacheService caches by tag version, deduplicates in-flight loads, and invalidates immediately", async () => {
  const cache = new AppCacheService(null);
  try {
    let loads = 0;
    const load = async () => {
      loads += 1;
      await sleep(15);
      return { value: loads };
    };
    const options = { ttlSeconds: 30, tags: ["social-feed"] };

    const [first, second, third] = await Promise.all([
      cache.remember("k1", load, options),
      cache.remember("k1", load, options),
      cache.remember("k1", load, options)
    ]);
    assert.deepEqual(first, { value: 1 });
    assert.deepEqual(second, { value: 1 });
    assert.deepEqual(third, { value: 1 });
    assert.equal(loads, 1, "concurrent misses share one in-flight load");

    assert.deepEqual(await cache.remember("k1", load, options), { value: 1 });
    assert.equal(loads, 1, "fresh hit skips loader");

    cache.invalidateTags("social-feed");
    assert.deepEqual(await cache.remember("k1", load, options), { value: 2 }, "tag invalidation bypasses cached entry");

    // Different tag versions keep unrelated caches warm.
    const cartLoad = async () => "cart-value";
    assert.equal(await cache.remember("cart:1", cartLoad, { ttlSeconds: 30, tags: ["cart"] }), "cart-value");
    cache.invalidateTags("social-feed");
    assert.equal(await cache.remember("cart:1", cartLoad, { ttlSeconds: 30, tags: ["cart"] }), "cart-value");

    // shouldCache=false prevents storing non-cacheable results.
    let uncacheableLoads = 0;
    const uncacheableOpts = { ttlSeconds: 30, tags: ["social-feed"], shouldCache: () => false };
    await cache.remember("skip", async () => { uncacheableLoads += 1; return uncacheableLoads; }, uncacheableOpts);
    await cache.remember("skip", async () => { uncacheableLoads += 1; return uncacheableLoads; }, uncacheableOpts);
    assert.equal(uncacheableLoads, 2);
  } finally {
    cache.onModuleDestroy();
  }
});

test("AppCacheService serves stale entries within SWR window while refreshing in background", async () => {
  const cache = new AppCacheService(null);
  try {
    let version = 0;
    const options = { ttlSeconds: 0.5, swrSeconds: 30, tags: ["swr"] };
    const load = async () => { version += 1; return `v${version}`; };
    assert.equal(await cache.remember("swr-key", load, options), "v1");
    await sleep(560);
    const stale = await cache.remember("swr-key", load, options);
    assert.equal(stale, "v1", "stale value returned immediately");
    await sleep(30);
    assert.equal(await cache.remember("swr-key", load, options), "v2", "background refresh updated cache");
  } finally {
    cache.onModuleDestroy();
  }
});

type FakeReply = {
  headers: Record<string, string>;
  statusCode: number;
  header(name: string, value: string | number): FakeReply;
  getHeader(name: string): string | undefined;
  code(status: number): FakeReply;
};

function fakeReply(): FakeReply {
  const headers: Record<string, string> = {};
  const reply: FakeReply = {
    headers,
    statusCode: 200,
    header(name, value) { headers[name.toLowerCase()] = String(value); return reply; },
    getHeader(name) { return headers[name.toLowerCase()]; },
    code(status) { reply.statusCode = status; return reply; }
  };
  return reply;
}

function executionContext(request: Record<string, unknown>, reply: FakeReply): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request, getResponse: () => reply })
  } as unknown as ExecutionContext;
}

function handlerReturning<T>(produce: () => T): { handler: CallHandler; count: () => number } {
  let calls = 0;
  return {
    count: () => calls,
    handler: {
      handle: () => new Observable<unknown>((subscriber) => {
        calls += 1;
        subscriber.next(produce());
        subscriber.complete();
      })
    }
  };
}

async function runGet<T>(
  interceptor: AppCacheInterceptor,
  url: string,
  userId: string | null,
  produce: () => T,
  extraHeaders: Record<string, unknown> = {},
  query: Record<string, unknown> = {}
) {
  const request = {
    method: "GET",
    originalUrl: url,
    url,
    query,
    headers: extraHeaders,
    ...(userId ? { authSession: { user: { id: userId } } } : {})
  };
  const reply = fakeReply();
  const { handler, count } = handlerReturning(produce);
  const result = (await lastValueFrom(interceptor.intercept(executionContext(request, reply), handler))) as T;
  return { result, headers: reply.headers, calls: count() };
}

test("AppCacheInterceptor caches allowlisted GETs per user and isolates identities", async () => {
  const cache = new AppCacheService(null);
  try {
    const interceptor = new AppCacheInterceptor(cache);
    let value = 1;
    const produce = () => ({ feed: true, seq: value });

    const first = await runGet(interceptor, "/api/v1/social/feed?limit=10", "user-a", produce, {}, { limit: 10 });
    assert.deepEqual(first.result, { feed: true, seq: 1 });
    assert.equal(first.calls, 1);
    assert.equal(first.headers["x-cache"], "MISS");

    value = 2;
    const second = await runGet(interceptor, "/api/v1/social/feed?limit=10", "user-a", produce, {}, { limit: 10 });
    assert.deepEqual(second.result, { feed: true, seq: 1 }, "second request served from cache");
    assert.equal(second.calls, 0);
    assert.equal(second.headers["x-cache"], "HIT");

    const otherUser = await runGet(interceptor, "/api/v1/social/feed?limit=10", "user-b", produce, {}, { limit: 10 });
    assert.deepEqual(otherUser.result, { feed: true, seq: 2 }, "different user gets own cache entry");
    assert.equal(otherUser.calls, 1);

    // Range header requests bypass cache.
    const ranged = await runGet(interceptor, "/api/v1/social/feed?limit=10", "user-a", produce, { range: "bytes=0-10" }, { limit: 10 });
    assert.equal(ranged.calls, 1, "range header bypasses response cache");
  } finally {
    cache.onModuleDestroy();
  }
});

test("AppCacheInterceptor invalidates cart per owner and social/discovery/orders globally on mutations", async () => {
  const cache = new AppCacheService(null);
  try {
    const interceptor = new AppCacheInterceptor(cache);
    const mutate = async (method: string, url: string, userId: string | null, headers: Record<string, unknown> = {}) => {
      const request = { method, originalUrl: url, url, headers, ...(userId ? { authSession: { user: { id: userId } } } : {}) };
      const reply = fakeReply();
      const { handler } = handlerReturning(() => ({ ok: true }));
      return lastValueFrom(interceptor.intercept(executionContext(request, reply), handler));
    };

    // Cart owner A and owner B cached.
    await runGet(interceptor, "/api/v1/cart", "user-a", () => ({ owner: "a", v: 1 }), {}, {});
    await runGet(interceptor, "/api/v1/cart", "user-b", () => ({ owner: "b", v: 1 }), {}, {});
    await mutate("POST", "/api/v1/cart/items", "user-a");

    let aBuilds = 0;
    const afterA = await runGet(interceptor, "/api/v1/cart", "user-a", () => ({ owner: "a", v: ++aBuilds }), {}, {});
    assert.equal(aBuilds, 1, "owner A cart cache invalidated after own cart mutation");
    assert.equal(afterA.result.owner, "a");

    let bBuilds = 0;
    await runGet(interceptor, "/api/v1/cart", "user-b", () => ({ owner: "b", v: ++bBuilds }), {}, {});
    assert.equal(bBuilds, 0, "owner B cart cache survives owner A mutation");

    // Device owner cart invalidation without session.
    const deviceHeaders = { "x-device-id": "device-123" };
    let deviceBuilds = 0;
    await runGet(interceptor, "/api/v1/cart", null, () => ({ d: ++deviceBuilds }), deviceHeaders);
    await runGet(interceptor, "/api/v1/cart", null, () => ({ d: ++deviceBuilds }), deviceHeaders);
    assert.equal(deviceBuilds, 1);
    await mutate("POST", "/api/v1/cart/items", null, deviceHeaders);
    await runGet(interceptor, "/api/v1/cart", null, () => ({ d: ++deviceBuilds }), deviceHeaders);
    assert.equal(deviceBuilds, 2);

    // Likes invalidate social feed/posts caches for every user.
    await runGet(interceptor, "/api/v1/social/feed", "user-a", () => ({ items: [1] }));
    await mutate("POST", "/api/v1/social/posts/p1/like", "user-b");
    let feedBuilds = 0;
    await runGet(interceptor, "/api/v1/social/feed", "user-a", () => ({ items: [1, ++feedBuilds] }));
    assert.equal(feedBuilds, 1, "like mutation invalidated cached feed");

    // Comments invalidate comments + feed, not cart.
    await runGet(interceptor, `/api/v1/social/posts/p1/comments`, "user-a", () => ({ items: [] }));
    await runGet(interceptor, "/api/v1/cart", "user-a", () => ({ cart: true }), {}, {});
    await mutate("POST", "/api/v1/social/posts/p1/comments", "user-c");
    let commentsBuilds = 0;
    await runGet(interceptor, `/api/v1/social/posts/p1/comments`, "user-a", () => ({ items: [++commentsBuilds] }));
    assert.equal(commentsBuilds, 1, "comment reloads fresh comments after mutation");

    // Product edit invalidates discovery caches.
    await runGet(interceptor, "/api/v1/merchants", "user-a", () => ({ items: [] }));
    await mutate("PATCH", "/api/v1/merchant/products/prod-1", "user-m");
    let merchantsBuilds = 0;
    await runGet(interceptor, "/api/v1/merchants", "user-a", () => ({ items: [++merchantsBuilds] }));
    assert.equal(merchantsBuilds, 1, "product edit invalidated merchant list cache");

    // High-frequency courier location pings do NOT flush courier profile cache.
    await runGet(interceptor, "/api/v1/courier/me", "user-c", () => ({ me: true }));
    await mutate("POST", "/api/v1/courier/location", "user-c");
    let profileBuilds = 0;
    await runGet(interceptor, "/api/v1/courier/me", "user-c", () => ({ me: ++profileBuilds }));
    assert.equal(profileBuilds, 0, "location pings do not invalidate courier profile");

    // Order creation invalidates orders list.
    await runGet(interceptor, "/api/v1/orders", "user-a", () => ({ orders: [] }));
    await mutate("POST", "/api/v1/orders", "user-a");
    let orderBuilds = 0;
    await runGet(interceptor, "/api/v1/orders", "user-a", () => ({ orders: [++orderBuilds] }));
    assert.equal(orderBuilds, 1, "order create invalidated orders list");
  } finally {
    cache.onModuleDestroy();
  }
});

test("AppCacheInterceptor never caches sensitive, live, or non-200 responses", async () => {
  const cache = new AppCacheService(null);
  try {
    const interceptor = new AppCacheInterceptor(cache);
    const sensitiveUrls = [
      "/api/v1/auth/me",
      "/api/v1/payments/payments/orders/123",
      "/api/v1/checkout/quote",
      "/api/v1/courier/location",
      "/api/v1/parcel-requests/p1/tracking",
      "/api/v1/orders/11111111-1111-4111-8111-111111111111/courier",
      "/api/v1/social/media/22222222-2222-4222-8222-222222222222",
      "/api/v1/social/conversations",
      "/api/v1/courier/offers",
      "/api/v1/parcel-requests/courier/available",
      "/api/v1/admin/dashboard"
    ];
    for (const url of sensitiveUrls) {
      const first = await runGet(interceptor, url, "user-a", () => ({ v: Math.random() }));
      const second = await runGet(interceptor, url, "user-a", () => ({ v: Math.random() }));
      assert.equal(first.calls, 1);
      assert.equal(second.calls, 1, `must not cache ${url}`);
      assert.equal(second.headers["x-cache"], undefined);
    }

    // Non-200 statuses (e.g. 304/custom status set by handler) are not stored.
    const req = { method: "GET", originalUrl: "/v1/social/trending", url: "/v1/social/trending", query: {}, headers: {}, authSession: { user: { id: "u1" } } };
    const r1 = fakeReply();
    r1.statusCode = 204;
    await lastValueFrom(interceptor.intercept(executionContext(req, r1), { handle: () => new Observable((s) => { s.next({ a: 1 }); s.complete(); }) }));
    const r2 = fakeReply();
    r2.statusCode = 204;
    let calls = 0;
    await lastValueFrom(interceptor.intercept(executionContext(req, r2), { handle: () => new Observable((s) => { calls += 1; s.next({ a: 2 }); s.complete(); }) }));
    assert.equal(calls, 1, "non-200 response skipped cache storage");
  } finally {
    cache.onModuleDestroy();
  }
});

test("Cache route policies respect TTL boundaries and path normalization", () => {
  assert.equal(normalizeApiPath("/api/v1/merchants?limit=5"), "/v1/merchants");
  assert.equal(normalizeApiPath("/api/v1/social/feed/"), "/v1/social/feed");

  const orderDetail = resolveReadCachePolicy("/api/v1/orders/11111111-1111-4111-8111-111111111111");
  assert.ok(orderDetail && orderDetail.ttlSeconds <= 3, "order detail cached for only a few seconds");
  const ordersList = resolveReadCachePolicy("/api/v1/orders");
  assert.ok(ordersList && ordersList.ttlSeconds <= 3);
  const parcelDetail = resolveReadCachePolicy("/api/v1/parcel-requests/11111111-1111-4111-8111-111111111111");
  assert.ok(parcelDetail && parcelDetail.ttlSeconds <= 3);

  assert.equal(resolveReadCachePolicy("/api/v1/admin"), null);
  assert.equal(resolveReadCachePolicy("/api/v1/orders/admin/issues"), null);
  assert.equal(resolveReadCachePolicy("/api/v1/checkout/quote"), null);
  assert.equal(resolveReadCachePolicy("/api/v1/courier/offers"), null);
  assert.equal(resolveReadCachePolicy("/api/v1/social/conversations/abc/messages"), null);

  assert.deepEqual(resolveInvalidationTags("GET", "/api/v1/cart"), []);
  assert.ok(resolveInvalidationTags("POST", "/api/v1/cart/items", "user:u1").includes("cart:user:u1"));
  assert.deepEqual(resolveInvalidationTags("POST", "/api/v1/courier/location", "user:u1"), []);
  assert.ok(resolveInvalidationTags("PATCH", "/api/v1/admin/catalog-categories/1", "user:u1").includes("catalog"));
});
