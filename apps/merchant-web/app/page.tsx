"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import {
  ApiError,
  api, apiBlob,
  apiBaseUrl,
  apiRaw,
  loadSession,
  logout,
  money,
  saveSession,
  type Session
} from "../lib/api";
import { FloatingCategoryBar, FloatingDock, type FloatingItem } from "./floating-bar";
import { BusinessNetwork } from "./business-network";
import { SocialStudio } from "./social-studio";
import { LiveMap } from "./live-map";
import { OrderDeliveryMap } from "./order-delivery-map";
import { startRealtime, subscribeRealtime } from "../lib/realtime";
import { Login } from "./login";
import { MerchantRealtimeNav } from "./merchant-realtime-nav";
import { Overview } from "./overview";
import { Finance, Promotions, Settlements } from "./merchant-insights";
import { Sales } from "./sales";
import { Business } from "./business";
import { ControlCenter } from "./control-center";
import { Menu } from "./menu";

type Tab = "overview" | "live" | "orders" | "menu" | "promotions" | "sales" | "settlements" | "finance" | "business" | "network" | "social" | "control";

const NAV_ITEMS: FloatingItem[] = [
  { value: "overview", label: "Overview", icon: "overview" },
  { value: "live", label: "Live", icon: "live" },
  { value: "orders", label: "Orders", icon: "orders" },
  { value: "menu", label: "Menu", icon: "menu" },
  { value: "promotions", label: "Campaigns", icon: "sales" },
  { value: "sales", label: "Sales", icon: "sales" },
  { value: "settlements", label: "Settlements", icon: "settlements" },
  { value: "finance", label: "Finance", icon: "finance" },
  { value: "business", label: "Business", icon: "business" },
  { value: "network", label: "Network", icon: "business" },
  { value: "social", label: "Social", icon: "business" },
  { value: "control", label: "Control", icon: "control" }
];

const ORDER_FILTERS: FloatingItem[] = [
  { value: "", label: "All", icon: "all" },
  { value: "PENDING_CONFIRMATION", label: "New", icon: "new" },
  { value: "ACCEPTED_BY_MERCHANT", label: "Accepted", icon: "accepted" },
  { value: "PREPARING", label: "Preparing", icon: "preparing" },
  { value: "READY_FOR_PICKUP", label: "Ready", icon: "ready" },
  { value: "DELIVERED", label: "Delivered", icon: "delivered" }
];

import {
  MERCHANT_DOCUMENT_TYPES,
  MERCHANT_PERMISSIONS,
  BULK_IMPORT_PLACEHOLDER,
  defaultPermissions,
} from "./merchant-types";
import type {
  AuditEntry,
  AvailableCourier,
  ChatContext,
  ChatMember,
  ChatMessage,
  ChatProfile,
  Conversation,
  CourierSelection,
  FulfillmentSettings,
  MenuCategory,
  MenuProduct,
  MenuProductImage,
  MenuResponse,
  MerchantClosure,
  MerchantDocument,
  MerchantLocation,
  MerchantMe,
  MerchantMember,
  MerchantOption,
  MerchantOptionGroup,
  MerchantOptionTemplate,
  MerchantOrder,
  MerchantOrderDetail,
  NotificationPreferences,
  OrderEventRecord,
  OrderReviewContext,
  ReviewTarget,
  StaffInvitation,
  SupportAttachment,
  SupportEvent,
  SupportTicket,
  SupportTicketDetail,
  UserSession,
} from "./merchant-types";


export default function MerchantHome() {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setSession(loadSession());
    setReady(true);
  }, []);

  const signOut = useCallback(() => {
    void logout().finally(() => setSession(null));
  }, []);

  if (!ready) return <div className="boot">Loading workspace…</div>;
  if (!session) return <Login onAuthenticated={setSession} />;
  return <Workspace session={session} onSignOut={signOut} />;
}

