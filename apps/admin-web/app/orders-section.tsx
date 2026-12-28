"use client";

import { useCallback, useEffect, useState } from "react";
import { api, money, shortDate } from "../lib/api";
import { AdminAvatar } from "./account-photo";
import { inputDate, queryRange, type OrderRow, type Summary } from "./admin-types";
import { Metric } from "./overview";
import { StatusBadge } from "./status-badge";

type AdminOrder = OrderRow & {
  fulfillmentType?: string;
  merchantLocationName?: string | null;
  merchantAddress?: string | null;
  merchantLatitude?: number | null;
  merchantLongitude?: number | null;
  customer?: { userId: string; name: string; phone: string | null; type: "customer" } | null;
  courier?: { userId: string; name: string; phone: string | null; type: "courier"; assignmentStatus?: string | null; deliveredAt?: string | null; acceptedAt?: string | null; arrivedAt?: string | null; pickedUpAt?: string | null } | null;
  orderName?: string;
  orderPhoto?: string | null;
  itemCount?: number;
  deliveryAddress?: Record<string, unknown> | null;
};

type AdminOrderDetail = {
  id: string; orderNumber: string; status: string; paymentStatus: string; fulfillmentType: string; currency: string;
  totals: { totalMinor: number; subtotalMinor: number; deliveryFeeMinor: number; serviceFeeMinor: number; discountMinor: number; tipMinor: number; currency: string };
  merchant: { id: string; name: string; logoUrl?: string | null; locationName: string | null; addressLine: string | null; phone: string | null; latitude: number | null; longitude: number | null; type: string };
  customer: { userId: string; name: string; phone: string | null; avatarUrl: string | null; type: string };
  courier: { userId: string; name: string; phone: string | null; avatarUrl?: string | null; type?: string; vehicleType: string | null; assignmentStatus: string | null; acceptedAt: string | null; arrivedAt: string | null; pickedUpAt: string | null; deliveredAt: string | null; location: { latitude: number; longitude: number; lastSeenAt: string | null } | null } | null;
  deliveryAddress: Record<string, unknown> | null;
  deliveryInstructions: string | null;
  items: Array<{ id: string; displayName: string; quantity: number; unitPriceMinor: number; lineTotalMinor: number; imageUrl: string | null }>;
  timeline: Array<{ status: string; at: string; note: string | null }>;
  createdAt: string; deliveredAt: string | null;
};

type CourierCandidate = { courierId: string; displayName: string | null; phoneE164?: string | null; vehicleType: string | null; distanceToPickupMeters: number; estimatedPickupMinutes: number; rating: number; completedDeliveries: number };

function addressText(snapshot: Record<string, unknown> | null | undefined): string {
  if (!snapshot) return "—";
  const line = [snapshot.addressLine, snapshot.address_line, snapshot.label].find((v) => typeof v === "string" && v.trim()) as string | undefined;
  return line ?? "—";
}

