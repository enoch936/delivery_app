"use client";

import { useCallback, useEffect, useState } from "react";
import { api, shortDate } from "../lib/api";
import {
  ROLES, USER_STATUSES,
  type CourierRow, type DocumentRow, type MerchantDocumentRow, type MerchantRow, type UserRow
} from "./admin-types";
import { ReasonDialog } from "./reason-dialog";

type PanelProps = { refreshKey: number; notify: (message: string) => void; onError: (message: string) => void };

export function MerchantsPanel({ statusFilter, refreshKey, notify, onError }: PanelProps & { statusFilter: string }) {
  const [merchants, setMerchants] = useState<MerchantRow[]>([]);
  const [merchantDocuments, setMerchantDocuments] = useState<{ merchant: MerchantRow; items: MerchantDocumentRow[] } | null>(null);
  const [rejectingMerchant, setRejectingMerchant] = useState<MerchantRow | null>(null);
  const [suspendingMerchant, setSuspendingMerchant] = useState<MerchantRow | null>(null);
  const [rejectingDocument, setRejectingDocument] = useState<MerchantDocumentRow | null>(null);

  const load = useCallback(async () => {
    onError("");
    try {
      const status = statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : "";
      setMerchants((await api<{ items: MerchantRow[] }>(`/v1/admin/merchants${status}`)).items);
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not load merchants."); }
  }, [statusFilter, onError]);

  useEffect(() => { void load(); }, [load, refreshKey]);

  async function setMerchantStatus(merchant: MerchantRow, status: "active" | "suspended" | "closed", reason?: string) {
    try {
      await api(`/v1/admin/merchants/${merchant.id}/status`, { method: "PATCH", body: JSON.stringify({ status, reason: reason ?? null }) });
      notify(`${merchant.displayName} is now ${status}.`); void load();
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not update merchant."); }
  }

  async function confirmRejectMerchant(reason: string) {
    if (!rejectingMerchant) return;
    try {
      await api(`/v1/admin/merchants/${rejectingMerchant.id}/status`, { method: "PATCH", body: JSON.stringify({ status: "closed", reason }) });
      notify(`${rejectingMerchant.displayName} rejected.`);
      setRejectingMerchant(null);
      void load();
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : "Could not reject merchant.");
      throw cause;
    }
  }

  async function confirmSuspendMerchant(reason: string) {
    if (!suspendingMerchant) return;
    try {
      await api(`/v1/admin/merchants/${suspendingMerchant.id}/status`, { method: "PATCH", body: JSON.stringify({ status: "suspended", reason }) });
      notify(`${suspendingMerchant.displayName} suspended.`);
      setSuspendingMerchant(null);
      void load();
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : "Could not suspend merchant.");
      throw cause;
    }
  }

  async function openMerchantDocuments(merchant: MerchantRow) {
    try {
      const result = await api<{ items: MerchantDocumentRow[] }>(`/v1/admin/merchants/${merchant.id}/documents`);
      setMerchantDocuments({ merchant, items: result.items });
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not load merchant documents."); }
  }

  async function reviewMerchantDocument(document: MerchantDocumentRow, status: "approved" | "rejected", notes?: string) {
    try {
      await api(`/v1/admin/merchant-documents/${document.id}/review`, { method: "PATCH", body: JSON.stringify({ status, notes: notes || undefined }) });
      notify(`Document ${status}.`);
      setRejectingDocument(null);
      if (merchantDocuments) await openMerchantDocuments(merchantDocuments.merchant);
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : "Could not review merchant document.");
      throw cause;
    }
  }

  return <section className="stack">
    <div className="panel table-wrap">
      <table><thead><tr><th>Merchant</th><th>Owner</th><th>Orders</th><th>Rating</th><th>Status</th><th>Joined</th><th /></tr></thead>
        <tbody>{merchants.map((merchant) => <tr key={merchant.id}>
          <td><strong>{merchant.displayName}</strong><small className="block">{merchant.slug}</small></td>
          <td>{merchant.ownerPhone ?? "—"}</td><td>{merchant.orderCount}</td>
          <td>{merchant.rating.toFixed(1)} <small>({merchant.ratingCount})</small></td>
          <td><span className={`status-pill ${merchant.status}`}>{merchant.status}</span>{merchant.rejectionReason ? <small className="block">{merchant.rejectionReason}</small> : null}{merchant.suspensionReason ? <small className="block">{merchant.suspensionReason}</small> : null}</td>
          <td>{shortDate(merchant.createdAt)}</td>
          <td className="actions">
            {merchant.status === "pending" && <button className="ghost" onClick={() => void setMerchantStatus(merchant, "active")}>Approve</button>}
            {merchant.status === "pending" && <button className="ghost danger" onClick={() => setRejectingMerchant(merchant)}>Reject</button>}
            {merchant.status === "suspended" && <button className="ghost" onClick={() => void setMerchantStatus(merchant, "active")}>Reactivate</button>}
            {merchant.status !== "closed" && <button className="ghost danger" onClick={() => setSuspendingMerchant(merchant)}>Suspend</button>}
            <button className="ghost" onClick={() => void openMerchantDocuments(merchant)}>{merchant.pendingDocuments} docs</button>
          </td>
        </tr>)}</tbody>
      </table>
      {merchants.length === 0 && <p className="empty">No merchants match this filter.</p>}
    </div>
    {merchantDocuments && <div className="panel">
      <div className="panel-head">
        <div><p className="eyebrow">MERCHANT DOCUMENTS</p><h2>{merchantDocuments.merchant.displayName}</h2></div>
        <button className="ghost" onClick={() => setMerchantDocuments(null)}>Close</button>
      </div>
      {merchantDocuments.items.length === 0 ? <p className="muted">No documents uploaded.</p> : <div className="stack">
        {merchantDocuments.items.map((document) => <div className="document-row" key={document.id}>
          <div><strong>{document.documentType.replaceAll("_", " ")}</strong><small className="block">{document.storageKey}</small>{document.reviewNotes ? <small className="block">Review: {document.reviewNotes}</small> : null}</div>
          <span className={`status-pill ${document.status}`}>{document.status}</span>
          <div className="actions">
            <button className="ghost" onClick={() => void reviewMerchantDocument(document, "approved")}>Approve</button>
            <button className="ghost danger" onClick={() => setRejectingDocument(document)}>Reject</button>
          </div>
        </div>)}
      </div>}
    </div>}
    <ReasonDialog
      open={rejectingMerchant != null}
      title="Reject this merchant?"
      description={rejectingMerchant ? `${rejectingMerchant.displayName} will be closed. The reason is stored in the audit trail.` : undefined}
      confirmLabel="Reject merchant"
      tone="danger"
      reasonLabel="Rejection reason"
      reasonPlaceholder="Why is this merchant being rejected?"
      reasonRequired
      presets={["Incomplete documents", "Invalid business license", "Repeated policy violations", "Fraud or suspicious activity"]}
      onConfirm={confirmRejectMerchant}
      onCancel={() => setRejectingMerchant(null)}
    />
    <ReasonDialog
      open={suspendingMerchant != null}
      title="Suspend this merchant?"
      description={suspendingMerchant ? `${suspendingMerchant.displayName} will be suspended until reactivated. The reason is stored in the audit trail.` : undefined}
      confirmLabel="Suspend merchant"
      tone="danger"
      reasonLabel="Suspension reason"
      reasonPlaceholder="Why is this merchant being suspended?"
      reasonRequired
      presets={["Quality or safety concern", "Payment default", "Repeated late orders", "Under investigation"]}
      onConfirm={confirmSuspendMerchant}
      onCancel={() => setSuspendingMerchant(null)}
    />
    <ReasonDialog
      open={rejectingDocument != null}
      title="Reject this document?"
      description="Explain what the merchant needs to fix before resubmitting."
      confirmLabel="Reject document"
      tone="danger"
      reasonLabel="Review notes"
      reasonPlaceholder="What needs to be corrected?"
      reasonRequired
      presets={["Blurry or unreadable", "Expired document", "Name or detail mismatch", "Missing page"]}
      onConfirm={(notes) => rejectingDocument ? reviewMerchantDocument(rejectingDocument, "rejected", notes) : Promise.resolve()}
      onCancel={() => setRejectingDocument(null)}
    />
  </section>;
}

