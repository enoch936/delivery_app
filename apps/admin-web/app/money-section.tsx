"use client";

import { useCallback, useEffect, useState } from "react";
import { api, money, shortDate } from "../lib/api";
import {
  dateRange, inputDate,
  type CodRow, type CourierPayoutRow, type LedgerBalance, type LedgerEntryRow,
  type MerchantSettlementRow, type PayoutAccountRow, type PayoutBatchRow,
  type ReconciliationSummary, type SettlementPreview, type SubscriptionPlanRow,
  type SubscriptionRow, type WebhookEventRow
} from "./admin-types";
import { DataTable, type TableColumn } from "./data-table";
import { Metric } from "./overview";
import { ReasonDialog } from "./reason-dialog";
import { StatusBadge } from "./status-badge";

type PanelProps = { refreshKey: number; notify: (message: string) => void; onError: (message: string) => void };

const SETTLEMENT_PERIOD = (row: { periodStart: string; periodEnd: string }) =>
  `${new Date(row.periodStart).toLocaleDateString()} → ${new Date(row.periodEnd).toLocaleDateString()}`;

const MERCHANT_SETTLEMENT_COLUMNS: TableColumn<MerchantSettlementRow>[] = [
  { key: "period", label: "Period", render: SETTLEMENT_PERIOD, sort: (row) => row.periodStart },
  { key: "merchant", label: "Merchant", render: (row) => <><strong>{row.merchantName}</strong>{row.paymentReference ? <small className="block">{row.paymentReference}</small> : null}</>, sort: (row) => row.merchantName },
  { key: "orders", label: "Orders", render: (row) => row.orderCount, sort: (row) => row.orderCount, align: "right" },
  { key: "gross", label: "Gross", render: (row) => money(row.grossMinor, row.currency), sort: (row) => row.grossMinor, align: "right" },
  { key: "commission", label: "Commission", render: (row) => money(row.commissionMinor, row.currency), sort: (row) => row.commissionMinor, align: "right" },
  { key: "net", label: "Net", render: (row) => <strong>{money(row.netPayableMinor, row.currency)}</strong>, sort: (row) => row.netPayableMinor, align: "right" },
  { key: "status", label: "Status", render: (row) => <StatusBadge status={row.status} />, sort: (row) => row.status }
];

const COURIER_PAYOUT_COLUMNS: TableColumn<CourierPayoutRow>[] = [
  { key: "period", label: "Period", render: SETTLEMENT_PERIOD, sort: (row) => row.periodStart },
  { key: "courier", label: "Courier", render: (row) => <><strong>{row.courierName ?? "Unnamed courier"}</strong><small className="block">{row.courierPhone ?? ""}{row.paymentReference ? ` · ${row.paymentReference}` : ""}</small></>, sort: (row) => row.courierName ?? row.courierPhone ?? "" },
  { key: "orders", label: "Orders", render: (row) => row.orderCount, sort: (row) => row.orderCount, align: "right" },
  { key: "earnings", label: "Earnings", render: (row) => money(row.grossMinor, row.currency), sort: (row) => row.grossMinor, align: "right" },
  { key: "tips", label: "Tips", render: (row) => money(row.tipsMinor, row.currency), sort: (row) => row.tipsMinor, align: "right" },
  { key: "net", label: "Net", render: (row) => <strong>{money(row.netPayableMinor, row.currency)}</strong>, sort: (row) => row.netPayableMinor, align: "right" },
  { key: "status", label: "Status", render: (row) => <StatusBadge status={row.status} />, sort: (row) => row.status }
];

const COD_COLUMNS: TableColumn<CodRow>[] = [
  { key: "order", label: "Order", render: (row) => <small>{row.orderId.slice(0, 8)}…</small>, sort: (row) => row.orderId },
  { key: "amount", label: "Amount", render: (row) => <strong>{money(row.amountMinor, row.currency)}</strong>, sort: (row) => row.amountMinor, align: "right" },
  { key: "status", label: "Status", render: (row) => <StatusBadge status={row.status} />, sort: (row) => row.status },
  { key: "collected", label: "Collected", render: (row) => row.collectedAt ? shortDate(row.collectedAt) : "—", sort: (row) => row.collectedAt ?? "" },
  { key: "remitted", label: "Remitted", render: (row) => row.remittedAt ? shortDate(row.remittedAt) : "—", sort: (row) => row.remittedAt ?? "" },
  { key: "ref", label: "Ref", render: (row) => row.remittanceReference ?? "—", sort: (row) => row.remittanceReference ?? "" }
];

const LEDGER_BALANCE_COLUMNS: TableColumn<LedgerBalance>[] = [
  { key: "account", label: "Account", render: (row) => <strong>{row.accountCode}</strong>, sort: (row) => row.accountCode },
  { key: "type", label: "Type", render: (row) => row.accountType, sort: (row) => row.accountType },
  { key: "debit", label: "Debit", render: (row) => money(row.debitMinor), sort: (row) => row.debitMinor, align: "right" },
  { key: "credit", label: "Credit", render: (row) => money(row.creditMinor), sort: (row) => row.creditMinor, align: "right" },
  { key: "net", label: "Net", render: (row) => <strong>{money(row.netMinor)}</strong>, sort: (row) => row.netMinor, align: "right" }
];

