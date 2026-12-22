"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ApiError,
  api,
  loadSession,
  logout,
  type Session,
} from "../lib/api";
import { FloatingCategoryBar, type FloatingItem } from "./floating-bar";
import { BusinessNetwork } from "./business-network";
import { SocialStudio } from "./social-studio";
import { LiveMap } from "./live-map";
import { startRealtime } from "../lib/realtime";
import { AccountPhoto } from "./profile-ui";
import { Orders } from "./orders";
import { Login } from "./login";
import { MerchantRealtimeNav } from "./merchant-realtime-nav";
import { Overview } from "./overview";
import { Finance, Promotions, Settlements } from "./merchant-insights";
import { Sales } from "./sales";
import { Business } from "./business";
import { ControlCenter } from "./control-center";
import { Menu } from "./menu";

type Tab = "overview" | "live" | "orders" | "order-history" | "menu" | "promotions" | "business" | "sales" | "settlements" | "finance" | "network" | "social" | "inbox" | "control";
type NavGroup = "today" | "orders" | "store" | "money" | "community";

const NAV_GROUPS: FloatingItem[] = [
  { value: "today", label: "Today", icon: "overview" },
  { value: "orders", label: "Orders", icon: "orders" },
  { value: "store", label: "Store", icon: "menu" },
  { value: "money", label: "Money", icon: "finance" },
  { value: "community", label: "Community", icon: "business" },
];

const GROUP_TABS: Record<NavGroup, Tab[]> = {
  today: ["overview", "live"],
  orders: ["orders", "order-history"],
  store: ["menu", "promotions", "business"],
  money: ["sales", "settlements", "finance"],
  community: ["social", "network", "inbox"],
};

const TAB_ITEMS: Record<Tab, FloatingItem> = {
  overview: { value: "overview", label: "Overview", icon: "overview" },
  live: { value: "live", label: "Live map", icon: "live" },
  orders: { value: "orders", label: "Order board", icon: "orders" },
  "order-history": { value: "order-history", label: "Order history", icon: "delivered" },
  menu: { value: "menu", label: "Menu", icon: "menu" },
  promotions: { value: "promotions", label: "Campaigns", icon: "sales" },
  business: { value: "business", label: "Store profile", icon: "business" },
  sales: { value: "sales", label: "Sales", icon: "sales" },
  settlements: { value: "settlements", label: "Settlements", icon: "settlements" },
  finance: { value: "finance", label: "Finance", icon: "finance" },
  network: { value: "network", label: "Network", icon: "business" },
  social: { value: "social", label: "Social", icon: "business" },
  inbox: { value: "inbox", label: "Inbox", icon: "orders" },
  control: { value: "control", label: "Control center", icon: "control" },
};

function canViewTab(tab: Tab, permissions: string[], role: string): boolean {
  switch (tab) {
    case "overview":
    case "live":
    case "orders":
    case "order-history":
      return permissions.includes("orders:manage");
    case "menu":
    case "promotions":
      return permissions.includes("catalog:manage");
    case "business":
      return permissions.includes("settings:manage");
    case "sales":
    case "settlements":
    case "finance":
      return permissions.includes("finance:view");
    case "network":
      return permissions.includes("communication:manage");
    case "social":
    case "inbox":
      return permissions.includes("social:manage");
    case "control":
      return role === "owner" || role === "manager";
  }
}

const ORDER_FILTERS: FloatingItem[] = [
  { value: "", label: "All", icon: "all" },
  { value: "PENDING_CONFIRMATION", label: "New", icon: "new" },
  { value: "ACCEPTED_BY_MERCHANT", label: "Accepted", icon: "accepted" },
  { value: "PREPARING", label: "Preparing", icon: "preparing" },
  { value: "READY_FOR_PICKUP", label: "Ready", icon: "ready" },
  { value: "DELIVERED", label: "Delivered", icon: "delivered" }
];

function visibleTabs(group: NavGroup, permissions: string[], role: string): FloatingItem[] {
  return GROUP_TABS[group]
    .filter((tab) => canViewTab(tab, permissions, role))
    .map((tab) => TAB_ITEMS[tab]);
}

function groupForTab(tab: Tab): NavGroup | null {
  return (Object.keys(GROUP_TABS) as NavGroup[]).find((group) => GROUP_TABS[group].includes(tab)) ?? null;
}

