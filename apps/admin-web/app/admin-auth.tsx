"use client";

import { useState, type FormEvent } from "react";
import { requestOtp, verifyOtp, type Session } from "../lib/api";

export function NoWorkspace({ onSignedOut }: { onSignedOut: () => void }) {
  return <main className="fleet-denied">
    <div className="brand"><span className="brand-mark">d</span><div><strong>delivery_app</strong><small>workspace access</small></div></div>
    <section className="panel"><p className="eyebrow">NO ACTIVE WORKSPACE</p><h1>Access is not configured.</h1><p className="muted">This account is not a member of an active business workspace or an operations role.</p><button className="ghost" onClick={onSignedOut}>Sign out</button></section>
  </main>;
}


export function Login({ onSignedIn }: { onSignedIn: (session: Session) => void }) {
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function sendCode(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      const challenge = await requestOtp(phone.trim());
      setChallengeId(challenge.challengeId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not send the code.");
    } finally { setBusy(false); }
  }

  async function signIn(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      onSignedIn(await verifyOtp(phone.trim(), code.trim(), challengeId));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not verify the code.");
    } finally { setBusy(false); }
  }

  return <main className="login-shell">
    <section className="login-copy">
      <p className="eyebrow">DELIVERY_APP / OPERATIONS</p>
      <h1>Run the city, calmly.</h1>
      <p className="lede">A single console for the orders, couriers, merchants and money that keep delivery moving.</p>
      <div className="login-facts">
        <p><span>01</span> Review courier documents and approvals</p>
        <p><span>02</span> Trace orders, refunds and settlement exposure</p>
        <p><span>03</span> Change service zones and feature flags safely</p>
      </div>
    </section>
    <section className="login-card">
      <p className="eyebrow">STAFF ACCESS</p>
      <h2>{challengeId ? "Enter the one-time code." : "Sign in with your work phone."}</h2>
      {!challengeId ? <form onSubmit={sendCode}>
        <label>Phone number<input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+2519XXXXXXXX" autoComplete="tel" required /></label>
        {error && <p className="form-error">{error}</p>}
        <button disabled={busy}>{busy ? "Sending…" : "Send sign-in code"}</button>
        <p className="fine-print">Use the E.164 phone number attached to your staff account. Access is limited by role.</p>
      </form> : <form onSubmit={signIn}>
        <label>One-time code<input value={code} onChange={(event) => setCode(event.target.value)} inputMode="numeric" autoComplete="one-time-code" placeholder="123456" required autoFocus /></label>
        {error && <p className="form-error">{error}</p>}
        <button disabled={busy}>{busy ? "Verifying…" : "Enter operations console"}</button>
        <button type="button" className="link-button" onClick={() => { setChallengeId(""); setCode(""); setError(""); }}>Use a different number</button>
      </form>}
    </section>
  </main>;
}