function Workspace({ session, onSignOut }: { session: Session; onSignOut: () => void }) {
  const [tab, setTab] = useState<Tab>("overview");
  const [orderStatus, setOrderStatus] = useState("");
  const [me, setMe] = useState<MerchantMe | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => startRealtime(), [session.accessToken]);

  const refresh = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      setMe(await api<MerchantMe>("/v1/merchant/me"));
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 403) {
        onSignOut();
        return;
      }
      setError(cause instanceof Error ? cause.message : "Could not load the merchant account.");
    } finally {
      setLoading(false);
    }
  }, [onSignOut]);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const name = me?.merchant.displayName ?? session.user.displayName ?? "Merchant";
  const navItems = NAV_ITEMS.filter((item) => item.value !== "promotions" || me?.membership.permissions.includes("catalog:manage") === true)
    .filter((item) => item.value !== "social" || me?.membership.permissions.includes("social:manage") === true).map((item) => item.value === "orders" && me?.stats.pendingOrders
    ? { ...item, badge: me.stats.pendingOrders }
    : item
  );

  return <div className="app-shell">
    <main className="workspace">
      <header className="workspace-topbar">
        <div className="brand"><span className="brand-mark">d</span><div><strong>delivery_app</strong><small>merchant</small></div></div>
        <div className="workspace-user">
          <AccountPhoto name={session.user.displayName} notify={setToast} />
          <div className="workspace-user-text">
            <strong>{session.user.displayName ?? session.user.phoneE164}</strong>
            <small>{me?.membership.role ?? "staff"}</small>
          </div>
          <a className="ghost" href="/supplier">Supplier portal</a>
          <a className="ghost" href="/ai-reviews">AI reviews</a>
          <button className="ghost" onClick={onSignOut}>Sign out</button>
        </div>
      </header>
      <header className="workspace-head">
        <div>
          <p className="eyebrow">{tab.toUpperCase()}</p>
          <h1>{tabTitle(tab, name)}</h1>
        </div>
        {me ? <div className={`status-pill ${me.merchant.status}`}>{me.merchant.status}</div> : null}
      </header>

      {tab === "orders" ? <div className="context-strip">
        <FloatingCategoryBar
          items={ORDER_FILTERS}
          value={orderStatus}
          onChange={setOrderStatus}
          label="Order status filters"
        />
      </div> : null}

      {loading && !me ? <div className="panel empty">Loading merchant…</div> : null}
      {error && !me ? <div className="panel empty">
        <h2>Workspace unavailable</h2>
        <p>{error}</p>
        <p className="muted">This phone must be linked to a merchant by an operator before staff can sign in.</p>
        <button onClick={() => void refresh()}>Try again</button>
      </div> : null}

      {me && tab === "overview" ? <Overview me={me} reload={refresh} notify={setToast} /> : null}
      {me && tab === "live" ? <section className="panel live-map">
        <div className="panel-head"><div><p className="eyebrow">DELIVERY TRACKING</p><h2>Live map</h2></div><span className="fine-print">Your active deliveries</span></div>
        <LiveMap session={session} />
      </section> : null}
      {me && tab === "orders" ? <Orders notify={setToast} status={orderStatus} /> : null}
      {me && tab === "menu" ? <Menu me={me} reload={refresh} notify={setToast} /> : null}
      {me && tab === "promotions" ? <Promotions notify={setToast} /> : null}
      {me && tab === "sales" ? <Sales notify={setToast} /> : null}
      {me && tab === "settlements" ? <Settlements /> : null}
      {me && tab === "finance" ? <Finance /> : null}
      {me && tab === "business" ? <Business me={me} reload={refresh} notify={setToast} /> : null}
      {me && tab === "network" ? <BusinessNetwork merchantId={me.merchant.id} merchantName={me.merchant.displayName} merchantOwner={me.membership.role === "owner"} notify={setToast} /> : null}
      {me && tab === "social" ? <SocialStudio merchantId={me.merchant.id} merchantName={me.merchant.displayName} notify={setToast} /> : null}
      {me && tab === "control" ? <ControlCenter me={me} notify={setToast} /> : null}
    </main>
    <FloatingDock>
      <MerchantRealtimeNav
        items={navItems}
        value={tab}
        onChange={(value) => {
          setTab(value as Tab);
          if (value !== "orders") setOrderStatus("");
        }}
        label="Merchant sections"
        onNewOrder={() => setToast("New order received")}
        onOrderChange={() => void refresh()}
      />
    </FloatingDock>
    {toast ? <div className="toast">{toast}</div> : null}
  </div>;
}

function tabTitle(tab: Tab, name: string): string {
  switch (tab) {
    case "overview": return name;
    case "live": return "Live delivery map";
    case "orders": return "Order queue";
    case "menu": return "Menu & stock";
    case "promotions": return "Campaigns & discounts";
    case "sales": return "Sales & analytics";
    case "settlements": return "Settlement history";
    case "finance": return "Finance";
    case "business": return "Store & business";
    case "network": return "Business network";
    case "social": return "Social studio";
    case "control": return "People, security & support";
  }
}

