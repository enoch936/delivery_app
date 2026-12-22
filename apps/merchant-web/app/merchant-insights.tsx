"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api, money } from "../lib/api";

type MerchantPromotion = {
  id: string; code: string; displayName: string; kind: "PERCENT" | "FIXED"; value: number; currency: string;
  minimumOrderMinor: number; maximumDiscountMinor: number | null; usageLimit: number | null; perUserLimit: number;
  startsAt: string; endsAt: string | null; isActive: boolean; totalRedemptions: number;
};

type Settlement = {
  id: string; periodStart: string; periodEnd: string; grossMinor: number; commissionMinor: number;
  netPayableMinor: number; currency: string; status: string; paidAt: string | null;
};

export function Promotions({ notify }: { notify: (message: string) => void }) {
  const [items, setItems] = useState<MerchantPromotion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState({ code: "", displayName: "", kind: "PERCENT" as "PERCENT" | "FIXED", value: "10", currency: "ETB", minimumOrder: "0", maximumDiscount: "", usageLimit: "", startsAt: "", endsAt: "" });

  const load = useCallback(async () => {
    try {
      const result = await api<{ items: MerchantPromotion[] }>("/v1/merchant/promotions");
      setItems(result.items);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load campaigns.");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function create(event: React.FormEvent) {
    event.preventDefault();
    const value = Number(draft.value);
    const minimumOrder = Number(draft.minimumOrder || "0");
    const maximumDiscount = draft.maximumDiscount.trim() ? Number(draft.maximumDiscount) : null;
    if (!Number.isFinite(value) || value < 1 || (draft.kind === "PERCENT" && value > 100)
      || !Number.isFinite(minimumOrder) || minimumOrder < 0
      || (maximumDiscount !== null && (!Number.isFinite(maximumDiscount) || maximumDiscount < 0))) {
      notify("Enter a valid discount, minimum spend, and discount limit.");
      return;
    }
    setBusy(true);
    try {
      await api("/v1/merchant/promotions", { method: "POST", body: JSON.stringify({
        code: draft.code.trim().toUpperCase(), displayName: draft.displayName.trim(), kind: draft.kind,
        value: draft.kind === "PERCENT" ? Math.round(value) : Math.round(value * 100),
        currency: draft.currency.trim().toUpperCase(), minimumOrderMinor: Math.round(minimumOrder * 100),
        maximumDiscountMinor: maximumDiscount === null ? undefined : Math.round(maximumDiscount * 100),
        usageLimit: draft.usageLimit.trim() ? Number(draft.usageLimit) : undefined,
        startsAt: draft.startsAt ? new Date(draft.startsAt).toISOString() : undefined,
        endsAt: draft.endsAt ? new Date(draft.endsAt).toISOString() : undefined
      }) });
      setDraft({ code: "", displayName: "", kind: "PERCENT", value: "10", currency: "ETB", minimumOrder: "0", maximumDiscount: "", usageLimit: "", startsAt: "", endsAt: "" });
      notify("Campaign created.");
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not create the campaign.");
    } finally {
      setBusy(false);
    }
  }

  async function toggle(promotion: MerchantPromotion) {
    try {
      await api(`/v1/merchant/promotions/${promotion.id}`, { method: "PATCH", body: JSON.stringify({ isActive: !promotion.isActive }) });
      await load();
      notify(promotion.isActive ? "Campaign paused." : "Campaign activated.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the campaign.");
    }
  }

  function stateOf(promotion: MerchantPromotion): string {
    if (!promotion.isActive) return "Paused";
    if (new Date(promotion.startsAt).getTime() > Date.now()) return "Scheduled";
    if (promotion.endsAt && new Date(promotion.endsAt).getTime() <= Date.now()) return "Ended";
    return "Live";
  }

  return <div className="stack">
    <section className="panel stack">
      <div className="panel-head"><div><p className="eyebrow">MERCHANT CAMPAIGNS</p><h2>Create a discount</h2></div></div>
      <p className="muted">Campaigns are attached to this merchant account. Discount limits are checked again during checkout.</p>
      <form className="stack" onSubmit={(event) => void create(event)}>
        <div className="form-grid">
          <label>Campaign name<input required maxLength={120} value={draft.displayName} onChange={(event) => setDraft({ ...draft, displayName: event.target.value })} /></label>
          <label>Promotion code<input required minLength={3} maxLength={40} pattern="[A-Za-z0-9-]+" value={draft.code} onChange={(event) => setDraft({ ...draft, code: event.target.value })} placeholder="HARVEST10" /></label>
        </div>
        <div className="form-grid">
          <label>Discount type<select value={draft.kind} onChange={(event) => setDraft({ ...draft, kind: event.target.value as "PERCENT" | "FIXED" })}><option value="PERCENT">Percentage</option><option value="FIXED">Fixed amount</option></select></label>
          <label>{draft.kind === "PERCENT" ? "Percent off" : "Amount off"}<input type="number" min="1" max={draft.kind === "PERCENT" ? 100 : undefined} step={draft.kind === "PERCENT" ? 1 : 0.01} required value={draft.value} onChange={(event) => setDraft({ ...draft, value: event.target.value })} /></label>
        </div>
        <div className="form-grid">
          <label>Currency<input required minLength={3} maxLength={3} pattern="[A-Z]{3}" value={draft.currency} onChange={(event) => setDraft({ ...draft, currency: event.target.value.toUpperCase() })} /></label>
          <label>Minimum order amount<input type="number" min="0" step="0.01" value={draft.minimumOrder} onChange={(event) => setDraft({ ...draft, minimumOrder: event.target.value })} /></label>
        </div>
        <div className="form-grid">
          <label>Maximum discount amount<input type="number" min="0" step="0.01" value={draft.maximumDiscount} onChange={(event) => setDraft({ ...draft, maximumDiscount: event.target.value })} /></label>
          <label>Total uses limit<input type="number" min="1" step="1" value={draft.usageLimit} onChange={(event) => setDraft({ ...draft, usageLimit: event.target.value })} placeholder="No limit" /></label>
        </div>
        <div className="form-grid">
          <label>Starts at (optional)<input type="datetime-local" value={draft.startsAt} onChange={(event) => setDraft({ ...draft, startsAt: event.target.value })} /></label>
          <label>Ends at (optional)<input type="datetime-local" value={draft.endsAt} onChange={(event) => setDraft({ ...draft, endsAt: event.target.value })} /></label>
        </div>
        <div><button disabled={busy}>{busy ? "Creating…" : "Create campaign"}</button></div>
      </form>
    </section>
    <section className="panel stack">
      <div className="panel-head"><div><p className="eyebrow">CAMPAIGN PERFORMANCE</p><h2>Campaigns</h2></div><button className="ghost" onClick={() => void load()}>Refresh</button></div>
      {error ? <div className="state-card error"><h3>Could not load campaigns</h3><p>{error}</p><button className="ghost" onClick={() => void load()}>Try again</button></div> : items === null ? <div className="state-card"><div className="skeleton skeleton-block" aria-hidden="true" /><p>Loading campaigns…</p></div> : items.length === 0 ? <div className="empty"><h3>No campaigns yet</h3><p>Create a discount to publish an offer on your storefront.</p></div> : <div className="table-wrap"><table><thead><tr><th>Campaign</th><th>Discount</th><th className="num">Uses</th><th>Status</th><th /></tr></thead><tbody>{items.map((promotion) => <tr key={promotion.id}>
        <td><strong>{promotion.displayName}</strong><small className="block">{promotion.code} · {promotion.currency}</small></td>
        <td>{promotion.kind === "PERCENT" ? `${promotion.value}%` : money(promotion.value, promotion.currency)}{promotion.maximumDiscountMinor !== null ? <small className="block">Up to {money(promotion.maximumDiscountMinor, promotion.currency)}</small> : null}</td>
        <td className="num">{promotion.totalRedemptions}{promotion.usageLimit === null ? "" : ` / ${promotion.usageLimit}`}</td>
        <td><span className="status-pill">{stateOf(promotion)}</span></td>
        <td><button className="ghost" onClick={() => void toggle(promotion)}>{promotion.isActive ? "Pause" : "Activate"}</button></td>
      </tr>)}</tbody></table></div>}
    </section>
  </div>;
}

export function Settlements() {
  const [items, setItems] = useState<Settlement[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ items: Settlement[] }>("/v1/merchant/settlements")
      .then((result) => setItems(result.items))
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Could not load settlements."));
  }, []);

  return <section className="panel">
    <div className="panel-head"><div><p className="eyebrow">PAYOUTS</p><h2>Settlement history</h2></div></div>
    {error ? <div className="state-card error"><h3>Could not load settlements</h3><p>{error}</p></div> : items === null ? <div className="state-card"><div className="skeleton skeleton-block" aria-hidden="true" /><p>Loading settlements…</p></div> : items.length === 0 ? <div className="empty"><h3>No settlements yet</h3><p>Settlements appear after the finance team closes a payout period.</p></div> : <div className="table-wrap"><table>
      <thead><tr><th>Period</th><th className="num">Gross</th><th className="num">Commission</th><th className="num">Net payable</th><th>Status</th></tr></thead>
      <tbody>{items.map((settlement) => <tr key={settlement.id}>
        <td>{new Date(settlement.periodStart).toLocaleDateString()} – {new Date(settlement.periodEnd).toLocaleDateString()}</td>
        <td className="num">{money(settlement.grossMinor, settlement.currency)}</td>
        <td className="num">−{money(settlement.commissionMinor, settlement.currency)}</td>
        <td className="num"><strong>{money(settlement.netPayableMinor, settlement.currency)}</strong></td>
        <td><span className={`status-text ${settlement.status.toLowerCase()}`}>{settlement.status}</span></td>
      </tr>)}</tbody>
    </table></div>}
  </section>;
}

