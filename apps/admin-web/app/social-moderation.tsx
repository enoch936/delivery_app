"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";

type SocialReport = {
  id: string;
  reportType?: "post" | "community";
  kind?: "message" | "community" | "member";
  postId?: string | null;
  communityId?: string | null;
  communityName?: string | null;
  messageId?: string | null;
  messageBody?: string | null;
  reportedUserId?: string | null;
  reporterUserId?: string | null;
  reason: string;
  details?: string | null;
  status: string;
  postBody?: string | null;
  reviewNote?: string | null;
  createdAt: string;
};

type ReportKindFilter = "all" | "post" | "community";
type StatusFilter = "open" | "resolved" | "dismissed" | "all";
type ReportsResponse = { items: SocialReport[]; total?: number; totalCount?: number };

const PAGE_SIZE = 20;

function isCommunityReport(report: SocialReport): boolean {
  return report.reportType === "community" || report.kind === "message" || report.kind === "community" || report.kind === "member";
}

function label(value: string): string {
  return value.replaceAll("_", " ").replace(/\b\w/g, (char) => char.toUpperCase());
}

export function SocialModeration({ notify }: { notify: (message: string) => void }) {
  const [status, setStatus] = useState<StatusFilter>("open");
  const [kindFilter, setKindFilter] = useState<ReportKindFilter>("all");
  const [reports, setReports] = useState<SocialReport[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [offset, setOffset] = useState(0);
  const [notesById, setNotesById] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await api<ReportsResponse>(`/v1/social/admin/reports?status=${encodeURIComponent(status)}&limit=${PAGE_SIZE}&offset=${offset}`);
      const items = result.items ?? [];
      setReports(items);
      const nextTotal = typeof result.total === "number" ? result.total : typeof result.totalCount === "number" ? result.totalCount : null;
      setTotal(nextTotal);
      setNotesById((current) => {
        const next = { ...current };
        for (const item of items) {
          if (next[item.id] === undefined) next[item.id] = item.reviewNote ?? "";
        }
        return next;
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load social reports.");
    } finally {
      setLoading(false);
    }
  }, [offset, status]);

  useEffect(() => { void load(); }, [load]);

  function changeStatus(next: StatusFilter) {
    setStatus(next);
    setOffset(0);
  }

  function changeKind(next: ReportKindFilter) {
    setKindFilter(next);
    setOffset(0);
  }

  const visibleReports = reports.filter((report) => {
    const community = isCommunityReport(report);
    if (kindFilter === "post") return !community;
    if (kindFilter === "community") return community;
    return true;
  });

  async function review(report: SocialReport, decision: "hide_post" | "hide_message" | "remove_member" | "resolve" | "dismiss") {
    const actionKey = `${report.id}:${decision}`;
    setBusyKey(actionKey);
    try {
      const reportType = isCommunityReport(report) ? "community" : "post";
      await api(`/v1/social/admin/reports/${report.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          reportType,
          decision,
          reviewNote: (notesById[report.id] ?? "").trim() || undefined
        })
      });
      const message = decision === "hide_post"
        ? "Post hidden and report resolved."
        : decision === "hide_message"
          ? "Message hidden and report resolved."
          : decision === "remove_member"
            ? "Member removed and report resolved."
            : decision === "resolve"
              ? "Report resolved."
              : "Report dismissed.";
      notify(message);
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not review this report.");
    } finally {
      setBusyKey(null);
    }
  }

  const rangeStart = total === 0 ? 0 : offset + 1;
  const rangeEnd = offset + visibleReports.length;
  const canPrev = offset > 0 && !loading;
  const canNext = !loading && ((total !== null ? offset + PAGE_SIZE < total : reports.length === PAGE_SIZE));

  return <section className="panel stack">
    <div className="panel-head">
      <div><p className="eyebrow">TRUST &amp; SAFETY</p><h2>Social content reports</h2></div>
      <button className="ghost" onClick={() => void load()} disabled={loading || busyKey !== null}>Refresh</button>
    </div>
    <p className="muted">Review reported posts and community issues, record a decision, and keep every action in the audit log.</p>

    <div className="toolbar-inline">
      {([
        ["all", "All"],
        ["post", "Posts"],
        ["community", "Community"]
      ] as const).map(([value, text]) => (
        <button key={value} className={kindFilter === value ? "selected" : "ghost"} onClick={() => changeKind(value)}>{text}</button>
      ))}
    </div>

    <div className="toolbar-inline">
      {(["open", "resolved", "dismissed", "all"] as const).map((value) => (
        <button key={value} className={status === value ? "selected" : "ghost"} onClick={() => changeStatus(value)}>{label(value)}</button>
      ))}
    </div>

    {error ? <div className="stack">
      <p className="form-error">{error}</p>
      <div><button className="ghost" onClick={() => void load()} disabled={loading}>Retry</button></div>
    </div> : null}

    {loading ? <p className="empty">Loading reports?</p> : null}
    {!loading && !error && !visibleReports.length ? <p className="empty">No {status === "all" ? "" : `${status} `}{kindFilter === "all" ? "" : `${kindFilter} `}reports.</p> : null}

    {visibleReports.map((report) => {
      const community = isCommunityReport(report);
      const reportType = community ? "community" : "post";
      const kind = report.kind ?? (community ? "community" : "post");
      const noteValue = notesById[report.id] ?? "";
      const isBusy = busyKey?.startsWith(`${report.id}:`) ?? false;
      const busyAction = isBusy ? busyKey?.slice(report.id.length + 1) : null;
      return <article className="panel" key={report.id}>
        <div className="panel-head">
          <div>
            <p className="eyebrow">{community ? `COMMUNITY ? ${kind.replaceAll("_", " ").toUpperCase()}` : "POST REPORT"} ? {report.reason.replaceAll("_", " ").toUpperCase()}</p>
            <h3>{community ? (report.communityName ? `Community: ${report.communityName}` : "Community report") : "Reported post"}</h3>
          </div>
          <span className={`status-pill ${report.status}`}>{report.status}</span>
        </div>

        {community ? (
          <div className="stack">
            <p><strong>Kind:</strong> {label(kind)}</p>
            {report.communityName || report.communityId ? <p><strong>Community:</strong> {report.communityName ?? "Unnamed community"}{report.communityId ? ` (${report.communityId})` : ""}</p> : null}
            {report.messageBody ? <blockquote className="audit-quote">{report.messageBody}</blockquote> : null}
            {!report.messageBody && kind === "message" ? <p className="muted">Message content unavailable.</p> : null}
          </div>
        ) : (
          <blockquote className="audit-quote">{report.postBody || "This post contains media or a linked marketplace item."}</blockquote>
        )}

        {report.details ? <p><strong>Reporter note:</strong> {report.details}</p> : null}
        <p className="fine-print">
          Submitted {new Date(report.createdAt).toLocaleString()}
          {report.postId ? ` ? post ${report.postId}` : ""}
          {report.messageId ? ` ? message ${report.messageId}` : ""}
          {report.communityId ? ` ? community ${report.communityId}` : ""}
          {report.reporterUserId ? ` ? reporter ${report.reporterUserId}` : ""}
          {report.reportedUserId ? ` ? reported ${report.reportedUserId}` : ""}
          {` ? type ${reportType}`}
        </p>

        <label>Review note (optional)
          <textarea
            value={noteValue}
            onChange={(event) => {
              const value = event.target.value;
              setNotesById((current) => ({ ...current, [report.id]: value }));
            }}
            rows={2}
            maxLength={500}
            placeholder="Reason for the moderation decision"
            disabled={isBusy}
          />
        </label>

        {report.status === "open" ? <div className="toolbar-inline">
          {!community ? <>
            <button className="ghost danger" disabled={isBusy} onClick={() => void review(report, "hide_post")}>{busyAction === "hide_post" ? "Saving?" : "Hide post"}</button>
            <button className="ghost" disabled={isBusy} onClick={() => void review(report, "resolve")}>{busyAction === "resolve" ? "Saving?" : "Resolve"}</button>
            <button className="ghost" disabled={isBusy} onClick={() => void review(report, "dismiss")}>{busyAction === "dismiss" ? "Saving?" : "Dismiss report"}</button>
          </> : <>
            {kind === "message" ? <button className="ghost danger" disabled={isBusy} onClick={() => void review(report, "hide_message")}>{busyAction === "hide_message" ? "Saving?" : "Hide message"}</button> : null}
            {(kind === "member" || kind === "message") ? <button className="ghost danger" disabled={isBusy} onClick={() => void review(report, "remove_member")}>{busyAction === "remove_member" ? "Saving?" : "Remove member"}</button> : null}
            <button className="ghost" disabled={isBusy} onClick={() => void review(report, "resolve")}>{busyAction === "resolve" ? "Saving?" : "Resolve"}</button>
            <button className="ghost" disabled={isBusy} onClick={() => void review(report, "dismiss")}>{busyAction === "dismiss" ? "Saving?" : "Dismiss report"}</button>
          </>}
        </div> : null}
      </article>;
    })}

    <div className="toolbar-inline">
      <button className="ghost" disabled={!canPrev} onClick={() => setOffset((value) => Math.max(0, value - PAGE_SIZE))}>Previous</button>
      <button className="ghost" disabled={!canNext} onClick={() => setOffset((value) => value + PAGE_SIZE)}>Next</button>
      <span className="fine-print">
        {total !== null ? `Showing ${rangeStart}-${rangeEnd} of ${total}` : `Showing ${rangeStart}-${rangeEnd}`}
        {` ? page size ${PAGE_SIZE}`}
      </span>
    </div>
  </section>;
}