function Orders({ notify, status }: { notify: (message: string) => void; status: string }) {
  const [orders, setOrders] = useState<MerchantOrder[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const query = status ? `?status=${encodeURIComponent(status)}` : "";
      const result = await api<{ items: MerchantOrder[]; total: number }>(`/v1/merchant/orders${query}`);
      setOrders(result.items); setTotal(result.total);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load orders.");
    } finally {
      setLoading(false);
    }
  }, [status]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => subscribeRealtime((event) => {
    const notificationType = String(event.data.notificationType ?? "");
    if ((event.type === "notification.created" && event.data.category === "order" && notificationType.startsWith("merchant.order.")) || event.type === "order.created" || event.type === "order.status.changed") void load();
  }), [load]);

  async function transition(order: MerchantOrder, action: "accept" | "prepare" | "ready" | "reject" | "collected") {
    let reason: string | undefined;
    let pickupCode: string | undefined;
    if (action === "reject") {
      reason = window.prompt("Why are you rejecting this order?")?.trim();
      if (!reason) return;
    }
    if (action === "collected") {
      pickupCode = window.prompt("Ask the customer for the 6-digit pickup code shown in their app.")?.trim();
      if (!pickupCode) return;
      if (!/^\d{6}$/.test(pickupCode)) {
        notify("Enter the customer's 6-digit pickup code.");
        return;
      }
    }
    setBusyId(order.id);
    try {
      await api(`/v1/merchant/orders/${order.id}/${action}`, {
        method: "POST",
        body: JSON.stringify({ ...(reason ? { reason } : {}), ...(pickupCode ? { pickupCode } : {}) })
      });
      notify(`Order ${order.orderNumber} updated.`);
      await load();
      if (action === "ready") setSelectedId(order.id);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the order.");
    } finally {
      setBusyId(null);
    }
  }

  const visibleOrders = orders.filter((order) => !search.trim() || order.orderNumber.toLowerCase().includes(search.trim().toLowerCase()));

  if (selectedId) {
    return <OrderDetail orderId={selectedId} onBack={() => setSelectedId(null)} notify={notify} />;
  }

  return (
    <>
      <section className="panel">
        <div className="panel-head">
          <div><p className="eyebrow">FULFILMENT</p><h2>{total} orders</h2></div>
          <div className="toolbar-inline">
            <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search order number" />
            <button className="ghost" onClick={() => void load()}>Refresh</button>
          </div>
        </div>
    {loading ? <p className="muted">Loading orders…</p> : error ? <p className="form-error">{error}</p> : visibleOrders.length === 0 ? <div className="empty"><h3>No orders here</h3><p>The queue is clear for this filter.</p></div> : <div className="order-list">
      {visibleOrders.map((order) => <article key={order.id} className="order-card">
        <div className="order-head">
          <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
            <ProfileAvatar name={order.customerName ?? null} url={order.customerAvatarUrl ?? null} size={34} />
            <div><strong>{order.customerName?.trim() || "Customer"}</strong><p>{order.orderNumber} · {new Date(order.createdAt).toLocaleString()}</p></div>
          </div>
          <div className="order-total"><strong>{money(order.totalMinor, order.currency)}</strong><span className={`status-text ${order.status.toLowerCase()}`}>{order.status.replaceAll("_", " ")}</span></div>
        </div>
        <div className="order-meta">
          <span className={`fulfillment-badge ${order.orderType}`}>
            {order.orderType === "table" ? `Table service · ${order.tableReference}` : order.orderType === "pickup" ? "Pickup" : "Delivery"}
          </span>
          <span>{order.orderType === "delivery" ? order.deliveryAddress ?? "Address unavailable" : order.pickupLocationName ?? "Store counter"}</span>
          <span>{order.paymentStatus.replaceAll("_", " ")}</span>
          {order.deliveryEstimateMinutes ? <span>~{order.deliveryEstimateMinutes} min</span> : null}
        </div>
        <div className="order-preview-items" aria-label={`${order.itemCount} ordered items`}>
          {order.previewItems.slice(0, 3).map((item, index) => (
            <div className="order-preview-item" key={`${order.id}-${index}`}>
              <OrderProductThumb imageUrl={item.imageUrl} name={item.name} size={34} />
              <span>{item.quantity} × {item.name}</span>
            </div>
          ))}
          {order.itemCount > order.previewItems.length ? <small>and {order.itemCount - order.previewItems.length} more</small> : null}
        </div>
        <div className="order-actions">
          <button className="ghost" onClick={() => setSelectedId(order.id)}>{order.status === "READY_FOR_PICKUP" && order.fulfillmentType === "delivery" ? "Choose courier" : "View"}</button>
          {["PENDING_CONFIRMATION", "AWAITING_PAYMENT", "CONFIRMED"].includes(order.status) ? <button disabled={busyId === order.id} onClick={() => void transition(order, "accept")}>Accept</button> : null}
          {order.status === "ACCEPTED_BY_MERCHANT" ? <button disabled={busyId === order.id} onClick={() => void transition(order, "prepare")}>Start preparing</button> : null}
          {order.status === "PREPARING" ? <button disabled={busyId === order.id} onClick={() => void transition(order, "ready")}>Mark ready</button> : null}
          {order.status === "READY_FOR_PICKUP" && order.fulfillmentType === "pickup" ? <button disabled={busyId === order.id} onClick={() => void transition(order, "collected")}>Confirm pickup</button> : null}
          {!["DELIVERED", "CANCELLED", "REFUNDED", "REFUND_PENDING", "FAILED", "PICKED_UP", "IN_TRANSIT"].includes(order.status) ? <button className="danger" disabled={busyId === order.id} onClick={() => void transition(order, "reject")}>Reject</button> : null}
        </div>
      </article>)}
        </div>}
      </section>
    </>
  );
}

