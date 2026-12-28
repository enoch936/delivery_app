"use client";

import { useCallback, useEffect, useState } from "react";
import { api, apiBaseUrl, apiBlob } from "../lib/api";
import { MERCHANT_DOCUMENT_TYPES } from "./merchant-types";
import type { FulfillmentSettings, MerchantClosure, MerchantDocument, MerchantLocation, MerchantMe } from "./merchant-types";

export function Business({ me, reload, notify }: { me: MerchantMe; reload: () => Promise<void>; notify: (message: string) => void }) {
  const m = me.merchant;
  const [displayName, setDisplayName] = useState(m.displayName);
  const [businessKind, setBusinessKind] = useState(m.businessKind ?? "restaurant");
  const [description, setDescription] = useState(m.description ?? "");
  const [logoUrl, setLogoUrl] = useState(m.logoUrl ?? "");
  const [coverImageUrl, setCoverImageUrl] = useState(m.coverImageUrl ?? "");
  const [legalName, setLegalName] = useState(m.legalName ?? "");
  const [businessPhone, setBusinessPhone] = useState(m.businessPhone ?? "");
  const [businessEmail, setBusinessEmail] = useState(m.businessEmail ?? "");
  const [websiteUrl, setWebsiteUrl] = useState(m.websiteUrl ?? "");
  const [taxId, setTaxId] = useState(m.taxId ?? "");
  const [registrationNumber, setRegistrationNumber] = useState(m.registrationNumber ?? "");
  const [establishedAt, setEstablishedAt] = useState(m.establishedAt ?? "");
  const [ownerDisplayName, setOwnerDisplayName] = useState(m.ownerDisplayName ?? "");
  const [verificationNote, setVerificationNote] = useState(m.verificationNote ?? "");
  const [galleryText, setGalleryText] = useState((m.galleryUrls ?? []).join("\n"));
  const [commissionBps, setCommissionBps] = useState(String(m.commissionBps ?? 1500));
  const [deliveryRadiusKm, setDeliveryRadiusKm] = useState(String(m.deliveryRadiusKm ?? 8));
  const [cancellationPolicy, setCancellationPolicy] = useState(m.cancellationPolicy ?? "");
  const [refundPolicy, setRefundPolicy] = useState(m.refundPolicy ?? "");
  const [saving, setSaving] = useState(false);
  const [uploadingProfileImage, setUploadingProfileImage] = useState<"logo" | "cover" | null>(null);
  const [imageStatus, setImageStatus] = useState<{ logo?: { tone: "progress" | "success" | "error"; text: string }; cover?: { tone: "progress" | "success" | "error"; text: string } }>({});
  const [failedPreview, setFailedPreview] = useState<{ logo?: string | null; cover?: string | null }>({});

  useEffect(() => {
    setLogoUrl(m.logoUrl ?? "");
  }, [m.logoUrl]);
  useEffect(() => {
    setCoverImageUrl(m.coverImageUrl ?? "");
  }, [m.coverImageUrl]);

  const [savingLocationId, setSavingLocationId] = useState<string | null>(null);
  const [hoursDrafts, setHoursDrafts] = useState<Record<string, string>>({});

  const [documentType, setDocumentType] = useState(MERCHANT_DOCUMENT_TYPES[0]);
  const [storageKey, setStorageKey] = useState("");
  const [documents, setDocuments] = useState<MerchantDocument[] | null>(null);
  const [savingDocument, setSavingDocument] = useState(false);

  const [acceptingOrders, setAcceptingOrders] = useState(m.acceptingOrders);
  const [availabilityNote, setAvailabilityNote] = useState(m.availabilityNote ?? "");
  const [closures, setClosures] = useState<MerchantClosure[]>([]);
  const [closureLocationId, setClosureLocationId] = useState("");
  const [closureStartsAt, setClosureStartsAt] = useState("");
  const [closureEndsAt, setClosureEndsAt] = useState("");
  const [closureReason, setClosureReason] = useState("");
  const [savingAvailability, setSavingAvailability] = useState(false);

  const loadDocuments = useCallback(async () => {
    try {
      const result = await api<{ items: MerchantDocument[] }>("/v1/merchant/documents");
      setDocuments(result.items);
    } catch {
      setDocuments([]);
    }
  }, []);

  const loadClosures = useCallback(async () => {
    try {
      const result = await api<{ items: MerchantClosure[] }>("/v1/merchant/closures");
      setClosures(result.items);
    } catch {
      setClosures([]);
    }
  }, []);

  useEffect(() => { void loadDocuments(); }, [loadDocuments]);
  useEffect(() => { void loadClosures(); }, [loadClosures]);

  async function saveStore(event: React.FormEvent) {
    event.preventDefault();
    const commission = Number(commissionBps);
    const radius = Number(deliveryRadiusKm);
    if (!Number.isFinite(commission) || commission < 0 || commission > 10000) return notify("Commission must be between 0 and 10000 basis points.");
    if (!Number.isFinite(radius) || radius < 0 || radius > 200) return notify("Delivery radius must be between 0 and 200 km.");
    const galleryUrls = galleryText.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
    setSaving(true);
    try {
      await api("/v1/merchant/me", { method: "PATCH", body: JSON.stringify({
        displayName, description, logoUrl: logoUrl.trim() || null, coverImageUrl: coverImageUrl.trim() || null,
        legalName, businessPhone, businessEmail, websiteUrl,
        taxId, registrationNumber, establishedAt: establishedAt || undefined, ownerDisplayName, verificationNote,
        galleryUrls,
        commissionBps: commission, deliveryRadiusKm: radius,
        cancellationPolicy, refundPolicy
      }) });
      notify("Store profile, contract and commission updated.");
      await reload();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the store.");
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

  async function saveLocationHours(location: MerchantLocation) {
    const raw = hoursDrafts[location.id];
    if (raw === undefined) return;
    let openingHours: Record<string, unknown>;
    try {
      openingHours = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return notify("Opening hours must be valid JSON before saving.");
    }
    setSavingLocationId(location.id);
    try {
      await api(`/v1/merchant/locations/${location.id}/hours`, { method: "PATCH", body: JSON.stringify({ openingHours }) });
      notify(`${location.name} opening hours updated.`);
      await reload();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the opening hours.");
    } finally {
      setSavingLocationId(null);
    }
  }

  async function uploadDocument(event: React.FormEvent) {
    event.preventDefault();
    if (!storageKey.trim()) return notify("Storage key is required for document uploads.");
    setSavingDocument(true);
    try {
      await api("/v1/merchant/documents", { method: "POST", body: JSON.stringify({ documentType, storageKey: storageKey.trim() }) });
      notify("Document uploaded and queued for operator review.");
      setStorageKey("");
      await loadDocuments();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not upload the document.");
    } finally {
      setSavingDocument(false);
    }
  }

  async function saveAvailability(next?: boolean) {
    const accepting = next ?? acceptingOrders;
    setSavingAvailability(true);
    try {
      const result = await api<FulfillmentSettings>("/v1/merchant/settings/availability", {
        method: "PATCH",
        body: JSON.stringify({ acceptingOrders: accepting, note: availabilityNote })
      });
      setAcceptingOrders(result.acceptingOrders);
      setAvailabilityNote(result.availabilityNote ?? "");
      notify(accepting ? "Store is accepting orders." : "New orders are paused.");
      await reload();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update store availability.");
    } finally {
      setSavingAvailability(false);
    }
  }

  async function createClosure(event: React.FormEvent) {
    event.preventDefault();
    if (!closureStartsAt || !closureEndsAt) return notify("Choose the closure start and end times.");
    try {
      await api("/v1/merchant/closures", {
        method: "POST",
        body: JSON.stringify({
          locationId: closureLocationId || undefined,
          startsAt: new Date(closureStartsAt).toISOString(),
          endsAt: new Date(closureEndsAt).toISOString(),
          reason: closureReason
        })
      });
      notify("Temporary closure scheduled.");
      setClosureStartsAt(""); setClosureEndsAt(""); setClosureReason("");
      await loadClosures();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not schedule the closure.");
    }
  }

  async function deleteClosure(closureId: string) {
    try {
      await api(`/v1/merchant/closures/${closureId}`, { method: "DELETE" });
      notify("Closure removed.");
      await loadClosures();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not remove the closure.");
    }
  }

  const canManageSettings = me.membership.role === "owner" || me.membership.permissions.includes("settings:manage");
  const imagePreviewUrl = (value: string) => {
    const normalized = value.trim();
    if (/^https?:\/\//i.test(normalized)) return normalized;
    if (normalized.startsWith("/")) return `${apiBaseUrl().replace(/\/$/, "")}${normalized}`;
    return null;
  };

  async function uploadProfileImage(kind: "logo" | "cover", file: File | undefined) {
    if (!file) return;
    if (!new Set(["image/jpeg", "image/png", "image/webp"]).has(file.type) || file.size > 8 * 1024 * 1024) {
      const text = "Choose a JPEG, PNG, or WebP image smaller than 8 MB.";
      setImageStatus((current) => ({ ...current, [kind]: { tone: "error", text } }));
      notify(text);
      return;
    }
    setUploadingProfileImage(kind);
    setImageStatus((current) => ({ ...current, [kind]: { tone: "progress", text: `Preparing and uploading ${kind}…` } }));
    try {
      const bitmap = await createImageBitmap(file);
      let longestEdge = kind === "logo" ? 1000 : 1600;
      let blob: Blob | null = null;
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const scale = Math.min(1, longestEdge / Math.max(bitmap.width, bitmap.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", .82 - attempt * .05));
        if (blob && blob.size <= 600 * 1024) break;
        longestEdge = Math.floor(longestEdge * .8);
      }
      bitmap.close();
      if (!blob || blob.size > 600 * 1024) throw new Error("This image could not be reduced enough. Choose a smaller image.");
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = "";
      for (let index = 0; index < bytes.length; index += 8192) {
        binary += String.fromCharCode(...bytes.subarray(index, Math.min(index + 8192, bytes.length)));
      }
      const result = await api<{ imageUrl: string }>(`/v1/merchant/me/images/${kind}`, {
        method: "POST",
        body: JSON.stringify({ contentType: "image/webp", dataBase64: btoa(binary) })
      });
      if (kind === "logo") {
        setLogoUrl(result.imageUrl);
        setFailedPreview((current) => ({ ...current, logo: null }));
      } else {
        setCoverImageUrl(result.imageUrl);
        setFailedPreview((current) => ({ ...current, cover: null }));
      }
      const successText = `${kind === "logo" ? "Logo" : "Cover image"} updated and live everywhere.`;
      setImageStatus((current) => ({ ...current, [kind]: { tone: "success", text: successText } }));
      notify(successText);
      await reload();
    } catch (cause) {
      const errorText = cause instanceof Error ? cause.message : "Could not upload this image.";
      setImageStatus((current) => ({ ...current, [kind]: { tone: "error", text: errorText } }));
      notify(errorText);
    } finally {
      setUploadingProfileImage(null);
    }
  }

  return <div className="stack">
    <section className="panel">
      <div className="panel-head">
        <div><p className="eyebrow">ONBOARDING</p><h2>Application & status</h2></div>
        <span className={`status-pill ${m.status}`}>{m.status}</span>
      </div>
      <dl className="detail-list">
        <div><dt>Application status</dt><dd>{m.status}</dd></div>
        <div><dt>Commission</dt><dd>{(m.commissionBps / 100).toFixed(1)}%</dd></div>
        <div><dt>Delivery radius</dt><dd>{m.deliveryRadiusKm} km</dd></div>
        <div><dt>Schedule lead window</dt><dd>{m.minScheduleLeadMinutes} min · max {m.maxScheduleDays} days</dd></div>
      </dl>
      {m.rejectionReason ? <p className="form-error">Rejection reason: {m.rejectionReason}</p> : null}
      {m.suspensionReason ? <p className="form-error">Suspension reason: {m.suspensionReason}</p> : null}
      {m.status === "pending" ? <p className="fine-print">Operators review applications and verification documents. No fulfilment actions should be taken before approval.</p> : null}
    </section>

    <section className="panel stack">
      <div className="panel-head"><div><p className="eyebrow">STORE</p><h2>Merchant profile, contract & commission</h2></div></div>
      {!canManageSettings ? <p className="muted">Your role ({me.membership.role}) can view store settings. Only owners and managers can change the profile, contract or commission.</p> : <form className="stack" onSubmit={saveStore}>
        <div className="form-grid">
          <label>Display name<input value={displayName} onChange={(event) => setDisplayName(event.target.value)} minLength={2} maxLength={120} required /></label>
          <label>Legal / registered name<input value={legalName} onChange={(event) => setLegalName(event.target.value)} maxLength={160} /></label>
          <label>Owner / contact person<input value={ownerDisplayName} onChange={(event) => setOwnerDisplayName(event.target.value)} maxLength={120} /></label>
          <label>Established date<input type="date" value={establishedAt} onChange={(event) => setEstablishedAt(event.target.value)} /></label>
          <label>Business phone<input value={businessPhone} onChange={(event) => setBusinessPhone(event.target.value)} maxLength={40} /></label>
          <label>Business email<input type="email" value={businessEmail} onChange={(event) => setBusinessEmail(event.target.value)} maxLength={160} /></label>
          <label>Website<input value={websiteUrl} onChange={(event) => setWebsiteUrl(event.target.value)} maxLength={300} placeholder="https://..." /></label>
          <label>Tax ID<input value={taxId} onChange={(event) => setTaxId(event.target.value)} maxLength={120} /></label>
          <label>Registration number<input value={registrationNumber} onChange={(event) => setRegistrationNumber(event.target.value)} maxLength={120} /></label>
        </div>
        <label>Description / Our Story<textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={4} maxLength={2000} /></label>
        <div className="form-grid">
          <div className="business-image-editor">
            <label>Logo URL<input value={logoUrl} onChange={(event) => { setLogoUrl(event.target.value); setFailedPreview((current) => ({ ...current, logo: null })); }} maxLength={500} placeholder="https://cdn.example.com/logo.png" /></label>
            <div className="business-image-preview">{(() => {
              const src = imagePreviewUrl(logoUrl);
              return src && failedPreview.logo !== src
                ? <img src={src} alt="Store logo preview" onError={() => setFailedPreview((current) => ({ ...current, logo: src }))} />
                : <span className="business-image-empty">{(displayName.trim().charAt(0) || "M").toUpperCase()}</span>;
            })()}</div>
            <label className="ghost business-image-upload">{uploadingProfileImage === "logo" ? "Uploading logo…" : "Upload logo"}<input type="file" accept="image/jpeg,image/png,image/webp" disabled={uploadingProfileImage !== null} onChange={(event) => { void uploadProfileImage("logo", event.currentTarget.files?.[0]); event.currentTarget.value = ""; }} /></label>
            {imageStatus.logo ? <small role={imageStatus.logo.tone === "error" ? "alert" : "status"} className={imageStatus.logo.tone === "error" ? "form-error" : "muted"}>{imageStatus.logo.text}</small> : null}
            {logoUrl ? <button type="button" className="ghost danger" onClick={() => { setLogoUrl(""); setFailedPreview((current) => ({ ...current, logo: null })); setImageStatus((current) => ({ ...current, logo: { tone: "success", text: "Logo cleared. Click Save store profile to apply." } })); }}>Remove logo</button> : null}
          </div>
          <div className="business-image-editor">
            <label>Cover image URL<input value={coverImageUrl} onChange={(event) => { setCoverImageUrl(event.target.value); setFailedPreview((current) => ({ ...current, cover: null })); }} maxLength={500} placeholder="https://cdn.example.com/cover.jpg" /></label>
            <div className="business-image-preview business-cover-preview">{(() => {
              const src = imagePreviewUrl(coverImageUrl);
              return src && failedPreview.cover !== src
                ? <img src={src} alt="Store cover preview" onError={() => setFailedPreview((current) => ({ ...current, cover: src }))} />
                : <span className="business-image-empty">No cover selected</span>;
            })()}</div>
            <label className="ghost business-image-upload">{uploadingProfileImage === "cover" ? "Uploading cover…" : "Upload cover"}<input type="file" accept="image/jpeg,image/png,image/webp" disabled={uploadingProfileImage !== null} onChange={(event) => { void uploadProfileImage("cover", event.currentTarget.files?.[0]); event.currentTarget.value = ""; }} /></label>
            {imageStatus.cover ? <small role={imageStatus.cover.tone === "error" ? "alert" : "status"} className={imageStatus.cover.tone === "error" ? "form-error" : "muted"}>{imageStatus.cover.text}</small> : null}
            {coverImageUrl ? <button type="button" className="ghost danger" onClick={() => { setCoverImageUrl(""); setFailedPreview((current) => ({ ...current, cover: null })); setImageStatus((current) => ({ ...current, cover: { tone: "success", text: "Cover cleared. Click Save store profile to apply." } })); }}>Remove cover</button> : null}
          </div>
        </div>
        <label>Gallery image or video URLs (one per line)<textarea value={galleryText} onChange={(event) => setGalleryText(event.target.value)} rows={4} maxLength={6000} placeholder="https://..." /><small className="muted">Use HTTPS links where available. MP4, WebM, and OGG videos play in your public storefront.</small></label>
        <label>Private verification note<textarea value={verificationNote} onChange={(event) => setVerificationNote(event.target.value)} rows={2} maxLength={1000} /><small className="muted">Visible only in your merchant workspace.</small></label>
        <div className="form-grid">
          <label>Commission (bps)<input type="number" min={0} max={10000} value={commissionBps} onChange={(event) => setCommissionBps(event.target.value)} /></label>
          <label>Delivery radius (km)<input type="number" min={0} max={200} value={deliveryRadiusKm} onChange={(event) => setDeliveryRadiusKm(event.target.value)} /></label>
        </div>
        <label>Cancellation policy<textarea value={cancellationPolicy} onChange={(event) => setCancellationPolicy(event.target.value)} rows={3} maxLength={1000} placeholder="Free cancellation within 2 minutes of ordering." /></label>
        <label>Refund policy<textarea value={refundPolicy} onChange={(event) => setRefundPolicy(event.target.value)} rows={3} maxLength={1000} placeholder="Refunds return to the original payment method within 5 business days." /></label>
        <button disabled={saving}>{saving ? "Saving…" : "Save store profile"}</button>
      </form>}
    </section>

    <section className="panel stack">
      <div className="panel-head"><div><p className="eyebrow">STORE</p><h2>Locations, hours & coverage</h2></div></div>
      {me.locations.length === 0 ? <p className="muted">No locations have been configured yet.</p> : <div className="location-list">
        {me.locations.map((location) => (
          <article key={location.id} className="location-row">
            <div>
              <strong>{location.name}</strong>
              <p>{location.addressLine}</p>
              <div className="stack" style={{ gap: "0.5rem", marginTop: "0.5rem" }}>
                <div className="inline-form">
                  <label className="stack" style={{ gap: "0.3rem" }}><span>Opening hours (JSON)</span>
                    <textarea rows={4} value={hoursDrafts[location.id] ?? JSON.stringify(location.openingHours ?? {}, null, 2)} onChange={(event) => setHoursDrafts((current) => ({ ...current, [location.id]: event.target.value }))} />
                  </label>
                  <button className="ghost" disabled={savingLocationId === location.id} onClick={() => void saveLocationHours(location)}>Save hours</button>
                </div>
              </div>
            </div>
            <button className={location.isActive ? "toggle on" : "toggle"} disabled={savingLocationId === location.id} onClick={() => void toggleLocation(location)}>
              {savingLocationId === location.id ? "Saving…" : location.isActive ? "Open" : "Closed"}
            </button>
          </article>
        ))}
      </div>}
      <p className="fine-print">Opening hours use the weekly window JSON accepted by the platform, for example {`{ "mon": { "open": "08:00", "close": "17:00" }, "default": { "closed": true } }`}. Closed days and temporary closures use the <code>closed</code> flag.</p>
    </section>

    <section className="panel stack">
      <div className="panel-head">
        <div><p className="eyebrow">AVAILABILITY</p><h2>Order intake & temporary closures</h2></div>
        <span className={`status-pill ${acceptingOrders ? "active" : "suspended"}`}>{acceptingOrders ? "Accepting orders" : "Paused"}</span>
      </div>
      <label className="check-row">
        <input type="checkbox" checked={acceptingOrders} disabled={!canManageSettings || savingAvailability} onChange={(event) => { setAcceptingOrders(event.target.checked); void saveAvailability(event.target.checked); }} />
        Accept new orders
      </label>
      <label>Availability note (shown to customers when paused)
        <input value={availabilityNote} onChange={(event) => setAvailabilityNote(event.target.value)} maxLength={300} placeholder="Kitchen is closed for maintenance until 4 PM." disabled={!canManageSettings} />
      </label>
      {canManageSettings ? <button className="ghost" disabled={savingAvailability} onClick={() => void saveAvailability()}>{savingAvailability ? "Saving…" : "Save availability note"}</button> : null}
      <div className="panel-head"><div><h3>Scheduled closures</h3></div></div>
      {closures.length === 0 ? <p className="muted">No upcoming closures.</p> : <div className="stack">{closures.map((closure) => <div className="flag-row" key={closure.id}>
        <div><strong>{closure.locationName ?? "All locations"}</strong><p>{new Date(closure.startsAt).toLocaleString()} → {new Date(closure.endsAt).toLocaleString()}{closure.reason ? ` · ${closure.reason}` : ""}</p></div>
        {canManageSettings ? <button className="ghost danger" onClick={() => void deleteClosure(closure.id)}>Remove</button> : null}
      </div>)}</div>}
      {canManageSettings ? <form className="stack" onSubmit={createClosure}>
        <div className="form-grid">
          <label>Location<select value={closureLocationId} onChange={(event) => setClosureLocationId(event.target.value)}><option value="">All locations</option>{me.locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label>
          <label>Reason<input value={closureReason} onChange={(event) => setClosureReason(event.target.value)} maxLength={300} placeholder="Public holiday" /></label>
          <label>Starts<input type="datetime-local" value={closureStartsAt} onChange={(event) => setClosureStartsAt(event.target.value)} required /></label>
          <label>Ends<input type="datetime-local" value={closureEndsAt} onChange={(event) => setClosureEndsAt(event.target.value)} required /></label>
        </div>
        <button>Schedule closure</button>
      </form> : null}
    </section>

    <section className="panel stack">
      <div className="panel-head"><div><p className="eyebrow">VERIFICATION</p><h2>Business documents</h2></div></div>
      {documents === null ? <p className="muted">Loading documents…</p> : documents.length === 0 ? <p className="muted">No documents uploaded yet.</p> : <div className="stack">
        {documents.map((document) => <div className="flag-row" key={document.id}>
          <div>
            <strong>{document.documentType.replaceAll("_", " ")}</strong>
            <p><small className="block">{document.storageKey}</small>{document.reviewNotes ? <small className="block">Review: {document.reviewNotes}</small> : null}</p>
          </div>
          <span className={`status-pill ${document.status}`}>{document.status}</span>
        </div>)}
      </div>}
      <form className="stack" onSubmit={uploadDocument}>
        <div className="form-grid">
          <label>Document type
            <select value={documentType} onChange={(event) => setDocumentType(event.target.value)}>
              {MERCHANT_DOCUMENT_TYPES.map((type) => <option key={type} value={type}>{type.replaceAll("_", " ")}</option>)}
            </select>
          </label>
          <label>Storage key<input value={storageKey} onChange={(event) => setStorageKey(event.target.value)} placeholder="merchants/<merchant-id>/business_registration.pdf" required /></label>
        </div>
        <button disabled={savingDocument}>{savingDocument ? "Uploading…" : "Upload for review"}</button>
      </form>
    </section>
    <CategoriesPanel notify={notify} />
    <BookingsPanel merchantId={me.merchant.id} notify={notify} />
  </div>;
}

function CategoriesPanel({ notify }: { notify: (message: string) => void }) {
  const [items, setItems] = useState<any[]>([]);
  const [name, setName] = useState('');
  const [parentId, setParentId] = useState('');
  const [loading, setLoading] = useState(true);
  const load = async () => {
    setLoading(true);
    try { const r = await api<{ items: any[] }>('/v1/merchant/categories'); setItems(r.items ?? []); }
    catch (e) { notify(e instanceof Error ? e.message : 'Could not load categories.'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);
  const create = async (e: { preventDefault(): void }) => {
    e.preventDefault();
    try {
      await api('/v1/merchant/categories', { method:'POST', body: JSON.stringify({ displayName: name.trim(), ...(parentId ? { parentCategoryId: parentId } : {}) }) });
      setName(''); setParentId(''); notify('Category saved.'); await load();
    } catch (err) { notify(err instanceof Error ? err.message : 'Could not save category.'); }
  };
  const roots = items.filter((c) => !c.parentCategoryId && !c.parentId);
  return <section className="panel">
    <h2>Categories</h2>
    <p className="muted">Create main categories and subcategories for your business catalog.</p>
    {loading ? <p className="muted">Loading categories…</p> : <div className="stack">
      {roots.length === 0 ? <p className="muted">No categories yet.</p> : roots.map((c) => <div key={c.id} className="row gap" style={{justifyContent:'space-between'}}><div><strong>{c.displayName ?? c.name}</strong><p className="muted" style={{margin:0}}>Main category</p></div></div>)}
      {items.filter((c) => c.parentCategoryId || c.parentId).map((c) => <div key={c.id} className="row gap" style={{justifyContent:'space-between'}}><div><strong>{c.displayName ?? c.name}</strong><p className="muted" style={{margin:0}}>Subcategory</p></div></div>)}
    </div>}
    <form className="stack" onSubmit={create}>
      <div className="form-grid">
        <label>Category name<input value={name} onChange={(e)=>setName(e.target.value)} required /></label>
        <label>Parent (optional, for subcategory)
          <select value={parentId} onChange={(e)=>setParentId(e.target.value)}>
            <option value="">Main category</option>
            {roots.map((c) => <option key={c.id} value={c.id}>{c.displayName ?? c.name}</option>)}
          </select>
        </label>
      </div>
      <button type="submit">Save category</button>
    </form>
  </section>;
}

function BookingsPanel({ merchantId, notify }: { merchantId: string; notify: (message: string) => void }) {
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const load = async () => {
    setLoading(true);
    try {
      const result = await api<{ items: any[] }>(`/v1/bookings/merchant/${merchantId}?limit=50`);
      setItems(result.items ?? []);
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not load bookings.");
    } finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, [merchantId]);
  const confirm = async (id: string) => {
    try { await api(`/v1/bookings/${id}/confirm`, { method: "PATCH" }); notify("Booking confirmed."); await load(); }
    catch (error) { notify(error instanceof Error ? error.message : "Could not confirm booking."); }
  };
  return <section className="panel">
    <h2>Bookings</h2>
    <p className="muted">Hotels, guest houses, and pensions receive booking requests here (not delivery orders).</p>
    {loading ? <p className="muted">Loading bookings…</p> : items.length === 0 ? <p className="muted">No bookings yet.</p> : <div className="stack">
      {items.map((b) => <div key={b.id} className="row gap" style={{justifyContent:"space-between", alignItems:"center"}}>
        <div>
          <strong>{b.customerName ?? "Customer"}</strong>
          <p className="muted" style={{margin:0}}>Check-in: {b.checkInDate}{b.checkOutDate ? ` • Check-out: ${b.checkOutDate}` : ""} • Guests: {b.guestCount} • {b.status}</p>
          {b.specialRequests ? <p className="muted" style={{margin:0}}>{b.specialRequests}</p> : null}
        </div>
        {b.status === "requested" ? <button onClick={() => void confirm(b.id)}>Confirm</button> : <span className={`status-pill ${b.status}`}>{b.status}</span>}
      </div>)}
    </div>}
  </section>;
}




