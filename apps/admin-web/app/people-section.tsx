"use client";

import { useCallback, useEffect, useState } from "react";
import { api, shortDate } from "../lib/api";
import {
  ROLES, USER_STATUSES,
  type CourierRow, type DocumentRow, type MerchantDocumentRow, type MerchantRow, type UserRow
} from "./admin-types";
import { AdminAvatar } from "./account-photo";
import { DataTable, type TableColumn } from "./data-table";
import { ReasonDialog } from "./reason-dialog";
import { StatusBadge } from "./status-badge";

type PanelProps = { refreshKey: number; notify: (message: string) => void; onError: (message: string) => void };

const MERCHANT_COLUMNS: TableColumn<MerchantRow>[] = [
  { key: "merchant", label: "Merchant", render: (row) => <div style={{ display: "flex", gap: 10, alignItems: "center" }}><AdminAvatar name={row.displayName} url={row.logoUrl} size={32} /><div><strong>{row.displayName}</strong><small className="block">{row.slug}</small></div></div>, sort: (row) => row.displayName },
  { key: "owner", label: "Owner", render: (row) => row.ownerPhone ?? "—", sort: (row) => row.ownerPhone ?? "" },
  { key: "orders", label: "Orders", render: (row) => row.orderCount, sort: (row) => row.orderCount, align: "right" },
  { key: "rating", label: "Rating", render: (row) => <>{row.rating.toFixed(1)} <small>({row.ratingCount})</small></>, sort: (row) => row.rating, align: "right" },
  { key: "status", label: "Status", render: (row) => <><StatusBadge status={row.status} />{row.rejectionReason || row.suspensionReason ? <small className="block">{row.rejectionReason ?? row.suspensionReason}</small> : null}</>, sort: (row) => row.status },
  { key: "docs", label: "Docs", render: (row) => row.pendingDocuments, sort: (row) => row.pendingDocuments, align: "right" },
  { key: "joined", label: "Joined", render: (row) => shortDate(row.createdAt), sort: (row) => row.createdAt }
];

const COURIER_COLUMNS: TableColumn<CourierRow>[] = [
  { key: "courier", label: "Courier", render: (row) => <div style={{ display: "flex", gap: 10, alignItems: "center" }}><AdminAvatar name={row.fullName ?? row.phoneE164} url={row.avatarUrl} size={32} /><div><strong>{row.fullName ?? "Unnamed courier"}</strong><small className="block">{row.phoneE164}{row.isOnline ? " · online" : ""}</small></div></div>, sort: (row) => row.fullName ?? row.phoneE164 ?? "" },
  { key: "vehicle", label: "Vehicle", render: (row) => <>{row.vehicleType ?? "—"}<small className="block">{row.vehiclePlate ?? ""}</small></>, sort: (row) => row.vehicleType ?? "" },
  { key: "rating", label: "Rating", render: (row) => row.rating.toFixed(1), sort: (row) => row.rating, align: "right" },
  { key: "deliveries", label: "Deliveries", render: (row) => row.completedDeliveries, sort: (row) => row.completedDeliveries, align: "right" },
  { key: "docs", label: "Pending docs", render: (row) => row.pendingDocuments, sort: (row) => row.pendingDocuments, align: "right" },
  { key: "status", label: "Status", render: (row) => <StatusBadge status={row.status} />, sort: (row) => row.status }
];

