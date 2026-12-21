"use client";

import { useState } from "react";
import { api, money } from "../lib/api";
import type { MerchantLocation, MerchantMe } from "./merchant-types";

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
    individual_seller: "Independent seller",
    other: "Other business"
  };
  return labels[value ?? "restaurant"] ?? "Other business";
}

export function Overview({ me, reload, notify }: { me: MerchantMe; reload: () => Promise<void>; notify: (message: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [displayName, setDisplayName] = useState(me.merchant.displayName);
  const [description, setDescription] = useState(me.merchant.description ?? "");
  const [businessKind, setBusinessKind] = useState(me.merchant.businessKind ?? "restaurant");
  const [storefrontEnabled, setStorefrontEnabled] = useState(me.merchant.storefrontEnabled ?? true);
  const [storefrontSlug, setStorefrontSlug] = useState(me.merchant.storefrontSlug ?? "");
  const [tagsText, setTagsText] = useState((me.merchant.tags ?? []).join(", "));
  const [saving, setSaving] = useState(false);
  const [savingLocationId, setSavingLocationId] = useState<string | null>(null);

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

    <section className="metric-grid">
      <article className="metric"><span>Today</span><strong>{me.stats.todayOrders}</strong><p>orders received</p></article>
      <article className="metric accent"><span>Needs action</span><strong>{me.stats.pendingOrders}</strong><p>orders waiting on the kitchen</p></article>
      <article className="metric"><span>Revenue today</span><strong>{money(me.stats.revenueTodayMinor)}</strong><p>before platform fees</p></article>
      <article className="metric"><span>Commission</span><strong>{(me.merchant.commissionBps / 100).toFixed(1)}%</strong><p>on item subtotal</p></article>
    </section>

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
              <option value="restaurant">Restaurant</option><option value="grocery">Grocery</option><option value="retail">Retail</option><option value="pharmacy">Pharmacy</option><option value="electronics">Electronics</option><option value="fashion">Fashion</option><option value="industrial">Industrial</option><option value="agriculture">Agriculture</option><option value="wholesale">Wholesale</option><option value="services">Services</option><option value="logistics">Logistics</option><option value="individual_seller">Individual seller</option><option value="other">Other</option>
            </select>
            {businessKind === "pharmacy" ? <small className="muted">A public pharmacy storefront requires an operator-approved operating permit.</small> : null}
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