export function Finance() {
  const [settlements, setSettlements] = useState<Settlement[]>([]);
  const [ledger, setLedger] = useState<Array<{ id: string; accountCode: string; debitMinor: number; creditMinor: number; currency: string; description: string | null; occurredAt: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const s = await api<{ items: Settlement[] }>("/v1/merchant/settlements");
      setSettlements(s.items);
      try {
        const l = await api<{ items: Array<{ id: string; accountCode: string; debitMinor: number; creditMinor: number; currency: string; description: string | null; occurredAt: string }> }>("/v1/merchant/ledger?limit=50");
        setLedger(l.items ?? []);
      } catch {
        setLedger([]);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load finance data.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const totalNet = useMemo(() => settlements.reduce((sum, item) => sum + item.netPayableMinor, 0), [settlements]);

  return <section className="stack">
    <div className="panel">
      <div className="panel-head">
        <div><p className="eyebrow">FINANCE</p><h2>Earnings & payouts</h2></div>
        <button className="ghost" onClick={() => void load()} disabled={loading}>{loading ? "Loading…" : "Refresh"}</button>
      </div>
      <div className="metric-grid">
        <article className="metric accent"><span>Total net payable</span><strong>{money(totalNet)}</strong><p>{settlements.length} settlements</p></article>
        <article className="metric"><span>Paid</span><strong>{money(settlements.filter((item) => item.status === "PAID").reduce((sum, item) => sum + item.netPayableMinor, 0))}</strong><p>Completed settlements</p></article>
        <article className="metric"><span>Pending</span><strong>{money(settlements.filter((item) => item.status !== "PAID").reduce((sum, item) => sum + item.netPayableMinor, 0))}</strong><p>Awaiting payment</p></article>
      </div>
      {error ? <p className="form-error">{error}</p> : null}
    </div>
    <div className="panel table-wrap">
      <div className="panel-head"><div><p className="eyebrow">SETTLEMENTS</p><h2>Settlement history</h2></div></div>
      <table>
        <thead><tr><th>Period</th><th className="num">Gross</th><th className="num">Commission</th><th className="num">Net</th><th>Status</th><th>Paid</th></tr></thead>
        <tbody>
          {settlements.map((item) => (
            <tr key={item.id}>
              <td>{new Date(item.periodStart).toLocaleDateString()} – {new Date(item.periodEnd).toLocaleDateString()}</td>
              <td className="num">{money(item.grossMinor, item.currency)}</td>
              <td className="num">−{money(item.commissionMinor, item.currency)}</td>
              <td className="num"><strong>{money(item.netPayableMinor, item.currency)}</strong></td>
              <td><span className={`status-text ${item.status.toLowerCase()}`}>{item.status}</span></td>
              <td>{item.paidAt ? new Date(item.paidAt).toLocaleDateString() : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!loading && settlements.length === 0 ? <div className="empty"><h3>No settlements yet</h3><p>Settlements appear after the finance team closes a payout period.</p></div> : null}
    </div>
    {ledger.length > 0 ? <div className="panel table-wrap">
      <div className="panel-head"><div><p className="eyebrow">LEDGER</p><h2>Recent activity</h2></div></div>
      <table>
        <thead><tr><th>When</th><th>Account</th><th>Description</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead>
        <tbody>
          {ledger.map((entry) => (
            <tr key={entry.id}>
              <td>{new Date(entry.occurredAt).toLocaleString()}</td>
              <td>{entry.accountCode}</td>
              <td>{entry.description ?? "—"}</td>
              <td className="num">{entry.debitMinor ? money(entry.debitMinor, entry.currency) : "—"}</td>
              <td className="num">{entry.creditMinor ? money(entry.creditMinor, entry.currency) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div> : null}
  </section>;
}
