"use client";

import { useEffect, useState } from "react";
import { api, money } from "../lib/api";
import type { MerchantLocation, MerchantMe, MerchantOverview } from "./merchant-types";

function businessKindLabel(value: string | null | undefined): string {
  const labels: Record<string, string> = {
    restaurant: "Restaurant",
    grocery: "Grocery",
    retail: "Retail",
    pharmacy: "Pharmacy",
    electronics: "Electronics",
    fashion: "Fashion",
    industrial: "Industrial supplier",
    agriculture: "Agriculture",
    wholesale: "Wholesale",
    services: "Services",
    logistics: "Logistics",
    hotel: "Hotel (bookings)",
    guest_house: "Guest house (bookings)",
    pension: "Pension (bookings)",
    individual_seller: "Independent seller",
    other: "Other business"
  };
  return labels[value ?? "restaurant"] ?? "Other business";
}

function hourLabel(hour: number): string {
  const h = hour % 12 === 0 ? 12 : hour % 12;
  return `${h}${hour < 12 ? "a" : "p"}`;
}

function OrdersChart({ data }: { data: Array<{ hour: number; orders: number }> }) {
  const max = Math.max(1, ...data.map((d) => d.orders));
  return <div className="overview-chart" role="img" aria-label="Orders per hour today">
    <div className="overview-chart-bars">
      {data.map((point) => {
        const pct = Math.round((point.orders / max) * 100);
        return <div key={point.hour} className="overview-chart-col">
          <div className="overview-chart-bar-wrap">
            <div className="overview-chart-bar" style={{ height: `${Math.max(point.orders > 0 ? 6 : 2, pct)}%` }} title={`${hourLabel(point.hour)}: ${point.orders} orders`}>
              {point.orders > 0 ? <span className="overview-chart-value">{point.orders}</span> : null}
            </div>
          </div>
          <span className="overview-chart-label">{hourLabel(point.hour)}</span>
        </div>;
      })}
    </div>
  </div>;
}

