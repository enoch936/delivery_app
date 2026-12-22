"use client";

import { useCallback, useEffect, useState } from "react";
import { api, apiRaw, money } from "../lib/api";

type MerchantSalesSummary = {
  period: { from: string; to: string; days: number };
  currency: string;
  commissionBps: number;
  orders: { received: number; accepted: number; delivered: number; cancelled: number; acceptanceRate: number; avgPrepMinutes: number };
  grossSalesMinor: number; deliveryFeesMinor: number; serviceFeesMinor: number; taxMinor: number; tipsMinor: number;
  refundsMinor: number; commissionMinor: number; netAfterCommissionMinor: number; averageOrderMinor: number;
  calculationRules: { currency: string; commissionBps: number; commissionRatePercent: number; grossSalesFormula: string; commissionFormula: string; netFormula: string; refundFormula: string; averageOrderFormula: string };
};

type MerchantProductPerformance = {
  days: number; currency: string; grossSalesMinor: number;
  items: Array<{ productId: string; displayName: string; categoryLabel: string | null; quantity: number; revenueMinor: number; sharePercent: number }>;
  bestSellers: Array<{ productId: string; displayName: string; quantity: number; revenueMinor: number }>;
};


type MerchantReviewSummary = {
  average: number; count: number; distribution: Record<string, number>;
  items: Array<{
    id: string;
    authorRole: "customer" | "merchant" | "courier";
    rating: number;
    comment: string | null;
    authorName: string | null;
    authorAvatarUrl: string | null;
    orderNumber: string;
    createdAt: string;
  }>;
};

