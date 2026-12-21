"use client";

import { money } from "../lib/api";

type Dashboard = {
  ordersToday: number; gmvTodayMinor: number; activeOrders: number; onlineCouriers: number;
  pendingMerchants: number; pendingCouriers: number; openTickets: number; pendingRefunds: number;
  deliveriesToday: number; newUsersToday: number;
};
type DailyRow = { day: string; orders: number; delivered: number; gmvMinor: number };
type Finance = {
  payments: { provider: string; status: string; count: number; totalMinor: number }[];
  refunds: { status: string; count: number; totalMinor: number }[];
  ledgerBalances: { accountCode: string; accountType: string; debitMinor: number; creditMinor: number; netMinor: number }[];
};

export function Overview({ dashboard, daily, finance, maxDaily, from, to, setFrom, setTo }: {
  dashboard: Dashboard | null; daily: DailyRow[]; finance: Finance | null; maxDaily: number;
  from: string; to: string; setFrom: (value: string) => void; setTo: (value: string) => void;
}) {
  return <section className="stack">
    <div className="toolbar-inline">
      <label>From<input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
      <label>To<input type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label>
    </div>
    <div className="metric-grid">
      <Metric label="Orders today" value={String(dashboard?.ordersToday ?? 0)} note={`${dashboard?.deliveriesToday ?? 0} delivered`} accent />
      <Metric label="GMV today" value={money(dashboard?.gmvTodayMinor ?? 0)} note={`${dashboard?.activeOrders ?? 0} active orders`} />
      <Metric label="Couriers online" value={String(dashboard?.onlineCouriers ?? 0)} note={`${dashboard?.pendingCouriers ?? 0} awaiting review`} />
      <Metric label="Needs attention" value={String((dashboard?.pendingRefunds ?? 0) + (dashboard?.openTickets ?? 0))} note={`${dashboard?.pendingRefunds ?? 0} refunds · ${dashboard?.openTickets ?? 0} tickets`} />
    </div>
    <div className="two-column">
      <div className="panel">
        <div className="panel-head"><div><p className="eyebrow">REVENUE TREND</p><h2>Daily GMV</h2></div></div>
        {daily.length === 0 ? <p className="muted">No activity in this window.</p> : <div className="bars">
          {daily.map((day) => <div className="bar-row" key={day.day}>
            <span>{new Date(day.day).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span>
            <div className="bar-track"><div className="bar-fill" style={{ width: `${Math.max(2, day.gmvMinor / maxDaily * 100)}%` }} /></div>
            <strong>{money(day.gmvMinor)}</strong><small>{day.orders} orders</small>
          </div>)}
        </div>}
      </div>
      <div className="panel">
        <div className="panel-head"><div><p className="eyebrow">MONEY MOVEMENT</p><h2>Payments</h2></div></div>
        {finance?.payments.length ? <table><thead><tr><th>Provider</th><th>Status</th><th>Count</th><th>Total</th></tr></thead>
          <tbody>{finance.payments.map((payment) => <tr key={`${payment.provider}-${payment.status}`}><td>{payment.provider}</td><td>{payment.status}</td><td>{payment.count}</td><td>{money(payment.totalMinor)}</td></tr>)}</tbody>
        </table> : <p className="muted">No payments in this window.</p>}
        {finance?.refunds.length ? <div className="sub-panel">
          <p className="eyebrow">REFUNDS</p>
          {finance.refunds.map((refund) => <div className="detail-line" key={refund.status}><span>{refund.status}</span><strong>{money(refund.totalMinor)} <small>({refund.count})</small></strong></div>)}
        </div> : null}
      </div>
    </div>
  </section>;
}

export function Metric({ label, value, note, accent = false }: { label: string; value: string; note: string; accent?: boolean }) {
  return <article className={accent ? "metric accent" : "metric"}><span>{label}</span><strong>{value}</strong><p>{note}</p></article>;
}
