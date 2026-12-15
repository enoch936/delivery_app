"use client";

import { useCallback, useEffect, useState } from "react";
import { api, loadSession, type Session } from "../../lib/api";

type LiveOrder = { id: string; orderNumber: string; status: string; merchantName: string; ageMinutes: number; courierUserId: string | null; courierName: string | null };
type LiveCourier = { userId: string; fullName: string | null; phoneE164: string; isOnline: boolean; acceptingOffers: boolean; hasActiveOrder: boolean; zoneName: string | null };
type LiveSnapshot = { activeOrders: LiveOrder[]; unassignedOrders: LiveOrder[]; couriers: LiveCourier[]; exceptions: LiveOrder[] };
type Operator = { id: string; displayName: string | null; phoneE164: string | null; roles: string[]; activeSessions: number };

export default function OperatorPage() {
  const [session, setSession] = useState<Session | null>(null);
  const [live, setLive] = useState<LiveSnapshot | null>(null);
  const [operators, setOperators] = useState<Operator[]>([]);
  const [courierByOrder, setCourierByOrder] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("Operator reassignment");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const snapshot = await api<LiveSnapshot>("/v1/operator/live");
      setLive(snapshot);
      setCourierByOrder((current) => {
        const next: Record<string, string> = { ...current };
        for (const order of snapshot.unassignedOrders) if (!next[order.id]) next[order.id] = snapshot.couriers.find((courier) => courier.isOnline && !courier.hasActiveOrder)?.userId ?? "";
        for (const order of snapshot.activeOrders) if (!next[order.id]) next[order.id] = order.courierUserId ?? "";
        return next;
      });
      try {
        const result = await api<{ items: Operator[] }>("/v1/admin/operators?limit=100");
        setOperators(result.items ?? []);
      } catch {
        setOperators([]);
      }
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load live operations.");
    }
  }, []);

  useEffect(() => { setSession(loadSession()); }, []);
  useEffect(() => {
    if (!session) return;
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 15000);
    return () => window.clearInterval(timer);
  }, [session, refresh]);

  const allowed = Boolean(session?.user.roles.some((role) => role === "admin" || role === "operations"));
  const couriers = live?.couriers ?? [];

  async function assign(orderId: string, reassign: boolean) {
    const courierUserId = courierByOrder[orderId] ?? "";
    if (!courierUserId) { setError("Choose a courier first."); return; }
    setBusy(true); setError(null); setNotice(null);
    try {
      await api(reassign ? `/v1/operator/orders/${orderId}/reassign` : `/v1/operator/orders/${orderId}/assign`, {
        method: "POST",
        body: JSON.stringify({ courierUserId, ...(reassign ? { reason } : {}) })
      });
      setNotice(reassign ? "Courier reassigned." : "Order assigned.");
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Operation failed.");
    } finally { setBusy(false); }
  }

  async function cancel(orderId: string) {
    setBusy(true); setError(null); setNotice(null);
    try {
      await api(`/v1/operator/orders/${orderId}/cancel`, { method: "POST", body: JSON.stringify({ reason: reason || "Cancelled by operator" }) });
      setNotice("Order cancelled.");
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Operation failed.");
    } finally { setBusy(false); }
  }

  if (!session) return <main className="workspace"><div className="panel"><h1>Operator console</h1><p className="muted">Sign in through the <a href="/">operations console</a> first.</p></div></main>;
  if (!allowed) return <main className="workspace"><div className="panel"><h1>Operator console</h1><p className="muted">Your account does not have an operator role.</p></div></main>;

  return (
    <main className="workspace">
      <div className="workspace-head">
        <div><p className="eyebrow">Live desk</p><h1>Operator console</h1><p className="muted">Assign, reassign and recover live deliveries using the shared dispatch APIs.</p></div>
        <div style={{ display: "grid", gap: ".5rem" }}><button type="button" className="ghost" onClick={() => { void refresh(); }} disabled={busy}>Refresh</button><a className="ghost" href="/" style={{ textAlign: "center" }}>Full console</a></div>
      </div>
      {error ? <p className="form-error">{error}</p> : null}
      {notice ? <p className="status-pill active">{notice}</p> : null}
      <div className="metric-grid">
        <div className="metric"><span>Active</span><strong>{live?.activeOrders.length ?? 0}</strong><p>In flight orders</p></div>
        <div className="metric accent"><span>Unassigned</span><strong>{live?.unassignedOrders.length ?? 0}</strong><p>Need a courier</p></div>
        <div className="metric"><span>Online couriers</span><strong>{couriers.filter((courier) => courier.isOnline).length}</strong><p>{couriers.filter((courier) => courier.isOnline && !courier.hasActiveOrder).length} available</p></div>
        <div className="metric"><span>Exceptions</span><strong>{live?.exceptions.length ?? 0}</strong><p>Needs attention</p></div>
      </div>
      <div className="two-column">
        <section className="panel">
          <div className="panel-head"><div><h2>Unassigned orders</h2><p className="muted">Oldest orders first.</p></div></div>
          <div className="stack">
            {(live?.unassignedOrders ?? []).length === 0 ? <div className="empty"><h3>No unassigned orders</h3></div> : live?.unassignedOrders.map((order) => (
              <div className="location-row" key={order.id}>
                <div><strong>{order.orderNumber}</strong><p className="muted">{order.merchantName} · {order.ageMinutes} min</p></div>
                <div style={{ display: "flex", gap: ".4rem" }}>
                  <select value={courierByOrder[order.id] ?? ""} onChange={(event) => setCourierByOrder((current) => ({ ...current, [order.id]: event.target.value }))}>
                    <option value="">Choose courier</option>
                    {couriers.filter((courier) => courier.isOnline).map((courier) => <option key={courier.userId} value={courier.userId}>{courier.fullName ?? courier.phoneE164}{courier.hasActiveOrder ? " (busy)" : ""}</option>)}
                  </select>
                  <button type="button" onClick={() => { void assign(order.id, false); }} disabled={busy}>Assign</button>
                </div>
              </div>
            ))}
          </div>
        </section>
        <section className="panel">
          <div className="panel-head"><div><h2>Interventions</h2><p className="muted">Reassign or cancel an active delivery.</p></div></div>
          <div className="stack">
            <label>Reason<input value={reason} onChange={(event) => setReason(event.target.value)} /></label>
            {(live?.activeOrders ?? []).length === 0 ? <div className="empty"><h3>No active orders</h3></div> : live?.activeOrders.map((order) => (
              <div className="location-row" key={order.id}>
                <div><strong>{order.orderNumber}</strong><p className="muted">{order.merchantName} · {order.courierName ?? "No courier"}</p></div>
                <div style={{ display: "flex", gap: ".4rem" }}>
                  <select value={courierByOrder[order.id] ?? ""} onChange={(event) => setCourierByOrder((current) => ({ ...current, [order.id]: event.target.value }))}>
                    <option value="">Keep courier</option>
                    {couriers.map((courier) => <option key={courier.userId} value={courier.userId}>{courier.fullName ?? courier.phoneE164}</option>)}
                  </select>
                  <button type="button" onClick={() => { void assign(order.id, true); }} disabled={busy}>Reassign</button>
                  <button type="button" className="danger" onClick={() => { void cancel(order.id); }} disabled={busy}>Cancel</button>
                </div>
              </div>
            ))}
          </div>
          <div className="detail-list">
            <div><dt>Operators online</dt><dd>{operators.filter((operator) => operator.activeSessions > 0).length}</dd></div>
            <div><dt>Operator accounts</dt><dd>{operators.length}</dd></div>
          </div>
        </section>
      </div>
    </main>
  );
}
