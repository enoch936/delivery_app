"use client";

import { useCallback, useEffect, useState } from "react";
import { api, ensureFreshSession, logout, saveSession, type Session } from "../lib/api";
import { AccountPhoto } from "./account-photo";
import { Login, NoWorkspace } from "./admin-auth";
import { AdminRealtimeNav } from "./admin-realtime-nav";
import {
  STATUS_FILTERS, TABS, groupForTab, inputDate, queryRange, visibleNavGroups,
  type BusinessAccount, type DailyRow, type Dashboard, type Finance, type NavGroupId, type Tab
} from "./admin-types";
import { LiveOperationsPanel } from "./command-section";
import { FleetWorkspace } from "./fleet-workspace";
import { FloatingCategoryBar, FloatingDock } from "./floating-bar";
import {
  CodPanel, LedgerPanel, PayoutBatchesPanel, ReconciliationPanel, SettlementsPanel, SubscriptionsPanel
} from "./money-section";
import { OrdersPanel } from "./orders-section";
import { BookingsSection } from "./bookings-section";
import { ParcelsSection } from "./parcels-section";
import { Overview } from "./overview";
import { CouriersPanel, MerchantsPanel, UsersPanel } from "./people-section";
import { SocialModeration } from "./social-moderation";
import { SupportPanel } from "./support-section";
import { AuditPanel, ConfigPanel } from "./system-section";
import { CatalogCategoriesPanel } from "./catalog-categories-panel";

export default function AdminHome() {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [businessMembership, setBusinessMembership] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    void ensureFreshSession().then((next) => {
      if (!cancelled) {
        setSession(next);
        setReady(true);
      }
    });
    const onUpdated = (event: Event) => {
      const next = (event as CustomEvent<Session>).detail;
      if (next) setSession(next);
    };
    const onExpired = () => {
      saveSession(null);
      setSession(null);
    };
    window.addEventListener("delivery:session-updated", onUpdated);
    window.addEventListener("delivery:session-expired", onExpired);
    return () => {
      cancelled = true;
      window.removeEventListener("delivery:session-updated", onUpdated);
      window.removeEventListener("delivery:session-expired", onExpired);
    };
  }, []);

  useEffect(() => {
    if (!session) {
      setBusinessMembership(null);
      return;
    }
    if (session.user.roles.some((role) => ["admin", "operations", "finance", "support"].includes(role))) {
      setBusinessMembership(false);
      return;
    }
    let cancelled = false;
    setBusinessMembership(null);
    void api<{ items: BusinessAccount[] }>("/v1/business/accounts")
      .then((result) => {
        if (!cancelled) setBusinessMembership(result.items.length > 0);
      })
      .catch(() => {
        if (!cancelled) setBusinessMembership(false);
      });
    return () => { cancelled = true; };
  }, [session]);

  if (!ready) return <div className="boot">Loading console…</div>;
  if (!session) return <Login onSignedIn={(next) => { saveSession(next); setSession(next); }} />;
  const staffAccess = session.user.roles.some((role) => ["admin", "operations", "finance", "support"].includes(role));
  if (!staffAccess && businessMembership) {
    return <FleetWorkspace session={session} onSignedOut={() => { saveSession(null); setSession(null); }} />;
  }
  if (businessMembership === null && !staffAccess) return <div className="boot">Checking business access…</div>;
  if (!staffAccess) return <NoWorkspace onSignedOut={() => { saveSession(null); setSession(null); }} />;
  return <Console session={session} onSignedOut={() => { saveSession(null); setSession(null); }} />;
}