export function CouriersPanel({ statusFilter, refreshKey, notify, onError }: PanelProps & { statusFilter: string }) {
  const [couriers, setCouriers] = useState<CourierRow[]>([]);
  const [documents, setDocuments] = useState<{ courier: CourierRow; items: DocumentRow[] } | null>(null);
  const [courierDecision, setCourierDecision] = useState<{ courier: CourierRow; decision: "reject" | "suspend" } | null>(null);
  const [rejectingCourierDocument, setRejectingCourierDocument] = useState<DocumentRow | null>(null);

  const load = useCallback(async () => {
    onError("");
    try {
      const status = statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : "";
      setCouriers((await api<{ items: CourierRow[] }>(`/v1/admin/couriers${status}`)).items);
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not load couriers."); }
  }, [statusFilter, onError]);

  useEffect(() => { void load(); }, [load, refreshKey]);

  async function reviewCourier(courier: CourierRow, decision: "approve" | "reject" | "suspend", reason?: string) {
    try {
      await api(`/v1/admin/couriers/${courier.userId}/review`, { method: "POST", body: JSON.stringify({ decision, reason: reason || undefined }) });
      notify(`${courier.fullName ?? "Courier"} ${decision === "approve" ? "approved" : decision === "reject" ? "rejected" : "suspended"}.`);
      setCourierDecision(null);
      setDocuments(null); void load();
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : "Could not review courier.");
      throw cause;
    }
  }

  async function openDocuments(courier: CourierRow) {
    try {
      const result = await api<{ items: DocumentRow[] }>(`/v1/admin/couriers/${courier.userId}/documents`);
      setDocuments({ courier, items: result.items });
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not load documents."); }
  }

  async function reviewDocument(document: DocumentRow, status: "approved" | "rejected", notes?: string) {
    try {
      await api(`/v1/admin/courier-documents/${document.id}/review`, { method: "PATCH", body: JSON.stringify({ status, notes: notes || undefined }) });
      notify(`Document ${status}.`);
      setRejectingCourierDocument(null);
      if (documents) await openDocuments(documents.courier);
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : "Could not review document.");
      throw cause;
    }
  }

  return <section className="stack">
    <div className="panel table-wrap">
      <table><thead><tr><th>Courier</th><th>Vehicle</th><th>Rating</th><th>Deliveries</th><th>Docs</th><th>Status</th><th /></tr></thead>
        <tbody>{couriers.map((courier) => <tr key={courier.userId}>
          <td><strong>{courier.fullName ?? "Unnamed courier"}</strong><small className="block">{courier.phoneE164}{courier.isOnline ? " · online" : ""}</small></td>
          <td>{courier.vehicleType ?? "—"}<small className="block">{courier.vehiclePlate ?? ""}</small></td>
          <td>{courier.rating.toFixed(1)}</td><td>{courier.completedDeliveries}</td>
          <td><button className="ghost" onClick={() => void openDocuments(courier)}>{courier.pendingDocuments} pending</button></td>
          <td><span className={`status-pill ${courier.status}`}>{courier.status}</span></td>
          <td className="actions">
            {courier.status !== "approved" && <button className="ghost" onClick={() => void reviewCourier(courier, "approve")}>Approve</button>}
            {courier.status === "pending" && <button className="ghost danger" onClick={() => setCourierDecision({ courier, decision: "reject" })}>Reject</button>}
            {courier.status === "approved" && <button className="ghost danger" onClick={() => setCourierDecision({ courier, decision: "suspend" })}>Suspend</button>}
          </td>
        </tr>)}</tbody>
      </table>
      {couriers.length === 0 && <p className="empty">No couriers match this filter.</p>}
    </div>
    {documents && <div className="panel">
      <div className="panel-head">
        <div><p className="eyebrow">DOCUMENT REVIEW</p><h2>{documents.courier.fullName ?? "Courier"}</h2></div>
        <button className="ghost" onClick={() => setDocuments(null)}>Close</button>
      </div>
      {documents.items.length === 0 ? <p className="muted">No documents uploaded.</p> : <div className="stack">
        {documents.items.map((document) => <div className="document-row" key={document.id}>
          <div><strong>{document.document_type.replaceAll("_", " ")}</strong><small className="block">{document.storage_key}</small></div>
          <span className={`status-pill ${document.status}`}>{document.status}</span>
          <div className="actions">
            <button className="ghost" onClick={() => void reviewDocument(document, "approved")}>Approve</button>
            <button className="ghost danger" onClick={() => setRejectingCourierDocument(document)}>Reject</button>
          </div>
        </div>)}
      </div>}
    </div>}
    <ReasonDialog
      open={courierDecision != null}
      title={courierDecision?.decision === "suspend" ? "Suspend this courier?" : "Reject this courier?"}
      description={courierDecision ? `${courierDecision.courier.fullName ?? "This courier"} will be ${courierDecision.decision === "suspend" ? "suspended and taken offline" : "rejected"}. The reason is stored in the audit trail.` : undefined}
      confirmLabel={courierDecision?.decision === "suspend" ? "Suspend courier" : "Reject courier"}
      tone="danger"
      reasonLabel={courierDecision?.decision === "suspend" ? "Suspension reason" : "Rejection reason"}
      reasonPlaceholder="Why is this decision being made?"
      reasonRequired
      presets={courierDecision?.decision === "suspend"
        ? ["Safety or quality concern", "Delivery fraud or claim without movement", "Repeated late deliveries", "Under investigation"]
        : ["Incomplete documents", "Vehicle does not meet requirements", "Failed background or license check", "Duplicate application"]}
      onConfirm={(reason) => courierDecision ? reviewCourier(courierDecision.courier, courierDecision.decision, reason) : Promise.resolve()}
      onCancel={() => setCourierDecision(null)}
    />
    <ReasonDialog
      open={rejectingCourierDocument != null}
      title="Reject this courier document?"
      description="Explain what the courier needs to fix before resubmitting."
      confirmLabel="Reject document"
      tone="danger"
      reasonLabel="Review notes"
      reasonPlaceholder="What needs to be corrected?"
      reasonRequired
      presets={["Blurry or unreadable", "Expired document", "Name or detail mismatch", "Missing page"]}
      onConfirm={(notes) => rejectingCourierDocument ? reviewDocument(rejectingCourierDocument, "rejected", notes) : Promise.resolve()}
      onCancel={() => setRejectingCourierDocument(null)}
    />
  </section>;
}

