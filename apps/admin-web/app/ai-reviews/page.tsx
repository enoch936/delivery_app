"use client";

import { useCallback, useEffect, useState } from "react";
import { api, loadSession, type Session } from "../../lib/api";

type Ticket = { id: string; ticketNumber: string; subject: string; status: string; priority: string };
type SupportDraft = {
  subject: string;
  body: string;
  nextSteps: string[];
  internalNote: string;
  provider: string;
  model: string | null;
  fallbackUsed: boolean;
};

export default function AiReviewsPage() {
  const [session, setSession] = useState<Session | null>(null);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [ticketId, setTicketId] = useState("");
  const [tone, setTone] = useState("warm");
  const [language, setLanguage] = useState("en");
  const [draft, setDraft] = useState<SupportDraft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const result = await api<{ items: Ticket[] }>("/v1/admin/support/tickets?limit=100");
      setTickets(result.items ?? []);
      setTicketId((current) => current || (result.items ?? [])[0]?.id || "");
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load support tickets.");
    }
  }, []);

  useEffect(() => { setSession(loadSession()); }, []);
  useEffect(() => { if (session) void load(); }, [session, load]);

  async function generate() {
    if (!ticketId) return;
    setBusy(true); setError(null); setDraft(null);
    try {
      setDraft(await api<SupportDraft>(`/v1/admin/support/tickets/${ticketId}/reply-draft`, {
        method: "POST",
        body: JSON.stringify({ tone, language })
      }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not generate draft.");
    } finally {
      setBusy(false);
    }
  }

  if (!session) return <main className="workspace"><div className="panel"><h1>AI reviews</h1><p className="muted">Sign in through the <a href="/">operations console</a> first.</p></div></main>;
  const allowed = session.user.roles.some((role) => role === "admin" || role === "support" || role === "operations");
  if (!allowed) return <main className="workspace"><div className="panel"><h1>AI reviews</h1><p className="muted">Support or administrator access is required.</p></div></main>;

  return (
    <main className="workspace">
      <div className="workspace-head">
        <div><p className="eyebrow">Assisted operations</p><h1>AI reviews</h1><p className="muted">Generate review-only support drafts. Nothing is sent or applied automatically.</p></div>
        <button type="button" className="ghost" onClick={() => { void load(); }} disabled={busy}>Refresh</button>
      </div>
      {error ? <p className="form-error">{error}</p> : null}
      <section className="panel">
        <div className="form-grid">
          <label>Support ticket
            <select value={ticketId} onChange={(event) => setTicketId(event.target.value)}>
              <option value="">Select ticket</option>
              {tickets.map((ticket) => <option key={ticket.id} value={ticket.id}>{ticket.ticketNumber} · {ticket.subject}</option>)}
            </select>
          </label>
          <label>Tone<select value={tone} onChange={(event) => setTone(event.target.value)}><option value="warm">Warm</option><option value="concise">Concise</option><option value="premium">Premium</option></select></label>
          <label>Language<select value={language} onChange={(event) => setLanguage(event.target.value)}><option value="en">English</option><option value="am">Amharic</option></select></label>
          <button type="button" onClick={() => { void generate(); }} disabled={busy || !ticketId}>Generate draft</button>
        </div>
      </section>
      {draft ? <section className="panel" style={{ marginTop: ".9rem" }}>
        <div className="panel-head"><div><h2>{draft.subject}</h2><p className="muted">{draft.provider}{draft.model ? ` · ${draft.model}` : ""} · {draft.fallbackUsed ? "local rules" : "model output"}</p></div></div>
        <pre style={{ whiteSpace: "pre-wrap", margin: 0 }}>{draft.body}</pre>
        <div className="detail-list">
          <div><dt>Next steps</dt><dd>{draft.nextSteps.join(" · ")}</dd></div>
          <div><dt>Internal note</dt><dd>{draft.internalNote}</dd></div>
        </div>
      </section> : null}
    </main>
  );
}