function OverviewTab({ refreshKey, onError }: { refreshKey: number; onError: (message: string) => void }) {
  const [from, setFrom] = useState(inputDate(29));
  const [to, setTo] = useState(inputDate());
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [daily, setDaily] = useState<DailyRow[]>([]);
  const [finance, setFinance] = useState<Finance | null>(null);

  const load = useCallback(async () => {
    onError("");
    try {
      const range = queryRange(from, to);
      const [dash, days, fin] = await Promise.all([
        api<Dashboard>("/v1/admin/dashboard"),
        api<{ items: DailyRow[] }>(`/v1/admin/reports/daily?${range}`),
        api<Finance>(`/v1/admin/reports/finance?${range}`)
      ]);
      setDashboard(dash);
      setDaily(days.items);
      setFinance(fin);
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : "Could not load overview.");
    }
  }, [from, to, onError]);

  useEffect(() => { void load(); }, [load, refreshKey]);

  const maxDaily = Math.max(1, ...daily.map((day) => day.gmvMinor));
  return <Overview dashboard={dashboard} daily={daily} finance={finance} maxDaily={maxDaily} from={from} to={to} setFrom={setFrom} setTo={setTo} />;
}

function PlaceholderPanel({ title, body }: { title: string; body: string }) {
  return <section className="panel">
    <div className="panel-head"><div><p className="eyebrow">WORKSPACE</p><h2>{title}</h2></div></div>
    <p className="muted">{body}</p>
  </section>;
}

