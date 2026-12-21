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
import { ProfileAvatar, AccountPhoto } from "./profile-ui";
import { Orders } from "./orders";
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

