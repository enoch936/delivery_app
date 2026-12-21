"use client";

import { useCallback, useEffect, useState } from "react";
import { api, downloadCsv, money, shortDate } from "../lib/api";
import { inputDate, queryRange, type OrderRow, type Summary } from "./admin-types";
import { Metric } from "./overview";

export function OrdersPanel({
  statusFilter,
  refreshKey,
  onError
}: {
  statusFilter: string;
  refreshKey: number;
  onError: (message: string) => void;
}) {
  const [from, setFrom] = useState(inputDate(29));
  const [to, setTo] = useState(inputDate());
  const [summary, setSummary] = useState<Summary | null>(null);
  const [orders, setOrders] = useState<OrderRow[]>([]);

  const load = useCallback(async () => {
    onError("");
    try {
      const range = queryRange(from, to);
      const status = statusFilter ? `&status=${encodeURIComponent(statusFilter)}` : "";
      const [sum, rows] = await Promise.all([
        api<Summary>(`/v1/admin/reports/summary?${range}`),
        api<{ items: OrderRow[] }>(`/v1/admin/reports/orders?${range}${status}&limit=100`)
      ]);
      setSummary(sum);
      setOrders(rows.items);
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : "Could not load orders.");
    }
  }, [from, to, statusFilter, onError]);

  useEffect(() => { void load(); }, [load, refreshKey]);

  async function exportOrders() {
    try {
      await downloadCsv(`/v1/admin/reports/orders.csv?${queryRange(from, to)}`, "orders.csv");
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : "Could not export orders.");
    }
  }

  return <section className="stack">
    <div className="panel">
      <div className="panel-head">
        <div><p className="eyebrow">REPORT WINDOW</p><h2>Orders & revenue</h2></div>
        <button className="ghost" onClick={() => void exportOrders()}>Export CSV</button>
      </div>
      <div className="toolbar">
        <label>From<input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
        <label>To<input type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label>
      </div>
    </div>
    {summary && <div className="metric-grid">
      <Metric label="GMV" value={money(summary.gmvMinor)} note={`${summary.orders} orders`} accent />
      <Metric label="Delivered" value={String(summary.delivered)} note={`${summary.cancelled} cancelled`} />
      <Metric label="Commission" value={money(summary.commissionMinor)} note={`Tips ${money(summary.tipsMinor)}`} />
      <Metric label="Refunded" value={money(summary.refundedMinor)} note={`Avg order ${money(summary.averageOrderMinor)}`} />
    </div>}
    <div className="panel table-wrap">
      <table><thead><tr><th>Order</th><th>Merchant</th><th>Customer</th><th>Courier</th><th>Status</th><th>Total</th><th>Created</th></tr></thead>
        <tbody>{orders.map((order) => <tr key={order.id}>
          <td><strong>{order.orderNumber}</strong></td><td>{order.merchantName}</td>
          <td>{order.customerPhone ?? "—"}</td><td>{order.courierPhone ?? "—"}</td>
          <td><span className={`status-text ${order.status.toLowerCase()}`}>{order.status.replaceAll("_", " ")}</span><small className="block">{order.paymentStatus}</small></td>
          <td>{money(order.totalMinor, order.currency)}</td><td>{shortDate(order.createdAt)}</td>
        </tr>)}</tbody>
      </table>
      {orders.length === 0 && <p className="empty">No orders in this window.</p>}
    </div>
  </section>;
}