function OrderDetail({ orderId, onBack, notify }: { orderId: string; onBack: () => void; notify: (message: string) => void }) {
  const [detail, setDetail] = useState<MerchantOrderDetail | null>(null);
  const [couriers, setCouriers] = useState<CourierSelection | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [courierBusy, setCourierBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const readyForPickupCollection = detail?.status === "READY_FOR_PICKUP" && detail.fulfillmentType === "pickup";
  const readyForCourier = detail?.status === "READY_FOR_PICKUP" && detail.fulfillmentType === "delivery" && !detail.delivery?.courier;

  const loadCouriers = useCallback(async () => {
    try {
      setCouriers(await api<CourierSelection>(`/v1/orders/${orderId}/couriers`));
    } catch {
      setCouriers(null);
    }
  }, [orderId]);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const fetched = (await api(`/v1/merchant/orders/${orderId}`)) as MerchantOrderDetail;
      setDetail(fetched);
      setError(null);
      if (fetched.status === "READY_FOR_PICKUP" && fetched.fulfillmentType === "delivery" && !fetched.delivery?.courier) {
        await loadCouriers();
      } else {
        setCouriers(null);
      }
    } catch (cause) {
      if (!quiet) setError(cause instanceof Error ? cause.message : "Could not load the order.");
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [orderId, loadCouriers]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    return subscribeRealtime((event) => {
      const notificationType = String(event.data.notificationType ?? "");
      const eventOrderId = String(event.data.orderId ?? "");
      if (event.type === "connection.open" || eventOrderId === orderId && (
        event.type === "order.created" || event.type === "order.status.changed" ||
        event.type === "notification.created" && notificationType.startsWith("merchant.order.")
      )) void load(true);
    });
  }, [orderId, load]);

  useEffect(() => {
    if (!couriers?.pendingRequest) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [couriers?.pendingRequest]);

  async function requestCourier(courier: AvailableCourier) {
    setCourierBusy(true);
    try {
      await api(`/v1/orders/${orderId}/courier-requests`, {
        method: "POST",
        body: JSON.stringify({ courierId: courier.courierId })
      });
      notify(`Request sent to ${courier.displayName ?? "the courier"}. They can accept or decline.`);
      setNow(Date.now());
      await load(true);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not request the courier.");
    } finally {
      setCourierBusy(false);
    }
  }

  async function manualRefresh() {
    setRefreshing(true);
    await load(true);
    setRefreshing(false);
  }

  async function markCollected() {
    const pickupCode = window.prompt("Ask the customer for the 6-digit pickup code shown in their app.")?.trim();
    if (!pickupCode) return;
    if (!/^\d{6}$/.test(pickupCode)) {
      notify("Enter the customer's 6-digit pickup code.");
      return;
    }
    setCourierBusy(true);
    try {
      await api(`/v1/merchant/orders/${orderId}/collected`, {
        method: "POST",
        body: JSON.stringify({ pickupCode })
      });
      notify("Pickup order marked collected.");
      await load(true);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not complete this pickup.");
    } finally {
      setCourierBusy(false);
    }
  }

  const pending = couriers?.pendingRequest ?? null;
  const pendingSeconds = pending ? Math.max(0, Math.ceil((new Date(pending.expiresAt).getTime() - now) / 1000)) : 0;

  if (loading) {
    return <section className="panel empty"><p className="muted">Loading order…</p></section>;
  }

  if (error || !detail) {
    return <section className="panel empty">
      <h2>Order unavailable</h2>
      <p>{error ?? "The order could not be loaded."}</p>
      <div className="detail-topbar">
        <button className="ghost" onClick={onBack}>← Back to orders</button>
        <button onClick={() => void load()}>Try again</button>
      </div>
    </section>;
  }

  return <section className="panel stack order-detail">
    <div className="detail-topbar">
      <button className="ghost" onClick={onBack}>← Back to orders</button>
      <button className="ghost" disabled={refreshing} onClick={() => void manualRefresh()}>{refreshing ? "Refreshing…" : "Refresh"}</button>
    </div>

    <div className="detail-heading">
      <div>
        <p className="eyebrow">ORDER {detail.orderNumber}</p>
        <h2>{readyForCourier ? "Choose a courier" : readyForPickupCollection ? "Ready for customer pickup" : "Order detail"}</h2>
        <p className="muted">{new Date(detail.createdAt).toLocaleString()} · {detail.fulfillmentType.replaceAll("_", " ")} · {detail.paymentStatus.replaceAll("_", " ")}</p>
      </div>
      <span className={`status-pill ${detail.status === "READY_FOR_PICKUP" ? "active" : ""}`}>{detail.status.replaceAll("_", " ")}</span>
    </div>

    {readyForPickupCollection ? <div className="flag-row">
      <div><strong>{detail.pickupLocation?.name ?? "Store pickup"}</strong><small className="block">Confirm collection only after handing the order to the customer.</small></div>
      <button disabled={courierBusy} onClick={() => void markCollected()}>{courierBusy ? "Saving…" : "Confirm pickup"}</button>
    </div> : null}

    {readyForCourier ? <section className="courier-panel">
      <div className="panel-head">
        <div>
          <p className="eyebrow">DISPATCH</p>
          <h3>Nearby couriers</h3>
          <p className="muted">Live availability within your delivery radius. Refreshes automatically every 15 seconds.</p>
        </div>
      </div>
      {pending ? (
        <div className="pending-card">
          <span className="courier-avatar">{(pending.displayName ?? "C").trim().charAt(0).toUpperCase()}</span>
          <div>
            <strong>Waiting for {pending.displayName ?? "the courier"} to respond</strong>
            <p className="muted">{pendingSeconds > 0 ? `${pendingSeconds}s left. If they ignore it, the request expires and the order opens for another courier.` : "The request is expiring now. A fresh list will appear shortly."}</p>
          </div>
        </div>
      ) : couriers && couriers.items.length > 0 ? <div className="courier-grid">
        {couriers.items.map((courier) => {
          const name = courier.displayName ?? "Courier";
          const distanceKm = (courier.distanceToPickupMeters / 1000).toFixed(1);
          return <article className="courier-card" key={courier.courierId}>
            <div className="courier-identity">
              <span className="courier-avatar">{name.trim().charAt(0).toUpperCase()}</span>
              <div>
                <strong>{name}</strong>
                <small className="block">{courier.vehicleType?.replaceAll("_", " ") ?? "Courier"} · ★ {courier.rating.toFixed(1)} · {courier.completedDeliveries} deliveries</small>
              </div>
            </div>
            <div className="courier-metrics">
              <span><strong>{distanceKm} km</strong><small>away</small></span>
              <span><strong>~{courier.estimatedPickupMinutes} min</strong><small>to pickup</small></span>
            </div>
            <button disabled={courierBusy} onClick={() => void requestCourier(courier)}>{courierBusy ? "Sending…" : "Ask to deliver"}</button>
          </article>;
        })}
      </div> : <div className="empty compact">
        <h3>No courier is online nearby</h3>
        <p>Couriers show up here when they go online within 8 km of the store. Keep this page open — it checks again automatically.</p>
        <button className="ghost" onClick={() => void manualRefresh()}>Check again</button>
      </div>}
    </section> : null}

    <div className="order-meta">
      <span>Status</span><span>{detail.status.replaceAll("_", " ")}</span>
      <span>Payment</span><span>{detail.paymentStatus.replaceAll("_", " ")}</span>
      <span>Fulfillment</span><span>{detail.fulfillmentType}</span>
      <span>Order source</span><span>{(detail.checkoutChannel ?? "app").replaceAll("_", " ")}</span>
      {detail.tableReference ? <><span>Table</span><span>{detail.tableReference}</span></> : null}
      {detail.pickupLocation ? <><span>Pickup location</span><span>{detail.pickupLocation.name}{detail.pickupLocation.addressLine ? ` · ${detail.pickupLocation.addressLine}` : ""}</span></> : null}
      <span>Delivery estimate</span><span>{detail.deliveryEstimateMinutes ? `~${detail.deliveryEstimateMinutes} min` : "—"}</span>
      <span>Scheduled</span><span>{detail.scheduledFor ? new Date(detail.scheduledFor).toLocaleString() : "—"}</span>
    </div>

    {detail.fulfillmentType === "delivery" && <OrderDeliveryMap orderId={detail.id} />}

    {detail.customer ? <section className="panel">
      <div className="panel-head"><div><p className="eyebrow">CUSTOMER</p><h2>Customer & delivery</h2></div></div>
      <div className="flag-row">
        <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
          <ProfileAvatar name={detail.customer.displayName} url={detail.customer.avatarUrl} size={44} />
          <div>
            <strong>{detail.customer.displayName?.trim() || "Customer"}</strong>
            <small className="block">
              {detail.customer.phoneE164 ? <a href={`tel:${detail.customer.phoneE164}`}>{detail.customer.phoneE164}</a> : "No phone on file"}
            </small>
            <small className="block">
              {detail.customer.ratingCount > 0 ? `★ ${detail.customer.ratingAverage.toFixed(1)} (${detail.customer.ratingCount} reviews)` : "No customer rating yet"}
            </small>
          </div>
        </div>
        <div style={{ textAlign: "right" }}>
          <strong>{detail.customer.orderHistory.totalOrders} orders here</strong>
          <small className="block">{detail.customer.orderHistory.completedOrders} delivered · {detail.customer.orderHistory.cancelledOrders} cancelled</small>
          <small className="block">{detail.customer.orderHistory.lastOrderAt ? `Last order ${new Date(detail.customer.orderHistory.lastOrderAt).toLocaleDateString()}` : "First order with you"}</small>
        </div>
      </div>
      <div className="order-meta">
        <span>Delivery address</span>
        <span>
          {[snapshotText(detail.deliveryAddress, "addressLine"), snapshotText(detail.deliveryAddress, "recipientName")].filter(Boolean).join(" · ") || "—"}
        </span>
        <span>Delivery pin</span>
        <span>
          {snapshotText(detail.deliveryAddress, "latitude") && snapshotText(detail.deliveryAddress, "longitude") ? (
            <a
              href={`https://www.google.com/maps?q=${snapshotText(detail.deliveryAddress, "latitude")},${snapshotText(detail.deliveryAddress, "longitude")}`}
              target="_blank"
              rel="noreferrer"
            >
              {`${snapshotText(detail.deliveryAddress, "latitude")}, ${snapshotText(detail.deliveryAddress, "longitude")} · Open in maps`}
            </a>
          ) : "—"}
        </span>
        <span>Delivery instructions</span>
        <span>{detail.deliveryInstructions || snapshotText(detail.deliveryAddress, "deliveryInstructions") || "—"}</span>
        <span>First order</span>
        <span>{detail.customer.orderHistory.firstOrderAt ? new Date(detail.customer.orderHistory.firstOrderAt).toLocaleDateString() : "—"}</span>
      </div>
      {detail.customer.recentOrders.length > 0 ? <div className="stack" style={{ marginTop: 12 }}>
        <p className="eyebrow">RECENT ORDERS AT THIS STORE</p>
        {detail.customer.recentOrders.map((recent) => (
          <div className="flag-row" key={recent.id}>
            <div><strong>{recent.orderNumber}</strong><small className="block">{new Date(recent.createdAt).toLocaleString()} · {recent.status.replaceAll("_", " ")}</small></div>
            <span>{money(recent.totalMinor, recent.currency)}</span>
          </div>
        ))}
      </div> : null}
    </section> : null}

    <div className="metric-grid">
      <article className="metric"><span>Items subtotal</span><strong>{money(detail.totals.itemsSubtotalMinor, detail.totals.currency)}</strong></article>
      <article className="metric"><span>Delivery fee</span><strong>{money(detail.totals.deliveryFeeMinor, detail.totals.currency)}</strong></article>
      <article className="metric"><span>Service fee</span><strong>{money(detail.totals.serviceFeeMinor, detail.totals.currency)}</strong></article>
      <article className="metric"><span>Discount</span><strong>{money(detail.totals.discountMinor, detail.totals.currency)}</strong></article>
      <article className="metric"><span>Tax</span><strong>{money(detail.totals.taxMinor, detail.totals.currency)}</strong></article>
      <article className="metric"><span>Tip</span><strong>{money(detail.totals.tipMinor, detail.totals.currency)}</strong></article>
      <article className="metric accent"><span>Total</span><strong>{money(detail.totals.totalMinor, detail.totals.currency)}</strong></article>
    </div>

    <section className="panel">
      <div className="panel-head"><div><p className="eyebrow">ITEMS</p><h2>Line items</h2></div></div>
      <div className="stack">
        {(detail.items ?? []).length === 0 ? <p className="muted">No line items recorded.</p> : (detail.items ?? []).map((item) => (
          <div className="flag-row" key={`${item.displayName}-${item.quantity}`}>
          <div className="order-detail-line">
            <OrderProductThumb imageUrl={item.imageUrl} name={item.displayName} size={52} />
            <div><strong>{item.displayName}</strong><small className="block">×{item.quantity} · {money(item.unitPriceMinor, detail.totals.currency)} each</small>
              {formatOrderOptions(item.options) ? <small className="block">{formatOrderOptions(item.options)}</small> : null}
            </div>
          </div>
            <span>{money(item.lineTotalMinor, detail.totals.currency)}</span>
          </div>
        ))}
      </div>
    </section>

    <section className="panel">
      <div className="panel-head"><div><p className="eyebrow">{detail.fulfillmentType === "pickup" ? "PICKUP" : "DELIVERY"}</p><h2>{detail.fulfillmentType === "pickup" ? "Store collection" : "Courier & handoff"}</h2></div></div>
      <div className="order-meta">
        <span>Assignment</span><span>{detail.delivery?.status ? detail.delivery.status.replaceAll("_", " ") : "—"}</span>
        <span>Courier</span><span>{detail.delivery?.courier ? [
          detail.delivery.courier.displayName ?? "Unknown",
          detail.delivery.courier.phoneE164,
          detail.delivery.courier.vehicleType?.replaceAll("_", " "),
          detail.delivery.courier.rating ? `★ ${detail.delivery.courier.rating.toFixed(1)}` : null
        ].filter(Boolean).join(" · ") : "—"}</span>
        <span>Picked up</span><span>{detail.delivery?.pickedUpAt ? new Date(detail.delivery.pickedUpAt).toLocaleString() : "—"}</span>
        <span>Delivered</span><span>{detail.delivery?.deliveredAt ? new Date(detail.delivery.deliveredAt).toLocaleString() : "—"}</span>
      </div>
    </section>

    <section className="panel">
      <div className="panel-head"><div><p className="eyebrow">HISTORY</p><h2>Order timeline</h2></div></div>
      <div className="stack">
        {(detail.timeline ?? []).length === 0 ? <p className="muted">No status events recorded yet.</p> : (detail.timeline ?? []).map((event) => (
          <div className="flag-row" key={event.id}>
            <div><strong>{event.toStatus.replaceAll("_", " ")}</strong><small className="block">{event.fromStatus ? `from ${event.fromStatus.replaceAll("_", " ")}` : "initial"}</small><small className="block">{new Date(event.createdAt).toLocaleString()}</small></div>
          </div>
        ))}
      </div>
    </section>

    <OrderChatPanel orderId={orderId} notify={notify} />

    {detail.status === "DELIVERED" ? <OrderReviewPanel orderId={orderId} notify={notify} /> : null}
  </section>;
}

