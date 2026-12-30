"use client";

import { useCallback, useEffect, useState } from "react";
import { api, apiBlob } from "../lib/api";
import { subscribeRealtime } from "../lib/realtime";
import { MERCHANT_PERMISSIONS, defaultPermissions } from "./merchant-types";
import type { AuditEntry, FulfillmentSettings, MerchantMe, MerchantMember, NotificationPreferences, StaffInvitation, SupportAttachment, SupportTicket, SupportTicketDetail, UserSession } from "./merchant-types";

type MemberDraft = { role: "manager" | "staff"; permissions: string[]; isActive: boolean };
type SupportMessage = SupportTicketDetail["messages"][number];

export function ControlCenter({ me, notify }: { me: MerchantMe; notify: (message: string) => void }) {
  const canManageStaff = me.membership.role === "owner" || me.membership.permissions.includes("staff:manage");
  const canManageSettings = me.membership.role === "owner" || me.membership.permissions.includes("settings:manage");
  const canViewAudit = me.membership.role === "owner" || me.membership.permissions.includes("audit:view");
  const [members, setMembers] = useState<MerchantMember[]>([]);
  const [invitations, setInvitations] = useState<StaffInvitation[]>([]);
  const [drafts, setDrafts] = useState<Record<string, MemberDraft>>({});
  const [fulfillment, setFulfillment] = useState<FulfillmentSettings | null>(null);
  const [preferences, setPreferences] = useState<NotificationPreferences | null>(null);
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [ticketDetail, setTicketDetail] = useState<SupportTicketDetail | null>(null);
  const [sessions, setSessions] = useState<UserSession[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [phone, setPhone] = useState("");
  const [role, setRole] = useState<"manager" | "staff">("staff");
  const [invitePermissions, setInvitePermissions] = useState<string[]>([]);
  const [ticketSubject, setTicketSubject] = useState("");
  const [ticketCategory, setTicketCategory] = useState("merchant_store");
  const [ticketSubcategory, setTicketSubcategory] = useState("");
  const [ticketPriority, setTicketPriority] = useState<"LOW"|"NORMAL"|"HIGH"|"URGENT">("NORMAL");
  const [ticketOrderId, setTicketOrderId] = useState("");
  const [ticketMessage, setTicketMessage] = useState("");
  const [ticketFiles, setTicketFiles] = useState<File[]>([]);
  const [reply, setReply] = useState("");
  const [replyFiles, setReplyFiles] = useState<File[]>([]);
  const [rating, setRating] = useState(5);
  const [ratingComment, setRatingComment] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyTicket, setBusyTicket] = useState(false);
  const [ticketQuery, setTicketQuery] = useState("");
  const [ticketFilter, setTicketFilter] = useState<"all" | "active" | "waiting" | "resolved">("all");

  const [ticketMsgLimit, setTicketMsgLimit] = useState(60);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem("merchant-support-draft-v1");
      if (!raw) return;
      const d = JSON.parse(raw) as any;
      if (d?.ticketSubject) setTicketSubject(String(d.ticketSubject));
      if (d?.ticketMessage) setTicketMessage(String(d.ticketMessage));
      if (d?.ticketCategory) setTicketCategory(String(d.ticketCategory));
      if (d?.ticketSubcategory) setTicketSubcategory(String(d.ticketSubcategory));
      if (d?.ticketPriority) setTicketPriority(String(d.ticketPriority) as any);
      if (d?.ticketOrderId) setTicketOrderId(String(d.ticketOrderId));
      if (d?.reply) setReply(String(d.reply));
    } catch {}
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    try {
      const payload = { ticketSubject, ticketMessage, ticketCategory, ticketSubcategory, ticketPriority, ticketOrderId, reply };
      const has = Object.values(payload).some((v) => String(v ?? "").trim().length > 0 && !(v === "merchant_store" || v === "NORMAL"));
      if (!has) window.localStorage.removeItem("merchant-support-draft-v1");
      else window.localStorage.setItem("merchant-support-draft-v1", JSON.stringify(payload));
    } catch {}
  }, [ticketSubject, ticketMessage, ticketCategory, ticketSubcategory, ticketPriority, ticketOrderId, reply]);
  const openTicket = useCallback(async (ticketId: string, full = false) => {
    try {
      const lim = full ? 500 : 60;
      if (full) setTicketMsgLimit(500);
      setTicketDetail(await api<SupportTicketDetail>(`/v1/merchant/support/tickets/${ticketId}?messageLimit=${lim}`));
      void api("/v1/support/tickets/" + ticketId + "/read", { method: "POST", body: JSON.stringify({}) }).catch(() => undefined);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not load the support ticket.");
    }
  }, [notify]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [staffResult, fulfillmentResult, preferenceResult, ticketResult, sessionResult, auditResult] = await Promise.all([
        canManageStaff ? api<{ items: MerchantMember[]; invitations: StaffInvitation[] }>("/v1/merchant/staff") : Promise.resolve({ items: [], invitations: [] }),
        optional(api<FulfillmentSettings>("/v1/merchant/settings/fulfillment"), null),
        optional(api<NotificationPreferences>("/v1/notifications/preferences"), null),
        optional(api<{ items: SupportTicket[] }>("/v1/merchant/support/tickets"), { items: [] }),
        optional(api<{ items: UserSession[] }>("/v1/users/me/sessions"), { items: [] }),
        canViewAudit ? optional(api<{ items: AuditEntry[] }>("/v1/merchant/audit-log"), { items: [] }) : Promise.resolve({ items: [] })
      ]);
      setMembers(staffResult.items);
      setInvitations(staffResult.invitations);
      setDrafts(Object.fromEntries(staffResult.items.filter((member) => member.role !== "owner").map((member) => [member.userId, {
        role: member.role as "manager" | "staff", permissions: member.permissions, isActive: member.isActive
      }])));
      setFulfillment(fulfillmentResult);
      setPreferences(preferenceResult);
      setTickets(ticketResult.items);
      setSessions(sessionResult.items);
      setAudit(auditResult.items);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not load control center.");
    } finally { setLoading(false); }
  }, [canManageStaff, canViewAudit, notify]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    return subscribeRealtime((event) => {
      if (event.type === "connection.open") {
        void load();
        if (ticketDetail?.id) void openTicket(ticketDetail.id, ticketMsgLimit >= 500);
        return;
      }
      if (event.type === "support.ticket.created") {
        const ticket = event.data.ticket as SupportTicket | undefined;
        if (ticket?.id) {
          setTickets((prev) => prev.some((item) => item.id === ticket.id) ? prev : [ticket, ...prev]);
        } else {
          void load();
        }
        return;
      }
      if (event.type === "support.ticket.updated") {
        const ticketId = String(event.data.ticketId ?? "");
        if (!ticketId) return;
        const patch: Partial<SupportTicket> = {};
        if (typeof event.data.status === "string") patch.status = event.data.status;
        if (typeof event.data.priority === "string") patch.priority = event.data.priority;
        if (typeof event.data.updatedAt === "string") patch.updatedAt = event.data.updatedAt;
        setTickets((prev) => prev.map((row) => row.id === ticketId ? { ...row, ...patch } : row));
        setTicketDetail((current) => current && current.id === ticketId ? { ...current, ...patch } : current);
        return;
      }
      if (event.type === "support.message.new") {
        const ticketId = String(event.data.ticketId ?? "");
        const message = event.data.message as SupportMessage | undefined;
        if (!ticketId || (message && message.isInternal)) return;
        const status = typeof event.data.status === "string" ? event.data.status : undefined;
        const updatedAt = typeof event.data.updatedAt === "string" ? event.data.updatedAt : new Date().toISOString();
        const lastMessageAt = typeof event.data.lastMessageAt === "string" ? event.data.lastMessageAt : updatedAt;
        setTickets((prev) => {
          const existing = prev.find((row) => row.id === ticketId);
          if (!existing) return prev;
          const updated = { ...existing, ...(status ? { status } : {}), updatedAt, lastMessageAt };
          return [updated, ...prev.filter((row) => row.id !== ticketId)];
        });
        if (message?.id) {
          if (typeof message.body === "string") {
            setTickets((prev) => prev.map((row) => row.id === ticketId
              ? { ...row, lastMessagePreview: message.body }
              : row));
          }
          setTicketDetail((current) => {
            if (!current || current.id !== ticketId) return current;
            if (current.messages.some((item) => item.id === message.id)) return current;
            return {
              ...current,
              ...(status ? { status } : {}),
              updatedAt,
              lastMessageAt,
              messages: [...current.messages, message]
            };
          });
          if (ticketDetail?.id === ticketId) {
            void api("/v1/support/tickets/" + ticketId + "/read", { method: "POST", body: JSON.stringify({}) }).catch(() => undefined);
          }
        }
      }
    });
  }, [load, openTicket, ticketDetail?.id, ticketMsgLimit]);

  function updateDraft(userId: string, patch: Partial<MemberDraft>) {
    setDrafts((current) => {
      const existing = current[userId];
      if (!existing) return current;
      return { ...current, [userId]: { ...existing, ...patch } };
    });
  }

  async function inviteMember(event: React.FormEvent) {
    event.preventDefault();
    try {
      await api("/v1/merchant/staff/invitations", {
        method: "POST",
        body: JSON.stringify({ phoneE164: phone.trim(), role, permissions: invitePermissions.length > 0 ? invitePermissions : undefined })
      });
      notify("Staff invitation sent.");
      setPhone(""); setInvitePermissions([]);
      await load();
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not invite the staff member."); }
  }

  async function saveMember(userId: string) {
    const draft = drafts[userId];
    if (!draft) return;
    try {
      await api(`/v1/merchant/staff/${userId}`, { method: "PATCH", body: JSON.stringify(draft) });
      notify("Staff access updated.");
      await load();
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not update staff access."); }
  }

  async function removeMember(userId: string) {
    try { await api(`/v1/merchant/staff/${userId}`, { method: "DELETE" }); notify("Staff access revoked."); await load(); }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Could not revoke staff access."); }
  }

  async function revokeInvitation(invitationId: string) {
    try { await api(`/v1/merchant/staff/invitations/${invitationId}/revoke`, { method: "POST" }); notify("Invitation revoked."); await load(); }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Could not revoke the invitation."); }
  }

  async function saveFulfillment(event: React.FormEvent) {
    event.preventDefault();
    if (!fulfillment) return;
    try {
      setFulfillment(await api<FulfillmentSettings>("/v1/merchant/settings/fulfillment", { method: "PATCH", body: JSON.stringify({
        supportsDelivery: fulfillment.supportsDelivery,
        supportsPickup: fulfillment.supportsPickup,
        allowsScheduling: fulfillment.allowsScheduling,
        allowsCashAtPickup: fulfillment.allowsCashAtPickup,
        pickupInstructions: fulfillment.pickupInstructions,
        minScheduleLeadMinutes: fulfillment.minScheduleLeadMinutes,
        maxScheduleDays: fulfillment.maxScheduleDays
      }) }));
      notify("Fulfillment settings updated.");
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not update fulfillment settings."); }
  }

  async function savePreferences(event: React.FormEvent) {
    event.preventDefault();
    if (!preferences) return;
    try { await api("/v1/notifications/preferences", { method: "PATCH", body: JSON.stringify(preferences) }); notify("Notification preferences saved."); }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Could not save notification preferences."); }
  }

  async function uploadSupportFiles(files: File[]) {
    const ids: string[] = [];
    for (const file of files.slice(0, 5)) {
      if (file.size > 5 * 1024 * 1024) throw new Error(`${file.name} is larger than 5 MB.`);
      const dataBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
        reader.onload = () => {
          const result = String(reader.result ?? "");
          resolve(result.includes(",") ? result.split(",").pop() ?? "" : result);
        };
        reader.readAsDataURL(file);
      });
      const uploaded = await api<{ id: string }>("/v1/support/attachments", {
        method: "POST",
        body: JSON.stringify({ fileName: file.name, contentType: file.type || "application/octet-stream", dataBase64 })
      });
      ids.push(uploaded.id);
    }
    return ids;
  }

  async function downloadAttachment(attachment: SupportAttachment) {
    try {
      const blob = await apiBlob(`/v1/support/attachments/${attachment.id}`);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = attachment.fileName;
      link.click();
      URL.revokeObjectURL(url);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not download attachment.");
    }
  }

  async function createTicket(event: React.FormEvent) {
    event.preventDefault();
    setBusyTicket(true);
    try {
      const attachmentIds = await uploadSupportFiles(ticketFiles);
      const created = await api<{ id: string }>("/v1/merchant/support/tickets", {
        method: "POST",
        body: JSON.stringify({
          subject: ticketSubject.trim(),
          category: ticketCategory,
          subcategory: ticketSubcategory || undefined,
          orderId: ticketOrderId.trim() || undefined,
          priority: ticketPriority,
          message: ticketMessage.trim(),
          attachmentIds
        })
      });
      notify("Support ticket opened.");
      setTicketSubject(""); setTicketMessage(""); setTicketSubcategory(""); setTicketOrderId(""); setTicketFiles([]); setTicketPriority("NORMAL");
      try { window.localStorage.removeItem("merchant-support-draft-v1"); } catch {}
      await load();
      await openTicket(created.id);
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not open support ticket."); }
    finally { setBusyTicket(false); }
  }

  async function sendReply(event: React.FormEvent) {
    event.preventDefault();
    if (!ticketDetail || !reply.trim()) return;
    setBusyTicket(true);
    try {
      const attachmentIds = await uploadSupportFiles(replyFiles);
      await api(`/v1/merchant/support/tickets/${ticketDetail.id}/messages`, { method: "POST", body: JSON.stringify({ body: reply.trim(), attachmentIds }) });
      notify("Reply sent.");
      setReply(""); setReplyFiles([]);
      await openTicket(ticketDetail.id);
      await load();
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not send reply."); }
    finally { setBusyTicket(false); }
  }

  async function setTicketStatus(status: "OPEN" | "IN_PROGRESS" | "RESOLVED" | "CLOSED") {
    if (!ticketDetail) return;
    try {
      await api(`/v1/merchant/support/tickets/${ticketDetail.id}/status`, { method: "PATCH", body: JSON.stringify({ status }) });
      notify(`Ticket marked ${status.replace("_", " ").toLowerCase()}.`);
      await openTicket(ticketDetail.id);
      await load();
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not update the ticket."); }
  }

  async function reopenTicket() {
    if (!ticketDetail) return;
    const reason = window.prompt("Reason for reopening this ticket (optional):") ?? "";
    setBusyTicket(true);
    try {
      await api(`/v1/merchant/support/tickets/${ticketDetail.id}/reopen`, { method: "POST", body: JSON.stringify({ reason: reason.trim() || undefined }) });
      notify("Ticket reopened.");
      await openTicket(ticketDetail.id);
      await load();
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not reopen the ticket."); }
    finally { setBusyTicket(false); }
  }

  async function submitRating() {
    if (!ticketDetail) return;
    setBusyTicket(true);
    try {
      await api(`/v1/merchant/support/tickets/${ticketDetail.id}/rating`, { method: "POST", body: JSON.stringify({ rating, comment: ratingComment.trim() || undefined }) });
      notify("Thanks for rating support.");
      setRatingComment("");
      await openTicket(ticketDetail.id);
      await load();
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not submit rating."); }
    finally { setBusyTicket(false); }
  }

  async function revokeSession(sessionId: string) {
    try { await api(`/v1/users/me/sessions/${sessionId}/revoke`, { method: "POST" }); notify("Session revoked."); await load(); }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Could not revoke session."); }
  }

  async function revokeOthers() {
    try { await api("/v1/users/me/sessions/revoke-others", { method: "POST" }); notify("Other sessions revoked."); await load(); }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Could not revoke other sessions."); }
  }

  const merchantCategories = [
    { code: "order", label: "Order / cancellation / incorrect order", subs: ["cancelation","wrong_order","missing_items","damaged_order","other"] },
    { code: "delivery", label: "Courier collection / delivery problem", subs: ["pickup_issue","courier_delay","courier_behavior","delivery_address","other"] },
    { code: "payment", label: "Payment settlement / commission", subs: ["wallet_issue","invoice","double_charge","refund_request","other"] },
    { code: "merchant", label: "Merchant account / store issue", subs: ["store_unavailable","merchant_behavior","product_quality","other"] },
    { code: "account", label: "Account access / security", subs: ["login","profile","phone_number","security","other"] },
    { code: "technical", label: "Technical issue", subs: ["app_bug","notification_issue","performance","other"] },
    { code: "general", label: "General", subs: ["question","feedback","other"] }
  ] as const;
  const selectedCategory = merchantCategories.find((item) => item.code === ticketCategory) ?? merchantCategories[0];

  return <div className="stack">
    {loading ? <div className="panel state-card"><div className="skeleton skeleton-block" aria-hidden="true" /><p>Loading control center…</p></div> : null}
    <div className="two-column">
      <section className="panel stack">
        <div className="panel-head"><div><p className="eyebrow">ACCESS</p><h2>Staff accounts</h2></div><span className="status-pill active">{members.length} members</span></div>
        {canManageStaff ? <form className="stack" onSubmit={inviteMember}>
          <div className="inline-form">
            <input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+251911000001" pattern="\\+[1-9]\\d{7,14}" required />
            <select value={role} onChange={(event) => setRole(event.target.value as "manager" | "staff")}><option value="staff">Limited staff</option><option value="manager">Manager</option></select>
            <button>Invite</button>
          </div>
          <PermissionPicker value={invitePermissions} onChange={setInvitePermissions} />
          <p className="fine-print">Leave permissions empty to use the role defaults. Existing users are linked immediately; new users are linked after they verify their phone.</p>
        </form> : <p className="muted">Your role can view staff but cannot change access.</p>}
        <div className="stack">{members.map((member) => {
          const draft = drafts[member.userId];
          return <div className="flag-row" key={member.userId}>
            <div className="stack" style={{ gap: "0.4rem", flex: 1 }}>
              <div><strong>{member.displayName ?? member.phoneE164}</strong><p>{member.phoneE164} · {member.activeSessions} active sessions</p></div>
              {canManageStaff && member.role !== "owner" && draft ? <>
                <div className="inline-form">
                  <select value={draft.role} onChange={(event) => {
                    const nextRole = event.target.value as "manager" | "staff";
                    updateDraft(member.userId, { role: nextRole, permissions: defaultPermissions(nextRole) });
                  }}><option value="staff">Limited staff</option><option value="manager">Manager</option></select>
                  <label className="check-row"><input type="checkbox" checked={draft.isActive} onChange={(event) => updateDraft(member.userId, { isActive: event.target.checked })} /> Active</label>
                </div>
                <PermissionPicker value={draft.permissions} onChange={(permissions) => updateDraft(member.userId, { permissions })} />
                <div className="toolbar-inline"><button className="ghost" onClick={() => void saveMember(member.userId)}>Save access</button><button className="ghost danger" onClick={() => void removeMember(member.userId)}>Remove</button></div>
              </> : <span className="status-text">{member.role}{member.isActive ? "" : " · deactivated"}</span>}
            </div>
            {member.role === "owner" ? <span className="status-pill active">Owner</span> : null}
          </div>;
        })}</div>
        {invitations.length > 0 ? <>
          <div className="panel-head"><div><h3>Pending invitations</h3></div></div>
          {invitations.map((invitation) => <div className="flag-row" key={invitation.id}>
            <div><strong>{invitation.phoneE164}</strong><p>{invitation.role} · expires {new Date(invitation.expiresAt).toLocaleDateString()} · invited by {invitation.invitedByName ?? "merchant"}</p></div>
            {canManageStaff ? <button className="ghost danger" onClick={() => void revokeInvitation(invitation.id)}>Revoke</button> : null}
          </div>)}
        </> : null}
      </section>
      <section className="panel stack">
        <div className="panel-head"><div><p className="eyebrow">FULFILLMENT</p><h2>How customers receive orders</h2></div></div>
        {fulfillment ? <form className="stack" onSubmit={saveFulfillment}>
          <label className="check-row"><input type="checkbox" checked={fulfillment.supportsDelivery} disabled={!canManageSettings} onChange={(event) => setFulfillment({ ...fulfillment, supportsDelivery: event.target.checked })} /> Offer delivery</label>
          <label className="check-row"><input type="checkbox" checked={fulfillment.supportsPickup} disabled={!canManageSettings} onChange={(event) => setFulfillment({ ...fulfillment, supportsPickup: event.target.checked })} /> Offer customer pickup</label>
          <label className="check-row"><input type="checkbox" checked={fulfillment.allowsCashAtPickup} disabled={!canManageSettings} onChange={(event) => setFulfillment({ ...fulfillment, allowsCashAtPickup: event.target.checked })} /> Accept cash at pickup or at QR tables</label>
          <label className="check-row"><input type="checkbox" checked={fulfillment.allowsScheduling} disabled={!canManageSettings} onChange={(event) => setFulfillment({ ...fulfillment, allowsScheduling: event.target.checked })} /> Accept scheduled orders</label>
          <div className="form-grid">
            <label>Minimum lead (minutes)<input type="number" min={0} max={10080} value={fulfillment.minScheduleLeadMinutes} disabled={!canManageSettings} onChange={(event) => setFulfillment({ ...fulfillment, minScheduleLeadMinutes: Number(event.target.value) })} /></label>
            <label>Maximum days ahead<input type="number" min={0} max={30} value={fulfillment.maxScheduleDays} disabled={!canManageSettings} onChange={(event) => setFulfillment({ ...fulfillment, maxScheduleDays: Number(event.target.value) })} /></label>
          </div>
          <label>Pickup instructions<textarea value={fulfillment.pickupInstructions ?? ""} disabled={!canManageSettings} onChange={(event) => setFulfillment({ ...fulfillment, pickupInstructions: event.target.value })} rows={3} maxLength={1000} placeholder="Where should customers collect their order?" /></label>
          {canManageSettings ? <button>Save fulfillment settings</button> : <p className="muted">Your role can view fulfillment settings.</p>}
        </form> : <p className="muted">Loading fulfillment settings…</p>}
      </section>
    </div>

    <div className="two-column">
      <section className="panel stack"><div className="panel-head"><div><p className="eyebrow">NOTIFICATIONS</p><h2>Operational alerts</h2></div></div>{preferences ? <form className="stack" onSubmit={savePreferences}>{(["pushEnabled", "smsEnabled", "emailEnabled", "orderUpdates", "promotions", "securityAlerts"] as const).map((key) => <label className="check-row" key={key}><input type="checkbox" checked={preferences[key]} onChange={(event) => setPreferences({ ...preferences, [key]: event.target.checked })} /> {key.replace(/([A-Z])/g, " $1")}</label>)}<button>Save notification preferences</button></form> : <p className="muted">Loading notification preferences…</p>}</section>
      <section className="panel stack"><div className="panel-head"><div><p className="eyebrow">SUPPORT</p><h2>Platform support</h2></div></div>
        <form className="stack" onSubmit={createTicket}>
          <div className="form-grid">
            <label>Category<select value={ticketCategory} onChange={(event) => { setTicketCategory(event.target.value); setTicketSubcategory(""); }}>{merchantCategories.map((item) => <option key={item.code} value={item.code}>{item.label}</option>)}</select></label>
            <label>Subcategory<select value={ticketSubcategory} onChange={(event) => setTicketSubcategory(event.target.value)}><option value="">Select subcategory</option>{selectedCategory.subs.map((sub) => <option key={sub} value={sub}>{sub.replaceAll("_", " ")}</option>)}</select></label>
            <label>Priority<select value={ticketPriority} onChange={(event) => setTicketPriority(event.target.value as "LOW"|"NORMAL"|"HIGH"|"URGENT")}><option value="LOW">Low</option><option value="NORMAL">Normal</option><option value="HIGH">High</option><option value="URGENT">Urgent</option></select></label>
            <label>Related order ID (optional)<input value={ticketOrderId} onChange={(event) => setTicketOrderId(event.target.value)} placeholder="Order UUID for disputes/collection issues" /></label>
          </div>
          <label>Subject<input value={ticketSubject} onChange={(event) => setTicketSubject(event.target.value)} minLength={3} maxLength={160} required /></label>
          <label>Message<textarea value={ticketMessage} onChange={(event) => setTicketMessage(event.target.value)} rows={4} maxLength={4000} required placeholder="Describe the issue clearly. For settlement/commission issues include dates and amounts." /></label>
          <label>Evidence attachments (images/PDF/text, max 5)<input type="file" multiple accept="image/jpeg,image/png,image/webp,application/pdf,text/plain" onChange={(event) => setTicketFiles(Array.from(event.target.files ?? []).slice(0,5))} /></label>
          {ticketFiles.length > 0 ? <p className="fine-print">{ticketFiles.map((file) => file.name).join(", ")}</p> : null}
          <button disabled={busyTicket}>{busyTicket ? "Submitting…" : "Open ticket"}</button>
        </form>
        <div className="inline-form">
          <input defaultValue={ticketQuery} onChange={(event) => { const v = event.target.value; window.clearTimeout((window as any).__supportTicketSearchT); (window as any).__supportTicketSearchT = window.setTimeout(() => setTicketQuery(v), 300); }} placeholder="Search tickets or order #" />
          <select value={ticketFilter} onChange={(event) => setTicketFilter(event.target.value as "all" | "active" | "waiting" | "resolved")}>
            <option value="all">All tickets</option>
            <option value="active">Active</option>
            <option value="waiting">Waiting for you</option>
            <option value="resolved">Resolved/Closed</option>
          </select>
        </div>
        <div className="stack">{tickets.filter((ticket) => {
          const q = ticketQuery.trim().toLowerCase();
          const status = ticket.status;
          const matchesFilter = ticketFilter === "all" ? true
            : ticketFilter === "waiting" ? ["WAITING_MERCHANT", "WAITING_CUSTOMER"].includes(status)
            : ticketFilter === "resolved" ? ["RESOLVED", "CLOSED", "CANCELLED"].includes(status)
            : !["RESOLVED", "CLOSED", "CANCELLED"].includes(status);
          const hay = `${ticket.ticketNumber ?? ""} ${ticket.subject ?? ""} ${ticket.orderNumber ?? ""} ${ticket.category ?? ""} ${status}`.toLowerCase();
          return matchesFilter && (q === "" || hay.includes(q));
        }).map((ticket) => <button className="ticket-row" key={ticket.id} onClick={() => void openTicket(ticket.id)}><span><strong>{ticket.ticketNumber ?? ticket.id.slice(0,8)} · {ticket.subject}</strong><small>{ticket.category}{ticket.subcategory ? ` / ${ticket.subcategory}` : ""} · {ticket.messageCount} messages{ticket.orderNumber ? ` · ${ticket.orderNumber}` : ""} · updated {new Date(ticket.updatedAt ?? ticket.createdAt).toLocaleString()}</small></span><span className="status-text">{ticket.status.replaceAll("_", " ")}</span></button>)}</div>
      {ticketDetail ? <div className="stack">
        <div className="panel-head"><div><h3>{ticketDetail.ticketNumber ?? ticketDetail.id.slice(0,8)} · {ticketDetail.subject}</h3><p>{ticketDetail.category}{ticketDetail.subcategory ? ` / ${ticketDetail.subcategory}` : ""} · {ticketDetail.priority}{ticketDetail.orderNumber ? ` · ${ticketDetail.orderNumber}` : ""}</p></div><span className="status-pill">{ticketDetail.status}</span></div>
        {ticketDetail.resolutionNote ? <p className="fine-print"><strong>Resolution:</strong> {ticketDetail.resolutionNote}</p> : null}
        {ticketMsgLimit < 500 && ticketDetail.messages.length >= 60 ? <button type="button" className="ghost" onClick={() => void openTicket(ticketDetail.id, true)}>Load earlier messages</button> : null}
        <div className="stack">{ticketDetail.messages.map((message) => <div className="flag-row" key={message.id}><div><p>{message.body}</p>{(message.attachments ?? []).length > 0 ? <div className="toolbar-inline" style={{flexWrap:"wrap"}}>{(message.attachments ?? []).map((attachment) => <button key={attachment.id} type="button" className="ghost" onClick={() => void downloadAttachment(attachment)}>{attachment.fileName}</button>)}</div> : null}<small>{new Date(message.createdAt).toLocaleString()}</small></div></div>)}</div>
        {(ticketDetail.events ?? []).length > 0 ? <details><summary>Progress timeline</summary><div className="stack">{(ticketDetail.events ?? []).map((event) => <div key={event.id} className="flag-row"><div><strong>{event.type.replaceAll("_"," ")}</strong><p>{event.note ?? [event.fromStatus, event.toStatus].filter(Boolean).join(" → ")}</p><small>{new Date(event.createdAt).toLocaleString()}</small></div></div>)}</div></details> : null}
        <div className="toolbar-inline">{(["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"] as const).map((status) => <button key={status} className="ghost" disabled={ticketDetail.status === status || busyTicket} onClick={() => void setTicketStatus(status)}>{status.replace("_", " ")}</button>)}{ticketDetail.canReopen ? <button className="ghost" disabled={busyTicket} onClick={() => void reopenTicket()}>Reopen</button> : null}</div>
        <form className="stack" onSubmit={sendReply}>
          <label>Reply<textarea value={reply} onChange={(event) => setReply(event.target.value)} placeholder="Reply to support" maxLength={4000} rows={3} required /></label>
          <label>Reply attachments<input type="file" multiple accept="image/jpeg,image/png,image/webp,application/pdf,text/plain" onChange={(event) => setReplyFiles(Array.from(event.target.files ?? []).slice(0,5))} /></label>
          {replyFiles.length > 0 ? <p className="fine-print">{replyFiles.map((file) => file.name).join(", ")}</p> : null}
          <button disabled={busyTicket}>{busyTicket ? "Sending…" : "Send reply"}</button>
        </form>
        {ticketDetail.canRate ? <div className="stack"><h4>Rate support</h4><div className="inline-form"><select value={rating} onChange={(event) => setRating(Number(event.target.value))}>{[5,4,3,2,1].map((value) => <option key={value} value={value}>{value} star{value===1?"":"s"}</option>)}</select><input value={ratingComment} onChange={(event) => setRatingComment(event.target.value)} maxLength={1000} placeholder="Optional feedback" /><button type="button" className="ghost" disabled={busyTicket} onClick={() => void submitRating()}>Submit rating</button></div></div> : ticketDetail.rating ? <p className="fine-print">Rated: {ticketDetail.rating}/5</p> : null}
      </div> : null}
      </section>
    </div>

    <div className="two-column">
      <section className="panel stack"><div className="panel-head"><div><p className="eyebrow">SECURITY</p><h2>Active sessions</h2></div><button className="ghost" onClick={() => void revokeOthers()}>Revoke others</button></div>{sessions.map((item) => <div className="flag-row" key={item.id}><div><strong>{item.isCurrent ? "This device" : item.userAgent ?? "Unknown device"}</strong><p>Created {new Date(item.createdAt).toLocaleString()} · expires {new Date(item.expiresAt).toLocaleDateString()}</p></div>{item.isCurrent ? <span className="status-text active">Current</span> : <button className="ghost danger" onClick={() => void revokeSession(item.id)}>Revoke</button>}</div>)}</section>
      <section className="panel stack"><div className="panel-head"><div><p className="eyebrow">AUDIT</p><h2>Important changes</h2></div></div>{!canViewAudit ? <p className="muted">Your role does not include audit access.</p> : audit.length === 0 ? <p className="muted">No merchant changes recorded yet.</p> : <div className="table-wrap"><table><thead><tr><th>When</th><th>Actor</th><th>Action</th></tr></thead><tbody>{audit.map((entry) => <tr key={entry.id}><td>{new Date(entry.createdAt).toLocaleString()}</td><td>{entry.actorName ?? entry.actorUserId}</td><td>{entry.action.replace("merchant.", "")}</td></tr>)}</tbody></table></div>}</section>
    </div>
  </div>;
}

function PermissionPicker({ value, onChange }: { value: string[]; onChange: (value: string[]) => void }) {
  return <div className="form-grid">
    {MERCHANT_PERMISSIONS.map((permission) => <label className="check-row" key={permission}>
      <input
        type="checkbox"
        checked={value.includes(permission)}
        onChange={(event) => onChange(event.target.checked
          ? [...value, permission]
          : value.filter((item) => item !== permission))}
      />
      {permission.replace(":", " ")}
    </label>)}
  </div>;
}

async function optional<T>(promise: Promise<T>, fallback: T): Promise<T> {
  try { return await promise; } catch { return fallback; }
}
