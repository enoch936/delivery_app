"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api, money } from "../lib/api";

type BusinessAccount = { id: string; name: string; status: string; currency: string; role: string };
type BusinessProfile = { businessKind: string; publicDescription: string | null; websiteUrl: string | null; tags: string[]; isDiscoverable: boolean; merchants: Array<{ merchantId: string; tradeRole: string; isPublic: boolean; merchantName: string; storefrontSlug: string | null }> };
type BusinessLocation = { id: string; label: string; addressLine: string; contactName: string | null; contactPhoneE164: string | null; latitude: number | null; longitude: number | null };
type DirectoryItem = { id: string; name: string; businessKind: string; description: string | null; websiteUrl: string | null; tags: string[]; tradeRole: string | null; merchantId: string | null; merchantName: string | null; storefrontSlug: string | null };
type Relationship = { id: string; requesterAccountId: string; responderAccountId: string; status: string; direction: string; relationshipType: string; requesterName: string; responderName: string };
type Opportunity = { id: string; businessAccountId: string; businessName: string; businessKind: string; type: string; title: string; description: string; tags: string[]; locationLabel: string | null; visibility: string; expiresAt: string | null; createdAt: string };
type StoreProduct = { id: string; displayName: string; sku: string | null; basePriceMinor: number; currency: string; isAvailable: boolean; stockState: string; quantityAvailable: number | null };
type PurchaseLine = { productId: string | null; productName: string; sku: string | null; quantity: number; requestUnitPriceMinor: number; quotedUnitPriceMinor: number | null; currency: string };
type PurchaseOrder = { id: string; buyerAccountId: string; buyerName: string; supplierAccountId: string; supplierName: string; supplierMerchantId: string; relationshipId: string; status: string; currency: string; buyerNote: string | null; supplierNote: string | null; requestedTotalMinor: number; quotedTotalMinor: number | null; quotedDeliveryFeeMinor: number; deliveryLocationId: string | null; quoteExpiresAt: string | null; checkoutQuoteId: string | null; deliveryOrderId: string | null; deliveryOrderNumber: string | null; deliveryOrderStatus: string | null; paymentStatus: string | null; deliveryAssignmentId: string | null; deliveryAssignmentStatus: string | null; createdAt: string; lines: PurchaseLine[] };
type PaymentMethod = "cash" | "chapa" | "sandbox" | "telebirr" | "stripe";

const BUSINESS_KINDS = ["restaurant", "grocery", "retail", "pharmacy", "electronics", "fashion", "industrial", "agriculture", "wholesale", "services", "logistics", "hotel", "guest_house", "pension", "individual_seller", "other"];
const OPPORTUNITY_TYPES = ["supply_request", "supply_offer", "partnership", "distribution", "service"];
const PAYMENT_LABELS: Record<PaymentMethod, string> = { cash: "Cash on delivery", chapa: "Chapa", sandbox: "Sandbox (test only)", telebirr: "Telebirr", stripe: "Card" };

