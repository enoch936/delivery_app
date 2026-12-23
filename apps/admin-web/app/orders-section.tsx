"use client";

import { useCallback, useEffect, useState } from "react";
import { api, money, shortDate } from "../lib/api";
import { inputDate, queryRange, type OrderRow, type Summary } from "./admin-types";
import { DataTable, type TableColumn } from "./data-table";
import { Metric } from "./overview";
import { StatusBadge } from "./status-badge";

const COLUMNS: TableColumn<OrderRow>[] = [
  { key: "order", label: "Order", render: (row) => <strong>{row.orderNumber}</strong>, sort: (row) => row.orderNumber },
  { key: "merchant", label: "Merchant", render: (row) => row.merchantName, sort: (row) => row.merchantName },
  { key: "customer", label: "Customer", render: (row) => row.customerPhone ?? "—", sort: (row) => row.customerPhone ?? "" },
  { key: "courier", label: "Courier", render: (row) => row.courierPhone ?? "—", sort: (row) => row.courierPhone ?? "" },
  {
    key: "status", label: "Status",
    render: (row) => <><StatusBadge status={row.status} /><small className="block">{row.paymentStatus}</small></>,
    sort: (row) => row.status
  },
  {
    key: "total", label: "Total", align: "right",
    render: (row) => money(row.totalMinor, row.currency),
    sort: (row) => row.totalMinor
  },
  { key: "created", label: "Created", render: (row) => shortDate(row.createdAt), sort: (row) => row.createdAt }
];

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

  return <section className="stack">
    <div className="panel">
      <div className="panel-head">
        <div><p className="eyebrow">REPORT WINDOW</p><h2>Orders & revenue</h2></div>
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
    <div className="panel">
      <div className="panel-head"><div><p className="eyebrow">ORDERS</p><h2>Order history</h2></div></div>
      <DataTable
        tableId="orders"
        rows={orders}
        columns={COLUMNS}
        rowKey={(row) => row.id}
        rowTitle={(row) => `Order ${row.orderNumber}`}
        statusOf={(row) => row.status}
        searchPlaceholder="Search order, merchant or phone"
        exportPath={`/v1/admin/reports/orders.csv?${queryRange(from, to)}`}
        exportFilename="orders.csv"
        emptyMessage="No orders in this window."
        onError={onError}
        renderDrawer={(row, close) => <div className="stack">
          <dl className="detail-list">
            <div><dt>Status</dt><dd><StatusBadge status={row.status} /></dd></div>
            <div><dt>Payment</dt><dd>{row.paymentStatus}</dd></div>
            <div><dt>Merchant</dt><dd>{row.merchantName}</dd></div>
            <div><dt>Customer</dt><dd>{row.customerPhone ?? "—"}</dd></div>
            <div><dt>Courier</dt><dd>{row.courierPhone ?? "—"}</dd></div>
            <div><dt>Total</dt><dd>{money(row.totalMinor, row.currency)}</dd></div>
            <div><dt>Created</dt><dd>{shortDate(row.createdAt)}</dd></div>
            <div><dt>Delivered</dt><dd>{shortDate(row.deliveredAt)}</dd></div>
          </dl>
          <div className="actions"><button type="button" className="ghost" onClick={close}>Close details</button></div>
        </div>}
      />
    </div>
  </section>;
}