function StarPicker({ value, onChange }: { value: number; onChange?: (value: number) => void }) {
  return <div style={{ display: "flex", gap: 2 }}>
    {[1, 2, 3, 4, 5].map((star) => (
      <button
        key={star}
        type="button"
        aria-label={`${star} star${star === 1 ? "" : "s"}`}
        disabled={!onChange}
        onClick={() => onChange?.(star)}
        style={{
          background: "transparent",
          border: 0,
          padding: 0,
          lineHeight: 1,
          fontSize: "1.5rem",
          cursor: onChange ? "pointer" : "default",
          color: value >= star ? "#E8613D" : "#c9cfc8"
        }}
      >★</button>
    ))}
  </div>;
}

function roleLabel(role: string | null | undefined): string {
  switch (role) {
    case "customer": return "Customer";
    case "courier": return "Courier";
    case "merchant": return "Merchant";
    default: return (role ?? "Participant").replaceAll("_", " ");
  }
}

function snapshotText(snapshot: Record<string, unknown>, key: string): string | null {
  const value = snapshot[key];
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text.length > 0 ? text : null;
}

function apiAssetUrl(value: string | null | undefined): string | null {
  const raw = value?.trim();
  if (!raw) return null;
  if (raw.startsWith("/")) return new URL(raw, apiBaseUrl().replace(/\/api\/?$/, "")).toString();
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function OrderProductThumb({ imageUrl, name, size }: { imageUrl: string | null; name: string; size: number }) {
  const src = apiAssetUrl(imageUrl);
  return src ? <img src={src} alt={name} width={size} height={size} loading="lazy" className="order-product-thumb" />
    : <span className="order-product-thumb placeholder" style={{ width: size, height: size }} aria-label={`${name} photo unavailable`}><span aria-hidden="true">▧</span></span>;
}

function formatOrderOptions(value: unknown): string {
  let options: unknown = value;
  if (typeof options === "string") {
    try { options = JSON.parse(options) as unknown; } catch { return ""; }
  }
  if (!Array.isArray(options)) return "";
  return options.map((entry) => {
    if (!entry || typeof entry !== "object") return "";
    const option = entry as Record<string, unknown>;
    const name = typeof option.displayName === "string" ? option.displayName : typeof option.name === "string" ? option.name : "";
    const delta = Number(option.priceDeltaMinor ?? option.price_delta_minor ?? 0);
    return name ? `${name}${delta > 0 ? ` (+${money(delta)})` : ""}` : "";
  }).filter(Boolean).join(" · ");
}

function ProfileAvatar({ name, url, size = 40 }: { name: string | null; url: string | null; size?: number }) {
  const initial = (name ?? "").trim().charAt(0).toUpperCase() || "?";
  const raw = url?.trim();
  // Profile photos are stored as server-relative paths; the portal talks to a different origin.
  const trimmed = apiAssetUrl(raw);
  const style: React.CSSProperties = {
    width: size,
    height: size,
    borderRadius: "50%",
    display: "grid",
    placeItems: "center",
    background: "#3b4a40",
    color: "#fff",
    fontWeight: 800,
    fontSize: size * 0.38,
    flex: "0 0 auto",
    backgroundSize: "cover",
    backgroundPosition: "center",
    ...(trimmed ? { backgroundImage: `url(${trimmed})`, color: "transparent" } : {})
  };
  return <span style={style}>{trimmed ? null : initial}</span>;
}

type SelfProfile = { displayName: string | null; avatarUrl: string | null; phoneE164: string | null };

/** Downscale in the browser so uploads stay small, fast and within server limits. */
async function prepareAvatarUpload(file: File) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error("Choose a JPEG, PNG, or WebP image.");
  }
  if (file.size > 8 * 1024 * 1024) throw new Error("Choose a photo smaller than 8 MB.");
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width < 64 || bitmap.height < 64) throw new Error("Choose an image at least 64×64 pixels.");
    const scale = Math.min(1, 512 / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser cannot process images.");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.86));
    if (!blob) throw new Error("Could not prepare that photo.");
    if (blob.size > 2 * 1024 * 1024) throw new Error("The processed photo is too large. Try a smaller image.");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let index = 0; index < bytes.length; index += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    }
    return { fileName: "profile-photo.jpg", contentType: "image/jpeg", dataBase64: btoa(binary) };
  } finally {
    bitmap.close();
  }
}

