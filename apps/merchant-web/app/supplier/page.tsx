"use client";

import { useCallback, useEffect, useState } from "react";
import { api, loadSession, money, type Session } from "../../lib/api";

type MerchantMe = { merchant: { id: string; displayName: string; status: string; businessKind: string | null; storefrontEnabled: boolean; storefrontSlug: string | null; acceptingOrders: boolean }; stats: { todayOrders: number; pendingOrders: number; revenueTodayMinor: number } };
type BusinessAccount = { id: string; name: string; status: string; currency: string; role: string };
type BusinessProfile = { businessKind: string; publicDescription: string | null; websiteUrl: string | null; tags: string[]; isDiscoverable: boolean };
type Relationship = { id: string; status: string; direction: string; relationshipType: string; requesterName: string; responderName: string };
type Opportunity = { id: string; type: string; title: string; description: string; tags: string[]; visibility: string; expiresAt: string | null; createdAt: string };
type PurchaseOrder = { id: string; buyerName: string; supplierName: string; status: string; currency: string; requestedTotalMinor: number; quotedTotalMinor: number | null; paymentStatus: string | null; deliveryOrderStatus: string | null; createdAt: string };

function label(value: string): string {
  return value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export default function SupplierPage() {
  const [session, setSession] = useState<Session | null>(null);
  const [merchant, setMerchant] = useState<MerchantMe["merchant"] | null>(null);
  const [stats, setStats] = useState<MerchantMe["stats"] | null>(null);
  const [accounts, setAccounts] = useState<BusinessAccount[]>([]);
  const [accountId, setAccountId] = useState("");
  const [profile, setProfile] = useState<BusinessProfile | null>(null);
  const [relationships, setRelationships] = useState<Relationship[]>([]);
  const [opportunities, setOpportunities] = useState<Opportunity[]>([]);
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrder[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const [meResult, accountResult] = await Promise.all([
        api<MerchantMe>("/v1/merchant/me"),
        api<{ items: BusinessAccount[] }>("/v1/business/accounts")
      ]);
      setMerchant(meResult.merchant);
      setStats(meResult.stats ?? null);
      const items = accountResult.items ?? [];
      setAccounts(items);
      setAccountId((current) => current && items.some((item) => item.id === current) ? current : items[0]?.id ?? "");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load supplier workspace.");
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { setSession(loadSession()); }, []);
  useEffect(() => { if (session) void load(); }, [session, load]);
  useEffect(() => {
    if (!accountId || !session) return;
    let active = true;
    void Promise.all([
      api<BusinessProfile>(`/v1/business/accounts/${accountId}/profile`),
      api<{ items: Relationship[] }>(`/v1/business/accounts/${accountId}/relationships?limit=100`),
      api<{ items: Opportunity[] }>(`/v1/business/opportunities?accountId=${accountId}&limit=50`),
      api<{ items: PurchaseOrder[] }>(`/v1/business/accounts/${accountId}/purchase-orders?limit=50`)
    ]).then(([profileResult, relationshipResult, opportunityResult, purchaseResult]) => {
      if (!active) return;
      setProfile(profileResult);
      setRelationships(relationshipResult.items ?? []);
      setOpportunities(opportunityResult.items ?? []);
      setPurchaseOrders(purchaseResult.items ?? []);
    }).catch((cause) => {
      if (active) setError(cause instanceof Error ? cause.message : "Could not load supplier network data.");
    });
    return () => { active = false; };
  }, [accountId, session]);

  const openPurchaseOrders = purchaseOrders.filter((order) => !["COMPLETED", "CANCELLED", "DECLINED", "FULFILLED"].includes(order.status));
  const activeRelationships = relationships.filter((relationship) => relationship.status === "active");
  const publicOpportunities = opportunities.filter((opportunity) => opportunity.visibility === "public");

  if (!session) return <main className="workspace"><div className="panel"><h1>Supplier portal</h1><p className="muted">Sign in through the <a href="/">merchant console</a> first.</p></div></main>;

  return (
    <main className="workspace">
      <div className="workspace-head">
        <div><p className="eyebrow">Business network</p><h1>Supplier portal</h1><p className="muted">A focused view of your catalogue, buyers, opportunities and purchase orders.</p></div>
        <div style={{ display: "grid", gap: ".5rem" }}>
          <button type="button" className="ghost" onClick={() => { void load(); }} disabled={loading}>Refresh</button>
          <a className="ghost" href="/" style={{ textAlign: "center" }}>Full merchant console</a>
        </div>
      </div>
      {error ? <p className="form-error">{error}</p> : null}
      <div className="metric-grid">
        <div className="metric"><span>Storefront</span><strong>{merchant?.storefrontEnabled ? "Live" : "Off"}</strong><p>{merchant?.storefrontSlug ?? "No public slug"}</p></div>
        <div className="metric accent"><span>Open orders</span><strong>{openPurchaseOrders.length}</strong><p>Business purchase orders</p></div>
        <div className="metric"><span>Buyers</span><strong>{activeRelationships.length}</strong><p>Active relationships</p></div>
        <div className="metric"><span>Opportunities</span><strong>{publicOpportunities.length}</strong><p>Public listings</p></div>
      </div>
      <div className="two-column">
        <section className="panel">
          <div className="panel-head">
            <div><h2>Business account</h2><p className="muted">Choose the account used for supply relationships.</p></div>
            <select value={accountId} onChange={(event) => setAccountId(event.target.value)}>
              <option value="">Select account</option>
              {accounts.map((account) => <option key={account.id} value={account.id}>{account.name} · {label(account.role)}</option>)}
            </select>
          </div>
          <dl className="detail-list">
            <div><dt>Merchant</dt><dd>{merchant?.displayName ?? "—"}</dd></div>
            <div><dt>Discoverable</dt><dd>{profile?.isDiscoverable ? "Yes" : "No"}</dd></div>
            <div><dt>Business kind</dt><dd>{profile ? label(profile.businessKind) : "—"}</dd></div>
            <div><dt>Website</dt><dd>{profile?.websiteUrl ?? "—"}</dd></div>
          </dl>
          <p className="muted">{profile?.publicDescription || "Add a public description in the business network to help buyers find you."}</p>
        </section>
        <section className="panel">
          <div className="panel-head"><div><h2>Purchase orders</h2><p className="muted">Quote, fulfill and track supply deliveries in the business network.</p></div></div>
          {openPurchaseOrders.length === 0 ? <div className="empty"><h3>No open purchase orders</h3><p className="muted">New buyer orders will appear here.</p></div> : openPurchaseOrders.map((order) => (
            <div className="location-row" key={order.id}>
              <div><strong>{order.buyerName}</strong><p className="muted">{label(order.status)} · {label(order.paymentStatus ?? "unpaid")} · {money(order.quotedTotalMinor ?? order.requestedTotalMinor, order.currency)}</p></div>
              <span className="status-pill">{label(order.deliveryOrderStatus ?? "awaiting delivery")}</span>
            </div>
          ))}
          <dl className="detail-list">
            <div><dt>Today's merchant orders</dt><dd>{stats ? stats.todayOrders : "—"}</dd></div>
            <div><dt>Pending merchant orders</dt><dd>{stats ? stats.pendingOrders : "—"}</dd></div>
          </dl>
        </section>
      </div>
    </main>
  );
}
