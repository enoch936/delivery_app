"use client";

import { useCallback, useEffect, useState } from "react";
import { api, loadSession, type Session } from "../../lib/api";

type Scopes = { scopes: string[]; eventTypes: string[] };
type ApiKey = { id: string; name: string; keyPrefix: string; scopes: string[]; status: string; lastUsedAt: string | null; createdAt: string };
type Webhook = { id: string; name: string; targetUrl: string; eventTypes: string[]; status: string; lastDeliveredAt: string | null; lastError: string | null };
type Delivery = { id: string; subscriptionName: string | null; eventType: string; status: string; attemptCount: number; deliveredAt: string | null; lastError: string | null; createdAt: string };

export default function IntegrationsPage() {
  const [session, setSession] = useState<Session | null>(null);
  const [options, setOptions] = useState<Scopes>({ scopes: [], eventTypes: [] });
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [webhooks, setWebhooks] = useState<Webhook[]>([]);
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [keyName, setKeyName] = useState("");
  const [keyScopes, setKeyScopes] = useState<string[]>([]);
  const [webhookName, setWebhookName] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookEvents, setWebhookEvents] = useState<string[]>([]);
  const [secret, setSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [scopeResult, keyResult, webhookResult, deliveryResult] = await Promise.all([
        api<Scopes>("/v1/admin/integrations/scopes"),
        api<{ items: ApiKey[] }>("/v1/admin/integrations/api-keys"),
        api<{ items: Webhook[] }>("/v1/admin/integrations/webhooks"),
        api<{ items: Delivery[] }>("/v1/admin/integrations/webhooks/deliveries?limit=50")
      ]);
      setOptions(scopeResult);
      setKeys(keyResult.items ?? []);
      setWebhooks(webhookResult.items ?? []);
      setDeliveries(deliveryResult.items ?? []);
      setKeyScopes((current) => current.length ? current : [scopeResult.scopes[0] ?? "orders:read"].filter(Boolean));
      setWebhookEvents((current) => current.length ? current : [scopeResult.eventTypes[0] ?? "order.created"].filter(Boolean));
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load integrations.");
    }
  }, []);

  useEffect(() => { setSession(loadSession()); }, []);
  useEffect(() => { if (session) void refresh(); }, [session, refresh]);

  function toggle(value: string, selected: string[], setter: (values: string[]) => void) {
    setter(selected.includes(value) ? selected.filter((item) => item !== value) : [...selected, value]);
  }

  async function createKey() {
    setBusy(true); setError(null); setSecret(null);
    try {
      const result = await api<{ apiKey: string; name: string }>("/v1/admin/integrations/api-keys", {
        method: "POST", body: JSON.stringify({ name: keyName, scopes: keyScopes })
      });
      setSecret(result.apiKey);
      setKeyName("");
      setNotice("API key created. Copy it now; it will not be shown again.");
      await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not create API key."); }
    finally { setBusy(false); }
  }

  async function createWebhook() {
    setBusy(true); setError(null); setSecret(null);
    try {
      const result = await api<{ secret: string }>("/v1/admin/integrations/webhooks", {
        method: "POST", body: JSON.stringify({ name: webhookName, targetUrl: webhookUrl, eventTypes: webhookEvents })
      });
      setSecret(result.secret);
      setWebhookName(""); setWebhookUrl("");
      setNotice("Webhook created. Copy its signing secret now.");
      await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not create webhook."); }
    finally { setBusy(false); }
  }

  async function post(path: string) {
    setBusy(true); setError(null);
    try {
      await api(path, { method: "POST", body: "{}" });
      setNotice("Done.");
      await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Operation failed."); }
    finally { setBusy(false); }
  }

  if (!session) return <main className="workspace"><div className="panel"><h1>Integrations</h1><p className="muted">Sign in through the <a href="/">operations console</a> first.</p></div></main>;
  if (!session.user.roles.includes("admin")) return <main className="workspace"><div className="panel"><h1>Integrations</h1><p className="muted">Administrator access is required.</p></div></main>;

  return (
    <main className="workspace">
      <div className="workspace-head">
        <div><p className="eyebrow">Developer platform</p><h1>Integrations</h1><p className="muted">Issue scoped API keys and signed webhooks for external partners.</p></div>
        <button type="button" className="ghost" onClick={() => { void refresh(); }} disabled={busy}>Refresh</button>
      </div>
      {error ? <p className="form-error">{error}</p> : null}
      {notice ? <p className="status-pill active">{notice}</p> : null}
      {secret ? <section className="panel"><div className="panel-head"><h2>Copy this value now</h2></div><code>{secret}</code></section> : null}
      <div className="two-column">
        <section className="panel">
          <div className="panel-head"><div><h2>API keys</h2><p className="muted">Use the <code>x-api-key</code> header.</p></div></div>
          <div className="stack">
            <label>Name<input value={keyName} onChange={(event) => setKeyName(event.target.value)} /></label>
            <label>Scopes<div className="stack">{options.scopes.map((scope) => <label key={scope} style={{ textTransform: "none" }}><input type="checkbox" checked={keyScopes.includes(scope)} onChange={() => toggle(scope, keyScopes, setKeyScopes)} /> {scope}</label>)}</div></label>
            <button type="button" onClick={() => { void createKey(); }} disabled={busy || !keyName || keyScopes.length === 0}>Create key</button>
          </div>
          <div className="detail-list">
            {keys.length === 0 ? <div><dt>No keys</dt><dd>—</dd></div> : keys.map((key) => (
              <div key={key.id}><dt>{key.name} · <code>{key.keyPrefix}…</code><br /><small>{key.scopes.join(", ")}</small></dt><dd>{key.status}<br /><button type="button" className="danger" onClick={() => { void post(`/v1/admin/integrations/api-keys/${key.id}/revoke`); }} disabled={busy || key.status === "revoked"}>Revoke</button></dd></div>
            ))}
          </div>
        </section>
        <section className="panel">
          <div className="panel-head"><div><h2>Webhooks</h2><p className="muted">Signed with <code>sha256(secret + body)</code>.</p></div><button type="button" className="ghost" onClick={() => { void post("/v1/admin/integrations/webhooks/relay"); }} disabled={busy}>Relay events</button></div>
          <div className="stack">
            <label>Name<input value={webhookName} onChange={(event) => setWebhookName(event.target.value)} /></label>
            <label>Target URL<input value={webhookUrl} onChange={(event) => setWebhookUrl(event.target.value)} placeholder="https://partner.example/webhooks" /></label>
            <label>Events<div className="stack">{options.eventTypes.map((eventType) => <label key={eventType} style={{ textTransform: "none" }}><input type="checkbox" checked={webhookEvents.includes(eventType)} onChange={() => toggle(eventType, webhookEvents, setWebhookEvents)} /> {eventType}</label>)}</div></label>
            <button type="button" onClick={() => { void createWebhook(); }} disabled={busy || !webhookName || !webhookUrl || webhookEvents.length === 0}>Create webhook</button>
          </div>
          <div className="detail-list">
            {webhooks.length === 0 ? <div><dt>No webhooks</dt><dd>—</dd></div> : webhooks.map((webhook) => (
              <div key={webhook.id}><dt>{webhook.name}<br /><small>{webhook.targetUrl}</small></dt><dd>{webhook.status}<br /><button type="button" className="danger" onClick={() => { void post(`/v1/admin/integrations/webhooks/${webhook.id}/disable`); }} disabled={busy || webhook.status === "disabled"}>Disable</button></dd></div>
            ))}
          </div>
        </section>
      </div>
      <section className="panel" style={{ marginTop: ".9rem" }}>
        <div className="panel-head"><div><h2>Recent deliveries</h2><p className="muted">Outbox events are relayed automatically; use Relay events to catch up manually.</p></div></div>
        {deliveries.length === 0 ? <div className="empty"><h3>No deliveries yet</h3></div> : deliveries.map((delivery) => (
          <div className="location-row" key={delivery.id}>
            <div><strong>{delivery.eventType}</strong><p className="muted">{delivery.subscriptionName ?? "Unknown endpoint"} · attempt {delivery.attemptCount}</p></div>
            <span className={`status-pill ${delivery.status === "delivered" ? "active" : ""}`}>{delivery.status}</span>
          </div>
        ))}
      </section>
    </main>
  );
}
