import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { AuditService } from "../src/common/audit.service.js";
import { DatabaseService } from "../src/database/database.service.js";
import { IntegrationApiKeyGuard } from "../src/modules/integrations/integration-api-key.guard.js";
import { IntegrationsService } from "../src/modules/integrations/integrations.service.js";

const databaseUrl = process.env.DATABASE_URL;

function contextFor(request: any) {
  return { switchToHttp: () => ({ getRequest: () => request }) } as any;
}

test("integrations API: key auth, webhook subscription and outbox relay (live DB)", { skip: !databaseUrl }, async () => {
  const database = new DatabaseService();
  const service = new IntegrationsService(database, new AuditService(database));
  const guard = new IntegrationApiKeyGuard(database, new AuditService(database));
  const phone = `+2517${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
  let userId: string | null = null;
  let keyId: string | null = null;
  let webhookId: string | null = null;
  let outboxId: string | null = null;
  try {
    const user = await database.query<{ id: string }>(
      `INSERT INTO users (phone_e164, display_name, account_status) VALUES ($1,'Integration Test','active') RETURNING id`,
      [phone]
    );
    userId = user.rows[0]!.id;
    const key = await service.createKey(userId, { name: "Partner sync", scopes: ["orders:read", "storefronts:read"] });
    keyId = key.id;
    assert.match(key.apiKey, /^dak_/);
    assert.equal(key.scopes.length, 2);

    const request: any = { headers: { "x-api-key": key.apiKey } };
    assert.equal(await guard.canActivate(contextFor(request)), true);
    assert.equal(request.integration.keyId, key.id);
    assert.deepEqual(request.integration.scopes, ["orders:read", "storefronts:read"]);
    await assert.rejects(() => guard.canActivate(contextFor({ headers: {} })), /Missing API key/);

    const webhook = await service.createWebhook(userId, {
      name: "Partner endpoint",
      targetUrl: "http://127.0.0.1:9/webhook",
      eventTypes: ["ticket.created"],
      secret: "integration-test-secret"
    });
    webhookId = webhook.id;
    const outbox = await database.query<{ id: string }>(
      `INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload, created_at)
       VALUES ('support.ticket_created','support_ticket',$1,$2::jsonb, now() - interval '100 years') RETURNING id`,
      [userId, JSON.stringify({ ticketId: userId })]
    );
    outboxId = outbox.rows[0]!.id;
    const relay = await service.relayPendingEvents(10);
    assert.ok(relay.processed >= 1);

    const deliveries = await service.listDeliveries(50);
    const delivery = deliveries.items.find((item: any) => item.eventType === "ticket.created" && item.subscriptionId === webhook.id);
    assert.ok(delivery, "webhook delivery was recorded");
    assert.equal(delivery.attemptCount, 1);
    const relayRow = await database.query<{ status: string }>(`SELECT status FROM integration_webhook_relay WHERE outbox_event_id=$1`, [outboxId]);
    assert.equal(relayRow.rows[0]?.status, "processed");

    await service.revokeKey(userId, key.id);
    await assert.rejects(() => guard.canActivate(contextFor({ headers: { "x-api-key": key.apiKey } })), /Invalid API key/);
  } finally {
    if (outboxId) {
      await database.query(`DELETE FROM integration_webhook_relay WHERE outbox_event_id=$1`, [outboxId]);
      await database.query(`DELETE FROM outbox_events WHERE id=$1`, [outboxId]);
    }
    if (webhookId) {
      await database.query(`DELETE FROM integration_webhook_deliveries WHERE subscription_id=$1`, [webhookId]);
      await database.query(`DELETE FROM integration_webhook_subscriptions WHERE id=$1`, [webhookId]);
    }
    if (keyId) await database.query(`DELETE FROM integration_api_keys WHERE id=$1`, [keyId]);
    if (userId) {
      await database.query(`DELETE FROM audit_log WHERE actor_user_id=$1`, [userId]);
      await database.query(`DELETE FROM users WHERE id=$1`, [userId]);
    }
    await database.onModuleDestroy();
  }
});