/** Product photos are re-encoded on the server; this only trims upload bandwidth. */
async function prepareProductImageUpload(file: File) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error("Choose a JPEG, PNG, or WebP image.");
  }
  if (file.size > 8 * 1024 * 1024) throw new Error("Choose a photo smaller than 8 MB.");
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width < 64 || bitmap.height < 64) throw new Error("Choose an image at least 64×64 pixels.");
    const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser cannot process images.");
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
    if (!blob) throw new Error("Could not prepare that photo.");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let index = 0; index < bytes.length; index += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    }
    return { fileName: "product-photo.jpg", contentType: "image/jpeg", dataBase64: btoa(binary) };
  } finally {
    bitmap.close();
  }
}

function AccountPhoto({ name, notify, size = 34 }: { name: string | null; notify: (message: string) => void; size?: number }) {
  const [profile, setProfile] = useState<SelfProfile | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void api<SelfProfile>("/v1/users/me")
      .then((loaded) => setProfile({ displayName: loaded.displayName, avatarUrl: loaded.avatarUrl, phoneE164: loaded.phoneE164 }))
      .catch(() => undefined);
  }, []);

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      const payload = await prepareAvatarUpload(file);
      const updated = await api<SelfProfile>("/v1/users/me/avatar", { method: "POST", body: JSON.stringify(payload) });
      setProfile(updated);
      notify("Profile photo updated.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the profile photo.");
    } finally {
      setBusy(false);
      setOpen(false);
      if (input.current) input.current.value = "";
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      const updated = await api<SelfProfile>("/v1/users/me/avatar", { method: "DELETE" });
      setProfile(updated);
      notify("Profile photo removed.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not remove the profile photo.");
    } finally {
      setBusy(false);
      setOpen(false);
    }
  };

  return <div style={{ position: "relative" }}>
    <button
      type="button"
      onClick={() => setOpen((value) => !value)}
      disabled={busy}
      aria-label="Profile photo options"
      aria-expanded={open}
      style={{ background: "none", border: 0, padding: 0, cursor: busy ? "progress" : "pointer", display: "grid" }}
    >
      <ProfileAvatar name={profile?.displayName ?? name} url={profile?.avatarUrl ?? null} size={size} />
    </button>
    <input
      ref={input}
      type="file"
      accept="image/jpeg,image/png,image/webp"
      hidden
      onChange={(event) => void upload(event.target.files?.[0])}
    />
    {open ? <div className="panel" style={{ position: "absolute", right: 0, top: "calc(100% + .5rem)", zIndex: 40, display: "grid", gap: ".3rem", padding: ".45rem", minWidth: 180 }}>
      <button className="ghost" disabled={busy} onClick={() => input.current?.click()}>
        {profile?.avatarUrl ? "Replace photo" : "Add photo"}
      </button>
      {profile?.avatarUrl ? <button className="ghost" disabled={busy} onClick={() => void remove()}>Remove photo</button> : null}
    </div> : null}
  </div>;
}

