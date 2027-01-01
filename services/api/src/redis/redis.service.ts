import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { createClient, type RedisClientType } from "redis";
import { readRuntimeConfig } from "../config/runtime-config.js";

@Injectable()
export class RedisService implements OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private client: RedisClientType | null = null;
  private connecting: Promise<RedisClientType | null> | null = null;
  private warned = false;
  private readonly localSubscribers = new Map<string, Set<(payload: unknown) => void>>();

  get configured(): boolean {
    return Boolean(readRuntimeConfig().redisUrl);
  }

  async isReady(): Promise<boolean> {
    if (!this.configured) return false;
    const client = await this.getClient();
    if (!client) return false;
    try {
      return (await client.ping()) === "PONG";
    } catch {
      return false;
    }
  }

  async getJson<T>(key: string): Promise<T | null> {
    const client = await this.getClient();
    if (!client) return null;
    try {
      const value = await client.get(key);
      return value === null ? null : (JSON.parse(value) as T);
    } catch (error) {
      this.warnOnce(`Redis read failed: ${messageOf(error)}`);
      return null;
    }
  }

  async getManyJson<T>(keys: readonly string[]): Promise<Map<string, T> | null> {
    const client = await this.getClient();
    if (!client) return null;
    if (keys.length === 0) return new Map<string, T>();
    try {
      const values = await client.mGet([...keys]);
      const result = new Map<string, T>();
      for (let index = 0; index < keys.length; index += 1) {
        const value = values[index];
        if (value === null || value === undefined) continue;
        result.set(keys[index]!, JSON.parse(value) as T);
      }
      return result;
    } catch (error) {
      this.warnOnce(`Redis batch read failed: ${messageOf(error)}`);
      return null;
    }
  }

  async setJson(key: string, value: unknown, ttlSeconds: number): Promise<boolean> {
    const client = await this.getClient();
    if (!client) return false;
    try {
      await client.set(key, JSON.stringify(value), { EX: Math.max(1, Math.round(ttlSeconds)) });
      return true;
    } catch (error) {
      this.warnOnce(`Redis write failed: ${messageOf(error)}`);
      return false;
    }
  }

  async del(key: string): Promise<boolean> {
    const client = await this.getClient();
    if (!client) return false;
    try {
      await client.del(key);
      return true;
    } catch (error) {
      this.warnOnce(`Redis delete failed: ${messageOf(error)}`);
      return false;
    }
  }

  async setIfAbsent(key: string, ttlMilliseconds: number): Promise<boolean | null> {
    const client = await this.getClient();
    if (!client) return null;
    try {
      return (await client.set(key, "1", { NX: true, PX: Math.max(1, Math.round(ttlMilliseconds)) })) === "OK";
    } catch (error) {
      this.warnOnce(`Redis throttle failed: ${messageOf(error)}`);
      return null;
    }
  }

  async increment(key: string, windowSeconds: number): Promise<number | null> {
    const client = await this.getClient();
    if (!client) return null;
    try {
      const count = await client.incr(key);
      if (count === 1) await client.expire(key, Math.max(1, Math.round(windowSeconds)));
      return count;
    } catch (error) {
      this.warnOnce(`Redis increment failed: ${messageOf(error)}`);
      return null;
    }
  }

  async publish(channel: string, payload: unknown): Promise<void> {
    const client = await this.getClient();
    if (!client) {
      this.publishLocally(channel, payload);
      return;
    }
    try {
      await client.publish(channel, JSON.stringify(payload));
    } catch (error) {
      this.warnOnce(`Redis publish failed: ${messageOf(error)}`);
      this.publishLocally(channel, payload);
    }
  }

  async subscribe(channel: string, onMessage: (payload: unknown) => void): Promise<() => Promise<void>> {
    const unsubscribeLocally = this.subscribeLocally(channel, onMessage);
    const url = readRuntimeConfig().redisUrl;
    if (!url) return async () => unsubscribeLocally();
    try {
      const subscriber = createClient({
        url,
        socket: { connectTimeout: 2_000, reconnectStrategy: (retries) => (retries > 10 ? false : Math.min(250 * retries, 2_000)) }
      });
      subscriber.on("error", (error) => this.warnOnce(`Redis subscribe error: ${messageOf(error)}`));
      await subscriber.connect();
      await subscriber.subscribe(channel, (message) => {
        try { onMessage(JSON.parse(message)); } catch { /* ignore malformed */ }
      });
      return async () => {
        unsubscribeLocally();
        await subscriber.unsubscribe(channel).catch(() => undefined);
        await subscriber.quit().catch(() => undefined);
      };
    } catch (error) {
      this.warnOnce(`Redis subscribe unavailable: ${messageOf(error)}`);
      return async () => unsubscribeLocally();
    }
  }

  private subscribeLocally(channel: string, onMessage: (payload: unknown) => void): () => void {
    const subscribers = this.localSubscribers.get(channel) ?? new Set<(payload: unknown) => void>();
    subscribers.add(onMessage);
    this.localSubscribers.set(channel, subscribers);
    return () => {
      subscribers.delete(onMessage);
      if (subscribers.size === 0) this.localSubscribers.delete(channel);
    };
  }

  private publishLocally(channel: string, payload: unknown): void {
    for (const onMessage of this.localSubscribers.get(channel) ?? []) {
      try {
        onMessage(payload);
      } catch (error) {
        this.warnOnce(`Local realtime delivery failed: ${messageOf(error)}`);
      }
    }
  }

  private getClient(): Promise<RedisClientType | null> {
    const url = readRuntimeConfig().redisUrl;
    if (!url) return Promise.resolve(null);
    if (this.client?.isOpen) return Promise.resolve(this.client);
    if (this.connecting) return this.connecting;
    this.connecting = this.connect(url).finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private async connect(url: string): Promise<RedisClientType | null> {
    try {
      const client = createClient({
        url,
        socket: {
          connectTimeout: 2_000,
          reconnectStrategy: (retries) => (retries > 10 ? false : Math.min(250 * retries, 2_000))
        }
      });
      client.on("error", (error) => this.warnOnce(`Redis connection error: ${messageOf(error)}`));
      await client.connect();
      this.client = client as RedisClientType;
      return this.client;
    } catch (error) {
      this.warnOnce(`Redis is unavailable; falling back to PostgreSQL: ${messageOf(error)}`);
      return null;
    }
  }

  private warnOnce(message: string): void {
    if (this.warned) return;
    this.warned = true;
    this.logger.warn(message);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.client?.isOpen) {
      await this.client.quit().catch(() => undefined);
    }
    this.client = null;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