function label(value: string): string {
  return value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function BusinessNetwork({ merchantId, merchantName, merchantOwner, notify }: { merchantId: string; merchantName: string; merchantOwner: boolean; notify: (message: string) => void }) {
  const [accounts, setAccounts] = useState<BusinessAccount[]>([]);
  const [accountId, setAccountId] = useState("");
  const [profile, setProfile] = useState<BusinessProfile | null>(null);
  const [businessLocations, setBusinessLocations] = useState<BusinessLocation[]>([]);
  const [deliveryLocationId, setDeliveryLocationId] = useState("");
  const [locationDraft, setLocationDraft] = useState({ label: "", addressLine: "", contactName: "", contactPhoneE164: "+251", latitude: "", longitude: "" });
  const [directory, setDirectory] = useState<DirectoryItem[]>([]);
  const [relationships, setRelationships] = useState<Relationship[]>([]);
  const [opportunities, setOpportunities] = useState<Opportunity[]>([]);
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrder[]>([]);
  const [supplierProducts, setSupplierProducts] = useState<StoreProduct[]>([]);
  const [supplierChoice, setSupplierChoice] = useState<DirectoryItem | null>(null);
  const [messageThreadId, setMessageThreadId] = useState("");
  const [messages, setMessages] = useState<Array<{ id: string; senderAccountId: string; body: string; createdAt: string }>>([]);
  const [messageDraft, setMessageDraft] = useState("");
  const [buyerNote, setBuyerNote] = useState("");
  const [supplierDeliveryFees, setSupplierDeliveryFees] = useState<Record<string, string>>({});
  const [purchaseLocationDrafts, setPurchaseLocationDrafts] = useState<Record<string, string>>({});
  const [paymentMethods, setPaymentMethods] = useState<Record<string, PaymentMethod>>({});
  const [availablePaymentMethods, setAvailablePaymentMethods] = useState<PaymentMethod[]>(["cash"]);
  const [supplierQuoteNotes, setSupplierQuoteNotes] = useState<Record<string, string>>({});
  const [query, setQuery] = useState("");
  const [filterRole, setFilterRole] = useState("");
  const [filterKind, setFilterKind] = useState("");
  const [merchantTradeRole, setMerchantTradeRole] = useState<"supplier" | "buyer" | "both">("both");
  const [merchantListingPublic, setMerchantListingPublic] = useState(true);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [businessName, setBusinessName] = useState("");
  const [draftProfile, setDraftProfile] = useState({ businessKind: "other", publicDescription: "", websiteUrl: "", tags: "", isDiscoverable: false });
  const [opportunityDraft, setOpportunityDraft] = useState({ type: "supply_request", title: "", description: "", tags: "", locationLabel: "", visibility: "public" as "public" | "connections" });
  const [quoteDrafts, setQuoteDrafts] = useState<Record<string, Record<string, string>>>({});
  const [quantities, setQuantities] = useState<Record<string, string>>({});

  const selectedAccount = accounts.find((account) => account.id === accountId) ?? null;
  const canManage = selectedAccount?.role === "owner" || selectedAccount?.role === "admin";
  const activeRelationships = useMemo(() => relationships.filter((item) => item.status === "active"), [relationships]);

  const loadAccounts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await api<{ items: BusinessAccount[] }>("/v1/business/accounts");
      setAccounts(result.items ?? []);
      setAccountId((current) => current && result.items.some((item) => item.id === current) ? current : result.items[0]?.id ?? "");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load business accounts.");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadNetwork = useCallback(async (activeAccountId: string) => {
    if (!activeAccountId) return;
    try {
      const [profileResult, relationResult, opportunityResult, purchaseResult, accountResult] = await Promise.all([
        api<BusinessProfile>(`/v1/business/accounts/${activeAccountId}/profile`),
        api<{ items: Relationship[] }>(`/v1/business/accounts/${activeAccountId}/relationships?limit=100`),
        api<{ items: Opportunity[] }>(`/v1/business/opportunities?accountId=${activeAccountId}&limit=50`),
        api<{ items: PurchaseOrder[] }>(`/v1/business/accounts/${activeAccountId}/purchase-orders?limit=50`),
        api<{ locations: BusinessLocation[] }>(`/v1/business/accounts/${activeAccountId}`)
      ]);
      setProfile(profileResult);
      setDraftProfile({
        businessKind: profileResult.businessKind, publicDescription: profileResult.publicDescription ?? "",
        websiteUrl: profileResult.websiteUrl ?? "", tags: profileResult.tags.join(", "), isDiscoverable: profileResult.isDiscoverable
      });
      setRelationships(relationResult.items ?? []);
      setOpportunities(opportunityResult.items ?? []);
      setPurchaseOrders(purchaseResult.items ?? []);
      const locations = accountResult.locations ?? [];
      setBusinessLocations(locations);
      setDeliveryLocationId((current) => locations.some((location) => location.id === current) ? current : locations[0]?.id ?? "");
    } catch (cause) {
      setProfile(null);
      setError(cause instanceof Error ? cause.message : "Could not load the business network.");
    }
  }, []);

  useEffect(() => { void loadAccounts(); }, [loadAccounts]);
  useEffect(() => { if (accountId && selectedAccount?.status === "active") void loadNetwork(accountId); }, [accountId, loadNetwork, selectedAccount?.status]);
  useEffect(() => {
    let active = true;
    void api<{ payments?: { methods?: string[] } }>("/v1/config").then((config) => {
      const methods = (config.payments?.methods ?? []).filter((method): method is PaymentMethod =>
        method === "cash" || method === "chapa" || method === "sandbox" || method === "telebirr" || method === "stripe"
      );
      if (active && methods.length > 0) setAvailablePaymentMethods(methods);
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  const searchDirectory = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (query.trim()) params.set("q", query.trim());
      if (filterRole) params.set("tradeRole", filterRole);
      if (filterKind) params.set("businessKind", filterKind);
      const result = await api<{ items: DirectoryItem[] }>(`/v1/business/directory?${params.toString()}`);
      setDirectory(result.items ?? []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not search the business directory.");
    }
  }, [filterKind, filterRole, query]);

  useEffect(() => {
    const timer = window.setTimeout(() => void searchDirectory(), 250);
    return () => window.clearTimeout(timer);
  }, [searchDirectory]);

  async function createAccount(event: React.FormEvent) {
    event.preventDefault();
    if (businessName.trim().length < 2) return notify("Enter a business name.");
    setSaving(true);
    try {
      await api("/v1/business/accounts", { method: "POST", body: JSON.stringify({ name: businessName.trim(), currency: "ETB" }) });
      setBusinessName("");
      notify("Business account submitted for verification.");
      await loadAccounts();
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not create the business account."); }
    finally { setSaving(false); }
  }

  async function saveProfile(event: React.FormEvent) {
    event.preventDefault();
    if (!accountId) return;
    setSaving(true);
    try {
      await api(`/v1/business/accounts/${accountId}/profile`, { method: "PATCH", body: JSON.stringify({
        ...draftProfile, websiteUrl: draftProfile.websiteUrl.trim() || null,
        tags: draftProfile.tags.split(",").map((tag) => tag.trim()).filter(Boolean)
      }) });
      notify("Business profile saved.");
      await loadNetwork(accountId);
      await searchDirectory();
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not save the business profile."); }
    finally { setSaving(false); }
  }

  async function linkCurrentMerchant() {
    if (!accountId) return;
    try {
      await api(`/v1/business/accounts/${accountId}/merchants`, { method: "POST", body: JSON.stringify({ merchantId, tradeRole: merchantTradeRole, isPublic: merchantListingPublic }) });
      notify(`${merchantName} linked to the business profile.`);
      await loadNetwork(accountId);
      await searchDirectory();
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not link the merchant account."); }
  }

  async function addBusinessLocation(event: React.FormEvent) {
    event.preventDefault();
    if (!accountId) return;
    const latitude = Number(locationDraft.latitude);
    const longitude = Number(locationDraft.longitude);
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
      return notify("Enter a valid map latitude and longitude for deliveries.");
    }
    try {
      const created = await api<BusinessLocation>(`/v1/business/accounts/${accountId}/locations`, { method: "POST", body: JSON.stringify({
        label: locationDraft.label.trim(), addressLine: locationDraft.addressLine.trim(), contactName: locationDraft.contactName.trim() || undefined,
        contactPhone: locationDraft.contactPhoneE164.trim(), latitude, longitude
      }) });
      setLocationDraft({ label: "", addressLine: "", contactName: "", contactPhoneE164: "+251", latitude: "", longitude: "" });
      await loadNetwork(accountId);
      if (created.id) setDeliveryLocationId(created.id);
      notify("Business delivery location added.");
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not add the business location."); }
  }

  async function requestRelationship(item: DirectoryItem) {
    if (!accountId || item.id === accountId) return;
    const relationshipType = item.tradeRole === "supplier" || item.tradeRole === "both" ? "supplier"
      : item.tradeRole === "buyer" ? "buyer"
        : item.businessKind === "agriculture" ? "producer"
          : item.businessKind === "services" ? "service_provider"
            : item.businessKind === "wholesale" || item.businessKind === "logistics" ? "distributor" : "partner";
    try {
      await api(`/v1/business/accounts/${accountId}/relationships`, { method: "POST", body: JSON.stringify({ responderAccountId: item.id, relationshipType }) });
      notify(`Connection request sent to ${item.name}.`);
      await loadNetwork(accountId);
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not send the connection request."); }
  }

  async function respond(relationshipId: string, action: "accept" | "decline") {
    if (!accountId) return;
    try {
      await api(`/v1/business/accounts/${accountId}/relationships/${relationshipId}/${action}`, { method: "POST" });
      await loadNetwork(accountId);
      notify(action === "accept" ? "Business connection accepted." : "Request declined.");
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not update the relationship."); }
  }

  async function openMessages(relationshipId: string) {
    if (!accountId) return;
    setMessageThreadId(relationshipId);
    try {
      const result = await api<{ items: Array<{ id: string; senderAccountId: string; body: string; createdAt: string }> }>(`/v1/business/accounts/${accountId}/relationships/${relationshipId}/messages?limit=50`);
      setMessages(result.items ?? []);
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not open business messages."); }
  }

  async function sendMessage(event: React.FormEvent) {
    event.preventDefault();
    if (!accountId || !messageThreadId || !messageDraft.trim()) return;
    try {
      await api(`/v1/business/accounts/${accountId}/relationships/${messageThreadId}/messages`, { method: "POST", body: JSON.stringify({ body: messageDraft.trim() }) });
      setMessageDraft("");
      await openMessages(messageThreadId);
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not send the business message."); }
  }

  async function createOpportunity(event: React.FormEvent) {
    event.preventDefault();
    if (!accountId) return;
    try {
      await api(`/v1/business/accounts/${accountId}/opportunities`, { method: "POST", body: JSON.stringify({
        ...opportunityDraft, tags: opportunityDraft.tags.split(",").map((tag) => tag.trim()).filter(Boolean),
        locationLabel: opportunityDraft.locationLabel.trim() || undefined
      }) });
      setOpportunityDraft({ ...opportunityDraft, title: "", description: "", tags: "", locationLabel: "" });
      await loadNetwork(accountId);
      notify("Business opportunity published.");
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not publish the opportunity."); }
  }

  async function closeOpportunity(opportunityId: string) {
    if (!accountId) return;
    try {
      await api(`/v1/business/accounts/${accountId}/opportunities/${opportunityId}`, { method: "PATCH", body: JSON.stringify({ status: "closed" }) });
      await loadNetwork(accountId);
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not close the opportunity."); }
  }

  async function preparePurchase(item: DirectoryItem) {
    if (!accountId || !item.merchantId) return;
    if (!businessLocations.some((location) => location.latitude !== null && location.longitude !== null && location.contactPhoneE164)) {
      return notify("Add a business delivery location with a contact phone and map coordinates before requesting supplier quotes.");
    }
    const relationship = activeRelationships.find((entry) =>
      (entry.requesterAccountId === accountId && entry.responderAccountId === item.id)
      || (entry.responderAccountId === accountId && entry.requesterAccountId === item.id)
    );
    if (!relationship) return notify("Connect with this supplier before requesting a quote.");
    try {
      const result = await api<{ items: StoreProduct[] }>(`/v1/storefronts/id/${item.merchantId}/products?limit=50`);
      setSupplierProducts(result.items.filter((product) => product.isAvailable));
      setSupplierChoice(item);
      setQuantities({});
      setBuyerNote("");
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not load the supplier catalog."); }
  }

  async function submitPurchase(event: React.FormEvent) {
    event.preventDefault();
    if (!accountId || !supplierChoice?.merchantId) return;
    const relationship = activeRelationships.find((entry) =>
      (entry.requesterAccountId === accountId && entry.responderAccountId === supplierChoice.id)
      || (entry.responderAccountId === accountId && entry.requesterAccountId === supplierChoice.id)
    );
    if (!relationship) return notify("The supplier connection is no longer active.");
    const items = supplierProducts.flatMap((product) => {
      const quantity = Number(quantities[product.id] ?? "0");
      return Number.isInteger(quantity) && quantity > 0 ? [{ productId: product.id, quantity }] : [];
    });
    if (items.length === 0) return notify("Choose at least one product and quantity.");
    try {
      await api(`/v1/business/accounts/${accountId}/purchase-orders`, { method: "POST", body: JSON.stringify({
        supplierAccountId: supplierChoice.id, supplierMerchantId: supplierChoice.merchantId,
        relationshipId: relationship.id, deliveryLocationId, items, buyerNote: buyerNote.trim() || undefined
      }) });
      setSupplierChoice(null);
      setBuyerNote("");
      await loadNetwork(accountId);
      notify("Purchase order sent. The supplier can now quote it.");
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not submit the purchase order."); }
  }

  async function quotePurchase(order: PurchaseOrder) {
    if (!accountId) return;
    const items = order.lines.flatMap((line) => line.productId ? [{
      productId: line.productId,
      unitPriceMinor: Math.round(Number(quoteDrafts[order.id]?.[line.productId] ?? (line.requestUnitPriceMinor / 100)) * 100)
    }] : []);
    try {
      await api(`/v1/business/accounts/${accountId}/purchase-orders/${order.id}/quote`, { method: "POST", body: JSON.stringify({
        items, deliveryFeeMinor: Math.round(Number(supplierDeliveryFees[order.id] ?? "0") * 100),
        supplierNote: supplierQuoteNotes[order.id]?.trim() || undefined
      }) });
      await loadNetwork(accountId);
      notify("Quote sent to the buyer.");
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not send the supplier quote."); }
  }

  async function savePurchaseLocation(order: PurchaseOrder) {
    if (!accountId) return;
    const locationId = purchaseLocationDrafts[order.id] ?? order.deliveryLocationId ?? deliveryLocationId;
    if (!locationId) return notify("Add or select a business delivery location first.");
    try {
      await api(`/v1/business/accounts/${accountId}/purchase-orders/${order.id}/delivery-location`, {
        method: "POST", body: JSON.stringify({ deliveryLocationId: locationId })
      });
      await loadNetwork(accountId);
      notify("Purchase order delivery location saved.");
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not save the purchase delivery location."); }
  }

  async function purchaseOrderAction(order: PurchaseOrder, action: "accept-quote" | "cancel" | "decline" | "fulfill") {
    if (!accountId) return;
    try {
      const result = await api<{ deliveryOrderId?: string; offersCreated?: number }>(`/v1/business/accounts/${accountId}/purchase-orders/${order.id}/${action}`, { method: "POST" });
      await loadNetwork(accountId);
      if (action === "accept-quote") notify(`Quote accepted. Fulfillment order ${result.deliveryOrderId ? "created" : "linked"}; choose a payment method below.`);
      else if (action === "fulfill") notify(`Courier dispatch created with ${result.offersCreated ?? 0} new offers.`);
      else notify(`Purchase order ${action.replaceAll("-", " ")} completed.`);
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not update the purchase order."); }
  }

  async function payForPurchase(order: PurchaseOrder) {
    if (!order.deliveryOrderId) return;
    const method = selectedPaymentMethod(order.id);
    try {
      const payment = await api<{ checkoutUrl: string | null; status: string }>(`/v1/payments/orders/${order.deliveryOrderId}/initiate`, {
        method: "POST", headers: { "idempotency-key": `b2b-pay-${order.id.replaceAll("-", "")}-${method}` },
        body: JSON.stringify({ method })
      });
      await loadNetwork(accountId);
      if (payment.checkoutUrl) window.location.assign(payment.checkoutUrl);
      else notify("Cash on delivery is recorded for this fulfillment order.");
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not start payment for the purchase order."); }
  }

  function selectedPaymentMethod(orderId: string): PaymentMethod {
    const selected = paymentMethods[orderId];
    return selected && availablePaymentMethods.includes(selected) ? selected : availablePaymentMethods[0] ?? "cash";
  }

  if (loading) return <section className="panel state-card"><div className="skeleton skeleton-block" aria-hidden="true" /><p>Loading business network…</p></section>;

  return <div className="stack">
    <section className="panel stack">
      <div className="panel-head"><div><p className="eyebrow">BUSINESS NETWORK</p><h2>Connect suppliers and partners</h2></div></div>
      {error ? <p className="form-error">{error}</p> : null}
      {accounts.length === 0 ? <form className="form-grid" onSubmit={(event) => void createAccount(event)}>
        <label>Business account name<input required minLength={2} maxLength={160} value={businessName} onChange={(event) => setBusinessName(event.target.value)} /></label>
        <div><span className="fine-print block">Business accounts are verified before entering the network.</span><button disabled={saving}>{saving ? "Submitting…" : "Create business account"}</button></div>
      </form> : <div className="form-grid">
        <label>Business account<select value={accountId} onChange={(event) => setAccountId(event.target.value)}>{accounts.map((account) => <option key={account.id} value={account.id}>{account.name} · {label(account.status)}</option>)}</select></label>
        {selectedAccount?.status !== "active" ? <p className="muted">This account is {selectedAccount?.status}. Network, procurement, and publishing tools appear after verification.</p> : canManage && merchantOwner ? <div className="inline-actions"><label className="price-edit">Store role<select value={merchantTradeRole} onChange={(event) => setMerchantTradeRole(event.target.value as "supplier" | "buyer" | "both")}><option value="supplier">Supplier</option><option value="buyer">Buyer</option><option value="both">Buyer and supplier</option></select></label><label className="check-row"><input type="checkbox" checked={merchantListingPublic} onChange={(event) => setMerchantListingPublic(event.target.checked)} /> Public listing</label><button className="ghost" onClick={() => void linkCurrentMerchant()}>Link {merchantName}</button></div> : <p className="muted">{canManage ? "Only the linked merchant owner can add this storefront to the network." : "Your role can browse connected business activity."}</p>}
      </div>}
    </section>

    {selectedAccount?.status === "active" ? <>
      <section className="panel stack">
        <div className="panel-head"><div><p className="eyebrow">BUSINESS DELIVERY LOCATIONS</p><h2>Pickup and receiving contacts</h2></div></div>
        {businessLocations.map((location) => <div className="network-row" key={location.id}><div><strong>{location.label}</strong><small className="block">{location.addressLine} · {location.contactPhoneE164 ?? "No contact phone"}</small><small className="muted">{location.latitude === null || location.longitude === null ? "Map location required for courier delivery" : `${location.latitude.toFixed(5)}, ${location.longitude.toFixed(5)}`}</small></div></div>)}
        {canManage ? <form className="stack" onSubmit={(event) => void addBusinessLocation(event)}>
          <div className="form-grid"><label>Location name<input required minLength={1} maxLength={80} value={locationDraft.label} onChange={(event) => setLocationDraft({ ...locationDraft, label: event.target.value })} /></label><label>Receiving phone<input required type="tel" pattern="\\+[1-9][0-9]{7,14}" value={locationDraft.contactPhoneE164} onChange={(event) => setLocationDraft({ ...locationDraft, contactPhoneE164: event.target.value })} /></label></div>
          <label>Street address<input required minLength={3} maxLength={300} value={locationDraft.addressLine} onChange={(event) => setLocationDraft({ ...locationDraft, addressLine: event.target.value })} /></label>
          <div className="form-grid"><label>Contact name<input maxLength={120} value={locationDraft.contactName} onChange={(event) => setLocationDraft({ ...locationDraft, contactName: event.target.value })} /></label><label>Map latitude<input required type="number" min="-90" max="90" step="any" value={locationDraft.latitude} onChange={(event) => setLocationDraft({ ...locationDraft, latitude: event.target.value })} /></label><label>Map longitude<input required type="number" min="-180" max="180" step="any" value={locationDraft.longitude} onChange={(event) => setLocationDraft({ ...locationDraft, longitude: event.target.value })} /></label></div>
          <div><button>Add delivery location</button></div>
        </form> : <p className="muted">Only business owners and admins can add delivery locations.</p>}
      </section>

      <div className="two-column">
        <section className="panel stack">
          <div className="panel-head"><div><p className="eyebrow">ORGANIZATION PROFILE</p><h2>Public business profile</h2></div></div>
          {canManage ? <form className="stack" onSubmit={(event) => void saveProfile(event)}>
            <div className="form-grid"><label>Business type<select value={draftProfile.businessKind} onChange={(event) => setDraftProfile({ ...draftProfile, businessKind: event.target.value })}>{BUSINESS_KINDS.map((kind) => <option key={kind} value={kind}>{label(kind)}</option>)}</select></label><label>Website<input type="url" value={draftProfile.websiteUrl} onChange={(event) => setDraftProfile({ ...draftProfile, websiteUrl: event.target.value })} placeholder="https://example.com" /></label></div>
            <label>Business description<textarea rows={3} maxLength={2000} value={draftProfile.publicDescription} onChange={(event) => setDraftProfile({ ...draftProfile, publicDescription: event.target.value })} /></label>
            <label>Tags<input value={draftProfile.tags} onChange={(event) => setDraftProfile({ ...draftProfile, tags: event.target.value })} placeholder="produce, wholesale, local" /><small className="muted">Separate tags with commas.</small></label>
            <label className="check-row"><input type="checkbox" checked={draftProfile.isDiscoverable} onChange={(event) => setDraftProfile({ ...draftProfile, isDiscoverable: event.target.checked })} /> List this organization in the business directory</label>
            <div><button disabled={saving}>{saving ? "Saving…" : "Save profile"}</button></div>
          </form> : <p className="muted">Only business owners and admins can edit this profile.</p>}
          <div className="stack"><strong>Linked merchant storefronts</strong>{profile?.merchants.length ? profile.merchants.map((linked) => <p className="muted" key={linked.merchantId}>{linked.merchantName} · {label(linked.tradeRole)} · {linked.isPublic ? "Public" : "Private"}</p>) : <p className="muted">No merchant storefront linked yet.</p>}</div>
        </section>

        <section className="panel stack">
          <div className="panel-head"><div><p className="eyebrow">DISCOVERY</p><h2>Find businesses</h2></div></div>
          <div className="form-grid"><label>Search<input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Supplier, farm, service…" /></label><label>Business type<select value={filterKind} onChange={(event) => setFilterKind(event.target.value)}><option value="">All types</option>{BUSINESS_KINDS.map((kind) => <option key={kind} value={kind}>{label(kind)}</option>)}</select></label><label>Trade role<select value={filterRole} onChange={(event) => setFilterRole(event.target.value)}><option value="">Any role</option><option value="supplier">Supplier</option><option value="buyer">Buyer</option><option value="both">Buyer and supplier</option></select></label></div>
          <div className="business-directory">{directory.filter((item) => item.id !== accountId).map((item) => {
            const existing = relationships.find((relation) => relation.status !== "declined" && ((relation.requesterAccountId === accountId && relation.responderAccountId === item.id) || (relation.responderAccountId === accountId && relation.requesterAccountId === item.id)));
            const canBuy = canManage && item.merchantId && item.tradeRole && ["supplier", "both"].includes(item.tradeRole) && existing?.status === "active";
            return <article className="business-directory-row" key={item.id}>
              <div><strong>{item.name}</strong><small className="block">{label(item.businessKind)}{item.tradeRole ? ` · ${label(item.tradeRole)}` : ""}</small>{item.description ? <p>{item.description}</p> : null}{item.websiteUrl && /^https?:\/\//i.test(item.websiteUrl) ? <a href={item.websiteUrl} target="_blank" rel="noopener noreferrer">Business website</a> : null}<div className="tag-list">{item.tags.slice(0, 5).map((tag) => <span key={tag}>{tag}</span>)}</div></div>
              <div className="business-directory-actions">
                {item.merchantId ? <a className="ghost" href={`/store/${encodeURIComponent(item.storefrontSlug || item.merchantId)}`} target="_blank" rel="noopener noreferrer">View storefront</a> : null}
                {existing ? <span className="status-pill">{label(existing.status)}</span> : canManage ? <button className="ghost" onClick={() => void requestRelationship(item)}>Connect</button> : null}
                {canBuy ? <button onClick={() => void preparePurchase(item)}>Request quote</button> : null}
              </div>
            </article>;
          })}{directory.length === 0 ? <p className="muted">No public businesses match this search.</p> : null}</div>
        </section>
      </div>

      {supplierChoice ? <section className="panel stack">
        <div className="panel-head"><div><p className="eyebrow">PROCUREMENT</p><h2>Request a quote · {supplierChoice.name}</h2></div><button className="ghost" onClick={() => setSupplierChoice(null)}>Close</button></div>
        <form className="stack" onSubmit={(event) => void submitPurchase(event)}>
          <label>Deliver to<select required value={deliveryLocationId} onChange={(event) => setDeliveryLocationId(event.target.value)}>{businessLocations.filter((location) => location.latitude !== null && location.longitude !== null && location.contactPhoneE164).map((location) => <option key={location.id} value={location.id}>{location.label} · {location.addressLine}</option>)}</select></label>
          {supplierProducts.length === 0 ? <p className="muted">No available products are published by this supplier.</p> : <div className="table-wrap"><table><thead><tr><th>Product</th><th className="num">Price</th><th className="num">Available</th><th className="num">Quantity</th></tr></thead><tbody>{supplierProducts.map((product) => <tr key={product.id}><td>{product.displayName}{product.sku ? <small className="block">{product.sku}</small> : null}</td><td className="num">{money(product.basePriceMinor, product.currency)}</td><td className="num">{product.quantityAvailable ?? "In stock"}</td><td className="num"><input aria-label={`Quantity for ${product.displayName}`} type="number" min="0" max={product.quantityAvailable ?? undefined} value={quantities[product.id] ?? ""} onChange={(event) => setQuantities({ ...quantities, [product.id]: event.target.value })} /></td></tr>)}</tbody></table></div>}
          <label>Note for supplier (optional)<textarea rows={2} maxLength={2000} value={buyerNote} onChange={(event) => setBuyerNote(event.target.value)} placeholder="Delivery timing, pack size, or other request" /></label>
          <div><button disabled={!supplierProducts.length}>Send purchase request</button></div>
        </form>
      </section> : null}

      <div className="two-column">
        <section className="panel stack">
          <div className="panel-head"><div><p className="eyebrow">RELATIONSHIPS</p><h2>Business connections</h2></div></div>
          {relationships.length === 0 ? <p className="muted">No business connections yet.</p> : relationships.map((relation) => <div className="network-row" key={relation.id}>
            <div><strong>{relation.direction === "inbound" ? relation.requesterName : relation.responderName}</strong><small className="block">{label(relation.relationshipType)} · {label(relation.status)}</small></div>
            <div className="inline-actions">{canManage && relation.direction === "inbound" && relation.status === "pending" ? <><button className="ghost" onClick={() => void respond(relation.id, "accept")}>Accept</button><button className="ghost" onClick={() => void respond(relation.id, "decline")}>Decline</button></> : null}{relation.status === "active" ? <button className="ghost" onClick={() => void openMessages(relation.id)}>Messages</button> : null}</div>
          </div>)}
        </section>
        <section className="panel stack">
          <div className="panel-head"><div><p className="eyebrow">BUSINESS OPPORTUNITIES</p><h2>Publish an opportunity</h2></div></div>
          {canManage ? <form className="stack" onSubmit={(event) => void createOpportunity(event)}>
            <div className="form-grid"><label>Type<select value={opportunityDraft.type} onChange={(event) => setOpportunityDraft({ ...opportunityDraft, type: event.target.value })}>{OPPORTUNITY_TYPES.map((type) => <option key={type} value={type}>{label(type)}</option>)}</select></label><label>Visibility<select value={opportunityDraft.visibility} onChange={(event) => setOpportunityDraft({ ...opportunityDraft, visibility: event.target.value as "public" | "connections" })}><option value="public">Public</option><option value="connections">Connected businesses</option></select></label></div>
            <label>Title<input required minLength={3} maxLength={160} value={opportunityDraft.title} onChange={(event) => setOpportunityDraft({ ...opportunityDraft, title: event.target.value })} /></label>
            <label>Description<textarea required rows={3} maxLength={4000} value={opportunityDraft.description} onChange={(event) => setOpportunityDraft({ ...opportunityDraft, description: event.target.value })} /></label>
            <div className="form-grid"><label>Tags<input value={opportunityDraft.tags} onChange={(event) => setOpportunityDraft({ ...opportunityDraft, tags: event.target.value })} /></label><label>Location (optional)<input value={opportunityDraft.locationLabel} onChange={(event) => setOpportunityDraft({ ...opportunityDraft, locationLabel: event.target.value })} /></label></div>
            <div><button>Publish opportunity</button></div>
          </form> : <p className="muted">Only business owners and admins can publish opportunities.</p>}
          {opportunities.map((opportunity) => <article className="network-row" key={opportunity.id}><div><strong>{opportunity.title}</strong><small className="block">{opportunity.businessName} · {label(opportunity.type)} · {label(opportunity.visibility)}</small><p>{opportunity.description}</p></div>{opportunity.businessAccountId === accountId ? <button className="ghost" onClick={() => void closeOpportunity(opportunity.id)}>Close</button> : null}</article>)}
        </section>
      </div>

      {messageThreadId ? <section className="panel stack">
        <div className="panel-head"><div><p className="eyebrow">PRIVATE BUSINESS MESSAGES</p><h2>Supplier conversation</h2></div><div className="inline-actions"><button className="ghost" onClick={() => void openMessages(messageThreadId)}>Refresh</button><button className="ghost" onClick={() => setMessageThreadId("")}>Close</button></div></div>
        <div className="business-messages">{messages.map((message) => <article className={message.senderAccountId === accountId ? "mine" : "theirs"} key={message.id}><p>{message.body}</p><small>{new Date(message.createdAt).toLocaleString()}</small></article>)}</div>
        <form className="form-grid" onSubmit={(event) => void sendMessage(event)}><label>Message<input value={messageDraft} maxLength={4000} onChange={(event) => setMessageDraft(event.target.value)} /></label><div><button disabled={!messageDraft.trim()}>Send message</button></div></form>
      </section> : null}

      <section className="panel stack">
        <div className="panel-head"><div><p className="eyebrow">BUSINESS PURCHASE ORDERS</p><h2>Supplier orders and quotes</h2></div><button className="ghost" onClick={() => void loadNetwork(accountId)}>Refresh</button></div>
        {purchaseOrders.length === 0 ? <p className="muted">No business purchase orders yet.</p> : purchaseOrders.map((order) => {
          const isSupplier = order.supplierAccountId === accountId;
          return <article className="purchase-order" key={order.id}>
            <div className="purchase-order-head"><div><strong>{isSupplier ? order.buyerName : order.supplierName}</strong><small className="block">{label(order.status)} · {new Date(order.createdAt).toLocaleDateString()}</small></div><strong>{order.quotedTotalMinor === null ? `Requested ${money(order.requestedTotalMinor, order.currency)}` : money(order.quotedTotalMinor, order.currency)}</strong></div>
            <div className="purchase-order-lines">{order.lines.map((line, index) => <div className="network-row" key={`${line.productId ?? line.productName}-${index}`}><span>{line.productName} × {line.quantity}</span><span>{money(line.quotedUnitPriceMinor ?? line.requestUnitPriceMinor, line.currency)} each</span></div>)}</div>
            {order.quotedTotalMinor !== null ? <p className="muted">Includes delivery fee {money(order.quotedDeliveryFeeMinor, order.currency)}.</p> : null}
            {order.buyerNote || order.supplierNote ? <p className="muted">{order.supplierNote ?? order.buyerNote}</p> : null}
            {canManage && !isSupplier && !order.deliveryOrderId && !(order.status === "accepted" && order.checkoutQuoteId) && ["submitted", "quoted", "accepted"].includes(order.status) && businessLocations.some((location) => location.latitude !== null && location.longitude !== null && location.contactPhoneE164) ? <div className="inline-actions"><label>Deliver to<select value={purchaseLocationDrafts[order.id] ?? order.deliveryLocationId ?? deliveryLocationId} onChange={(event) => setPurchaseLocationDrafts({ ...purchaseLocationDrafts, [order.id]: event.target.value })}>{businessLocations.filter((location) => location.latitude !== null && location.longitude !== null && location.contactPhoneE164).map((location) => <option key={location.id} value={location.id}>{location.label} · {location.addressLine}</option>)}</select></label><button className="ghost" onClick={() => void savePurchaseLocation(order)}>Save location</button></div> : null}
            {order.deliveryOrderId ? <div className="network-row"><span>Fulfillment {order.deliveryOrderNumber ? `· ${order.deliveryOrderNumber}` : ""}</span><span>{label(order.deliveryOrderStatus ?? "created")} · Payment {label(order.paymentStatus ?? "pending")}{order.deliveryAssignmentStatus ? ` · Courier ${label(order.deliveryAssignmentStatus)}` : ""}</span></div> : null}
            {canManage && isSupplier && order.status === "accepted" && !order.deliveryOrderId ? <p className="muted">The buyer accepted this quote. Fulfillment order setup is in progress.</p> : null}
            {canManage && isSupplier && ["submitted", "quoted"].includes(order.status) ? <div className="stack"><label>Quote note (optional)<input maxLength={2000} value={supplierQuoteNotes[order.id] ?? ""} onChange={(event) => setSupplierQuoteNotes({ ...supplierQuoteNotes, [order.id]: event.target.value })} placeholder="Availability, lead time, or terms" /></label><div className="inline-actions">{order.lines.map((line) => line.productId ? <label className="price-edit" key={line.productId}>{line.productName}<input type="number" min="0" step="0.01" value={quoteDrafts[order.id]?.[line.productId] ?? (line.requestUnitPriceMinor / 100).toFixed(2)} onChange={(event) => setQuoteDrafts({ ...quoteDrafts, [order.id]: { ...quoteDrafts[order.id], [line.productId!]: event.target.value } })} /></label> : null)}<label className="price-edit">Delivery fee<input type="number" min="0" step="0.01" value={supplierDeliveryFees[order.id] ?? "0.00"} onChange={(event) => setSupplierDeliveryFees({ ...supplierDeliveryFees, [order.id]: event.target.value })} /></label><button onClick={() => void quotePurchase(order)}>Send quote</button><button className="ghost" onClick={() => void purchaseOrderAction(order, "decline")}>Decline</button></div></div> : null}
            {canManage && !isSupplier && order.status === "quoted" ? <div className="inline-actions"><button onClick={() => void purchaseOrderAction(order, "accept-quote")}>Accept quote</button><button className="ghost" onClick={() => void purchaseOrderAction(order, "cancel")}>Cancel request</button></div> : null}
            {canManage && !isSupplier && order.status === "accepted" && !order.deliveryOrderId ? <button onClick={() => void purchaseOrderAction(order, "accept-quote")}>Resume fulfillment setup</button> : null}
            {canManage && !isSupplier && order.deliveryOrderId && order.paymentStatus !== "PAID" && ["AWAITING_PAYMENT", "CONFIRMED"].includes(order.deliveryOrderStatus ?? "") ? <div className="inline-actions"><label>Payment method<select value={selectedPaymentMethod(order.id)} onChange={(event) => setPaymentMethods({ ...paymentMethods, [order.id]: event.target.value as PaymentMethod })}>{availablePaymentMethods.map((method) => <option key={method} value={method}>{PAYMENT_LABELS[method]}</option>)}</select></label><button onClick={() => void payForPurchase(order)}>Continue to payment</button></div> : null}
            {canManage && isSupplier && order.status === "accepted" && order.deliveryOrderStatus === "READY_FOR_PICKUP" ? <button onClick={() => void purchaseOrderAction(order, "fulfill")}>Request courier dispatch</button> : null}
            {canManage && isSupplier && order.status === "accepted" && order.deliveryOrderId && order.deliveryOrderStatus !== "READY_FOR_PICKUP" ? <p className="muted">Prepare this fulfillment order in the merchant order dashboard. Courier dispatch becomes available when it is ready for pickup.</p> : null}
            {canManage && !isSupplier && (["submitted", "quoted"].includes(order.status) || (order.status === "accepted" && !order.deliveryOrderId)) ? <button className="ghost" onClick={() => void purchaseOrderAction(order, "cancel")}>Cancel request</button> : null}
          </article>;
        })}
      </section>
    </> : null}
  </div>;
}