function OrderReviewPanel({ orderId, notify }: { orderId: string; notify: (message: string) => void }) {
  const [context, setContext] = useState<OrderReviewContext | null>(null);
  const [ratings, setRatings] = useState<Record<string, number>>({});
  const [comments, setComments] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setContext(await api<OrderReviewContext>(`/v1/reviews/order/${orderId}`));
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load reviews.");
    }
  }, [orderId]);

  useEffect(() => { void load(); }, [load]);

  const pendingTargets = (context?.targets ?? []).filter((target) => target.canReview);

  async function submit() {
    const selected = pendingTargets.filter((target) => (ratings[target.subjectType] ?? 0) > 0);
    if (selected.length === 0) {
      setError("Select a star rating before submitting.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      for (const target of selected) {
        await api("/v1/reviews", {
          method: "POST",
          body: JSON.stringify({
            orderId,
            subjectType: target.subjectType,
            rating: ratings[target.subjectType],
            comment: comments[target.subjectType]?.trim() || null
          })
        });
      }
      notify("Thanks! Your review was submitted.");
      setRatings({});
      setComments({});
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not submit the review.");
    } finally {
      setBusy(false);
    }
  }

  if (!context) {
    return error ? <section className="panel"><p className="form-error">{error}</p></section> : null;
  }

  return <section className="panel">
    <div className="panel-head">
      <div>
        <p className="eyebrow">REVIEWS</p>
        <h2>Rate the customer & courier</h2>
        <p className="muted">Your feedback is visible to the delivery network.</p>
      </div>
    </div>
    {pendingTargets.length === 0 ? <p className="muted">You have reviewed everyone on this order.</p> : <div className="stack">
      {context.targets.map((target) => (
        <div className="flag-row" key={target.subjectType}>
          <div style={{ flex: 1 }}>
            <div style={{ display: "flex", alignItems: "center", gap: ".6rem" }}>
              <ProfileAvatar name={target.name} url={target.avatarUrl} size={36} />
              <div>
                <strong>{target.name ?? roleLabel(target.subjectType)}</strong>
                <small className="block">{roleLabel(target.subjectType)}{target.ratingCount > 0 ? ` · ★ ${target.ratingAverage.toFixed(1)} (${target.ratingCount})` : ""}</small>
              </div>
            </div>
            {target.canReview ? <div className="stack" style={{ marginTop: ".5rem" }}>
              <StarPicker value={ratings[target.subjectType] ?? 0} onChange={(value) => setRatings((prev) => ({ ...prev, [target.subjectType]: value }))} />
              <textarea
                rows={2}
                placeholder="Comment (optional)"
                value={comments[target.subjectType] ?? ""}
                onChange={(event) => setComments((prev) => ({ ...prev, [target.subjectType]: event.target.value }))}
              />
            </div> : target.reviewId ? <small className="block" style={{ marginTop: ".35rem" }}>Reviewed ★ {target.rating}{target.comment ? ` · "${target.comment}"` : ""}</small> : null}
          </div>
        </div>
      ))}
      <div className="toolbar-inline">
        <button disabled={busy} onClick={() => void submit()}>{busy ? "Submitting…" : "Submit review"}</button>
      </div>
      {error ? <p className="form-error">{error}</p> : null}
    </div>}
  </section>;
}

