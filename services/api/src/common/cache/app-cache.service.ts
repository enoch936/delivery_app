import { Inject, Injectable, Logger, Optional, type OnModuleDestroy } from "@nestjs/common";
import { RedisService } from "../../redis/redis.service.js";

/**
 * Storage backend contract for AppCacheService. Implement this interface (or set
 * API_CACHE_STORE=redis when RedisService is configured) to move from the default
 * single-process in-memory store to a shared Redis store without touching callers.
 */
export interface CacheStore {
  get(key: string): Promise<string | null> | string | null;
  set(key: string, value: string, ttlMs: number): Promise<void> | void;
  delete(key: string): Promise<void> | void;
  increment(key: string, ttlMs: number): Promise<number> | number;
}

type MemoryEntry = { value: string; expiresAt: number; bytes: number };

export type InMemoryCacheOptions = Readonly<{
  maxEntries?: number;
  maxEntryBytes?: number;
  maxTotalBytes?: number;
}>;

/** Bounded LRU in-memory store with per-entry TTL and lazy/periodic expiry. */
export class InMemoryCacheStore implements CacheStore {
  private readonly entries = new Map<string, MemoryEntry>();
  private readonly maxEntries: number;
  private readonly maxEntryBytes: number;
  private maxTotalBytes: number;
  private totalBytes = 0;
  private readonly sweepTimer: NodeJS.Timeout;
  private writesSinceSweep = 0;

  constructor(options: InMemoryCacheOptions = {}) {
    this.maxEntries = Math.max(100, options.maxEntries ?? 5_000);
    this.maxEntryBytes = Math.max(16_384, options.maxEntryBytes ?? 512 * 1024);
    this.maxTotalBytes = Math.max(2 * 1024 * 1024, options.maxTotalBytes ?? 64 * 1024 * 1024);
    this.sweepTimer = setInterval(() => this.sweep(), 30_000);
    this.sweepTimer.unref();
  }

  get size(): number {
    return this.entries.size;
  }

  get bytes(): number {
    return this.totalBytes;
  }

  get(key: string): string | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.removeEntry(key, entry);
      return null;
    }
    // Refresh insertion order so Map iteration order doubles as LRU order.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: string, ttlMs: number): void {
    const bytes = Buffer.byteLength(value, "utf8");
    if (bytes > this.maxEntryBytes || bytes > this.maxTotalBytes || ttlMs <= 0) {
      this.delete(key);
      return;
    }
    const existing = this.entries.get(key);
    if (existing) this.removeEntry(key, existing);
    this.entries.set(key, { value, expiresAt: Date.now() + ttlMs, bytes });
    this.totalBytes += bytes;
    this.writesSinceSweep += 1;
    if (this.entries.size > this.maxEntries || this.totalBytes > this.maxTotalBytes || this.writesSinceSweep >= 256) {
      this.evictIfNeeded();
    }
  }

  delete(key: string): void {
    const entry = this.entries.get(key);
    if (entry) this.removeEntry(key, entry);
  }

  increment(key: string, ttlMs: number): number {
    const raw = this.get(key);
    const current = raw !== null && /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : 0;
    const next = Number.isSafeInteger(current) ? current + 1 : 1;
    this.set(key, String(next), ttlMs);
    return next;
  }

  clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }

  dispose(): void {
    clearInterval(this.sweepTimer);
    this.clear();
  }

  private removeEntry(key: string, entry: MemoryEntry): void {
    this.entries.delete(key);
    this.totalBytes = Math.max(0, this.totalBytes - entry.bytes);
  }

  private sweep(): void {
    const now = Date.now();
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.removeEntry(key, entry);
    }
    this.writesSinceSweep = 0;
    this.evictIfNeeded();
  }

  private evictIfNeeded(): void {
    for (const key of this.entries.keys()) {
      if (this.entries.size <= this.maxEntries * 0.9 && this.totalBytes <= this.maxTotalBytes * 0.9) break;
      const oldest = this.entries.get(key);
      if (oldest) this.removeEntry(key, oldest);
      else this.entries.delete(key);
    }
    this.writesSinceSweep = 0;
  }
}

/** Redis-backed CacheStore for multi-instance deployments (API_CACHE_STORE=redis). */
export class RedisCacheStore implements CacheStore {
  constructor(private readonly redis: RedisService) {}

  async get(key: string): Promise<string | null> {
    return this.redis.getJson<string | null>(key);
  }

  async set(key: string, value: string, ttlMs: number): Promise<void> {
    await this.redis.setJson(key, value, Math.max(1, Math.ceil(ttlMs / 1000)));
  }

  async delete(key: string): Promise<void> {
    await this.redis.del(key);
  }

  async increment(key: string, ttlMs: number): Promise<number> {
    const value = await this.redis.increment(key, Math.max(1, Math.ceil(ttlMs / 1000)));
    return value ?? 1;
  }
}

type CachedRecord<T> = {
  value: T;
  freshUntil: number;
  expiresAt: number;
};

