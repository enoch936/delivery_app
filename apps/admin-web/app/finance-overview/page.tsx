"use client";

import { useCallback, useEffect, useState } from "react";
import { api, downloadCsv, loadSession, money, shortDate, type Session } from "../../lib/api";

type Dashboard = {
  gmvTodayMinor?: number;
  collectedPaymentsMinor?: number;
  platformRevenueMinor?: number;
  refundLiabilityMinor?: number;
  pendingRefunds?: number;
  paymentFailureRateToday?: number;
};

type FinanceReport = {
  payments: Array<{ provider: string; status: string; count: number; totalMinor: number }>;
  refunds: Array<{ status: string; count: number; totalMinor: number }>;
  ledgerBalances: Array<{ accountCode: string; accountType: string; debitMinor: number; creditMinor: number; netMinor: number }>;
};

type Reconciliation = {
  counts: Record<string, number>;
  issues: {
    succeededWithoutOrderPaid?: unknown[];
    paidWithoutSucceededPayment?: unknown[];
  };
};

type Batch = { id: string; status: string; totalMinor: number; itemCount: number; submittedAt: string | null };
type Refund = { id: string; orderNumber: string; amountMinor: number; status: string; reason: string; createdAt: string };

const EMPTY_FINANCE: FinanceReport = { payments: [], refunds: [], ledgerBalances: [] };

export default function FinanceOverviewPage() {
  const [session, setSession] = useState<Session | null>(null);
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [finance, setFinance] = useState<FinanceReport>(EMPTY_FINANCE);
  const [reconciliation, setReconciliation] = useState<Reconciliation | null>(null);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [refunds, setRefunds] = useState<Refund[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const now = new Date();
      const from = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
      const to = now.toISOString();
      const [dashboardResult, financeResult, reconciliationResult, batchResult, refundResult] = await Promise.all([
        api<Dashboard>("/v1/admin/dashboard"),
        api<FinanceReport>(`/v1/admin/reports/finance?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
        api<Reconciliation>("/v1/admin/reconciliation/summary"),
        api<{ items: Batch[] }>("/v1/admin/payouts/batches?limit=20"),
        api<{ items: Refund[] }>("/v1/admin/refunds?limit=20")
      ]);
      setDashboard(dashboardResult);
      setFinance(financeResult);
      setReconciliation(reconciliationResult);
      setBatches(batchResult.items ?? []);
      setRefunds(refundResult.items ?? []);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load finance data.");
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => { setSession(loadSession()); }, []);
  useEffect(() => { if (session) void load(); }, [session, load]);

  if (!session) return <main className="workspace"><div className="panel"><h1>Finance overview</h1><p className="muted">Sign in through the <a href="/">operations console</a> first.</p></div></main>;
  const allowed = session.user.roles.some((role) => role === "admin" || role === "finance");
  if (!allowed) return <main className="workspace"><div className="panel"><h1>Finance overview</h1><p className="muted">Finance, administrator, or operations access is required.</p></div></main>;

  const payments = finance.payments ?? [];
  const refundsByStatus = finance.refunds ?? [];
  const balances = finance.ledgerBalances ?? [];
  const issueCount = (reconciliation?.issues?.succeededWithoutOrderPaid?.length ?? 0) + (reconciliation?.issues?.paidWithoutSucceededPayment?.length ?? 0);

  return (
    <main className="workspace">
      <div className="workspace-head">
        <div><p className="eyebrow">Unified payments</p><h1>Finance overview</h1><p className="muted">One read-only view across collections, refunds, ledger balances, reconciliation, and payout batches. Use the console tabs for state changes.</p></div>
        <div className="inline-actions">
          <button type="button" className="ghost" onClick={() => { void load(); }} disabled={busy}>{busy ? "Loading…" : "Refresh"}</button>
          <button type="button" className="ghost" onClick={() => { void downloadCsv("/v1/admin/reports/orders.csv?from=2026-01-01T00:00:00.000Z&to=2100-01-01T00:00:00.000Z", "finance-orders.csv"); }}>Export orders</button>
        </div>
      </div>
      {error ? <p className="form-error">{error}</p> : null}
      <section className="metrics-grid">
        <article className="metric-card"><span>GMV today</span><strong>{money(dashboard?.gmvTodayMinor ?? 0)}</strong><small>Live order value</small></article>
        <article className="metric-card"><span>Collected payments</span><strong>{money(dashboard?.collectedPaymentsMinor ?? 0)}</strong><small>Confirmed provider receipts</small></article>
        <article className="metric-card"><span>Platform revenue</span><strong>{money(dashboard?.platformRevenueMinor ?? 0)}</strong><small>Service fees and commissions</small></article>
        <article className="metric-card"><span>Refund liability</span><strong>{money(dashboard?.refundLiabilityMinor ?? 0)}</strong><small>{dashboard?.pendingRefunds ?? 0} pending requests</small></article>
        <article className="metric-card"><span>Reconciliation issues</span><strong>{issueCount}</strong><small>{reconciliation?.counts?.failedWebhooks ?? 0} failed webhooks</small></article>
      </section>
      <div className="two-column">
        <section className="panel">
          <div className="panel-head"><h2>Payments by provider</h2><p className="muted">Trailing 30 days</p></div>
          <div className="detail-list">
            {payments.length === 0 ? <div><dt>No payments</dt><dd>—</dd></div> : payments.map((row) => <div key={`${row.provider}-${row.status}`}><dt>{row.provider}<br /><small>{row.status}</small></dt><dd>{row.count} · {money(row.totalMinor)}</dd></div>)}
          </div>
        </section>
        <section className="panel">
          <div className="panel-head"><h2>Ledger balances</h2><p className="muted">Double-entry source of truth</p></div>
          <div className="detail-list">
            {balances.length === 0 ? <div><dt>No ledger balances</dt><dd>—</dd></div> : balances.map((row) => <div key={row.accountCode}><dt>{row.accountCode}<br /><small>{row.accountType}</small></dt><dd>{money(row.netMinor)}</dd></div>)}
          </div>
        </section>
      </div>
      <div className="two-column">
        <section className="panel">
          <div className="panel-head"><h2>Recent payout batches</h2><p className="muted">Settlement execution queue</p></div>
          <div className="detail-list">
            {batches.length === 0 ? <div><dt>No batches</dt><dd>—</dd></div> : batches.map((batch) => <div key={batch.id}><dt>{batch.id.slice(0, 8)} · {batch.itemCount} items<br /><small>{shortDate(batch.submittedAt)}</small></dt><dd>{batch.status}<br />{money(batch.totalMinor)}</dd></div>)}
          </div>
        </section>
        <section className="panel">
          <div className="panel-head"><h2>Refund queue</h2><p className="muted">Latest requests</p></div>
          <div className="detail-list">
            {refunds.length === 0 ? <div><dt>No refunds</dt><dd>—</dd></div> : refunds.map((refund) => <div key={refund.id}><dt>{refund.orderNumber}<br /><small>{refund.reason || "No reason"}</small></dt><dd>{refund.status}<br />{money(refund.amountMinor)}</dd></div>)}
          </div>
        </section>
      </div>
      <section className="panel">
        <div className="panel-head"><h2>Refund status breakdown</h2></div>
        <div className="detail-list">
          {refundsByStatus.length === 0 ? <div><dt>No refund activity</dt><dd>—</dd></div> : refundsByStatus.map((row) => <div key={row.status}><dt>{row.status}</dt><dd>{row.count} · {money(row.totalMinor)}</dd></div>)}
        </div>
      </section>
    </main>
  );
}