function OrderChatPanel({ orderId, notify }: { orderId: string; notify: (message: string) => void }) {
  const [open, setOpen] = useState(false);
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const currentUserId = useMemo(() => loadSession()?.user.id ?? null, []);

  const loadMessages = useCallback(async () => {
    const id = conversation?.id;
    if (!id) return;
    try {
      const result = await api<{ items: ChatMessage[] }>(`/v1/conversations/${id}/messages?limit=100`);
      setMessages(result.items);
      void api(`/v1/conversations/${id}/read`, { method: "POST" }).catch(() => undefined);
    } catch {
      // Keep the last messages when a poll fails.
    }
  }, [conversation?.id]);

  const openChat = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await api<Conversation>(`/v1/conversations/orders/${orderId}?channel=merchant`, { method: "POST" });
      setConversation(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not open the conversation.");
    } finally {
      setBusy(false);
    }
  }, [orderId]);

  useEffect(() => {
    if (open && !conversation && !busy) void openChat();
  }, [open, conversation, busy, openChat]);

  useEffect(() => {
    if (!conversation) return;
    void loadMessages();
    return subscribeRealtime((event) => {
      if (event.type === "connection.open" || (event.type === "message.new" || event.type === "message.read") && event.data.conversationId === conversation.id) void loadMessages();
    });
  }, [conversation, loadMessages]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length]);

  async function send() {
    const id = conversation?.id;
    const body = draft.trim();
    if (!id || !body || busy) return;
    setBusy(true);
    try {
      await api(`/v1/conversations/${id}/messages`, { method: "POST", body: JSON.stringify({ body }) });
      setDraft("");
      await loadMessages();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not send the message.");
    } finally {
      setBusy(false);
    }
  }

  const customer = conversation?.context?.customer ?? null;
  const customerMember = conversation?.members.find((member) => member.role === "customer") ?? null;
  const memberName = (userId: string) => conversation?.members.find((member) => member.userId === userId)?.displayName ?? null;
  const memberAvatar = (userId: string) => conversation?.members.find((member) => member.userId === userId)?.avatarUrl ?? null;

  return <section className="panel">
    <div className="panel-head">
      <div>
        <p className="eyebrow">MESSAGES</p>
        <h2>Customer conversation</h2>
        <p className="muted">Chat about substitutions, handoff and delivery updates.</p>
      </div>
      <button className="ghost" onClick={() => setOpen((value) => !value)}>{open ? "Close chat" : "Open chat"}</button>
    </div>
    {open ? <div className="stack">
      {error ? <p className="form-error">{error}</p> : null}
      {customer || customerMember ? <div className="pending-card">
        <ProfileAvatar name={customer?.name ?? customerMember?.displayName ?? null} url={customer?.avatarUrl ?? customerMember?.avatarUrl ?? null} />
        <div>
          <strong>{customer?.name ?? customerMember?.displayName ?? "Customer"}</strong>
          <small className="block">
            Customer
            {(customer?.ratingCount ?? customerMember?.ratingCount ?? 0) > 0 ? ` · ★ ${(customer?.ratingAverage ?? customerMember?.ratingAverage ?? 0).toFixed(1)} (${customer?.ratingCount ?? customerMember?.ratingCount})` : ""}
            {customerMember?.phoneE164 ? ` · ${customerMember.phoneE164}` : ""}
          </small>
        </div>
      </div> : null}
      {!conversation ? <p className="muted">{busy ? "Connecting…" : "Chat is unavailable right now."}</p> : <>
        <div className="stack" style={{ maxHeight: 360, overflowY: "auto", paddingRight: 4 }}>
          {messages.length === 0 ? <p className="muted">No messages yet. Say hello to the customer.</p> : messages.map((message) => {
            const mine = message.senderUserId === currentUserId;
            return <div key={message.id} style={{ display: "flex", gap: ".5rem", alignItems: "flex-start", justifyContent: mine ? "flex-end" : "flex-start" }}>
              {!mine ? <ProfileAvatar name={memberName(message.senderUserId)} url={memberAvatar(message.senderUserId)} size={30} /> : null}
              <div style={{ maxWidth: "70%" }}>
                {!mine ? <small className="block" style={{ marginBottom: 2 }}>{memberName(message.senderUserId) ?? "Customer"}</small> : null}
                <div style={{
                  background: mine ? "#2F6B4F" : "#eef1ea",
                  color: mine ? "#fff" : "#20261F",
                  padding: ".55rem .8rem",
                  borderRadius: 12,
                  whiteSpace: "pre-wrap"
                }}>{message.body}</div>
                <small className="block" style={{ marginTop: 2, textAlign: mine ? "right" : "left" }}>{new Date(message.createdAt).toLocaleTimeString()}</small>
              </div>
              {mine ? <ProfileAvatar name={memberName(message.senderUserId)} url={memberAvatar(message.senderUserId)} size={30} /> : null}
            </div>;
          })}
          <div ref={bottomRef} />
        </div>
        <div style={{ display: "flex", gap: ".5rem", alignItems: "flex-end" }}>
          <textarea
            rows={2}
            placeholder="Write a message…"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void send();
              }
            }}
            style={{ flex: 1 }}
          />
          <button disabled={busy || draft.trim().length === 0} onClick={() => void send()}>{busy ? "Sending…" : "Send"}</button>
        </div>
      </>}
    </div> : null}
  </section>;
}