export type RememberOptions<T = unknown> = Readonly<{
  ttlSeconds: number;
  tags?: readonly string[];
  /** Serve stale data up to this many extra seconds while refreshing in the background. */
  swrSeconds?: number;
  /** Return false to skip storing a loaded value (e.g. non-JSON stream/file responses). */
  shouldCache?: (value: T) => boolean;
  onHit?: (stale: boolean) => void;
}>;

const TAG_VERSION_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Shared application read cache. Defaults to bounded in-memory storage so caching
 * works with zero external dependencies, while keeping tag-based invalidation and
 * a pluggable CacheStore interface that can be switched to Redis later.
 */
@Injectable()
export class AppCacheService implements OnModuleDestroy {
  private readonly logger = new Logger(AppCacheService.name);
  private readonly localStore: InMemoryCacheStore;
  private readonly remoteStore: RedisCacheStore | null;
  private readonly useRemoteVersions: boolean;
  private readonly localTagVersions = new Map<string, number>();
  private readonly inflight = new Map<string, Promise<unknown>>();
  private hits = 0;
  private misses = 0;

  constructor(@Optional() @Inject(RedisService) redis?: RedisService | null) {
    const maxEntries = Number.parseInt(process.env.API_CACHE_MAX_ENTRIES ?? "", 10);
    const maxTotalMb = Number.parseInt(process.env.API_CACHE_MAX_MB ?? "", 10);
    this.localStore = new InMemoryCacheStore({
      ...(Number.isFinite(maxEntries) && maxEntries >= 100 ? { maxEntries } : {}),
      ...(Number.isFinite(maxTotalMb) && maxTotalMb >= 4 ? { maxTotalBytes: maxTotalMb * 1024 * 1024 } : {})
    });
    const wantsRedis = (process.env.API_CACHE_STORE ?? "memory").trim().toLowerCase() === "redis";
    if (wantsRedis && redis?.configured) {
      this.remoteStore = new RedisCacheStore(redis);
      this.useRemoteVersions = true;
    } else {
      this.remoteStore = null;
      this.useRemoteVersions = false;
    }
  }

  get stats(): Readonly<{ hits: number; misses: number; entries: number; bytes: number; inflight: number }> {
    return { hits: this.hits, misses: this.misses, entries: this.localStore.size, bytes: this.localStore.bytes, inflight: this.inflight.size };
  }

  onModuleDestroy(): void {
    this.localStore.dispose();
    this.localTagVersions.clear();
    this.inflight.clear();
  }

  /** Resolve a namespaced key against current tag versions. */
  async resolveKey(key: string, tags: readonly string[] = []): Promise<string> {
    if (tags.length === 0) return `appcache:${key}`;
    const versions = await Promise.all(tags.map(async (tag) => `${encodeURIComponent(tag)}.${await this.tagVersion(tag)}`));
    return `appcache:${key}|${versions.join(".")}`;
  }

  private resolveKeySync(key: string, tags: readonly string[] = []): string {
    if (tags.length === 0) return `appcache:${key}`;
    const versions = tags.map((tag) => `${encodeURIComponent(tag)}.${this.localTagVersions.get(tag) ?? 0}`);
    return `appcache:${key}|${versions.join(".")}`;
  }

  async tagVersion(tag: string): Promise<number> {
    if (!this.remoteStore || !this.useRemoteVersions) return this.localTagVersions.get(tag) ?? 0;
    const raw = await this.remoteStore.get(`appcache:tag:${encodeURIComponent(tag)}`);
    const remote = raw !== null && /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : 0;
    return Math.max(remote, this.localTagVersions.get(tag) ?? 0);
  }

  async get<T>(key: string, tags: readonly string[] = []): Promise<T | null> {
    const resolved = await this.resolveKey(key, tags);
    const record = this.readLocal<T>(resolved);
    if (record && record.freshUntil > Date.now()) {
      this.hits += 1;
      return record.value;
    }
    if (this.remoteStore) {
      const remoteRaw = await this.remoteStore.get(resolved);
      const remoteRecord = remoteRaw !== null ? this.parseRecord<T>(remoteRaw) : null;
      if (remoteRecord && remoteRecord.expiresAt > Date.now()) {
        this.localStore.set(resolved, remoteRaw!, Math.max(1_000, remoteRecord.expiresAt - Date.now()));
        this.hits += 1;
        return remoteRecord.value;
      }
    }
    this.misses += 1;
    return null;
  }

  async set<T>(key: string, value: T, options: RememberOptions<T>): Promise<void> {
    const now = Date.now();
    const record: CachedRecord<T> = {
      value,
      freshUntil: now + Math.max(0.5, options.ttlSeconds) * 1000,
      expiresAt: now + (Math.max(0.5, options.ttlSeconds) + Math.max(0, options.swrSeconds ?? 0)) * 1000
    };
    const ttlMs = Math.max(1_000, record.expiresAt - now);
    const serialized = JSON.stringify(record);
    const resolved = await this.resolveKey(key, options.tags ?? []);
    this.localStore.set(resolved, serialized, ttlMs);
    if (this.remoteStore) {
      await this.remoteStore.set(resolved, serialized, ttlMs);
    }
  }