function Console({ session, onSignedOut }: { session: Session; onSignedOut: () => void }) {
  const [tab, setTab] = useState<Tab>("overview");
  const [groupSelection, setGroupSelection] = useState<Partial<Record<NavGroupId, Tab>>>({});
  const [statusFilter, setStatusFilter] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");

  const isAdmin = session.user.roles.includes("admin");
  const visibleGroups = visibleNavGroups(session.user.roles);
  const activeGroup = groupForTab(tab);
  const notify = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(""), 4000);
  }, []);
  const onError = useCallback((message: string) => setError(message), []);
  const refresh = useCallback(() => setRefreshKey((current) => current + 1), []);

  async function signOut() {
    await logout();
    onSignedOut();
  }

  return <div className="app-shell">
    <main className="workspace">
      <header className="workspace-topbar">
        <div className="brand"><span className="brand-mark">d</span><div><strong>delivery_app</strong><small>operations</small></div></div>
        <div className="workspace-user">
          <AccountPhoto name={session.user.displayName} />
          <div className="workspace-user-text">
            <strong>{session.user.displayName ?? session.user.phoneE164 ?? "Staff"}</strong>
            <small>{session.user.roles.join(", ") || "No assigned operator role"}</small>
          </div>
          {session.user.roles.some((role) => role === "admin" || role === "operations") ? <a className="ghost" href="/operator">Operator</a> : null}
          {session.user.roles.includes("admin") ? <a className="ghost" href="/integrations">Integrations</a> : null}
          {session.user.roles.some((role) => role === "admin" || role === "finance") ? <a className="ghost" href="/finance-overview">Finance overview</a> : null}
          {session.user.roles.some((role) => role === "admin" || role === "support" || role === "operations") ? <a className="ghost" href="/ai-reviews">AI reviews</a> : null}
          <button className="ghost" onClick={() => void signOut()}>Sign out</button>
        </div>
      </header>
      <header className="workspace-head">
        <div>
          <p className="eyebrow">{TABS.find(([key]) => key === tab)?.[1]}</p>
          <h1>{tab === "overview" ? "City pulse" : tab === "config" ? "System controls" : tab === "audit" ? "Audit trail" : TABS.find(([key]) => key === tab)?.[1]}</h1>
        </div>
        <button className="ghost" onClick={refresh}>Refresh</button>
      </header>
      {STATUS_FILTERS[tab] ? <div className="context-strip">
        <FloatingCategoryBar
          items={STATUS_FILTERS[tab] ?? []}
          value={statusFilter}
          onChange={setStatusFilter}
          label="Status filters"
        />
      </div> : null}
      {error && <p className="form-error">{error}</p>}

      {tab === "overview" && <OverviewTab refreshKey={refreshKey} onError={onError} />}
      {tab === "live" && <LiveOperationsPanel session={session} refreshKey={refreshKey} notify={notify} onError={onError} />}
      {tab === "dispatch" && <LiveOperationsPanel session={session} refreshKey={refreshKey} notify={notify} onError={onError} />}
      {tab === "orders" && <><BookingsSection /><ParcelsSection refreshKey={refreshKey} /><OrdersPanel statusFilter={statusFilter} refreshKey={refreshKey} onError={onError} /></>}
      {tab === "merchants" && <MerchantsPanel statusFilter={statusFilter} refreshKey={refreshKey} notify={notify} onError={onError} />}
      {tab === "couriers" && <CouriersPanel statusFilter={statusFilter} refreshKey={refreshKey} notify={notify} onError={onError} />}
      {tab === "users" && <UsersPanel refreshKey={refreshKey} notify={notify} onError={onError} />}
      {tab === "approvals" && <section className="panel-grid"><MerchantsPanel statusFilter="pending" refreshKey={refreshKey} notify={notify} onError={onError} /><CouriersPanel statusFilter="pending" refreshKey={refreshKey} notify={notify} onError={onError} /></section>}
      {tab === "settlements" && <SettlementsPanel statusFilter={statusFilter} refreshKey={refreshKey} notify={notify} onError={onError} />}
      {tab === "reconciliation" && <ReconciliationPanel refreshKey={refreshKey} notify={notify} onError={onError} />}
      {tab === "support" && <SupportPanel isAdmin={isAdmin} refreshKey={refreshKey} notify={notify} onError={onError} />}
      {tab === "social" && <SocialModeration notify={notify} />}
      {tab === "announcements" && <PlaceholderPanel title="Announcements" body="Announcements are not wired yet. Use Support for direct user replies until the announcements API is added." />}
      {tab === "offers" && <PlaceholderPanel title="Offers and banners" body="Offers, promotions, and banners are not wired in the admin web yet. This section is reserved so the navigation stays truthful." />}
      {tab === "campaigns" && <PlaceholderPanel title="Campaigns" body="Campaign controls are not wired in the admin web yet. Existing promotion APIs can be connected here next." />}
      {tab === "zones" && <ConfigPanel refreshKey={refreshKey} notify={notify} onError={onError} />}
      {tab === "config" && <ConfigPanel refreshKey={refreshKey} notify={notify} onError={onError} />}
      {tab === "categories" && <CatalogCategoriesPanel notify={notify} onError={onError} />}
      {tab === "payout-batches" && <PayoutBatchesPanel refreshKey={refreshKey} notify={notify} onError={onError} />}
      {tab === "cod" && <CodPanel refreshKey={refreshKey} notify={notify} onError={onError} />}
      {tab === "subscriptions" && <SubscriptionsPanel refreshKey={refreshKey} onError={onError} />}
      {tab === "ledger" && <LedgerPanel refreshKey={refreshKey} onError={onError} />}
      {tab === "audit" && <AuditPanel refreshKey={refreshKey} onError={onError} />}
    </main>

    <FloatingDock>
      <AdminRealtimeNav
        session={session}
        groups={visibleGroups}
        activeGroup={activeGroup}
        activeTab={tab}
        onGroupChange={(group) => {
          const entry = visibleGroups.find((item) => item.group.id === group);
          const remembered = groupSelection[group];
          const next = remembered && entry?.items.some((item) => item.value === remembered)
            ? remembered
            : entry?.items[0]?.value as Tab | undefined;
          if (next) { setTab(next); setStatusFilter(""); setError(""); }
        }}
        onTabChange={(value) => {
          setGroupSelection((current) => ({ ...current, [activeGroup]: value }));
          setTab(value); setStatusFilter(""); setError("");
        }}
        onNewOrder={() => notify("New order received")}
        onOrderChange={refresh}
      />
    </FloatingDock>

    {toast && <div className="toast">{toast}</div>}
  </div>;
}