const USER_COLUMNS: TableColumn<UserRow>[] = [
  { key: "user", label: "User", render: (row) => <div style={{ display: "flex", gap: 10, alignItems: "center" }}><AdminAvatar name={row.displayName ?? row.phoneE164} url={row.avatarUrl} size={30} /><strong>{row.displayName ?? "Unnamed"}</strong></div>, sort: (row) => row.displayName ?? "" },
  { key: "contact", label: "Contact", render: (row) => <>{row.phoneE164 ?? "—"}<small className="block">{row.email ?? ""}</small></>, sort: (row) => row.phoneE164 ?? row.email ?? "" },
  { key: "roles", label: "Roles", render: (row) => Array.isArray(row.roles) ? row.roles.join(", ") || "—" : "—", sort: (row) => row.roles.join(", ") },
  { key: "status", label: "Status", render: (row) => <StatusBadge status={row.accountStatus} />, sort: (row) => row.accountStatus },
  { key: "joined", label: "Joined", render: (row) => shortDate(row.createdAt), sort: (row) => row.createdAt }
];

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
    <div className="panel">
      <div className="panel-head"><div><p className="eyebrow">MERCHANTS</p><h2>Merchant directory</h2></div></div>
      <DataTable
        tableId="merchants"
        rows={merchants}
        columns={MERCHANT_COLUMNS}
        rowKey={(row) => row.id}
        rowTitle={(row) => row.displayName}
        statusOf={(row) => row.status}
        searchPlaceholder="Search name, slug or owner"
        emptyMessage="No merchants match this filter."
        onError={onError}
        filters={[{ key: "docs", label: "Pending docs", options: [{ value: "yes", label: "Has pending docs" }], match: (row, value) => value === "yes" && row.pendingDocuments > 0 }]}
        bulkActions={[{
          label: "Approve pending",
          onClick: (selected) => { for (const merchant of selected) if (merchant.status === "pending") void setMerchantStatus(merchant, "active"); }
        }]}
        renderDrawer={(merchant) => <div className="stack">
          <dl className="detail-list">
            <div><dt>Status</dt><dd><StatusBadge status={merchant.status} /></dd></div>
            <div><dt>Owner</dt><dd>{merchant.ownerPhone ?? "—"}</dd></div>
            <div><dt>Orders</dt><dd>{merchant.orderCount}</dd></div>
            <div><dt>Rating</dt><dd>{merchant.rating.toFixed(1)} ({merchant.ratingCount})</dd></div>
            <div><dt>Joined</dt><dd>{shortDate(merchant.createdAt)}</dd></div>
            {merchant.rejectionReason ? <div><dt>Rejection reason</dt><dd>{merchant.rejectionReason}</dd></div> : null}
            {merchant.suspensionReason ? <div><dt>Suspension reason</dt><dd>{merchant.suspensionReason}</dd></div> : null}
          </dl>
          <div className="actions">
            {merchant.status === "pending" && <button type="button" className="ghost" onClick={() => void setMerchantStatus(merchant, "active")}>Approve</button>}
            {merchant.status === "pending" && <button type="button" className="ghost danger" onClick={() => setRejectingMerchant(merchant)}>Reject</button>}
            {merchant.status === "suspended" && <button type="button" className="ghost" onClick={() => void setMerchantStatus(merchant, "active")}>Reactivate</button>}
            {merchant.status !== "closed" && <button type="button" className="ghost danger" onClick={() => setSuspendingMerchant(merchant)}>Suspend</button>}
            <button type="button" className="ghost" onClick={() => void openMerchantDocuments(merchant)}>Review documents ({merchant.pendingDocuments})</button>
          </div>
          {merchantDocuments?.merchant.id === merchant.id ? <div className="stack">
            <p className="eyebrow">DOCUMENTS</p>
            {merchantDocuments.items.length === 0 ? <p className="muted">No documents uploaded.</p> : merchantDocuments.items.map((document) => <div className="document-row" key={document.id}>
              <div><strong>{document.documentType.replaceAll("_", " ")}</strong><small className="block">{document.storageKey}</small>{document.reviewNotes ? <small className="block">Review: {document.reviewNotes}</small> : null}</div>
              <StatusBadge status={document.status} />
              <div className="actions">
                <button type="button" className="ghost" onClick={() => void reviewMerchantDocument(document, "approved")}>Approve</button>
                <button type="button" className="ghost danger" onClick={() => setRejectingDocument(document)}>Reject</button>
              </div>
            </div>)}
          </div> : null}
        </div>}
      />
    </div>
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
    <div className="panel">
      <div className="panel-head"><div><p className="eyebrow">COURIERS</p><h2>Courier directory</h2></div></div>
      <DataTable
        tableId="couriers"
        rows={couriers}
        columns={COURIER_COLUMNS}
        rowKey={(row) => row.userId}
        rowTitle={(row) => row.fullName ?? row.phoneE164 ?? "Courier"}
        statusOf={(row) => row.status}
        searchPlaceholder="Search name, phone or plate"
        emptyMessage="No couriers match this filter."
        onError={onError}
        filters={[{ key: "online", label: "Availability", options: [{ value: "online", label: "Online" }, { value: "offline", label: "Offline" }], match: (row, value) => value === "online" ? row.isOnline : !row.isOnline }]}
        bulkActions={[{
          label: "Approve pending",
          onClick: (selected) => { for (const courier of selected) if (courier.status === "pending") void reviewCourier(courier, "approve"); }
        }]}
        renderDrawer={(courier) => <div className="stack">
          <dl className="detail-list">
            <div><dt>Status</dt><dd><StatusBadge status={courier.status} /></dd></div>
            <div><dt>Phone</dt><dd>{courier.phoneE164 ?? "—"}</dd></div>
            <div><dt>Vehicle</dt><dd>{courier.vehicleType ?? "—"} {courier.vehiclePlate ?? ""}</dd></div>
            <div><dt>Rating</dt><dd>{courier.rating.toFixed(1)}</dd></div>
            <div><dt>Completed deliveries</dt><dd>{courier.completedDeliveries}</dd></div>
            <div><dt>Availability</dt><dd>{courier.isOnline ? "Online" : "Offline"}</dd></div>
            <div><dt>Joined</dt><dd>{shortDate(courier.createdAt)}</dd></div>
            {courier.rejectionReason ? <div><dt>Rejection reason</dt><dd>{courier.rejectionReason}</dd></div> : null}
          </dl>
          <div className="actions">
            {courier.status !== "approved" && <button type="button" className="ghost" onClick={() => void reviewCourier(courier, "approve")}>Approve</button>}
            {courier.status === "pending" && <button type="button" className="ghost danger" onClick={() => setCourierDecision({ courier, decision: "reject" })}>Reject</button>}
            {courier.status === "approved" && <button type="button" className="ghost danger" onClick={() => setCourierDecision({ courier, decision: "suspend" })}>Suspend</button>}
            <button type="button" className="ghost" onClick={() => void openDocuments(courier)}>Review documents ({courier.pendingDocuments})</button>
          </div>
          {documents?.courier.userId === courier.userId ? <div className="stack">
            <p className="eyebrow">DOCUMENT REVIEW</p>
            {documents.items.length === 0 ? <p className="muted">No documents uploaded.</p> : documents.items.map((document) => <div className="document-row" key={document.id}>
              <div><strong>{document.document_type.replaceAll("_", " ")}</strong><small className="block">{document.storage_key}</small></div>
              <StatusBadge status={document.status} />
              <div className="actions">
                <button type="button" className="ghost" onClick={() => void reviewDocument(document, "approved")}>Approve</button>
                <button type="button" className="ghost danger" onClick={() => setRejectingCourierDocument(document)}>Reject</button>
              </div>
            </div>)}
          </div> : null}
        </div>}
      />
    </div>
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
    <div className="panel">
      <div className="panel-head">
        <div><p className="eyebrow">USERS</p><h2>Accounts & roles</h2></div>
        <form className="toolbar-inline" onSubmit={(event) => { event.preventDefault(); void load(); }}>
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search phone, email or name" />
          <button type="submit">Search</button>
        </form>
      </div>
      <DataTable
        tableId="users"
        rows={users}
        columns={USER_COLUMNS}
        rowKey={(row) => row.id}
        rowTitle={(row) => row.displayName ?? row.phoneE164 ?? "User"}
        statusOf={(row) => row.accountStatus}
        searchPlaceholder="Search loaded accounts"
        emptyMessage="No users found."
        onError={onError}
        renderDrawer={(user) => <div className="stack">
          <dl className="detail-list">
            <div><dt>Status</dt><dd><StatusBadge status={user.accountStatus} /></dd></div>
            <div><dt>Phone</dt><dd>{user.phoneE164 ?? "—"}</dd></div>
            <div><dt>Email</dt><dd>{user.email ?? "—"}</dd></div>
            <div><dt>Roles</dt><dd>{user.roles.join(", ") || "—"}</dd></div>
            <div><dt>Joined</dt><dd>{shortDate(user.createdAt)}</dd></div>
          </dl>
          <label>Account status
            <select value={user.accountStatus} onChange={(event) => void setUserStatus(user, event.target.value)}>
              {USER_STATUSES.map((status) => <option key={status} value={status}>{status.replaceAll("_", " ")}</option>)}
            </select>
          </label>
          {editingUser?.id === user.id ? <div className="stack">
            <p className="eyebrow">ROLE ASSIGNMENT</p>
            <div className="role-grid">{ROLES.map((role) => <label className="check" key={role}><input type="checkbox" checked={draftRoles.includes(role)} onChange={(event) => setDraftRoles((current) => event.target.checked ? [...current, role] : current.filter((item) => item !== role))} /> {role.replaceAll("_", " ")}</label>)}</div>
            <div className="actions"><button type="button" onClick={() => void saveRoles()}>Save roles</button><button type="button" className="ghost" onClick={() => setEditingUser(null)}>Cancel</button></div>
          </div> : <div className="actions">
            <button type="button" className="ghost" onClick={() => { setEditingUser(user); setDraftRoles(user.roles); }}>Edit roles</button>
          </div>}
        </div>}
      />
    </div>
  </section>;
}