  /**
   * Cache-aside with single-flight loading and optional stale-while-revalidate.
   * Keys are tagged; invalidating a tag immediately invalidates every key carrying it.
   */
  async remember<T>(key: string, load: () => Promise<T>, options: RememberOptions<T>): Promise<T> {
    const tags = options.tags ?? [];
    if (this.remoteStore) return this.rememberRemote(key, load, options, tags);

    const resolved = this.resolveKeySync(key, tags);
    const now = Date.now();
    const record = this.readLocal<T>(resolved);
    if (record && record.expiresAt > now) {
      if (record.freshUntil > now) {
        this.hits += 1;
        options.onHit?.(false);
        return record.value;
      }
      if ((options.swrSeconds ?? 0) > 0) {
        // Stale-while-revalidate: return stale now, refresh once in background.
        this.hits += 1;
        options.onHit?.(true);
        this.startBackgroundLoad(resolved, load, options);
        return record.value;
      }
    }

    this.misses += 1;
    return this.loadOnce(resolved, load, options);
  }

  private async rememberRemote<T>(key: string, load: () => Promise<T>, options: RememberOptions<T>, tags: readonly string[]): Promise<T> {
    const resolved = await this.resolveKey(key, tags);
    const record = this.readLocal<T>(resolved);
    if (record && record.freshUntil > Date.now()) {
      options.onHit?.(false);
      return record.value;
    }
    const writer = async (serialized: string, ttlMs: number) => {
      this.localStore.set(resolved, serialized, ttlMs);
      await this.remoteStore!.set(resolved, serialized, ttlMs);
    };
    const remoteRaw = await this.remoteStore!.get(resolved);
    const remoteRecord = remoteRaw !== null ? this.parseRecord<T>(remoteRaw) : null;
    if (remoteRecord && remoteRecord.freshUntil > Date.now()) {
      this.localStore.set(resolved, remoteRaw!, Math.max(1_000, remoteRecord.expiresAt - Date.now()));
      options.onHit?.(false);
      return remoteRecord.value;
    }
    return this.loadOnce(resolved, load, options, writer);
  }

  private readLocal<T>(resolved: string): CachedRecord<T> | null {
    const raw = this.localStore.get(resolved);
    return raw === null ? null : this.parseRecord<T>(raw);
  }

  private parseRecord<T>(raw: string): CachedRecord<T> | null {
    try {
      const parsed = JSON.parse(raw) as CachedRecord<T>;
      return parsed && typeof parsed.expiresAt === "number" && typeof parsed.freshUntil === "number" ? parsed : null;
    } catch {
      return null;
    }
  }

  private startBackgroundLoad<T>(resolved: string, load: () => Promise<T>, options: RememberOptions<T>): void {
    if (this.inflight.has(resolved)) return;
    void this.loadOnce(resolved, load, options).catch((error) => {
      this.logger.warn(`Background cache refresh failed for key: ${error instanceof Error ? error.message : "unknown error"}`);
    });
  }

  private async loadOnce<T>(
    resolved: string,
    load: () => Promise<T>,
    options: RememberOptions<T>,
    writer?: (serialized: string, ttlMs: number) => void | Promise<void>
  ): Promise<T> {
    const existing = this.inflight.get(resolved);
    if (existing) {
      options.onHit?.(false);
      return existing as Promise<T>;
    }

    const promise = (async () => {
      const value = await load();
      if (options.shouldCache && !options.shouldCache(value)) return value;
      const now = Date.now();
      const record: CachedRecord<T> = {
        value,
        freshUntil: now + Math.max(0.5, options.ttlSeconds) * 1000,
        expiresAt: now + (Math.max(0.5, options.ttlSeconds) + Math.max(0, options.swrSeconds ?? 0)) * 1000
      };
      const serialized = JSON.stringify(record);
      const ttlMs = Math.max(1_000, record.expiresAt - now);
      if (writer) await writer(serialized, ttlMs);
      else this.localStore.set(resolved, serialized, ttlMs);
      return value;
    })();

    this.inflight.set(resolved, promise);
    try {
      return await promise;
    } finally {
      this.inflight.delete(resolved);
    }
  }

  /**
   * Bump tag versions so every cached key carrying these tags is immediately bypassed.
   * Synchronous in local mode so invalidation is visible to the very next request.
   */
  invalidateTags(...tags: readonly string[]): void {
    const unique = [...new Set(tags.filter((tag) => tag.length > 0))];
    for (const tag of unique) {
      const next = (this.localTagVersions.get(tag) ?? 0) + 1;
      this.localTagVersions.set(tag, next);
      if (this.remoteStore && this.useRemoteVersions) {
        void this.remoteStore.increment(`appcache:tag:${encodeURIComponent(tag)}`, TAG_VERSION_TTL_MS).catch(() => undefined);
      }
    }
  }

  async invalidateTagList(tags: readonly string[]): Promise<void> {
    this.invalidateTags(...tags);
  }

  clear(): void {
    this.localStore.clear();
  }
}
