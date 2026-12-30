"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, loadSession, shortDate } from "../lib/api";
import { subscribeRealtime } from "../lib/realtime";
import type { OperatorRow, SupportStats, TicketDetail, TicketMessage, TicketRow } from "./admin-types";
import { Metric } from "./overview";

const TICKET_STATUSES = [
  "OPEN", "ASSIGNED", "IN_PROGRESS", "WAITING_CUSTOMER", "WAITING_MERCHANT",
  "WAITING_COURIER", "WAITING_THIRD_PARTY", "ESCALATED", "RESOLVED", "CLOSED",
  "REOPENED", "CANCELLED"
];

export function SupportPanel({
  isAdmin,
  refreshKey,
  notify,
  onError
}: {
  isAdmin: boolean;
  refreshKey: number;
  notify: (message: string) => void;
  onError: (message: string) => void;
}) {
  const [supportTickets, setSupportTickets] = useState<TicketRow[]>([]);
  const [supportStats, setSupportStats] = useState<SupportStats | null>(null);
  const [ticketDetail, setTicketDetail] = useState<TicketDetail | null>(null);
  const [ticketContext, setTicketContext] = useState<any | null>(null);
  const [ticketReply, setTicketReply] = useState("");
  const [ticketInternal, setTicketInternal] = useState(false);
  const [ticketStatus, setTicketStatus] = useState("OPEN");
  const [ticketStatusReason, setTicketStatusReason] = useState("");
  const [ticketPriority, setTicketPriority] = useState("NORMAL");
  const [ticketCategory, setTicketCategory] = useState("general");
  const [ticketSubcategory, setTicketSubcategory] = useState("");
  const [ticketAssignee, setTicketAssignee] = useState("");
  const [ticketResolution, setTicketResolution] = useState("");
  const [ticketEvidenceRequest, setTicketEvidenceRequest] = useState("");
  const [supportQuery, setSupportQuery] = useState("");
  const [supportStatus, setSupportStatus] = useState("");
  const [supportPriority, setSupportPriority] = useState("");
  const [supportCategory, setSupportCategory] = useState("");
  const [supportRole, setSupportRole] = useState("");
  const [supportAssignee, setSupportAssignee] = useState("");
  const [supportUnassigned, setSupportUnassigned] = useState(false);
  const [supportOverdue, setSupportOverdue] = useState(false);
  const [supportFrom, setSupportFrom] = useState("");
  const [supportTo, setSupportTo] = useState("");
  const [supportCategories, setSupportCategories] = useState<Array<{ code: string; label: string; subcategories: string[] }>>([]);
  const [supportReport, setSupportReport] = useState<any | null>(null);
  const [supportAgents, setSupportAgents] = useState<OperatorRow[]>([]);
  const [slaDraft, setSlaDraft] = useState<any | null>(null);
  const [supportOffset, setSupportOffset] = useState(0);
  const [supportHasMore, setSupportHasMore] = useState(false);
  const [supportLoadingMore, setSupportLoadingMore] = useState(false);
  const [ticketMsgLimit, setTicketMsgLimit] = useState(60);
  const [ticketLoading, setTicketLoading] = useState(false);

  useEffect(() => {
    try { const raw = window.localStorage.getItem("admin-support-reply-draft-v1"); if (raw) setTicketReply((current) => current || raw); } catch {}
  }, []);
  useEffect(() => {
    try { if (ticketReply.trim()) window.localStorage.setItem("admin-support-reply-draft-v1", ticketReply); else window.localStorage.removeItem("admin-support-reply-draft-v1"); } catch {}
  }, [ticketReply]);

  const loadAll = useCallback(async () => {
    onError("");
    try {
      const qs = new URLSearchParams({ limit: "100" });
      if (supportStatus) qs.set("status", supportStatus);
      if (supportPriority) qs.set("priority", supportPriority);
      if (supportCategory) qs.set("category", supportCategory);
      if (supportRole) qs.set("requesterRole", supportRole);
      if (supportAssignee) qs.set("assignedTo", supportAssignee);
      if (supportUnassigned) qs.set("unassigned", "true");
      if (supportOverdue) qs.set("overdue", "true");
      if (supportFrom) qs.set("from", new Date(`${supportFrom}T00:00:00`).toISOString());
      if (supportTo) qs.set("to", new Date(`${supportTo}T23:59:59`).toISOString());
      if (supportQuery.trim()) qs.set("q", supportQuery.trim());
      const [ticketsResult, statsResult, catsResult, reportResult, agentsResult, slaResult] = await Promise.all([
        api<{ items: TicketRow[] }>(`/v1/admin/support/tickets?${qs.toString()}`),
        api<SupportStats>("/v1/admin/support/stats"),
        api<any>("/v1/support/categories").catch(() => ({ items: [] })),
        api<any>("/v1/admin/support/report").catch(() => null),
        api<{ items: OperatorRow[] }>("/v1/admin/operators?limit=100").catch(() => ({ items: [] })),
        api<any>("/v1/admin/support/sla").catch(() => null)
      ]);
      setSupportTickets(ticketsResult.items);
      setSupportStats(statsResult);
      setSupportCategories((catsResult.items ?? []).map((c: any) => ({ code: c.code, label: c.label, subcategories: (c.subcategories ?? []).map((s: any) => s.code) })));
      setSupportReport(reportResult);
      setSupportAgents(agentsResult.items ?? []);
      if (slaResult) setSlaDraft(slaResult);
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not load support tickets."); }
  }, [onError, supportAssignee, supportCategory, supportFrom, supportOverdue, supportPriority, supportQuery, supportRole, supportStatus, supportTo, supportUnassigned]);

  useEffect(() => { void loadAll(); }, [loadAll, refreshKey]);

  useEffect(() => {
    return subscribeRealtime((event) => {
      if (event.type === "connection.open") {
        void loadAll();
        if (ticketDetail?.id) void openTicket(ticketDetail.id, ticketMsgLimit >= 500);
        return;
      }
      if (event.type === "support.ticket.created") {
        const ticket = event.data.ticket as TicketRow | undefined;
        if (ticket?.id) {
          setSupportTickets((prev) => prev.some((item) => item.id === ticket.id) ? prev : [ticket, ...prev]);
        } else {
          void loadAll();
        }
        void api<SupportStats>("/v1/admin/support/stats").then(setSupportStats).catch(() => undefined);
        return;
      }
      if (event.type === "support.ticket.updated") {
        const ticketId = String(event.data.ticketId ?? "");
        if (!ticketId) return;
        const patch: Partial<TicketRow> = {};
        if (typeof event.data.status === "string") patch.status = event.data.status;
        if (typeof event.data.priority === "string") patch.priority = event.data.priority;
        if (typeof event.data.category === "string") patch.category = event.data.category;
        if (event.data.subcategory !== undefined) patch.subcategory = event.data.subcategory as string | null;
        if (event.data.assignedTo !== undefined) patch.assignedTo = event.data.assignedTo as string | null;
        if (typeof event.data.updatedAt === "string") patch.updatedAt = event.data.updatedAt;
        setSupportTickets((prev) => prev.map((row) => row.id === ticketId ? { ...row, ...patch } : row));
        setTicketDetail((current) => current && current.id === ticketId ? { ...current, ...patch } : current);
        void api<SupportStats>("/v1/admin/support/stats").then(setSupportStats).catch(() => undefined);
        return;
      }
      if (event.type === "support.message.new") {
        const ticketId = String(event.data.ticketId ?? "");
        const message = event.data.message as TicketMessage | undefined;
        const status = typeof event.data.status === "string" ? event.data.status : undefined;
        const updatedAt = typeof event.data.updatedAt === "string" ? event.data.updatedAt : new Date().toISOString();
        const lastMessageAt = typeof event.data.lastMessageAt === "string" ? event.data.lastMessageAt : updatedAt;
        if (!ticketId) return;
        const lastMessagePreview = typeof message?.body === "string" ? message.body : undefined;
        setSupportTickets((prev) => {
          const existing = prev.find((row) => row.id === ticketId);
          if (!existing) return prev;
          const updated = { ...existing, ...(status ? { status } : {}), updatedAt, lastMessageAt, ...(lastMessagePreview ? { lastMessagePreview } : {}) };
          return [updated, ...prev.filter((row) => row.id !== ticketId)];
        });
        if (message?.id) {
          setTicketDetail((current) => {
            if (!current || current.id !== ticketId) return current;
            if (current.messages.some((item) => item.id === message.id)) return current;
            return {
              ...current,
              ...(status ? { status } : {}),
              updatedAt,
              lastMessageAt,
              ...(lastMessagePreview ? { lastMessagePreview } : {}),
              messages: [...current.messages, message]
            };
          });
        } else if (ticketDetail?.id === ticketId) {
          void openTicket(ticketId, ticketMsgLimit >= 500);
        }
        return;
      }
      if (event.type === "support.ticket.read") {
        const ticketId = String(event.data.ticketId ?? "");
        if (ticketId && ticketDetail?.id === ticketId) {
          setTicketDetail((current) => current ? { ...current } : current);
        }
      }
    });
  }, [loadAll, ticketDetail?.id, ticketMsgLimit]);

  async function loadSupportTickets(reset = true) {
    try {
      const nextOffset = reset ? 0 : supportOffset;
      if (!reset) setSupportLoadingMore(true);
      const qs = new URLSearchParams({ limit: "50", offset: String(nextOffset) });
      if (supportStatus) qs.set("status", supportStatus);
      if (supportPriority) qs.set("priority", supportPriority);
      if (supportCategory) qs.set("category", supportCategory);
      if (supportRole) qs.set("requesterRole", supportRole);
      if (supportAssignee) qs.set("assignedTo", supportAssignee);
      if (supportUnassigned) qs.set("unassigned", "true");
      if (supportOverdue) qs.set("overdue", "true");
      if (supportFrom) qs.set("from", new Date(`${supportFrom}T00:00:00`).toISOString());
      if (supportTo) qs.set("to", new Date(`${supportTo}T23:59:59`).toISOString());
      if (supportQuery.trim()) qs.set("q", supportQuery.trim());
      const ticketsResult = await api<{ items: TicketRow[] }>(`/v1/admin/support/tickets?${qs.toString()}`);
      setSupportTickets((prev) => reset ? ticketsResult.items : [...prev, ...ticketsResult.items.filter((t) => !prev.some((p) => p.id === t.id))]);
      setSupportOffset(nextOffset + ticketsResult.items.length);
      setSupportHasMore(ticketsResult.items.length >= 50);
      if (reset) {
        const [statsResult, reportResult] = await Promise.all([
          api<SupportStats>("/v1/admin/support/stats").catch(() => null),
          api<any>("/v1/admin/support/report").catch(() => null)
        ]);
        if (statsResult) setSupportStats(statsResult);
        if (reportResult) setSupportReport(reportResult);
      }
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not load support tickets."); }
    finally { setSupportLoadingMore(false); }
  }

  async function openTicket(ticketId: string, full = false) {
    setTicketLoading(true);
    try {
      const lim = full ? 500 : 60;
      setTicketMsgLimit(lim);
      const [detail, context] = await Promise.all([
        api<TicketDetail>(`/v1/admin/support/tickets/${ticketId}?messageLimit=${lim}`),
        api<any>(`/v1/admin/support/tickets/${ticketId}/context`).catch(() => null)
      ]);
      setTicketDetail(detail);
      setTicketContext(context);
      void api(`/v1/admin/support/tickets/${ticketId}/read`, { method: "POST" }).catch(() => undefined);
      setTicketStatus(detail.status === "OPEN" ? "IN_PROGRESS" : detail.status);
      setTicketPriority(detail.priority === "URGENT" ? "CRITICAL" : detail.priority);
      setTicketCategory(detail.category || "general");
      setTicketSubcategory(detail.subcategory ?? "");
      setTicketAssignee(detail.assignedTo ?? "");
      setTicketResolution(detail.resolutionNote ?? "");
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not load ticket."); }
    finally { setTicketLoading(false); }
  }

  async function updateTicketPriority() {
    if (!ticketDetail) return;
    try { await api(`/v1/admin/support/tickets/${ticketDetail.id}/priority`, { method: "PATCH", body: JSON.stringify({ priority: ticketPriority, note: ticketResolution.trim() || undefined }) }); await openTicket(ticketDetail.id, ticketMsgLimit >= 500); await loadSupportTickets(true); notify("Priority updated."); }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Could not update priority."); }
  }
  async function updateTicketCategory() {
    if (!ticketDetail) return;
    try { await api(`/v1/admin/support/tickets/${ticketDetail.id}/category`, { method: "PATCH", body: JSON.stringify({ category: ticketCategory, subcategory: ticketSubcategory || undefined, note: ticketResolution.trim() || undefined }) }); await openTicket(ticketDetail.id, ticketMsgLimit >= 500); await loadSupportTickets(true); notify("Category updated."); }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Could not update category."); }
  }
  async function assignTicket() {
    if (!ticketDetail) return;
    try { await api(`/v1/admin/support/tickets/${ticketDetail.id}/assignment`, { method: "PATCH", body: JSON.stringify({ assignedTo: ticketAssignee.trim() || null }) }); await openTicket(ticketDetail.id, ticketMsgLimit >= 500); await loadSupportTickets(true); notify("Assignment updated."); }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Could not assign ticket."); }
  }
  async function escalateTicket() {
    if (!ticketDetail) return;
    try { await api(`/v1/admin/support/tickets/${ticketDetail.id}/escalate`, { method: "POST", body: JSON.stringify({ note: ticketResolution.trim() || undefined }) }); await openTicket(ticketDetail.id, ticketMsgLimit >= 500); await loadSupportTickets(true); notify("Ticket escalated."); }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Could not escalate ticket."); }
  }
  async function adminReopenTicket() {
    if (!ticketDetail) return;
    try { await api(`/v1/admin/support/tickets/${ticketDetail.id}/reopen`, { method: "POST", body: JSON.stringify({ note: ticketResolution.trim() || undefined }) }); await openTicket(ticketDetail.id, ticketMsgLimit >= 500); await loadSupportTickets(true); notify("Ticket reopened."); }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Could not reopen ticket."); }
  }
  async function requestEvidence() {
    if (!ticketDetail || !ticketEvidenceRequest.trim()) return;
    try { await api(`/v1/admin/support/tickets/${ticketDetail.id}/request-evidence`, { method: "POST", body: JSON.stringify({ message: ticketEvidenceRequest.trim() }) }); setTicketEvidenceRequest(""); await openTicket(ticketDetail.id); notify("Evidence request sent."); }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Could not request evidence."); }
  }
  async function saveSlaPolicy() {
    if (!slaDraft) return;
    try {
      const payload = { enabled: !!slaDraft.enabled, lowResponseMinutes: Number(slaDraft.firstResponseMinutes?.LOW ?? 1440), normalResponseMinutes: Number(slaDraft.firstResponseMinutes?.NORMAL ?? 480), highResponseMinutes: Number(slaDraft.firstResponseMinutes?.HIGH ?? 120), urgentResponseMinutes: Number(slaDraft.firstResponseMinutes?.URGENT ?? 30), lowResolutionMinutes: Number(slaDraft.resolutionMinutes?.LOW ?? 4320), normalResolutionMinutes: Number(slaDraft.resolutionMinutes?.NORMAL ?? 2880), highResolutionMinutes: Number(slaDraft.resolutionMinutes?.HIGH ?? 1440), urgentResolutionMinutes: Number(slaDraft.resolutionMinutes?.URGENT ?? 480), reopenWindowDays: Number(slaDraft.reopenWindowDays ?? 14), maxReopens: Number(slaDraft.maxReopens ?? 3) };
      const saved = await api<any>("/v1/admin/support/sla", { method: "PUT", body: JSON.stringify(payload) });
      setSlaDraft(saved);
      notify("SLA policy saved.");
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not save SLA policy."); }
  }
  async function replyToTicket(event: FormEvent) {
    event.preventDefault();
    if (!ticketDetail || !ticketReply.trim()) return;
    const wasInternal = ticketInternal;
    try {
      await api(`/v1/admin/support/tickets/${ticketDetail.id}/messages`, { method: "POST", body: JSON.stringify({ body: ticketReply.trim(), internal: wasInternal }) });
      setTicketReply("");
      setTicketInternal(false);
      try { window.localStorage.removeItem("admin-support-reply-draft-v1"); } catch {}
      await openTicket(ticketDetail.id, ticketMsgLimit >= 500);
      notify(wasInternal ? "Internal note added." : "Support reply sent.");
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not reply to ticket."); }
  }
  async function openAttachment(attachmentId: string, fileName: string) {
    try {
      const base = (process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
      const token = loadSession()?.accessToken;
      const res = await fetch(`${base}/v1/support/attachments/${attachmentId}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!res.ok) throw new Error(`Download failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = fileName || "attachment"; a.click();
      URL.revokeObjectURL(url);
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not download attachment."); }
  }
  async function updateTicketStatus() {
    if (!ticketDetail) return;
    try {
      await api(`/v1/admin/support/tickets/${ticketDetail.id}/status`, { method: "PATCH", body: JSON.stringify({ status: ticketStatus, resolutionNote: (ticketStatusReason || ticketResolution).trim() || undefined }) });
      setTicketStatusReason("");
      await openTicket(ticketDetail.id);
      await loadSupportTickets(true);
      notify("Ticket updated.");
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not update ticket."); }
  }

  return <section className="stack">
    <div className="panel"><div className="panel-head"><div><p className="eyebrow">SUPPORT OPERATIONS</p><h2>Advanced support dashboard</h2><p className="muted">Role-gated case management with SLA, audit trail, internal notes, and evidence review. Admin/support actions are server-validated.</p></div><span className="status-pill active">{supportStats?.open ?? 0} open · {supportStats?.critical ?? supportStats?.urgent ?? 0} critical</span></div>
      <div className="metric-grid">
        <Metric label="Total tickets" value={String(supportStats?.total ?? 0)} note="All cases" />
        <Metric label="Open tickets" value={String(supportStats?.open ?? 0)} note="Needs action" accent />
        <Metric label="Unassigned" value={String(supportStats?.unassigned ?? 0)} note="Queue risk" />
        <Metric label="Critical tickets" value={String(supportStats?.critical ?? supportStats?.urgent ?? 0)} note="High impact" />
        <Metric label="Overdue tickets" value={String(supportStats?.overdue ?? 0)} note="SLA breached / due" />
        <Metric label="Awaiting response" value={String(supportStats?.awaitingResponse ?? ((supportStats?.waitingCustomer ?? 0) + (supportStats?.waitingMerchant ?? 0) + (supportStats?.waitingCourier ?? 0) + (supportStats?.waitingThirdParty ?? 0)))} note="Waiting parties" />
        <Metric label="Resolved tickets" value={String(supportStats?.resolved ?? 0)} note={`${supportStats?.closed ?? 0} closed`} />
        <Metric label="SLA compliance" value={`${supportStats?.slaCompliancePct ?? 100}%`} note={`Avg first response ${(supportStats?.avgFirstResponseMinutes ?? 0)}m`} />
      </div>
    </div>

    <div className="panel"><div className="panel-head"><div><p className="eyebrow">SEARCH & FILTERS</p><h2>Ticket queue</h2></div><button className="ghost" onClick={() => void loadSupportTickets(true)}>Refresh</button></div>
      <div className="inline-form" style={{ marginBottom: 12, flexWrap: "wrap", gap: 8 }}>
        <input defaultValue={supportQuery} onChange={(e) => { const v = e.target.value; window.clearTimeout((window as any).__adminSupportSearchT); (window as any).__adminSupportSearchT = window.setTimeout(() => setSupportQuery(v), 300); }} placeholder="Search subject/order/phone/category/ticket #" style={{ minWidth: 260 }} />
        <select value={supportRole} onChange={(e) => setSupportRole(e.target.value)}><option value="">All roles</option>{["customer", "merchant", "courier", "admin", "support", "operations"].map((r) => <option key={r} value={r}>{r}</option>)}</select>
        <select value={supportCategory} onChange={(e) => setSupportCategory(e.target.value)}><option value="">All categories</option>{supportCategories.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}</select>
        <select value={supportPriority} onChange={(e) => setSupportPriority(e.target.value)}><option value="">All priorities</option>{["LOW", "NORMAL", "HIGH", "CRITICAL", "URGENT"].map((s) => <option key={s} value={s}>{s}</option>)}</select>
        <select value={supportStatus} onChange={(e) => setSupportStatus(e.target.value)}><option value="">All statuses</option>{TICKET_STATUSES.map((s) => <option key={s} value={s}>{s.replaceAll("_", " ")}</option>)}</select>
        <select value={supportAssignee} onChange={(e) => setSupportAssignee(e.target.value)}><option value="">All agents</option>{supportAgents.map((a) => <option key={a.id} value={a.id}>{a.displayName ?? a.phoneE164 ?? a.id.slice(0, 8)}</option>)}</select>
        <label className="check-row"><input type="checkbox" checked={supportUnassigned} onChange={(e) => setSupportUnassigned(e.target.checked)} /> Unassigned</label>
        <label className="check-row"><input type="checkbox" checked={supportOverdue} onChange={(e) => setSupportOverdue(e.target.checked)} /> Overdue</label>
        <label>From<input type="date" value={supportFrom} onChange={(e) => setSupportFrom(e.target.value)} /></label>
        <label>To<input type="date" value={supportTo} onChange={(e) => setSupportTo(e.target.value)} /></label>
        <button type="button" onClick={() => void loadSupportTickets(true)}>Apply</button>
      </div>
      <div className="table-wrap"><table><thead><tr><th>Ticket</th><th>Role</th><th>Category</th><th>Priority</th><th>Status</th><th>Assignee</th><th>SLA</th><th>Updated</th></tr></thead><tbody>{supportTickets.map((ticket) => <tr key={ticket.id} onClick={() => void openTicket(ticket.id)} className="clickable-row"><td><strong>{ticket.ticketNumber ? `${ticket.ticketNumber} · ` : ""}{ticket.subject}</strong><small className="block">{ticket.requesterName ?? ticket.requesterPhone ?? "Unknown"} · {ticket.orderNumber ?? "No order"}</small></td><td>{ticket.requesterRole ?? "—"}</td><td>{ticket.category}{ticket.subcategory ? `/${ticket.subcategory}` : ""}</td><td><span className={`status-pill ${ticket.priority === "CRITICAL" || ticket.priority === "URGENT" || ticket.priority === "HIGH" ? "urgent" : ""}`}>{ticket.priority}</span></td><td><span className="status-text">{ticket.status.replaceAll("_", " ")}</span></td><td>{ticket.assigneeName ?? (ticket.assignedTo ? ticket.assignedTo.slice(0, 8) : "Unassigned")}</td><td>{ticket.overdue ? <span className="status-pill danger">Overdue</span> : <span className="status-pill">On track</span>}</td><td>{shortDate(ticket.updatedAt)}</td></tr>)}</tbody></table>{!supportTickets.length && <p className="empty">No support cases match these filters.</p>}{supportHasMore ? <div style={{ padding: "8px 0" }}><button type="button" className="ghost" disabled={supportLoadingMore} onClick={() => void loadSupportTickets(false)}>{supportLoadingMore ? "Loading…" : "Load more"}</button></div> : null}</div>
    </div>

    <div className="two-column">
      <div className="panel stack">{ticketDetail ? <><div className="panel-head"><div><p className="eyebrow">CASE {ticketDetail.ticketNumber ?? ticketDetail.id.slice(0, 8)}</p><h2>{ticketDetail.subject}</h2><p className="muted">{ticketDetail.requesterName ?? ticketDetail.requesterPhone ?? "Unknown requester"}{ticketDetail.requesterRole ? ` · ${ticketDetail.requesterRole}` : ""} · {ticketDetail.category}{ticketDetail.subcategory ? ` / ${ticketDetail.subcategory}` : ""}</p>{ticketDetail.orderNumber ? <p className="muted">Order {ticketDetail.orderNumber}</p> : <p className="muted">No linked order</p>}{ticketDetail.description ? <p className="muted">{ticketDetail.description}</p> : null}</div><span className={`status-pill ${ticketDetail.overdue ? "danger" : ""}`}>{ticketDetail.status.replaceAll("_", " ")}</span></div>
        <div className="form-grid">
          <label>Status<select value={ticketStatus} onChange={(e) => setTicketStatus(e.target.value)}>{TICKET_STATUSES.map((s) => <option key={s} value={s}>{s.replaceAll("_", " ")}</option>)}</select></label>
          <label>Priority<select value={ticketPriority} onChange={(e) => setTicketPriority(e.target.value)}>{["LOW", "NORMAL", "HIGH", "CRITICAL"].map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
          <label>Category<select value={ticketCategory} onChange={(e) => { setTicketCategory(e.target.value); setTicketSubcategory(""); }}>{supportCategories.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}</select></label>
          <label>Subcategory<select value={ticketSubcategory} onChange={(e) => setTicketSubcategory(e.target.value)}><option value="">(none)</option>{(supportCategories.find((c) => c.code === ticketCategory)?.subcategories ?? []).map((s) => <option key={s} value={s}>{s.replaceAll("_", " ")}</option>)}</select></label>
          <label>Assign agent<select value={ticketAssignee} onChange={(e) => setTicketAssignee(e.target.value)}><option value="">Unassigned</option>{supportAgents.map((a) => <option key={a.id} value={a.id}>{(a.displayName ?? a.phoneE164 ?? a.id.slice(0, 8)) + ` (${a.roles.join("/")})`}</option>)}</select></label>
          <label>Resolution / action note<input value={ticketResolution} onChange={(e) => setTicketResolution(e.target.value)} placeholder="Required for resolve/escalate/waiting states" maxLength={2000} /></label>
        </div>
        <div className="toolbar-inline" style={{ flexWrap: "wrap", gap: 8 }}>
          <button type="button" onClick={() => void updateTicketStatus()}>Update status</button>
          <button type="button" className="ghost" onClick={() => void updateTicketPriority()}>Update priority</button>
          <button type="button" className="ghost" onClick={() => void updateTicketCategory()}>Update category</button>
          <button type="button" className="ghost" onClick={() => void assignTicket()}>Assign</button>
          <button type="button" className="ghost" onClick={() => void escalateTicket()}>Escalate</button>
          <button type="button" className="ghost" onClick={() => void adminReopenTicket()}>Reopen</button>
        </div>
        <div className="inline-form"><input value={ticketEvidenceRequest} onChange={(e) => setTicketEvidenceRequest(e.target.value)} placeholder="Request more evidence / info from requester" maxLength={2000} /><button type="button" className="ghost" onClick={() => void requestEvidence()}>Request evidence</button></div>
        <div className="stack"><p className="eyebrow">CONVERSATION / INTERNAL NOTES</p>{ticketMsgLimit < 500 && ticketDetail.messages.length >= 60 ? <button type="button" className="ghost" disabled={ticketLoading} onClick={() => void openTicket(ticketDetail.id, true)}>{ticketLoading ? "Loading…" : "Load earlier messages"}</button> : null}<div className="message-list">{ticketDetail.messages.map((message) => <article className="message" key={message.id}><strong>{message.isInternal ? "Internal note" : (message.senderName ?? (message.senderRole === "CUSTOMER" ? "Customer" : "Support/Staff"))}</strong><p>{message.body}</p>{(ticketDetail.attachments ?? []).filter((a) => a.messageId === message.id).map((a) => <small key={a.id} className="block">Evidence: <button type="button" className="link-button" onClick={() => void openAttachment(a.id, a.fileName)}>{a.fileName}</button> <span className="muted">({a.contentType}, {Math.max(1, Math.round(a.sizeBytes / 1024))} KB)</span></small>)}<small>{shortDate(message.createdAt)}</small></article>)}{!ticketDetail.messages.length && <p className="empty">No messages yet.</p>}</div></div>
        <form className="inline-form" onSubmit={replyToTicket}><input value={ticketReply} onChange={(event) => setTicketReply(event.target.value)} placeholder="Reply to requester / add internal note" maxLength={4000} required /><label className="check-row"><input type="checkbox" checked={ticketInternal} onChange={(e) => setTicketInternal(e.target.checked)} /> Internal note</label><button>Send</button></form>
      </> : <div className="empty"><h3>Select a case</h3><p>Open a support ticket to investigate, reply, escalate, or resolve.</p></div>}</div>

      <div className="panel stack"><div className="panel-head"><div><p className="eyebrow">INVESTIGATION CONTEXT</p><h2>Order, payment, delivery, dispute</h2></div></div>
        {ticketContext ? <>
          <div className="stack"><strong>Requester</strong><small className="block">{ticketContext.requester?.displayName ?? ticketDetail?.requesterName ?? "—"} · {ticketContext.requester?.phoneE164 ?? ticketDetail?.requesterPhone ?? "—"}</small><small className="block">Role: {ticketContext.ticket?.requesterRole ?? ticketDetail?.requesterRole ?? "—"} · User: {ticketContext.requester?.id ?? "—"}</small></div>
          <div className="stack"><strong>Order / payment</strong>{ticketContext.order ? <><small className="block">Order {(ticketContext.order as any).order_number} · {(ticketContext.order as any).status} · payment {(ticketContext.order as any).payment_status ?? "—"}</small><small className="block">Merchant: {(ticketContext.order as any).merchant_name ?? "—"} · Customer: {(ticketContext.order as any).customer_name ?? "—"} {(ticketContext.order as any).customer_phone ?? ""}</small><small className="block">Total: {(ticketContext.order as any).total_minor ?? 0} {(ticketContext.order as any).currency ?? ""}</small></> : <small className="block">No linked order.</small>}</div>
          <div className="stack"><strong>Payments</strong>{((ticketContext.payments as any[]) ?? []).length ? (ticketContext.payments as any[]).slice(0, 5).map((p: any) => <small key={p.id} className="block">{p.provider} · {p.status} · {p.amountMinor} {p.currency} {p.failureReason ? `· ${p.failureReason}` : ""}</small>) : <small className="block">No payments.</small>}</div>
          <div className="stack"><strong>Refunds</strong>{((ticketContext.refunds as any[]) ?? []).length ? (ticketContext.refunds as any[]).slice(0, 5).map((r: any) => <small key={r.id} className="block">{r.status} · {r.amountMinor} {r.currency} {r.reason ? `· ${r.reason}` : ""}</small>) : <small className="block">No refunds.</small>}</div>
          <div className="stack"><strong>Deliveries / courier</strong>{((ticketContext.deliveries as any[]) ?? []).length ? (ticketContext.deliveries as any[]).slice(0, 5).map((d: any) => <small key={d.id} className="block">{d.status} · {d.courierName ?? d.courierUserId ?? "Courier"} {d.courierPhone ?? ""}</small>) : <small className="block">No delivery assignment.</small>}</div>
          <div className="stack"><strong>Related tickets (dispute context)</strong>{((ticketContext.relatedTickets as any[]) ?? []).length ? (ticketContext.relatedTickets as any[]).slice(0, 6).map((t: any) => <small key={t.id} className="block">{t.ticketNumber ?? t.id.slice(0, 8)} · {t.status} · {t.priority} · {t.subject}</small>) : <small className="block">No related tickets.</small>}</div>
          <div className="stack"><strong>Timeline / audit</strong>{(ticketDetail?.events ?? []).length ? (ticketDetail?.events ?? []).slice().reverse().slice(0, 12).map((ev) => <small key={ev.id} className="block">{shortDate(ev.createdAt)} · {ev.actorName ?? "System"} · {ev.eventType}{ev.fromStatus || ev.toStatus ? ` (${ev.fromStatus ?? "—"} → ${ev.toStatus ?? "—"})` : ""}{ev.note ? ` · ${ev.note}` : ""}</small>) : <small className="block">No timeline events.</small>}</div>
        </> : <p className="muted">Select a ticket to load investigation context.</p>}
      </div>
    </div>

    <div className="two-column">
      <div className="panel stack"><div className="panel-head"><div><p className="eyebrow">SLA POLICY</p><h2>Response & resolution targets</h2></div>{!isAdmin ? <span className="status-pill">Admin only</span> : null}</div>
        {slaDraft ? <><div className="form-grid">
          <label className="check-row"><input type="checkbox" checked={!!slaDraft.enabled} onChange={(e) => setSlaDraft({ ...slaDraft, enabled: e.target.checked })} /> SLA enabled</label>
          <label>Timezone<input value={slaDraft.timezone ?? "Africa/Addis_Ababa"} onChange={(e) => setSlaDraft({ ...slaDraft, timezone: e.target.value })} /></label>
          <label>Reopen window (days)<input type="number" value={slaDraft.reopenWindowDays ?? 14} onChange={(e) => setSlaDraft({ ...slaDraft, reopenWindowDays: Number(e.target.value) })} /></label>
          <label>Max reopens<input type="number" value={slaDraft.maxReopens ?? 3} onChange={(e) => setSlaDraft({ ...slaDraft, maxReopens: Number(e.target.value) })} /></label>
        </div><small className="muted">Auto-escalation: overdue {String(slaDraft.autoEscalateOverdue ?? true)} · critical {String(slaDraft.autoEscalateCritical ?? true)} (configured via API policy).</small><button type="button" disabled={!isAdmin} onClick={() => void saveSlaPolicy()}>Save SLA policy</button></> : <p className="muted">Loading SLA…</p>}
      </div>
      <div className="panel stack"><div className="panel-head"><div><p className="eyebrow">SUPPORT PERFORMANCE</p><h2>Analytics</h2></div></div>
        {supportReport ? <div className="stack">
          <small className="block">Avg first response: {supportReport.metrics?.avgFirstResponseMinutes ?? 0} min · Avg resolution: {supportReport.metrics?.avgResolutionMinutes ?? 0} min · Overdue: {supportReport.metrics?.overdueCount ?? 0} · Reopened: {supportReport.metrics?.reopenedCount ?? 0} ({supportReport.metrics?.reopenedRatePct ?? 0}%) · Rating: {supportReport.metrics?.avgRating ?? 0} ({supportReport.metrics?.ratedCount ?? 0})</small>
          <small className="block">By status: {(supportReport.byStatus ?? []).map((r: any) => `${r.status}:${r.count}`).join(" · ") || "—"}</small>
          <small className="block">By priority: {(supportReport.byPriority ?? []).map((r: any) => `${r.priority}:${r.count}`).join(" · ") || "—"}</small>
          <small className="block">By role: {(supportReport.byRole ?? []).map((r: any) => `${r.role}:${r.count}`).join(" · ") || "—"}</small>
          <small className="block">Top categories: {(supportReport.byCategory ?? []).slice(0, 6).map((r: any) => `${r.category}:${r.count}`).join(" · ") || "—"}</small>
          <div className="two-column">
            <div className="table-wrap"><table><thead><tr><th>Agent workload</th><th>Active</th><th>Resolved</th></tr></thead><tbody>{(supportReport.agentWorkload ?? []).slice(0, 6).map((r: any) => <tr key={r.userId}><td>{r.name}</td><td>{r.activeCount}</td><td>{r.resolvedCount}</td></tr>)}</tbody></table>{!(supportReport.agentWorkload ?? []).length && <p className="empty">No assignments yet.</p>}</div>
            <div className="table-wrap"><table><thead><tr><th>Day</th><th>Created</th><th>Resolved</th></tr></thead><tbody>{(supportReport.byDay ?? []).slice(-7).map((r: any) => <tr key={r.day}><td>{r.day}</td><td>{r.created}</td><td>{r.resolved}</td></tr>)}</tbody></table>{!(supportReport.byDay ?? []).length && <p className="empty">No recent volume.</p>}</div>
          </div>
          <div className="table-wrap"><table><thead><tr><th>Overdue case</th><th>Priority</th><th>Status</th><th>Due</th></tr></thead><tbody>{(supportReport.overdue ?? []).slice(0, 6).map((t: any) => <tr key={t.id} className="clickable-row" onClick={() => void openTicket(t.id)}><td>{t.ticketNumber ?? t.id.slice(0, 8)} · {t.subject}</td><td>{t.priority}</td><td>{String(t.status).replaceAll("_", " ")}</td><td>{shortDate(t.resolutionDueAt ?? t.firstResponseDueAt ?? t.createdAt)}</td></tr>)}</tbody></table>{!(supportReport.overdue ?? []).length && <p className="empty">No overdue cases.</p>}</div>
        </div> : <p className="muted">No report yet.</p>}
      </div>
    </div>
  </section>;
}