const LEDGER_ENTRY_COLUMNS: TableColumn<LedgerEntryRow>[] = [
  { key: "when", label: "When", render: (row) => shortDate(row.occurredAt), sort: (row) => row.occurredAt },
  { key: "account", label: "Account", render: (row) => <><strong>{row.accountCode}</strong><small className="block">{row.accountType}</small></>, sort: (row) => row.accountCode },
  { key: "description", label: "Description", render: (row) => row.description ?? "—", sort: (row) => row.description ?? "" },
  { key: "debit", label: "Debit", render: (row) => row.debitMinor ? money(row.debitMinor, row.currency) : "—", sort: (row) => row.debitMinor, align: "right" },
  { key: "credit", label: "Credit", render: (row) => row.creditMinor ? money(row.creditMinor, row.currency) : "—", sort: (row) => row.creditMinor, align: "right" },
  { key: "ref", label: "Ref", render: (row) => row.referenceType ? <small>{row.referenceType}/{row.referenceId?.slice(0, 8)}</small> : "—", sort: (row) => row.referenceType ?? "" }
];

export function SettlementsPanel({ statusFilter, refreshKey, notify, onError }: PanelProps & { statusFilter: string }) {
  const [from, setFrom] = useState(inputDate(29));
  const [to, setTo] = useState(inputDate());
  const [loading, setLoading] = useState(false);
  const [merchantSettlements, setMerchantSettlements] = useState<MerchantSettlementRow[]>([]);
  const [courierPayouts, setCourierPayouts] = useState<CourierPayoutRow[]>([]);
  const [merchantPreview, setMerchantPreview] = useState<SettlementPreview | null>(null);
  const [courierPreview, setCourierPreview] = useState<SettlementPreview | null>(null);
  const [payDialog, setPayDialog] = useState<{ kind: "merchant" | "courier"; id: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true); onError("");
    try {
      const range = dateRange(from, to);
      const status = statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : "";
      const [merchantsResult, couriersResult, merchantPreviewResult, courierPreviewResult] = await Promise.all([
        api<{ items: MerchantSettlementRow[] }>(`/v1/admin/settlements/merchants${status}`),
        api<{ items: CourierPayoutRow[] }>(`/v1/admin/settlements/couriers${status}`),
        api<SettlementPreview>(`/v1/admin/settlements/preview?kind=merchant&from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`),
        api<SettlementPreview>(`/v1/admin/settlements/preview?kind=courier&from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`)
      ]);
      setMerchantSettlements(merchantsResult.items);
      setCourierPayouts(couriersResult.items);
      setMerchantPreview(merchantPreviewResult);
      setCourierPreview(courierPreviewResult);
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not load settlements."); }
    finally { setLoading(false); }
  }, [from, to, statusFilter, onError]);

  useEffect(() => { void load(); }, [load, refreshKey]);

  async function generateSettlements(kind: "merchant" | "courier") {
    try {
      const range = dateRange(from, to);
      const result = await api<{ generated: unknown[]; skipped: unknown[] }>("/v1/admin/settlements/generate", {
        method: "POST", body: JSON.stringify({ kind, ...range })
      });
      notify(`${result.generated.length} ${kind} settlement${result.generated.length === 1 ? "" : "s"} generated${result.skipped.length ? `, ${result.skipped.length} skipped` : ""}.`);
      void load();
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not generate settlements."); }
  }

  async function transitionSettlement(kind: "merchant" | "courier", id: string, decision: "approve" | "fail" | "pay", paymentReference?: string) {
    try {
      await api(`/v1/admin/settlements/${kind === "merchant" ? "merchants" : "couriers"}/${id}/transition`, {
        method: "POST", body: JSON.stringify({ decision, paymentReference: paymentReference || undefined })
      });
      notify(`${kind === "merchant" ? "Settlement" : "Payout"} ${decision === "pay" ? "marked paid" : decision === "approve" ? "approved" : "failed"}.`);
      setPayDialog(null);
      void load();
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : "Could not update settlement.");
      throw cause;
    }
  }

  function settlementActions(kind: "merchant" | "courier", id: string, status: string) {
    return <div className="actions">
      {status === "PENDING" && <button type="button" className="ghost" onClick={() => void transitionSettlement(kind, id, "approve")}>Approve</button>}
      {status === "APPROVED" && <button type="button" onClick={() => setPayDialog({ kind, id })}>Mark paid</button>}
      {(status === "PENDING" || status === "APPROVED") && <button type="button" className="ghost danger" onClick={() => void transitionSettlement(kind, id, "fail")}>Fail</button>}
    </div>;
  }

  return <section className="stack">
    <div className="panel">
      <div className="panel-head">
        <div><p className="eyebrow">SETTLEMENT RUN</p><h2>Close the period, pay the partners</h2></div>
        <button className="ghost" onClick={() => void load()} disabled={loading}>{loading ? "Loading…" : "Refresh"}</button>
      </div>
      <div className="toolbar">
        <label>From<input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
        <label>To<input type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label>
      </div>
      <div className="metric-grid">
        <Metric label="Merchant payable" value={money(merchantPreview?.items.reduce((sum, item) => sum + item.netPayableMinor, 0) ?? 0)} note={`${merchantPreview?.items.length ?? 0} merchants ready`} accent />
        <Metric label="Courier payable" value={money(courierPreview?.items.reduce((sum, item) => sum + item.netPayableMinor, 0) ?? 0)} note={`${courierPreview?.items.length ?? 0} couriers ready`} />
        <Metric label="Merchant settlements" value={String(merchantSettlements.length)} note={`${merchantSettlements.filter((row) => row.status === "PENDING").length} pending`} />
        <Metric label="Courier payouts" value={String(courierPayouts.length)} note={`${courierPayouts.filter((row) => row.status === "PENDING").length} pending`} />
      </div>
      <div className="actions">
        <button onClick={() => void generateSettlements("merchant")}>Generate merchant settlements</button>
        <button className="ghost" onClick={() => void generateSettlements("courier")}>Generate courier payouts</button>
      </div>
      <p className="fine-print">Only delivered orders paid through the platform are included. Each order can be settled once; pending periods can be topped up before approval.</p>
    </div>

    <div className="panel">
      <div className="panel-head"><div><p className="eyebrow">MERCHANTS</p><h2>Settlement batches</h2></div></div>
      <DataTable
        tableId="merchant-settlements"
        rows={merchantSettlements}
        columns={MERCHANT_SETTLEMENT_COLUMNS}
        rowKey={(row) => row.id}
        rowTitle={(row) => `${row.merchantName} · ${money(row.netPayableMinor, row.currency)}`}
        statusOf={(row) => row.status}
        searchPlaceholder="Search merchant or reference"
        emptyMessage="No merchant settlements in this filter."
        onError={onError}
        renderDrawer={(row, close) => <div className="stack">
          <dl className="detail-list">
            <div><dt>Status</dt><dd><StatusBadge status={row.status} /></dd></div>
            <div><dt>Period</dt><dd>{SETTLEMENT_PERIOD(row)}</dd></div>
            <div><dt>Orders</dt><dd>{row.orderCount}</dd></div>
            <div><dt>Gross</dt><dd>{money(row.grossMinor, row.currency)}</dd></div>
            <div><dt>Commission</dt><dd>{money(row.commissionMinor, row.currency)}</dd></div>
            <div><dt>Refunds</dt><dd>{money(row.refundsMinor, row.currency)}</dd></div>
            <div><dt>Net payable</dt><dd>{money(row.netPayableMinor, row.currency)}</dd></div>
            <div><dt>Reference</dt><dd>{row.paymentReference ?? "—"}</dd></div>
            {row.notes ? <div><dt>Notes</dt><dd>{row.notes}</dd></div> : null}
            <div><dt>Paid at</dt><dd>{shortDate(row.paidAt)}</dd></div>
          </dl>
          {settlementActions("merchant", row.id, row.status)}
          <div className="actions"><button type="button" className="ghost" onClick={close}>Close details</button></div>
        </div>}
      />
    </div>

    <div className="panel">
      <div className="panel-head"><div><p className="eyebrow">COURIERS</p><h2>Payout batches</h2></div></div>
      <DataTable
        tableId="courier-payouts"
        rows={courierPayouts}
        columns={COURIER_PAYOUT_COLUMNS}
        rowKey={(row) => row.id}
        rowTitle={(row) => `${row.courierName ?? "Unnamed courier"} · ${money(row.netPayableMinor, row.currency)}`}
        statusOf={(row) => row.status}
        searchPlaceholder="Search courier or reference"
        emptyMessage="No courier payouts in this filter."
        onError={onError}
        renderDrawer={(row, close) => <div className="stack">
          <dl className="detail-list">
            <div><dt>Status</dt><dd><StatusBadge status={row.status} /></dd></div>
            <div><dt>Period</dt><dd>{SETTLEMENT_PERIOD(row)}</dd></div>
            <div><dt>Orders</dt><dd>{row.orderCount}</dd></div>
            <div><dt>Earnings</dt><dd>{money(row.grossMinor, row.currency)}</dd></div>
            <div><dt>Deductions</dt><dd>{money(row.deductionsMinor, row.currency)}</dd></div>
            <div><dt>Tips</dt><dd>{money(row.tipsMinor, row.currency)}</dd></div>
            <div><dt>Net payable</dt><dd>{money(row.netPayableMinor, row.currency)}</dd></div>
            <div><dt>Reference</dt><dd>{row.paymentReference ?? "—"}</dd></div>
            {row.notes ? <div><dt>Notes</dt><dd>{row.notes}</dd></div> : null}
            <div><dt>Paid at</dt><dd>{shortDate(row.paidAt)}</dd></div>
          </dl>
          {settlementActions("courier", row.id, row.status)}
          <div className="actions"><button type="button" className="ghost" onClick={close}>Close details</button></div>
        </div>}
      />
    </div>
    <ReasonDialog
      open={payDialog != null}
      title={`Mark ${payDialog?.kind ?? "settlement"} payout as paid?`}
      description="Record the bank or wallet payment reference. This action is audited."
      confirmLabel="Mark paid"
      reasonLabel="Payment reference"
      reasonPlaceholder="Bank transfer / wallet reference"
      reasonRequired
      onConfirm={(reference) => {
        if (!payDialog) return Promise.resolve();
        return transitionSettlement(payDialog.kind, payDialog.id, "pay", reference);
      }}
      onCancel={() => setPayDialog(null)}
    />
  </section>;
}

