"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, shortDate } from "../lib/api";
import type { AuditRow, FlagRow, ZoneRow } from "./admin-types";

export function ConfigPanel({
  refreshKey,
  notify,
  onError
}: {
  refreshKey: number;
  notify: (message: string) => void;
  onError: (message: string) => void;
}) {
  const [flags, setFlags] = useState<FlagRow[]>([]);
  const [zones, setZones] = useState<ZoneRow[]>([]);
  const [pricing, setPricing] = useState({
    baseDeliveryFeeMinor: 0, perKmFeeMinor: 0, minimumDeliveryFeeMinor: 0,
    maximumDeliveryFeeMinor: 0, serviceFeeMinor: 0, nightSurchargeMinor: 0,
    commissionBps: 1500, currency: "ETB"
  });

  const load = useCallback(async () => {
    onError("");
    try {
      const [flagResult, zoneResult] = await Promise.all([
        api<{ items: FlagRow[] }>("/v1/admin/feature-flags"),
        api<{ items: ZoneRow[] }>("/v1/admin/zones")
      ]);
      setFlags(flagResult.items);
      setZones(zoneResult.items);
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not load configuration."); }
  }, [onError]);

  useEffect(() => { void load(); }, [load, refreshKey]);

  async function toggleFlag(flag: FlagRow) {
    try {
      await api(`/v1/admin/feature-flags/${encodeURIComponent(flag.key)}`, { method: "PATCH", body: JSON.stringify({ enabled: !flag.enabled }) });
      notify(`${flag.key} ${flag.enabled ? "disabled" : "enabled"}.`); void load();
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not update flag."); }
  }

  async function toggleZone(zone: ZoneRow) {
    try {
      await api(`/v1/admin/zones/${zone.id}/active`, { method: "PATCH", body: JSON.stringify({ isActive: !zone.isActive }) });
      notify(`${zone.displayName} ${zone.isActive ? "paused" : "activated"}.`); void load();
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not update zone."); }
  }

  async function savePricing(event: FormEvent) {
    event.preventDefault();
    try {
      await api("/v1/admin/pricing-rules", { method: "PUT", body: JSON.stringify({ ...pricing, serviceCategorySlug: null }) });
      notify("New pricing rule published.");
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not publish pricing."); }
  }

  return <section className="stack">
    <div className="two-column">
      <div className="panel">
        <p className="eyebrow">FEATURE FLAGS</p><h2>Release controls</h2>
        <div className="stack">{flags.map((flag) => <div className="flag-row" key={flag.key}>
          <div><strong>{flag.key}</strong><p>{flag.description}</p></div>
          <button className={flag.enabled ? "toggle on" : "toggle"} onClick={() => void toggleFlag(flag)}>{flag.enabled ? "Enabled" : "Disabled"}</button>
        </div>)}</div>
        {flags.length === 0 && <p className="muted">No flags configured.</p>}
      </div>
      <form className="panel stack" onSubmit={(event) => void savePricing(event)}>
        <div><p className="eyebrow">PRICING</p><h2>Publish a pricing rule</h2><p className="muted">Publishing deactivates the current default rule for your launch city. Delivery and driver/package requests use distance-based per-km rates and commission from this rule.</p><p className="muted"><strong>Driver/package requests:</strong> charged by distance (per km) + base/min/max fee, with platform commission (bps) applied.</p></div>
        <div className="form-grid">
          <label>Base fee (minor)<input type="number" min={0} value={pricing.baseDeliveryFeeMinor} onChange={(event) => setPricing({ ...pricing, baseDeliveryFeeMinor: Number(event.target.value) })} /></label>
          <label>Per km (minor)<input type="number" min={0} value={pricing.perKmFeeMinor} onChange={(event) => setPricing({ ...pricing, perKmFeeMinor: Number(event.target.value) })} /></label>
          <label>Minimum fee (minor)<input type="number" min={0} value={pricing.minimumDeliveryFeeMinor} onChange={(event) => setPricing({ ...pricing, minimumDeliveryFeeMinor: Number(event.target.value) })} /></label>
          <label>Maximum fee (minor)<input type="number" min={0} value={pricing.maximumDeliveryFeeMinor} onChange={(event) => setPricing({ ...pricing, maximumDeliveryFeeMinor: Number(event.target.value) })} /></label>
          <label>Service fee (minor)<input type="number" min={0} value={pricing.serviceFeeMinor} onChange={(event) => setPricing({ ...pricing, serviceFeeMinor: Number(event.target.value) })} /></label>
          <label>Night surcharge (minor)<input type="number" min={0} value={pricing.nightSurchargeMinor} onChange={(event) => setPricing({ ...pricing, nightSurchargeMinor: Number(event.target.value) })} /></label>
          <label>Commission (bps)<input type="number" min={0} max={10000} value={pricing.commissionBps} onChange={(event) => setPricing({ ...pricing, commissionBps: Number(event.target.value) })} /></label>
          <label>Currency<input value={pricing.currency} maxLength={3} onChange={(event) => setPricing({ ...pricing, currency: event.target.value.toUpperCase() })} /></label>
        </div>
        <button>Publish pricing rule</button>
      </form>
    </div>
    <div className="panel">
      <div className="panel-head"><div><p className="eyebrow">SERVICE ZONES</p><h2>Delivery boundaries</h2></div></div>
      <div className="stack">{zones.map((zone) => <div className="flag-row" key={zone.id}>
        <div><strong>{zone.displayName}</strong><p>{zone.cityName} · {zone.slug}</p></div>
        <button className={zone.isActive ? "toggle on" : "toggle"} onClick={() => void toggleZone(zone)}>{zone.isActive ? "Active" : "Paused"}</button>
      </div>)}</div>
      {zones.length === 0 && <p className="muted">No service zones configured.</p>}
    </div>
  </section>;
}

export function AuditPanel({ refreshKey, onError }: { refreshKey: number; onError: (message: string) => void }) {
  const [audit, setAudit] = useState<AuditRow[]>([]);

  useEffect(() => {
    onError("");
    void api<{ items: AuditRow[] }>("/v1/admin/audit-log")
      .then((result) => setAudit(result.items))
      .catch((cause) => onError(cause instanceof Error ? cause.message : "Could not load audit trail."));
  }, [refreshKey, onError]);

  return <div className="panel table-wrap">
    <table><thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Entity</th><th>Request</th></tr></thead>
      <tbody>{audit.map((entry) => <tr key={entry.id}>
        <td>{shortDate(entry.createdAt)}</td><td>{entry.actorUserId ?? "system"}</td>
        <td><strong>{entry.action}</strong></td><td>{entry.entityType}{entry.entityId ? <small className="block">{entry.entityId}</small> : null}</td>
        <td>{entry.requestId ?? "—"}</td>
      </tr>)}</tbody>
    </table>
    {audit.length === 0 && <p className="empty">No audit entries yet.</p>}
  </div>;
}