import type { MerchantMe } from "./merchant-types";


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
  const permissions = me?.membership.permissions ?? [];
  const role = me?.membership.role ?? "staff";
  const navGroups = NAV_GROUPS.filter((group) => {
    const key = group.value as NavGroup;
    return visibleTabs(key, permissions, role).length > 0;
  });
  useEffect(() => {
    if (!me || canViewTab(tab, me.membership.permissions, me.membership.role)) return;
    const firstGroup = NAV_GROUPS.find((group) => visibleTabs(
      group.value as NavGroup,
      me.membership.permissions,
      me.membership.role,
    ).length > 0);
    const firstTab = firstGroup
      ? visibleTabs(firstGroup.value as NavGroup, me.membership.permissions, me.membership.role)[0]
      : undefined;
    if (firstTab) {
      setTab(firstTab.value as Tab);
      setOrderStatus("");
    }
  }, [me, tab]);
  const activeGroup = groupForTab(tab);
  const groupTabs = activeGroup ? visibleTabs(activeGroup, permissions, role) : [];
  const activateTab = (value: string) => {
    const next = value as Tab;
    setTab(next);
    setOrderStatus(next === "order-history" ? "DELIVERED" : "");
  };
  const activateGroup = (value: string) => {
    const nextTabs = visibleTabs(value as NavGroup, permissions, role);
    if (nextTabs[0]) activateTab(nextTabs[0].value);
  };
  const canManageControl = role === "owner" || role === "manager";

  return <div className="app-shell merchant-shell">
    <aside className="merchant-sidebar">
      <div className="brand"><span className="brand-mark">d</span><div><strong>delivery_app</strong><small>merchant</small></div></div>
      <div className="merchant-sidebar-account">
        <AccountPhoto name={session.user.displayName} notify={setToast} />
        <span><strong>{me?.merchant.displayName ?? session.user.displayName ?? session.user.phoneE164}</strong><small>{role}</small></span>
      </div>
    </aside>
    <MerchantRealtimeNav
      items={navGroups}
      value={activeGroup ?? ""}
      onChange={activateGroup}
      label="Merchant sections"
      onNewOrder={() => setToast("New order received")}
      onOrderChange={() => void refresh()}
    />
    <main className="workspace">
      <header className="workspace-topbar">
        <div className="workspace-context">
          <span className="eyebrow">MERCHANT WORKSPACE</span>
          <strong>{me?.merchant.displayName ?? name}</strong>
        </div>
        <div className="workspace-user">
          <details className="workspace-account-menu">
            <summary aria-label="Account menu">
              <AccountPhoto name={session.user.displayName} notify={setToast} />
              <span className="workspace-user-text">
                <strong>{session.user.displayName ?? session.user.phoneE164}</strong>
                <small>{role}</small>
              </span>
            </summary>
            <div className="account-menu-popover">
              {canManageControl ? <button type="button" className="ghost" onClick={() => activateTab("control")}>Control center</button> : null}
              <a className="ghost" href="/supplier">Supplier portal</a>
              <a className="ghost" href="/ai-reviews">AI reviews</a>
              <button type="button" className="ghost" onClick={onSignOut}>Sign out</button>
            </div>
          </details>
        </div>
      </header>
      <header className="workspace-head">
        <div>
          <p className="eyebrow">{tab.toUpperCase()}</p>
          <h1>{tabTitle(tab, name)}</h1>
        </div>
        {me ? <div className={`status-pill ${me.merchant.status}`}>{me.merchant.status}</div> : null}
      </header>

      {groupTabs.length > 1 ? <div className="merchant-subtabs">
        <FloatingCategoryBar
          items={groupTabs}
          value={tab}
          onChange={activateTab}
          label={`${activeGroup ?? "Merchant"} sections`}
        />
      </div> : null}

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
      {me && (tab === "orders" || tab === "order-history") ? <Orders notify={setToast} status={tab === "order-history" ? "DELIVERED" : orderStatus} /> : null}
      {me && tab === "menu" ? <Menu me={me} reload={refresh} notify={setToast} /> : null}
      {me && tab === "promotions" ? <Promotions notify={setToast} /> : null}
      {me && tab === "sales" ? <Sales notify={setToast} /> : null}
      {me && tab === "settlements" ? <Settlements /> : null}
      {me && tab === "finance" ? <Finance /> : null}
      {me && tab === "business" ? <Business me={me} reload={refresh} notify={setToast} /> : null}
      {me && tab === "network" ? <BusinessNetwork merchantId={me.merchant.id} merchantName={me.merchant.displayName} merchantOwner={me.membership.role === "owner"} notify={setToast} /> : null}
      {me && (tab === "social" || tab === "inbox") ? <SocialStudio key={tab} initialTab={tab === "inbox" ? "inbox" : "publish"} merchantId={me.merchant.id} merchantName={me.merchant.displayName} notify={setToast} /> : null}
      {me && tab === "control" ? <ControlCenter me={me} notify={setToast} /> : null}
    </main>
    {toast ? <div className="toast">{toast}</div> : null}
  </div>;
}

function tabTitle(tab: Tab, name: string): string {
  switch (tab) {
    case "overview": return name;
    case "live": return "Live delivery map";
    case "orders": return "Order queue";
    case "order-history": return "Order history";
    case "menu": return "Menu & stock";
    case "promotions": return "Campaigns & discounts";
    case "sales": return "Sales & analytics";
    case "settlements": return "Settlement history";
    case "finance": return "Finance";
    case "business": return "Store & business";
    case "network": return "Business network";
    case "social": return "Social studio";
    case "inbox": return "Customer inbox";
    case "control": return "People, security & support";
  }
}