export function Overview({ me, reload, notify, onOpenTab }: { me: MerchantMe; reload: () => Promise<void>; notify: (message: string) => void; onOpenTab?: (tab: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [displayName, setDisplayName] = useState(me.merchant.displayName);
  const [description, setDescription] = useState(me.merchant.description ?? "");
  const [businessKind, setBusinessKind] = useState(me.merchant.businessKind ?? "restaurant");
  const [storefrontEnabled, setStorefrontEnabled] = useState(me.merchant.storefrontEnabled ?? true);
  const [storefrontSlug, setStorefrontSlug] = useState(me.merchant.storefrontSlug ?? "");
  const [tagsText, setTagsText] = useState((me.merchant.tags ?? []).join(", "));
  const [saving, setSaving] = useState(false);
  const [savingLocationId, setSavingLocationId] = useState<string | null>(null);
  const [overview, setOverview] = useState<MerchantOverview | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void api<MerchantOverview>("/v1/merchant/overview")
      .then((data) => { if (!cancelled) { setOverview(data); setOverviewError(null); } })
      .catch((cause) => { if (!cancelled) setOverviewError(cause instanceof Error ? cause.message : "Could not load overview."); });
    return () => { cancelled = true; };
  }, [me.stats.todayOrders, me.stats.pendingOrders, me.stats.revenueTodayMinor]);

  async function saveProfile(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      const tags = tagsText.split(",").map((t) => t.trim().toLowerCase()).filter((t) => t.length > 0).slice(0, 20);
      await api("/v1/merchant/me", {
        method: "PATCH",
        body: JSON.stringify({
          displayName,
          description,
          businessKind,
          storefrontEnabled,
          storefrontSlug: storefrontSlug.trim() ? storefrontSlug.trim() : null,
          tags
        })
      });
      notify("Merchant profile updated.");
      setEditing(false);
      await reload();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the profile.");
    } finally {
      setSaving(false);
    }
  }

  async function toggleLocation(location: MerchantLocation) {
    setSavingLocationId(location.id);
    try {
      await api(`/v1/merchant/locations/${location.id}`, { method: "PATCH", body: JSON.stringify({ active: !location.isActive }) });
      notify(`${location.name} is now ${location.isActive ? "closed" : "open"}.`);
      await reload();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the location.");
    } finally {
      setSavingLocationId(null);
    }
  }

  const m = me.merchant;
  const canEdit = me.membership.role === "owner" || me.membership.permissions.includes("settings:manage");
  const avgPrep = overview ? `${overview.averagePrepMinutes} min` : "—";
  const acceptance = overview ? `${overview.acceptanceRate.toFixed(1)}%` : "—";
  const rating = overview ? (overview.rating.count > 0 ? `${overview.rating.average.toFixed(1)} ★` : "No ratings") : "—";

  return <>
    {m.status !== "active" ? <section className="panel">
      <div className="panel-head">
        <div><p className="eyebrow">APPLICATION</p><h2>{m.status === "pending" ? "Awaiting operator approval" : m.status}</h2></div>
        <span className={`status-pill ${m.status}`}>{m.status}</span>
      </div>
      <p className="muted">
        {m.status === "pending" ? "The operations team is reviewing this merchant application. You will be able to fulfil orders once approved."
          : m.status === "suspended" ? "This merchant account is suspended. Store operations are paused until an operator reactivates it."
          : m.status === "closed" ? "This merchant account is closed." : "This merchant account is not active."}
      </p>
      {m.rejectionReason ? <p className="form-error">Rejection reason: {m.rejectionReason}</p> : null}
      {m.suspensionReason ? <p className="form-error">Suspension reason: {m.suspensionReason}</p> : null}
      {m.status === "pending" ? <p className="fine-print">No orders can be accepted until an authorised operator approves the application. Verification documents and store details may still be submitted below.</p> : null}
    </section> : null}

    <section className="panel overview-today">
      <div className="panel-head">
        <div><p className="eyebrow">TODAY</p><h2>How you&apos;re doing today</h2></div>
        <span className="fine-print">Live store snapshot</span>
      </div>
      <div className="metric-grid overview-metric-grid">
        <article className="metric"><span>Orders today</span><strong>{overview?.todayOrders ?? me.stats.todayOrders}</strong><p>orders received</p></article>
        <article className="metric accent"><span>Revenue today</span><strong>{money(overview?.revenueTodayMinor ?? me.stats.revenueTodayMinor)}</strong><p>before platform fees</p></article>
        <article className="metric"><span>Avg prep time</span><strong>{avgPrep}</strong><p>order to ready</p></article>
        <article className="metric"><span>Acceptance rate</span><strong>{acceptance}</strong><p>accepted vs received</p></article>
        <article className="metric"><span>Rating</span><strong>{rating}</strong><p>{overview?.rating.count ? `${overview.rating.count} review${overview.rating.count === 1 ? "" : "s"}` : "customer feedback"}</p></article>
        <article className="metric"><span>Needs action</span><strong>{me.stats.pendingOrders}</strong><p>orders waiting now</p></article>
      </div>
    </section>

    <div className="overview-insights">
      <section className="panel">
        <div className="panel-head">
          <div><p className="eyebrow">ORDERS PER HOUR</p><h2>Today&apos;s rhythm</h2></div>
          <span className="fine-print">6:00–22:00</span>
        </div>
        {overviewError ? <p className="form-error">{overviewError}</p> : null}
        {overview ? <OrdersChart data={overview.ordersPerHour} /> : <p className="muted">Loading chart…</p>}
      </section>

      <section className="panel">
        <div className="panel-head">
          <div><p className="eyebrow">TO DO</p><h2>Needs your attention</h2></div>
          <span className="fine-print">Click to open</span>
        </div>
        <div className="overview-todos">
          {(overview?.todos ?? []).map((todo) => (
            <button key={todo.id} type="button" className={`overview-todo tone-${todo.tone}`} onClick={() => onOpenTab?.(todo.tab)}>
              <span className="overview-todo-label">{todo.label}</span>
              <span className="overview-todo-detail">{todo.detail}</span>
              <span className="overview-todo-cta">Open</span>
            </button>
          ))}
          {!overview && !overviewError ? <p className="muted">Loading tasks…</p> : null}
        </div>
      </section>
    </div>

    <div className="two-column">
      <section className="panel">
        <div className="panel-head">
          <div><p className="eyebrow">PROFILE</p><h2>{me.merchant.displayName}</h2></div>
          <div className="toolbar-inline">
            {m.storefrontEnabled !== false && m.status === "active" ? <a className="ghost" href={`/store/${encodeURIComponent(m.storefrontSlug || m.id)}`} target="_blank" rel="noopener noreferrer">View storefront</a> : null}
            {canEdit ? <button className="ghost" onClick={() => setEditing((value) => !value)}>{editing ? "Cancel" : "Edit"}</button> : null}
          </div>
        </div>
        {editing ? <form className="stack" onSubmit={saveProfile}>
          <label>Display name<input value={displayName} onChange={(event) => setDisplayName(event.target.value)} minLength={2} maxLength={120} required /></label>
          <label>Description<textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={4} maxLength={2000} /></label>
          <label>Business type
            <select value={businessKind} onChange={(event) => setBusinessKind(event.target.value)}>
              <option value="restaurant">Restaurant</option><option value="grocery">Grocery</option><option value="retail">Retail</option><option value="pharmacy">Pharmacy</option><option value="electronics">Electronics</option><option value="fashion">Fashion</option><option value="industrial">Industrial</option><option value="agriculture">Agriculture</option><option value="wholesale">Wholesale</option><option value="services">Services</option><option value="logistics">Logistics</option><option value="hotel">Hotel (bookings)</option><option value="guest_house">Guest house (bookings)</option><option value="pension">Pension (bookings)</option><option value="individual_seller">Individual seller</option><option value="other">Other</option>
            </select>
            {businessKind === "pharmacy" ? <small className="muted">A public pharmacy storefront requires an operator-approved operating permit.</small> : null}
            {["hotel", "guest_house", "pension"].includes(businessKind) ? <small className="muted">Lodging businesses use booking requests instead of delivery orders. Manage them under Bookings.</small> : null}
          </label>
          <label><input type="checkbox" checked={storefrontEnabled} onChange={(event) => setStorefrontEnabled(event.target.checked)} /> Storefront enabled</label>
          <label>Public storefront slug (optional)<input value={storefrontSlug} onChange={(event) => setStorefrontSlug(event.target.value)} placeholder="my-shop-slug" pattern="[a-z0-9]+(?:-[a-z0-9]+)*" /><small className="muted">Your public link uses this slug. Leave it empty to use the store ID link.</small></label>
          <label>Tags (comma-separated)<input value={tagsText} onChange={(event) => setTagsText(event.target.value)} placeholder="halal, fast, delivery" /></label>
          <button disabled={saving}>{saving ? "Saving…" : "Save profile"}</button>
        </form> : <>
          <p className="muted">{me.merchant.description ?? "No public description yet."}</p>
          <dl className="detail-list">
            <div><dt>Slug</dt><dd>/{me.merchant.slug}</dd></div>
            <div><dt>Business type</dt><dd>{businessKindLabel(me.merchant.businessKind)}</dd></div>
            <div><dt>Storefront</dt><dd>{me.merchant.storefrontEnabled === false ? "Disabled" : "Enabled"}{me.merchant.storefrontSlug ? ` (/${me.merchant.storefrontSlug})` : ""}</dd></div>
            {me.merchant.storefrontEnabled !== false && m.status === "active" ? <div><dt>Public link</dt><dd><a href={`/store/${encodeURIComponent(m.storefrontSlug || m.id)}`} target="_blank" rel="noopener noreferrer">Open storefront</a></dd></div> : null}
            <div><dt>Tags</dt><dd>{(me.merchant.tags ?? []).length ? (me.merchant.tags ?? []).join(", ") : "None"}</dd></div>
            <div><dt>Your role</dt><dd>{me.membership.role}</dd></div>
            <div><dt>Locations</dt><dd>{me.locations.length}</dd></div>
            <div><dt>Menu categories</dt><dd>{me.categories.length}</dd></div>
            <div><dt>Delivery radius</dt><dd>{me.merchant.deliveryRadiusKm} km</dd></div>
            <div><dt>Cancellation policy</dt><dd>{me.merchant.cancellationPolicy ?? "Not set"}</dd></div>
            <div><dt>Refund policy</dt><dd>{me.merchant.refundPolicy ?? "Not set"}</dd></div>
          </dl>
        </>}
      </section>

      <section className="panel">
        <div className="panel-head"><div><p className="eyebrow">LOCATIONS</p><h2>Availability</h2></div></div>
        {me.locations.length === 0 ? <p className="muted">No locations have been configured.</p> : <div className="location-list">
          {me.locations.map((location) => <article key={location.id} className="location-row">
            <div><strong>{location.name}</strong><p>{location.addressLine}</p></div>
            <button className={location.isActive ? "toggle on" : "toggle"} disabled={savingLocationId === location.id} onClick={() => void toggleLocation(location)}>{savingLocationId === location.id ? "Saving…" : location.isActive ? "Open" : "Closed"}</button>
          </article>)}
        </div>}
      </section>
    </div>
  </>
}
