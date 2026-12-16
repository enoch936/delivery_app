"use client";

import { useEffect, useState } from "react";
import { api, loadSession, type Session } from "../../lib/api";

type ProductDraft = {
  title: string;
  description: string;
  bullets: string[];
  provider: string;
  model: string | null;
  fallbackUsed: boolean;
};

export default function AiReviewsPage() {
  const [session, setSession] = useState<Session | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [category, setCategory] = useState("");
  const [features, setFeatures] = useState("");
  const [tone, setTone] = useState("warm");
  const [language, setLanguage] = useState("en");
  const [draft, setDraft] = useState<ProductDraft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { setSession(loadSession()); }, []);

  async function generate() {
    setBusy(true); setError(null); setDraft(null);
    try {
      setDraft(await api<ProductDraft>("/v1/merchant/ai/product-description-draft", {
        method: "POST",
        body: JSON.stringify({
          displayName,
          category: category || undefined,
          features: features.split("\n").map((item) => item.trim()).filter(Boolean),
          tone,
          language
        })
      }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not generate draft.");
    } finally {
      setBusy(false);
    }
  }

  if (!session) return <main className="workspace"><div className="panel"><h1>AI reviews</h1><p className="muted">Sign in through the <a href="/">merchant console</a> first.</p></div></main>;
  if (!session.user.roles.includes("merchant_staff")) return <main className="workspace"><div className="panel"><h1>AI reviews</h1><p className="muted">Merchant staff access is required.</p></div></main>;

  return (
    <main className="workspace">
      <div className="workspace-head">
        <div><p className="eyebrow">Catalog assistance</p><h1>AI reviews</h1><p className="muted">Draft product copy for human review. Nothing is changed in the catalog automatically.</p></div>
        <a className="ghost" href="/">Full merchant console</a>
      </div>
      {error ? <p className="form-error">{error}</p> : null}
      <section className="panel">
        <div className="stack">
          <label>Product name<input value={displayName} onChange={(event) => setDisplayName(event.target.value)} /></label>
          <label>Category<input value={category} onChange={(event) => setCategory(event.target.value)} /></label>
          <label>Features, one per line<textarea value={features} onChange={(event) => setFeatures(event.target.value)} rows={4} /></label>
          <div className="form-grid">
            <label>Tone<select value={tone} onChange={(event) => setTone(event.target.value)}><option value="warm">Warm</option><option value="concise">Concise</option><option value="premium">Premium</option></select></label>
            <label>Language<select value={language} onChange={(event) => setLanguage(event.target.value)}><option value="en">English</option><option value="am">Amharic</option></select></label>
            <button type="button" onClick={() => { void generate(); }} disabled={busy || displayName.trim().length < 2}>Generate draft</button>
          </div>
        </div>
      </section>
      {draft ? <section className="panel" style={{ marginTop: ".9rem" }}>
        <div className="panel-head"><div><h2>{draft.title}</h2><p className="muted">{draft.provider}{draft.model ? ` · ${draft.model}` : ""} · {draft.fallbackUsed ? "local rules" : "model output"}</p></div></div>
        <p>{draft.description}</p>
        <div className="detail-list">{draft.bullets.map((bullet, index) => <div key={`${bullet}-${index}`}><dt>{index + 1}</dt><dd>{bullet}</dd></div>)}</div>
      </section> : null}
    </main>
  );
}