export function Sales({ notify }: { notify: (message: string) => void }) {
  const [days, setDays] = useState(30);
  const [summary, setSummary] = useState<MerchantSalesSummary | null>(null);
  const [products, setProducts] = useState<MerchantProductPerformance | null>(null);
  const [reviews, setReviews] = useState<MerchantReviewSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const [sales, productRows, merchantReviewSummary] = await Promise.all([
        api<MerchantSalesSummary>(`/v1/merchant/analytics/sales?days=${days}`),
        api<MerchantProductPerformance>(`/v1/merchant/analytics/products?days=${days}`),
        api<MerchantReviewSummary>(`/v1/merchant/reviews?limit=20`)
      ]);
      setSummary(sales);
      setProducts(productRows);
      setReviews(merchantReviewSummary);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load sales analytics.");
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => { void load(); }, [load]);

  async function downloadReport() {
    try {
      const csv = await apiRaw(`/v1/merchant/reports/sales.csv?days=${days}`);
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `merchant-sales-${days}d.csv`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      notify("Sales report downloaded.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not download the sales report.");
    }
  }

  const distribution = reviews?.distribution ?? {};
  const maxRatingCount = Math.max(1, ...[1, 2, 3, 4, 5].map((rating) => Number(distribution[String(rating)] ?? distribution[String(rating)] ?? 0)));

  return (
    <div className="stack">
      <section className="panel">
        <div className="panel-head">
          <div><p className="eyebrow">SALES</p><h2>Sales & finance dashboard</h2></div>
          <div className="toolbar-inline">
            <div className="filter-row" style={{ marginBottom: 0 }}>
              {[7, 30, 365].map((option) => (
                <button key={option} type="button" className={days === option ? "chip active" : "chip"} onClick={() => setDays(option)}>{option} days</button>
              ))}
            </div>
            <button className="ghost" onClick={() => void load()} disabled={loading}>{loading ? "Loading…" : "Refresh"}</button>
            <button className="ghost" onClick={() => void downloadReport()}>Download CSV</button>
          </div>
        </div>
        {error ? <div className="state-card error"><h3>Could not load sales</h3><p>{error}</p><button className="ghost" onClick={() => void load()}>Try again</button></div> : null}
        {loading && !summary ? <p className="muted">Loading sales analytics…</p> : null}
        {summary ? (
          <>
            <div className="metric-grid">
              <article className="metric accent"><span>Gross sales</span><strong>{money(summary.grossSalesMinor, summary.currency)}</strong><p>period gross merchandise value</p></article>
              <article className="metric"><span>Net after commission</span><strong>{money(summary.netAfterCommissionMinor, summary.currency)}</strong><p>after commission & refunds</p></article>
              <article className="metric"><span>Refunds issued</span><strong>{money(summary.refundsMinor, summary.currency)}</strong><p>successfully refunded</p></article>
              <article className="metric"><span>Tips received</span><strong>{money(summary.tipsMinor, summary.currency)}</strong><p>from customers</p></article>
              <article className="metric"><span>Delivery fees</span><strong>{money(summary.deliveryFeesMinor, summary.currency)}</strong><p>collected</p></article>
              <article className="metric"><span>Avg order value</span><strong>{money(summary.averageOrderMinor, summary.currency)}</strong><p>across {summary.orders.received} orders</p></article>
            </div>
            <div className="two-column">
              <section className="panel">
                <div className="panel-head"><div><p className="eyebrow">ORDERS</p><h2>Order health</h2></div></div>
                <div className="metric-grid">
                  <article className="metric"><span>Received</span><strong>{summary.orders.received}</strong><p>orders in period</p></article>
                  <article className="metric"><span>Accepted</span><strong>{summary.orders.accepted}</strong><p>by the merchant</p></article>
                  <article className="metric"><span>Delivered</span><strong>{summary.orders.delivered}</strong><p>orders delivered</p></article>
                  <article className="metric"><span>Cancelled</span><strong>{summary.orders.cancelled}</strong><p>orders cancelled</p></article>
                </div>
                <dl className="detail-list">
                  <div><dt>Acceptance rate</dt><dd>{summary.orders.acceptanceRate}%</dd></div>
                  <div><dt>Avg preparation time</dt><dd>{summary.orders.avgPrepMinutes} min</dd></div>
                </dl>
              </section>
              <section className="panel">
                <div className="panel-head"><div><p className="eyebrow">CALCULATION RULES</p><h2>How the numbers are derived</h2></div></div>
                <p className="muted">Currency: {summary.currency}. Platform commission: {(summary.calculationRules.commissionRatePercent ?? 0)}% ({(summary.commissionBps / 100).toFixed(1)}%).</p>
                <dl className="detail-list">
                  <div><dt>Gross sales</dt><dd>{summary.calculationRules.grossSalesFormula}</dd></div>
                  <div><dt>Commission</dt><dd>{summary.calculationRules.commissionFormula}</dd></div>
                  <div><dt>Refunds</dt><dd>{summary.calculationRules.refundFormula}</dd></div>
                  <div><dt>Net after commission</dt><dd>{summary.calculationRules.netFormula}</dd></div>
                  <div><dt>Average order</dt><dd>{summary.calculationRules.averageOrderFormula}</dd></div>
                </dl>
              </section>
            </div>
          </>
        ) : null}
      </section>

      <section className="panel">
        <div className="panel-head"><div><p className="eyebrow">COMMISSION</p><h2>Commission & net payout</h2></div></div>
        {summary ? (
          <>
            <dl className="detail-list">
              <div><dt>Gross sales</dt><dd>{money(summary.grossSalesMinor, summary.currency)}</dd></div>
              <div><dt>Platform commission</dt><dd>{(summary.calculationRules.commissionRatePercent ?? 0)}% ({(summary.commissionBps / 100).toFixed(1)}%)</dd></div>
              <div><dt>Commission amount</dt><dd>−{money(summary.commissionMinor, summary.currency)}</dd></div>
              <div><dt>Refunds</dt><dd>−{money(summary.refundsMinor, summary.currency)}</dd></div>
              <div><dt>Net after commission</dt><dd><strong>{money(summary.netAfterCommissionMinor, summary.currency)}</strong></dd></div>
            </dl>
            <p className="fine-print">Net payable = gross sales − commission − refunds. Merchants tune their commission rate from the Store & business tab.</p>
          </>
        ) : null}
      </section>

      <section className="panel">
        <div className="panel-head"><div><p className="eyebrow">PRODUCTS</p><h2>Product performance</h2></div></div>
        {loading && !products ? <div className="state-card"><div className="skeleton skeleton-block" aria-hidden="true" /><p>Loading product performance…</p></div> : null}
        {products ? (
          products.items.length === 0 ? <div className="empty"><h3>No sales yet</h3><p>Product performance appears once paid orders include these items.</p></div> : (
            <div className="table-wrap"><table>
              <thead><tr><th className="num">#</th><th>Product</th><th>Category</th><th className="num">Qty sold</th><th className="num">Revenue</th><th className="num">Share</th></tr></thead>
              <tbody>
                {products.items.map((item, index) => (
                  <tr key={item.productId}>
                    <td className="num">{index + 1}</td>
                    <td>{item.displayName}</td>
                    <td>{item.categoryLabel ?? "Uncategorised"}</td>
                    <td className="num">{item.quantity}</td>
                    <td className="num">{money(item.revenueMinor, products.currency)}</td>
                    <td className="num">{item.sharePercent}%</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )
        ) : null}
        {products && products.bestSellers.length > 0 ? (
          <div className="stack">
            <h3>Best sellers</h3>
            <div className="stack">
              {products.bestSellers.map((item) => (
                <div className="flag-row" key={item.productId}>
                  <div><strong>{item.displayName}</strong><small className="block">×{item.quantity} sold</small></div>
                  <span>{money(item.revenueMinor, products.currency)}</span>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </section>

      <section className="panel">
        <div className="panel-head"><div><p className="eyebrow">RATINGS</p><h2>Customer ratings & feedback</h2></div></div>
        {loading && !reviews ? <p className="muted">Loading ratings…</p> : null}
        {reviews ? (
          reviews.count === 0 ? <div className="empty"><h3>No ratings yet</h3><p>Completed orders with courier & merchant ratings will appear here.</p></div> : (
            <>
              <div className="metric-grid">
                <article className="metric accent"><span>Average rating</span><strong>{reviews.average.toFixed(1)} / 5</strong><p>{reviews.count} reviews</p></article>
              </div>
              <div className="stack">
                {[1, 2, 3, 4, 5].map((rating) => {
                  const count = Number(distribution[String(rating)] ?? distribution[String(rating)] ?? 0);
                  const width = maxRatingCount > 0 ? Math.round((count / maxRatingCount) * 100) : 0;
                  return (
                    <div key={rating} className="rating-row">
                      <span>{rating} ★</span>
                      <div className="rating-track"><span style={{ width: `${width}%` }} /></div>
                      <span>{count}</span>
                    </div>
                  );
                })}
              </div>
              <div className="stack">
                {reviews.items.map((review) => (
                  <div className="flag-row" key={review.id}>
                    <div>
                      <strong>{review.authorName ?? review.authorRole}</strong>
                      <small className="block">{review.authorRole.replaceAll("_", " ")} · {review.orderNumber}</small>
                      <small className="block">{review.comment ?? "No comment provided."}</small>
                      <small className="block">{new Date(review.createdAt).toLocaleDateString()}</small>
                    </div>
                    <span>★ {review.rating}</span>
                  </div>
                ))}
              </div>
            </>
          )
        ) : null}
      </section>
    </div>
  );
}