export function UsersPanel({ refreshKey, notify, onError }: PanelProps) {
  const [search, setSearch] = useState("");
  const [users, setUsers] = useState<UserRow[]>([]);
  const [editingUser, setEditingUser] = useState<UserRow | null>(null);
  const [draftRoles, setDraftRoles] = useState<string[]>([]);

  const load = useCallback(async () => {
    onError("");
    try {
      const term = search ? `?search=${encodeURIComponent(search)}` : "";
      setUsers((await api<{ items: UserRow[] }>(`/v1/admin/users${term}`)).items);
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not load users."); }
  }, [search, onError]);

  useEffect(() => { void load(); }, [load, refreshKey]);

  async function setUserStatus(user: UserRow, accountStatus: string) {
    try {
      await api(`/v1/admin/users/${user.id}/status`, { method: "PATCH", body: JSON.stringify({ accountStatus }) });
      notify(`${user.displayName ?? user.phoneE164 ?? "User"} is now ${accountStatus}.`); void load();
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not update user."); }
  }

  async function saveRoles() {
    if (!editingUser) return;
    try {
      await api(`/v1/admin/users/${editingUser.id}/roles`, { method: "PATCH", body: JSON.stringify({ roles: draftRoles }) });
      notify("Roles updated."); setEditingUser(null); void load();
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not update roles."); }
  }

  return <section className="stack">
    <form className="toolbar-inline" onSubmit={(event) => { event.preventDefault(); void load(); }}>
      <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search phone, email or name" />
      <button>Search</button>
    </form>
    {editingUser && <div className="panel">
      <div className="panel-head"><div><p className="eyebrow">ROLE ASSIGNMENT</p><h2>{editingUser.displayName ?? editingUser.phoneE164}</h2></div><button className="ghost" onClick={() => setEditingUser(null)}>Cancel</button></div>
      <div className="role-grid">{ROLES.map((role) => <label className="check" key={role}><input type="checkbox" checked={draftRoles.includes(role)} onChange={(event) => setDraftRoles((current) => event.target.checked ? [...current, role] : current.filter((item) => item !== role))} /> {role.replaceAll("_", " ")}</label>)}</div>
      <button onClick={() => void saveRoles()}>Save roles</button>
    </div>}
    <div className="panel table-wrap">
      <table><thead><tr><th>User</th><th>Contact</th><th>Roles</th><th>Status</th><th>Joined</th><th /></tr></thead>
        <tbody>{users.map((user) => <tr key={user.id}>
          <td><strong>{user.displayName ?? "Unnamed"}</strong></td><td>{user.phoneE164 ?? "—"}<small className="block">{user.email ?? ""}</small></td>
          <td>{Array.isArray(user.roles) ? user.roles.join(", ") || "—" : "—"}</td>
          <td><select value={user.accountStatus} onChange={(event) => void setUserStatus(user, event.target.value)}>{USER_STATUSES.map((status) => <option key={status} value={status}>{status.replaceAll("_", " ")}</option>)}</select></td>
          <td>{shortDate(user.createdAt)}</td>
          <td><button className="ghost" onClick={() => { setEditingUser(user); setDraftRoles(user.roles); }}>Edit roles</button></td>
        </tr>)}</tbody>
      </table>
      {users.length === 0 && <p className="empty">No users found.</p>}
    </div>
  </section>;
}