export function ReconciliationPanel({ refreshKey, notify, onError }: PanelProps) {
  const [reconciliation, setReconciliation] = useState<ReconciliationSummary | null>(null);
  const [webhookEvents, setWebhookEvents] = useState<WebhookEventRow[]>([]);

  const load = useCallback(async () => {
    onError("");
    try {
      const [summaryResult, eventsResult] = await Promise.all([
        api<ReconciliationSummary>("/v1/admin/reconciliation/summary"),
        api<{ items: WebhookEventRow[] }>("/v1/admin/reconciliation/webhooks?status=failed")
      ]);
      setReconciliation(summaryResult);
      setWebhookEvents(eventsResult.items);
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not load reconciliation."); }
  }, [onError]);

  useEffect(() => { void load(); }, [load, refreshKey]);

  async function runReconciliation() {
    try {
      const result = await api<{ checked: number; succeeded: number; failed: number; pending: number; errors: number }>(
        "/v1/admin/reconciliation/payments/run", { method: "POST", body: JSON.stringify({ limit: 100 }) }
      );
      notify(`Rechecked ${result.checked}: ${result.succeeded} succeeded, ${result.failed} failed, ${result.pending} pending, ${result.errors} errors.`);
      void load();
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not run reconciliation."); }
  }

  async function replayWebhook(event: WebhookEventRow) {
    try {
      await api(`/v1/admin/reconciliation/webhooks/${event.id}/replay`, { method: "POST" });
      notify("Webhook replayed.");
      void load();
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not replay webhook."); }
  }

  return <section className="stack">
    <div className="panel">
      <div className="panel-head">
        <div><p className="eyebrow">RECONCILIATION</p><h2>Match the ledger to the providers</h2></div>
        <button onClick={() => void runReconciliation()}>Run payment reconciliation</button>
      </div>
      <div className="metric-grid">
        <Metric label="Pending payments" value={String(reconciliation?.counts.pendingPayments ?? 0)} note={`${reconciliation?.counts.expiredPayments ?? 0} past expiry`} accent />
        <Metric label="Failed webhooks" value={String(reconciliation?.counts.failedWebhooks ?? 0)} note={`${reconciliation?.counts.invalidWebhooks ?? 0} invalid signatures`} />
        <Metric label="Payment / order drift" value={String((reconciliation?.counts.succeededUnreflected ?? 0) + (reconciliation?.counts.paidWithoutPayment ?? 0))} note="Needs manual review" />
        <Metric label="Open settlements" value={String((reconciliation?.counts.pendingMerchantSettlements ?? 0) + (reconciliation?.counts.pendingCourierPayouts ?? 0))} note={`${reconciliation?.counts.pendingMerchantSettlements ?? 0} merchant · ${reconciliation?.counts.pendingCourierPayouts ?? 0} courier`} />
      </div>
      <p className="fine-print">Reconciliation asks Chapa and Stripe for the current status of pending payments older than two minutes. Amount mismatches and provider errors are left untouched for manual review.</p>
    </div>

    <div className="panel table-wrap">
      <div className="panel-head"><div><p className="eyebrow">WEBHOOKS</p><h2>Failed events</h2></div></div>
      <table><thead><tr><th>When</th><th>Provider</th><th>Event</th><th>Error</th><th /></tr></thead>
        <tbody>{webhookEvents.map((event) => <tr key={event.id}>
          <td>{shortDate(event.createdAt)}</td><td>{event.provider}</td>
          <td><small>{event.providerEventId}</small></td>
          <td>{event.processingError ?? "—"}</td>
          <td className="actions">{event.replayable && <button className="ghost" onClick={() => void replayWebhook(event)}>Replay</button>}</td>
        </tr>)}</tbody>
      </table>
      {webhookEvents.length === 0 && <p className="empty">No failed webhook events. Good.</p>}
    </div>

    <div className="two-column">
      <div className="panel table-wrap">
        <div className="panel-head"><div><p className="eyebrow">PAYMENTS</p><h2>Provider paid, order not marked</h2></div></div>
        <table><thead><tr><th>Order</th><th>Provider</th><th>Payment</th><th>Order</th></tr></thead>
          <tbody>{reconciliation?.issues.succeededWithoutOrderPaid.map((issue) => <tr key={issue.payment_id}>
            <td>{issue.order_number}</td><td>{issue.provider}</td><td>{issue.payment_status}</td><td>{issue.order_payment_status}</td>
          </tr>)}</tbody>
        </table>
        {!reconciliation?.issues.succeededWithoutOrderPaid.length && <p className="empty">No drift found.</p>}
      </div>
      <div className="panel table-wrap">
        <div className="panel-head"><div><p className="eyebrow">ORDERS</p><h2>Paid without a payment</h2></div></div>
        <table><thead><tr><th>Order</th><th>Status</th><th>Payment</th></tr></thead>
          <tbody>{reconciliation?.issues.paidWithoutSucceededPayment.map((issue) => <tr key={issue.order_id}>
            <td>{issue.order_number}</td><td>{issue.status}</td><td>{issue.payment_status}</td>
          </tr>)}</tbody>
        </table>
        {!reconciliation?.issues.paidWithoutSucceededPayment.length && <p className="empty">No drift found.</p>}
      </div>
    </div>
  </section>;
}

export function PayoutBatchesPanel({ refreshKey, notify, onError }: PanelProps) {
  const [payoutAccounts, setPayoutAccounts] = useState<PayoutAccountRow[]>([]);
  const [payoutBatches, setPayoutBatches] = useState<PayoutBatchRow[]>([]);
  const [payoutBatchDetail, setPayoutBatchDetail] = useState<PayoutBatchRow | null>(null);
  const [payoutItemDialog, setPayoutItemDialog] = useState<{ batchId: string; itemId: string; status: "succeeded" | "failed" } | null>(null);

  const load = useCallback(async () => {
    onError("");
    try {
      const [accounts, batches] = await Promise.all([
        api<{ items: PayoutAccountRow[] }>(`/v1/admin/payouts/accounts?ownerType=merchant&ownerId=all`),
        api<{ items: PayoutBatchRow[] }>("/v1/admin/payouts/batches")
      ]);
      setPayoutAccounts(accounts.items ?? []);
      setPayoutBatches(batches.items ?? []);
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not load payout batches."); }
  }, [onError]);

  useEffect(() => { void load(); }, [load, refreshKey]);

  async function submitPayoutBatch(batchId: string) {
    try {
      await api(`/v1/admin/payouts/batches/${batchId}/submit`, { method: "POST" });
      notify("Payout batch submitted.");
      void load();
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not submit batch."); }
  }

  async function completePayoutItem(batchId: string, itemId: string, status: "succeeded" | "failed", note?: string) {
    try {
      await api(`/v1/admin/payouts/batches/${batchId}/items/${itemId}/complete`, {
        method: "POST",
        body: JSON.stringify({
          status,
          providerReference: status === "succeeded" ? (note || undefined) : undefined,
          failureReason: status === "failed" ? (note || undefined) : undefined
        })
      });
      notify(`Item ${status}.`);
      setPayoutItemDialog(null);
      if (payoutBatchDetail?.id === batchId) await viewPayoutBatch(batchId);
      void load();
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : "Could not complete item.");
      throw cause;
    }
  }

  async function viewPayoutBatch(batchId: string) {
    try {
      const batch = await api<PayoutBatchRow>(`/v1/admin/payouts/batches/${batchId}`);
      setPayoutBatchDetail(batch);
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not load batch."); }
  }

  return <section className="stack">
    <div className="panel">
      <div className="panel-head"><div><p className="eyebrow">PAYOUTS</p><h2>Payout accounts & batches</h2></div><button className="ghost" onClick={() => void load()}>Refresh</button></div>
      <div className="metric-grid">
        <Metric label="Accounts" value={String(payoutAccounts.length)} note="Configured payout accounts" />
        <Metric label="Batches" value={String(payoutBatches.length)} note={`${payoutBatches.filter((b) => b.status === "PENDING").length} pending`} />
      </div>
    </div>
    <div className="panel table-wrap">
      <div className="panel-head"><div><p className="eyebrow">ACCOUNTS</p><h2>Payout accounts</h2></div></div>
      <table><thead><tr><th>Owner</th><th>Provider</th><th>Account</th><th>Currency</th><th>Status</th><th>Verified</th></tr></thead>
        <tbody>{payoutAccounts.map((account) => <tr key={account.id}>
          <td><strong>{account.ownerType}</strong><small className="block">{account.ownerId}</small></td>
          <td>{account.provider}</td>
          <td>{account.accountName}{account.accountNumberLast4 ? <small className="block">****{account.accountNumberLast4}</small> : null}</td>
          <td>{account.currency}</td>
          <td><span className={`status-pill ${account.status.toLowerCase()}`}>{account.status}</span></td>
          <td>{account.verifiedAt ? shortDate(account.verifiedAt) : "—"}</td>
        </tr>)}</tbody>
      </table>
      {payoutAccounts.length === 0 && <p className="empty">No payout accounts configured.</p>}
    </div>
    <div className="panel table-wrap">
      <div className="panel-head"><div><p className="eyebrow">BATCHES</p><h2>Payout batches</h2></div></div>
      <table><thead><tr><th>Batch</th><th>Provider</th><th>Items</th><th>Total</th><th>Status</th><th>Created</th><th /></tr></thead>
        <tbody>{payoutBatches.map((batch) => <tr key={batch.id}>
          <td><small>{batch.id.slice(0, 8)}…</small></td>
          <td>{batch.provider}</td>
          <td>{batch.itemCount}</td>
          <td><strong>{money(batch.totalAmountMinor, batch.currency)}</strong></td>
          <td><span className={`status-pill ${batch.status.toLowerCase()}`}>{batch.status}</span></td>
          <td>{shortDate(batch.createdAt)}</td>
          <td className="actions">
            <button className="ghost" onClick={() => void viewPayoutBatch(batch.id)}>View</button>
            {batch.status === "PENDING" && <button onClick={() => void submitPayoutBatch(batch.id)}>Submit</button>}
          </td>
        </tr>)}</tbody>
      </table>
      {payoutBatches.length === 0 && <p className="empty">No payout batches.</p>}
    </div>
    {payoutBatchDetail && <div className="panel table-wrap">
      <div className="panel-head"><div><p className="eyebrow">BATCH ITEMS</p><h2>{payoutBatchDetail.id.slice(0, 8)}… · {payoutBatchDetail.status}</h2></div><button className="ghost" onClick={() => setPayoutBatchDetail(null)}>Close</button></div>
      <table><thead><tr><th>Kind</th><th>Settlement</th><th>Account</th><th>Amount</th><th>Status</th><th>Reference</th><th /></tr></thead>
        <tbody>{(payoutBatchDetail.items ?? []).map((item) => <tr key={item.id}>
          <td>{item.settlementKind}</td>
          <td><small>{item.settlementId.slice(0, 8)}…</small></td>
          <td><small>{item.payoutAccountId.slice(0, 8)}…</small></td>
          <td>{money(item.amountMinor, item.currency)}</td>
          <td><span className={`status-pill ${item.status.toLowerCase()}`}>{item.status}</span></td>
          <td>{item.providerReference ?? item.failureReason ?? "—"}</td>
          <td className="actions">
            {item.status === "QUEUED" && <><button className="ghost" onClick={() => setPayoutItemDialog({ batchId: payoutBatchDetail.id, itemId: item.id, status: "succeeded" })}>Mark succeeded</button><button className="ghost danger" onClick={() => setPayoutItemDialog({ batchId: payoutBatchDetail.id, itemId: item.id, status: "failed" })}>Mark failed</button></>}
          </td>
        </tr>)}</tbody>
      </table>
    </div>}
    <ReasonDialog
      open={payoutItemDialog != null}
      title={payoutItemDialog?.status === "failed" ? "Mark payout item as failed?" : "Mark payout item as succeeded?"}
      description={payoutItemDialog?.status === "failed" ? "Record why the payout failed. This is stored for audit and support." : "Optionally record the provider reference for this payout."}
      confirmLabel={payoutItemDialog?.status === "failed" ? "Mark failed" : "Mark succeeded"}
      tone={payoutItemDialog?.status === "failed" ? "danger" : "default"}
      reasonLabel={payoutItemDialog?.status === "failed" ? "Failure reason" : "Provider reference"}
      reasonPlaceholder={payoutItemDialog?.status === "failed" ? "Why did the payout fail?" : "Bank/wallet provider reference"}
      reasonRequired={payoutItemDialog?.status === "failed"}
      presets={payoutItemDialog?.status === "failed" ? ["Invalid bank account", "Provider timeout", "Account closed", "Insufficient funds"] : undefined}
      onConfirm={(note) => {
        if (!payoutItemDialog) return Promise.resolve();
        return completePayoutItem(payoutItemDialog.batchId, payoutItemDialog.itemId, payoutItemDialog.status, note);
      }}
      onCancel={() => setPayoutItemDialog(null)}
    />
  </section>;
}

export function CodPanel({ refreshKey, notify, onError }: PanelProps) {
  const [codRows, setCodRows] = useState<CodRow[]>([]);
  const [remitOrderId, setRemitOrderId] = useState<string | null>(null);

  const load = useCallback(async () => {
    onError("");
    try {
      setCodRows((await api<{ items: CodRow[] }>("/v1/admin/cod")).items ?? []);
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not load COD entries."); }
  }, [onError]);

  useEffect(() => { void load(); }, [load, refreshKey]);

  async function codAction(orderId: string, action: "collect" | "reconcile") {
    try {
      if (action === "collect") await api(`/v1/admin/cod/${orderId}/collect`, { method: "POST" });
      if (action === "reconcile") await api(`/v1/admin/cod/${orderId}/reconcile`, { method: "POST" });
      notify("COD updated.");
      void load();
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not update COD."); }
  }

  async function remitCod(remittanceReference: string) {
    if (!remitOrderId) return;
    try {
      await api(`/v1/admin/cod/${remitOrderId}/remit`, { method: "POST", body: JSON.stringify({ remittanceReference }) });
      notify("COD remittance recorded.");
      setRemitOrderId(null);
      void load();
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : "Could not update COD.");
      throw cause;
    }
  }

  return <section className="stack">
    <div className="panel">
      <div className="panel-head"><div><p className="eyebrow">COD</p><h2>Cash on delivery</h2></div><button className="ghost" onClick={() => void load()}>Refresh</button></div>
      <div className="metric-grid">
        <Metric label="Entries" value={String(codRows.length)} note={`${codRows.filter((c) => c.status === "PENDING").length} pending`} />
        <Metric label="Collected" value={String(codRows.filter((c) => c.status === "COLLECTED" || c.status === "REMITTED" || c.status === "RECONCILED").length)} note="Cash collected" />
        <Metric label="Remitted" value={String(codRows.filter((c) => c.status === "REMITTED" || c.status === "RECONCILED").length)} note="Cash remitted" />
      </div>
    </div>
    <div className="panel">
      <div className="panel-head"><div><p className="eyebrow">ENTRIES</p><h2>COD ledger</h2></div></div>
      <DataTable
        tableId="cod"
        rows={codRows}
        columns={COD_COLUMNS}
        rowKey={(row) => row.id}
        rowTitle={(row) => `COD ${money(row.amountMinor, row.currency)}`}
        statusOf={(row) => row.status}
        searchPlaceholder="Search order or reference"
        emptyMessage="No COD entries."
        onError={onError}
        renderDrawer={(row, close) => <div className="stack">
          <dl className="detail-list">
            <div><dt>Status</dt><dd><StatusBadge status={row.status} /></dd></div>
            <div><dt>Order</dt><dd>{row.orderId}</dd></div>
            <div><dt>Amount</dt><dd>{money(row.amountMinor, row.currency)}</dd></div>
            <div><dt>Collected by</dt><dd>{row.collectedBy ?? "—"}</dd></div>
            <div><dt>Collected at</dt><dd>{shortDate(row.collectedAt)}</dd></div>
            <div><dt>Remitted at</dt><dd>{shortDate(row.remittedAt)}</dd></div>
            <div><dt>Remittance reference</dt><dd>{row.remittanceReference ?? "—"}</dd></div>
            <div><dt>Reconciled at</dt><dd>{shortDate(row.reconciledAt)}</dd></div>
          </dl>
          <div className="actions">
            {row.status === "PENDING" && <button type="button" className="ghost" onClick={() => void codAction(row.orderId, "collect")}>Collect</button>}
            {row.status === "COLLECTED" && <button type="button" onClick={() => setRemitOrderId(row.orderId)}>Remit</button>}
            {row.status === "REMITTED" && <button type="button" className="ghost" onClick={() => void codAction(row.orderId, "reconcile")}>Reconcile</button>}
            <button type="button" className="ghost" onClick={close}>Close details</button>
          </div>
        </div>}
      />
    </div>
    <ReasonDialog
      open={remitOrderId != null}
      title="Record COD remittance"
      description="Enter the remittance reference before marking this cash as remitted."
      confirmLabel="Record remittance"
      reasonLabel="Remittance reference"
      reasonPlaceholder="Bank/wallet reference"
      reasonRequired
      onConfirm={remitCod}
      onCancel={() => setRemitOrderId(null)}
    />
  </section>;
}

export function SubscriptionsPanel({ refreshKey, onError }: Omit<PanelProps, "notify">) {
  const [subscriptionPlans, setSubscriptionPlans] = useState<SubscriptionPlanRow[]>([]);
  const [subscriptions, setSubscriptions] = useState<SubscriptionRow[]>([]);

  const load = useCallback(async () => {
    onError("");
    try {
      const [plans, subs] = await Promise.all([
        api<{ items: SubscriptionPlanRow[] }>("/v1/admin/subscriptions/plans"),
        api<{ items: SubscriptionRow[] }>("/v1/admin/subscriptions")
      ]);
      setSubscriptionPlans(plans.items ?? []);
      setSubscriptions(subs.items ?? []);
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not load subscriptions."); }
  }, [onError]);

  useEffect(() => { void load(); }, [load, refreshKey]);

  return <section className="stack">
    <div className="panel">
      <div className="panel-head"><div><p className="eyebrow">SUBSCRIPTIONS</p><h2>Plans & subscriptions</h2></div><button className="ghost" onClick={() => void load()}>Refresh</button></div>
      <div className="metric-grid">
        <Metric label="Plans" value={String(subscriptionPlans.length)} note="Configured plans" />
        <Metric label="Subscriptions" value={String(subscriptions.length)} note={`${subscriptions.filter((s) => s.status === "ACTIVE").length} active`} />
      </div>
    </div>
    <div className="two-column">
      <div className="panel table-wrap">
        <div className="panel-head"><div><p className="eyebrow">PLANS</p><h2>Subscription plans</h2></div></div>
        <table><thead><tr><th>Plan</th><th>Amount</th><th>Interval</th><th>Active</th></tr></thead>
          <tbody>{subscriptionPlans.map((plan) => <tr key={plan.id}>
            <td><strong>{plan.name}</strong><small className="block">{plan.slug}</small></td>
            <td>{money(plan.amountMinor, plan.currency)}</td>
            <td>{plan.billingInterval}</td>
            <td>{plan.isActive ? "Yes" : "No"}</td>
          </tr>)}</tbody>
        </table>
        {subscriptionPlans.length === 0 && <p className="empty">No plans.</p>}
      </div>
      <div className="panel table-wrap">
        <div className="panel-head"><div><p className="eyebrow">SUBSCRIPTIONS</p><h2>User subscriptions</h2></div></div>
        <table><thead><tr><th>User</th><th>Plan</th><th>Status</th><th>Starts</th><th>Ends</th></tr></thead>
          <tbody>{subscriptions.map((sub) => <tr key={sub.id}>
            <td><small>{sub.userId.slice(0, 8)}…</small></td>
            <td><small>{sub.planId.slice(0, 8)}…</small></td>
            <td><span className={`status-pill ${sub.status.toLowerCase()}`}>{sub.status}</span></td>
            <td>{shortDate(sub.startsAt)}</td>
            <td>{sub.endsAt ? shortDate(sub.endsAt) : "—"}</td>
          </tr>)}</tbody>
        </table>
        {subscriptions.length === 0 && <p className="empty">No subscriptions.</p>}
      </div>
    </div>
  </section>;
}

export function LedgerPanel({ refreshKey, onError }: Omit<PanelProps, "notify">) {
  const [ledgerEntries, setLedgerEntries] = useState<LedgerEntryRow[]>([]);
  const [ledgerBalances, setLedgerBalances] = useState<LedgerBalance[]>([]);

  const load = useCallback(async () => {
    onError("");
    try {
      const [balances, entries] = await Promise.all([
        api<{ items: LedgerBalance[] }>("/v1/admin/ledger/balances"),
        api<{ items: LedgerEntryRow[] }>("/v1/admin/ledger/entries?limit=100")
      ]);
      setLedgerBalances(balances.items ?? []);
      setLedgerEntries(entries.items ?? []);
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not load ledger."); }
  }, [onError]);

  useEffect(() => { void load(); }, [load, refreshKey]);

  return <section className="stack">
    <div className="panel">
      <div className="panel-head"><div><p className="eyebrow">LEDGER</p><h2>Double-entry ledger</h2></div><button className="ghost" onClick={() => void load()}>Refresh</button></div>
      <div className="metric-grid">
        <Metric label="Accounts" value={String(ledgerBalances.length)} note="Ledger accounts" />
      </div>
    </div>
    <div className="panel">
      <div className="panel-head"><div><p className="eyebrow">BALANCES</p><h2>Account balances</h2></div></div>
      <DataTable
        tableId="ledger-balances"
        rows={ledgerBalances}
        columns={LEDGER_BALANCE_COLUMNS}
        rowKey={(row) => row.accountCode}
        rowTitle={(row) => row.accountCode}
        searchPlaceholder="Search account code or type"
        emptyMessage="No balances."
        onError={onError}
      />
    </div>
    <div className="panel">
      <div className="panel-head"><div><p className="eyebrow">ENTRIES</p><h2>Recent ledger entries</h2></div></div>
      <DataTable
        tableId="ledger-entries"
        rows={ledgerEntries}
        columns={LEDGER_ENTRY_COLUMNS}
        rowKey={(row) => row.id}
        rowTitle={(row) => row.description ?? row.accountCode}
        searchPlaceholder="Search account, description or reference"
        emptyMessage="No ledger entries."
        onError={onError}
        renderDrawer={(entry, close) => <div className="stack">
          <dl className="detail-list">
            <div><dt>When</dt><dd>{shortDate(entry.occurredAt)}</dd></div>
            <div><dt>Account</dt><dd>{entry.accountCode} ({entry.accountType})</dd></div>
            <div><dt>Description</dt><dd>{entry.description ?? "—"}</dd></div>
            <div><dt>Debit</dt><dd>{entry.debitMinor ? money(entry.debitMinor, entry.currency) : "—"}</dd></div>
            <div><dt>Credit</dt><dd>{entry.creditMinor ? money(entry.creditMinor, entry.currency) : "—"}</dd></div>
            <div><dt>Reference</dt><dd>{entry.referenceType ? `${entry.referenceType}/${entry.referenceId ?? ""}` : "—"}</dd></div>
            <div><dt>Posted</dt><dd>{shortDate(entry.postedAt)}</dd></div>
            <div><dt>Ledger</dt><dd>{entry.ledgerId}</dd></div>
          </dl>
          <div className="actions"><button type="button" className="ghost" onClick={close}>Close details</button></div>
        </div>}
      />
    </div>
  </section>;
}
