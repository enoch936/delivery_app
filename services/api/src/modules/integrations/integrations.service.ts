import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { DatabaseService } from "../../database/database.service.js";
import { AuditService } from "../../common/audit.service.js";

const ALLOWED_SCOPES = new Set(["orders:read","merchants:read","storefronts:read","dispatch:read","analytics:read","webhooks:read","webhooks:write"]);
const EVENT_TYPES = new Set(["order.created","order.status_changed","dispatch.assigned","payment.succeeded","ticket.created"]);
const OUTBOX_TO_WEBHOOK = new Map<string, string>([
  ["order.created", "order.created"],
  ["order.status_changed", "order.status_changed"],
  ["delivery.assigned", "dispatch.assigned"],
  ["payment.succeeded", "payment.succeeded"],
  ["parcel.payment_succeeded", "payment.succeeded"],
  ["support.ticket_created", "ticket.created"]
]);

type RelayEvent = { id: string; event_type: string; aggregate_type: string; aggregate_id: string; payload: unknown };

@Injectable()
export class IntegrationsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(IntegrationsService.name);
  private relayTimer: NodeJS.Timeout | null = null;
  private relaying = false;

  constructor(private readonly database: DatabaseService, private readonly audit: AuditService) {}

  async onModuleInit() {
    await this.relayPendingEvents().catch((error) => this.logger.warn(`Initial webhook relay skipped: ${String((error as any)?.message ?? error)}`));
    this.relayTimer = setInterval(() => {
      void this.relayPendingEvents().catch((error) => this.logger.warn(`Webhook relay failed: ${String((error as any)?.message ?? error)}`));
    }, 2000);
    this.relayTimer.unref?.();
  }

  onModuleDestroy() {
    if (this.relayTimer) clearInterval(this.relayTimer);
    this.relayTimer = null;
  }

  scopes() { return { scopes: Array.from(ALLOWED_SCOPES), eventTypes: Array.from(EVENT_TYPES) }; }

  async listKeys() {
    const result = await this.database.query(`SELECT id, name, key_prefix, scopes, status, created_by, last_used_at, created_at, revoked_at, metadata FROM integration_api_keys ORDER BY created_at DESC LIMIT 200`);
    return { items: result.rows.map((r: any) => ({ id: r.id, name: r.name, keyPrefix: r.key_prefix, scopes: r.scopes ?? [], status: r.status, createdBy: r.created_by, lastUsedAt: r.last_used_at?.toISOString?.() ?? null, createdAt: r.created_at?.toISOString?.() ?? null, revokedAt: r.revoked_at?.toISOString?.() ?? null, metadata: r.metadata ?? {} })) };
  }

  async createKey(actorUserId: string, input: { name: string; scopes: string[] }) {
    const name = input.name.trim();
    if (!name) throw new BadRequestException("Name is required.");
    const scopes = this.normalizeScopes(input.scopes);
    const secret = `dak_${randomBytes(24).toString("base64url")}`;
    const keyPrefix = secret.slice(0, 12);
    const secretHash = createHash("sha256").update(secret).digest("hex");
    const result = await this.database.query<{ id: string; created_at: Date }>(
      `INSERT INTO integration_api_keys (name, key_prefix, secret_hash, scopes, created_by) VALUES ($1,$2,$3,$4::text[],$5) RETURNING id, created_at`,
      [name, keyPrefix, secretHash, scopes, actorUserId]
    );
    const row = result.rows[0];
    if (!row) throw new Error("API key creation failed.");
    await this.audit.record({ actorUserId, action: "integration.api_key_created", entityType: "integration_api_key", entityId: row.id, requestId: null, metadata: { name, scopes } });
    return { id: row.id, name, keyPrefix, scopes, apiKey: secret, createdAt: row.created_at.toISOString(), warning: "Store this key now. It will not be shown again." };
  }

  async revokeKey(actorUserId: string, keyId: string) {
    const result = await this.database.query(`UPDATE integration_api_keys SET status='revoked', revoked_at=now() WHERE id=$1 AND status='active' RETURNING id`, [keyId]);
    if ((result.rowCount ?? 0) === 0) throw new NotFoundException("API key not found.");
    await this.audit.record({ actorUserId, action: "integration.api_key_revoked", entityType: "integration_api_key", entityId: keyId, requestId: null, metadata: {} });
    return { ok: true };
  }

  async listWebhooks() {
    const result = await this.database.query(`SELECT id, name, target_url, event_types, status, created_at, updated_at, last_delivered_at, last_error, metadata FROM integration_webhook_subscriptions ORDER BY created_at DESC LIMIT 200`);
    return { items: result.rows.map((r: any) => ({ id: r.id, name: r.name, targetUrl: r.target_url, eventTypes: r.event_types ?? [], status: r.status, createdAt: r.created_at?.toISOString?.() ?? null, updatedAt: r.updated_at?.toISOString?.() ?? null, lastDeliveredAt: r.last_delivered_at?.toISOString?.() ?? null, lastError: r.last_error ?? null, metadata: r.metadata ?? {} })) };
  }

  async createWebhook(actorUserId: string, input: { name: string; targetUrl: string; eventTypes: string[]; secret?: string | null }) {
    const name = input.name.trim(); if (!name) throw new BadRequestException("Name is required.");
    let targetUrl: URL; try { targetUrl = new URL(input.targetUrl.trim()); } catch { throw new BadRequestException("Invalid target URL."); }
    if (!['https:', 'http:'].includes(targetUrl.protocol)) throw new BadRequestException("Webhook URL must be http/https.");
    const eventTypes = this.normalizeEvents(input.eventTypes);
    const secret = (input.secret?.trim() || randomBytes(24).toString('hex')).slice(0, 128);
    const result = await this.database.query<{ id: string; created_at: Date }>(
      `INSERT INTO integration_webhook_subscriptions (name, target_url, event_types, secret, created_by) VALUES ($1,$2,$3::text[],$4,$5) RETURNING id, created_at`,
      [name, targetUrl.toString(), eventTypes, secret, actorUserId]
    );
    const row = result.rows[0]; if (!row) throw new Error("Webhook creation failed.");
    await this.audit.record({ actorUserId, action: "integration.webhook_created", entityType: "integration_webhook", entityId: row.id, requestId: null, metadata: { eventTypes, targetHost: targetUrl.host } });
    return { id: row.id, name, targetUrl: targetUrl.toString(), eventTypes, secret, createdAt: row.created_at.toISOString(), warning: "Store webhook secret now. It will not be shown again." };
  }

  async disableWebhook(actorUserId: string, id: string) {
    const result = await this.database.query(`UPDATE integration_webhook_subscriptions SET status='disabled', updated_at=now() WHERE id=$1 AND status='active' RETURNING id`, [id]);
    if ((result.rowCount ?? 0) === 0) throw new NotFoundException("Webhook not found.");
    await this.audit.record({ actorUserId, action: "integration.webhook_disabled", entityType: "integration_webhook", entityId: id, requestId: null, metadata: {} });
    return { ok: true };
  }

  async listDeliveries(limit: number) {
    const result = await this.database.query(`SELECT d.id, d.subscription_id, s.name AS subscription_name, d.event_type, d.status, d.attempt_count, d.last_attempt_at, d.delivered_at, d.last_error, d.created_at FROM integration_webhook_deliveries d LEFT JOIN integration_webhook_subscriptions s ON s.id=d.subscription_id ORDER BY d.created_at DESC LIMIT $1`, [Math.max(1, Math.min(limit, 200))]);
    return { items: result.rows.map((r: any) => ({ id: r.id, subscriptionId: r.subscription_id, subscriptionName: r.subscription_name ?? null, eventType: r.event_type, status: r.status, attemptCount: r.attempt_count, lastAttemptAt: r.last_attempt_at?.toISOString?.() ?? null, deliveredAt: r.delivered_at?.toISOString?.() ?? null, lastError: r.last_error ?? null, createdAt: r.created_at?.toISOString?.() ?? null })) };
  }

  async emit(eventType: string, payload: Record<string, unknown>) {
    if (!EVENT_TYPES.has(eventType)) return { queued: 0 };
    const subs = await this.database.query<{ id: string; target_url: string; secret: string }>(`SELECT id, target_url, secret FROM integration_webhook_subscriptions WHERE status='active' AND $1 = ANY(event_types)`, [eventType]);
    let queued = 0;
    for (const sub of subs.rows) {
      const delivery = await this.database.query<{ id: string }>(`INSERT INTO integration_webhook_deliveries (subscription_id, event_type, payload, status) VALUES ($1,$2,$3::jsonb,'pending') RETURNING id`, [sub.id, eventType, JSON.stringify(payload)]);
      const deliveryId = delivery.rows[0]?.id; if (!deliveryId) continue;
      queued += 1;
      await this.deliver(sub.id, deliveryId, sub.target_url, sub.secret, eventType, payload).catch(async (error: any) => {
        await this.database.query(`UPDATE integration_webhook_deliveries SET status='failed', attempt_count=attempt_count+1, last_attempt_at=now(), last_error=$2 WHERE id=$1`, [deliveryId, String(error?.message ?? error).slice(0, 500)]);
        await this.database.query(`UPDATE integration_webhook_subscriptions SET last_error=$2, updated_at=now() WHERE id=$1`, [sub.id, String(error?.message ?? error).slice(0, 500)]);
      });
    }
    return { queued };
  }

  private async deliver(subscriptionId: string, deliveryId: string, targetUrl: string, secret: string, eventType: string, payload: Record<string, unknown>) {
    const body = JSON.stringify({ id: deliveryId, eventType, createdAt: new Date().toISOString(), data: payload });
    const signature = createHash('sha256').update(`${secret}.${body}`).digest('hex');
    const response = await fetch(targetUrl, { method: 'POST', headers: { 'content-type': 'application/json', 'x-delivery-app-event': eventType, 'x-delivery-app-signature': `sha256=${signature}` }, body, signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error(`Webhook responded ${response.status}`);
    await this.database.query(`UPDATE integration_webhook_deliveries SET status='delivered', attempt_count=attempt_count+1, last_attempt_at=now(), delivered_at=now(), last_error=NULL WHERE id=$1`, [deliveryId]);
    await this.database.query(`UPDATE integration_webhook_subscriptions SET last_delivered_at=now(), last_error=NULL, updated_at=now() WHERE id=$1`, [subscriptionId]);
  }

  async relayPendingEvents(limit = 50): Promise<{ processed: number; failed: number }> {
    if (this.relaying) return { processed: 0, failed: 0 };
    this.relaying = true;
    try {
      const claimId = randomUUID();
      const claimed = await this.database.withTransaction(async (client) => {
        const candidates = await client.query<RelayEvent>(
          `SELECT o.id, o.event_type, o.aggregate_type, o.aggregate_id, o.payload
           FROM outbox_events o
           WHERE o.available_at <= now()
             AND o.event_type = ANY($1::text[])
             AND NOT EXISTS (
               SELECT 1 FROM integration_webhook_relay r
               WHERE r.outbox_event_id = o.id
                 AND (r.status = 'processed' OR (r.status = 'pending' AND r.claimed_at > now() - interval '1 minute'))
             )
           ORDER BY o.created_at ASC
           LIMIT $2
           FOR UPDATE OF o SKIP LOCKED`,
          [Array.from(OUTBOX_TO_WEBHOOK.keys()), Math.max(1, Math.min(limit, 200))]
        );
        if (candidates.rows.length === 0) return [];
        const inserted = await client.query<{ outbox_event_id: string }>(
          `INSERT INTO integration_webhook_relay (outbox_event_id, claim_id, status, claimed_at)
           SELECT x.id, $2, 'pending', now()
           FROM unnest($1::uuid[]) AS x(id)
           ON CONFLICT (outbox_event_id) DO UPDATE
             SET claim_id = EXCLUDED.claim_id,
                 status = 'pending',
                 claimed_at = now(),
                 attempts = integration_webhook_relay.attempts + 1
             WHERE integration_webhook_relay.status = 'pending'
               AND (integration_webhook_relay.claimed_at IS NULL OR integration_webhook_relay.claimed_at < now() - interval '1 minute')
           RETURNING outbox_event_id`,
          [candidates.rows.map((row) => row.id), claimId]
        );
        const claimedIds = new Set(inserted.rows.map((row) => row.outbox_event_id));
        return candidates.rows.filter((row) => claimedIds.has(row.id));
      });
      let processed = 0;
      let failed = 0;
      for (const event of claimed) {
        const webhookEvent = OUTBOX_TO_WEBHOOK.get(event.event_type);
        if (!webhookEvent) continue;
        const payload = typeof event.payload === "string" ? JSON.parse(event.payload) : event.payload ?? {};
        const data = typeof payload === "object" && payload !== null ? payload as Record<string, unknown> : {};
        try {
          await this.emit(webhookEvent, { outboxEventId: event.id, aggregateType: event.aggregate_type, aggregateId: event.aggregate_id, ...data });
          await this.database.query(`UPDATE integration_webhook_relay SET status='processed', processed_at=now(), last_error=NULL WHERE outbox_event_id=$1 AND claim_id=$2`, [event.id, claimId]);
          processed += 1;
        } catch (error) {
          await this.database.query(`UPDATE integration_webhook_relay SET status='pending', claimed_at=NULL, attempts=attempts+1, last_error=$2 WHERE outbox_event_id=$1 AND claim_id=$3`, [event.id, String((error as any)?.message ?? error).slice(0, 500), claimId]);
          failed += 1;
        }
      }
      return { processed, failed };
    } finally {
      this.relaying = false;
    }
  }

  private normalizeScopes(scopes: string[]) {
    const out = Array.from(new Set((scopes ?? []).map((s) => String(s).trim()).filter(Boolean)));
    if (out.length === 0) throw new BadRequestException("At least one scope is required.");
    for (const s of out) if (!ALLOWED_SCOPES.has(s)) throw new BadRequestException(`Invalid scope: ${s}`);
    return out;
  }
  private normalizeEvents(events: string[]) {
    const out = Array.from(new Set((events ?? []).map((s) => String(s).trim()).filter(Boolean)));
    if (out.length === 0) throw new BadRequestException("At least one event type is required.");
    for (const s of out) if (!EVENT_TYPES.has(s)) throw new BadRequestException(`Invalid event type: ${s}`);
    return out;
  }
}