export function OrdersPanel({ statusFilter, refreshKey, onError }: { statusFilter: string; refreshKey: number; onError: (message: string) => void }) {
  const [from, setFrom] = useState(() => inputDate(30));
  const [to, setTo] = useState(() => inputDate(0));
  const [reportStatus, setReportStatus] = useState(statusFilter);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [orders, setOrders] = useState<AdminOrder[]>([]);
  const [selected, setSelected] = useState<AdminOrder | null>(null);
  const [detail, setDetail] = useState<AdminOrderDetail | null>(null);
  const [candidates, setCandidates] = useState<CourierCandidate[]>([]);
  const [candidateId, setCandidateId] = useState("");
  const [reason, setReason] = useState("Operator reassignment");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    const range = queryRange(from, to);
    try {
      const [s, o] = await Promise.all([
        api<Summary>(`/v1/admin/reports/summary?${range}`),
        api<{ items: AdminOrder[] }>(`/v1/admin/reports/orders?${range}${reportStatus ? `&status=${reportStatus}` : ""}&limit=100`)
      ]);
      setSummary(s);
      setOrders(o.items);
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : "Could not load orders.");
    }
  }, [from, to, reportStatus, onError]);

  useEffect(() => { setReportStatus(statusFilter); }, [statusFilter]);
  useEffect(() => { void load(); }, [load, refreshKey]);

  const openDetail = useCallback(async (order: AdminOrder) => {
    setSelected(order);
    setMessage("");
    setDetail(null);
    setCandidates([]);
    setCandidateId("");
    const [d, c] = await Promise.all([
      api<AdminOrderDetail>(`/v1/admin/orders/${encodeURIComponent(order.id)}`),
      api<{ items: CourierCandidate[] }>(`/v1/orders/${encodeURIComponent(order.id)}/couriers`).catch(() => ({ items: [] as CourierCandidate[] }))
    ]);
    setDetail(d);
    setCandidates(c.items ?? []);
    setCandidateId((c.items?.[0]?.courierId) ?? "");
  }, []);

  const refreshSelected = useCallback(async () => {
    if (!selected) return;
    const row = orders.find((o) => o.id === selected.id) ?? selected;
    await openDetail(row);
    await load();
  }, [selected, orders, openDetail, load]);

  async function softAssign() {
    if (!selected || !candidateId) return;
    setBusy("soft"); setMessage("");
    try {
      await api(`/v1/orders/${encodeURIComponent(selected.id)}/courier-requests`, { method: "POST", body: JSON.stringify({ courierId: candidateId }) });
      setMessage("Soft assignment request sent. The courier must accept.");
      await refreshSelected();
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : "Could not send courier request."); }
    finally { setBusy(""); }
  }

  async function hardAssign() {
    if (!selected || !candidateId) return;
    if (reason.trim().length < 3) { setMessage("A reason is required for hard assignment."); return; }
    setBusy("hard"); setMessage("");
    try {
      await api(`/v1/admin/dispatch/orders/${encodeURIComponent(selected.id)}/reassign`, { method: "POST", body: JSON.stringify({ courierId: candidateId, reason: reason.trim() }) });
      setMessage("Hard assignment applied (forced) and audited.");
      await refreshSelected();
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : "Could not force-assign courier."); }
    finally { setBusy(""); }
  }

    return <>
    <div className="filters">
      <label>From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
      <label>To <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      <label>Status
        <select value={reportStatus} onChange={(e) => setReportStatus(e.target.value)}>
          <option value="">All</option>
          {["PENDING_CONFIRMATION", "CONFIRMED", "ACCEPTED_BY_MERCHANT", "PREPARING", "READY_FOR_PICKUP", "COURIER_ASSIGNED", "PICKED_UP", "IN_TRANSIT", "DELIVERED", "CANCELLED", "FAILED"].map((status) => <option key={status} value={status}>{status}</option>)}
        </select>
      </label>
    </div>
    {summary && <div className="metric-grid">
      <Metric label="Orders" value={String(summary.orders)} note="In selected range" />
      <Metric label="Delivered" value={String(summary.delivered)} note="Completed deliveries" />
      <Metric label="Cancelled" value={String(summary.cancelled)} note="Cancelled orders" />
      <Metric label="GMV" value={money(summary.gmvMinor, "ETB")} note="Gross merchandise value" accent />
      <Metric label="Avg order" value={money(summary.averageOrderMinor, "ETB")} note="Average order value" />
      <Metric label="Avg delivery" value={`${summary.averageDeliveryMinutes} min`} note="Average delivery time" />
      <Metric label="Commission" value={money(summary.commissionMinor, "ETB")} note="Platform commission" />
      <Metric label="Refunded" value={money(summary.refundedMinor, "ETB")} note="Refund total" />
    </div>}

    {detail && selected ? <div className="detail" style={{ display: "grid", gap: 12, marginBottom: 12 }}>
      <div className="panel-head">
        <div>
          <p className="eyebrow">ORDER DETAIL</p>
          <h3>{detail.orderNumber} · {detail.merchant.name}</h3>
          <div className="muted">{detail.customer.name} (customer){detail.customer.phone ? ` · ${detail.customer.phone}` : ""} · {detail.status}</div>
        </div>
        <button className="secondary" type="button" onClick={() => { setSelected(null); setDetail(null); }}>Close</button>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
        <div className="panel"><p className="eyebrow">MERCHANT / PLACE</p><div style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 6 }}><AdminAvatar name={detail.merchant.name} url={detail.merchant.logoUrl} size={36} /><strong>{detail.merchant.name}</strong></div><div className="muted">{detail.merchant.locationName ?? "Location"}</div><div>{detail.merchant.addressLine ?? "No address"}</div><div className="muted">{detail.merchant.latitude != null && detail.merchant.longitude != null ? `${detail.merchant.latitude.toFixed(5)}, ${detail.merchant.longitude.toFixed(5)}` : "No coordinates"}</div></div>
        <div className="panel"><p className="eyebrow">CUSTOMER</p><div style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 6 }}><AdminAvatar name={detail.customer.name} url={detail.customer.avatarUrl} size={36} /><strong>{detail.customer.name}</strong></div><div className="muted">Type: {detail.customer.type}</div><div>{detail.customer.phone ?? "No phone"}</div><div className="muted">Address: {addressText(detail.deliveryAddress)}</div></div>
        <div className="panel"><p className="eyebrow">COURIER / HANDLER</p>{detail.courier ? <><div style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 6 }}><AdminAvatar name={detail.courier.name} url={detail.courier.avatarUrl} size={36} /><strong>{detail.courier.name}</strong></div><div className="muted">Type: {detail.courier.type ?? "courier"} · {detail.courier.phone ?? "No phone"}</div><div>Status: {detail.courier.assignmentStatus ?? "assigned"}</div><div className="muted">Accepted: {detail.courier.acceptedAt ? shortDate(detail.courier.acceptedAt) : "—"} · Arrived: {detail.courier.arrivedAt ? shortDate(detail.courier.arrivedAt) : "—"}</div><div className="muted">Picked up: {detail.courier.pickedUpAt ? shortDate(detail.courier.pickedUpAt) : "—"} · Delivered: {detail.courier.deliveredAt ? shortDate(detail.courier.deliveredAt) : "—"}</div></> : <div className="muted">No courier assigned.</div>}</div>
      </div>
      <div className="panel">
        <p className="eyebrow">ORDER ITEMS / PHOTO</p>
        <div style={{ display: "grid", gap: 8 }}>
          {detail.items.map((item) => <div key={item.id} style={{ display: "flex", gap: 10, alignItems: "center" }}>
            {item.imageUrl ? <img src={item.imageUrl} alt={item.displayName} style={{ width: 48, height: 48, objectFit: "cover", borderRadius: 8 }} /> : <div style={{ width: 48, height: 48, borderRadius: 8, background: "#f1f1ed" }} />}
            <div style={{ flex: 1 }}><strong>{item.displayName}</strong><div className="muted">Qty {item.quantity} · {money(item.lineTotalMinor, detail.currency)}</div></div>
          </div>)}
          {!detail.items.length && <div className="muted">No item details.</div>}
        </div>
      </div>
      <div className="panel">
        <p className="eyebrow">ASSIGN COURIER</p>
        <p className="muted">Soft assignment sends a request/offer the courier can accept. Hard assignment forces reassignment (permission controlled, audited). Normal path is soft.</p>
        <div className="filters">
          <label>Courier
            <select value={candidateId} onChange={(e) => setCandidateId(e.target.value)}>
              <option value="">Select courier</option>
              {candidates.map((c) => <option key={c.courierId} value={c.courierId}>{c.displayName ?? c.courierId} · {(c.distanceToPickupMeters / 1000).toFixed(1)} km · ~{c.estimatedPickupMinutes} min</option>)}
            </select>
          </label>
          <label>Hard-assign reason <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason required for hard assignment" /></label>
          <button className="secondary" type="button" disabled={!candidateId || !!busy} onClick={() => void softAssign()}>{busy === "soft" ? "Sending..." : "Send soft request"}</button>
          <button className="danger" type="button" disabled={!candidateId || !!busy} onClick={() => void hardAssign()}>{busy === "hard" ? "Assigning..." : "Force assign (hard)"}</button>
        </div>
        {message && <p className="fine-print">{message}</p>}
      </div>
      <div className="panel">
        <p className="eyebrow">TIMELINE</p>
        <div style={{ display: "grid", gap: 6 }}>
          {detail.timeline.map((event, index) => <div key={`${event.status}-${index}`} className="muted"><strong>{event.status}</strong> · {shortDate(event.at)}{event.note ? ` · ${event.note}` : ""}</div>)}
          {!detail.timeline.length && <div className="muted">No timeline events.</div>}
        </div>
      </div>
    </div> : null}

    <div className="table-wrap">
      <table className="data-table">
        <thead><tr><th>Order</th><th>Merchant / place</th><th>User (customer)</th><th>Courier / handler</th><th>Status</th><th>Total</th><th>Created</th></tr></thead>
        <tbody>
          {orders.map((row) => (
            <tr key={row.id} onClick={() => void openDetail(row)} style={{ cursor: "pointer" }}>
              <td><strong>{row.orderNumber}</strong><small className="block">{row.orderName ?? "Order"}{row.itemCount ? ` · ${row.itemCount} item(s)` : ""}{row.orderPhoto ? " · photo" : ""}</small></td>
              <td><strong>{row.merchantName}</strong><small className="block">{row.merchantLocationName ?? "—"}{row.merchantAddress ? ` · ${row.merchantAddress}` : ""}</small></td>
              <td><strong>{row.customer?.name ?? row.customerPhone ?? "—"}</strong><small className="block">Customer{row.customer?.phone ? ` · ${row.customer.phone}` : ""}</small></td>
              <td>{row.courier ? <><strong>{row.courier.name}</strong><small className="block">Courier · {row.courier.assignmentStatus ?? "assigned"}{row.courier.deliveredAt ? ` · delivered ${shortDate(row.courier.deliveredAt)}` : ""}</small></> : <span className="muted">Unassigned</span>}</td>
              <td><StatusBadge status={row.status} /><small className="block">{row.paymentStatus}</small></td>
              <td align="right">{money(row.totalMinor, row.currency)}</td>
              <td>{shortDate(row.createdAt)}</td>
            </tr>
          ))}
          {!orders.length && <tr><td colSpan={7} className="muted">No orders found.</td></tr>}
        </tbody>
      </table>
    </div>
  </>;
}
