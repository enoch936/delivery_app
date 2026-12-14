"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";

type SocialReport = {
  id: string; postId: string; reportedUserId: string; reporterUserId: string; reason: string;
  details: string | null; status: string; postBody: string | null; createdAt: string;
};

export function SocialModeration({ notify }: { notify: (message: string) => void }) {
  const [status, setStatus] = useState("open");
  const [reports, setReports] = useState<SocialReport[]>([]);
  const [note, setNote] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const result = await api<{ items: SocialReport[] }>(`/v1/social/admin/reports?status=${status}&limit=100`);
      setReports(result.items ?? []);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load social reports."); }
    finally { setLoading(false); }
  }, [status]);

  useEffect(() => { void load(); }, [load]);

  async function review(report: SocialReport, decision: "hide_post" | "dismiss") {
    setBusyId(report.id);
    try {
      await api(`/v1/social/admin/reports/${report.id}`, { method: "PATCH", body: JSON.stringify({ decision, note: note.trim() || undefined }) });
      notify(decision === "hide_post" ? "Post hidden and report resolved." : "Report dismissed.");
      setNote(""); await load();
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not review this report."); }
    finally { setBusyId(null); }
  }

  return <section className="panel stack">
    <div className="panel-head"><div><p className="eyebrow">TRUST & SAFETY</p><h2>Social content reports</h2></div><button className="ghost" onClick={() => void load()} disabled={loading}>Refresh</button></div>
    <p className="muted">Review a reported post, hide content that violates the platform rules, or dismiss a report. Every decision is recorded in the audit log.</p>
    <div className="toolbar-inline">{(["open", "resolved", "dismissed"] as const).map((value) => <button key={value} className={status === value ? "selected" : "ghost"} onClick={() => setStatus(value)}>{value[0]?.toUpperCase()}{value.slice(1)}</button>)}</div>
    <label>Review note (optional)<textarea value={note} onChange={(event) => setNote(event.target.value)} rows={2} maxLength={500} placeholder="Reason for the moderation decision" /></label>
    {error ? <p className="form-error">{error}</p> : null}
    {loading ? <p className="empty">Loading reports…</p> : null}
    {!loading && !reports.length ? <p className="empty">No {status} reports.</p> : null}
    {reports.map((report) => <article className="panel" key={report.id}>
      <div className="panel-head"><div><p className="eyebrow">{report.reason.replaceAll("_", " ").toUpperCase()}</p><h3>Reported post</h3></div><span className={`status-pill ${report.status}`}>{report.status}</span></div>
      <blockquote className="audit-quote">{report.postBody || "This post contains media or a linked marketplace item."}</blockquote>
      {report.details ? <p><strong>Reporter note:</strong> {report.details}</p> : null}
      <p className="fine-print">Submitted {new Date(report.createdAt).toLocaleString()} · post {report.postId} · reporter {report.reporterUserId} · author {report.reportedUserId}</p>
      {status === "open" ? <div className="toolbar-inline"><button className="ghost danger" disabled={busyId === report.id} onClick={() => void review(report, "hide_post")}>{busyId === report.id ? "Saving…" : "Hide post"}</button><button className="ghost" disabled={busyId === report.id} onClick={() => void review(report, "dismiss")}>Dismiss report</button></div> : null}
    </article>)}
  </section>;
}
