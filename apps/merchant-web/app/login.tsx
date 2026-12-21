"use client";

import { useState } from "react";
import { requestOtp, verifyOtp, type Session } from "../lib/api";

export function Login({ onAuthenticated }: { onAuthenticated: (session: Session) => void }) {
  const [phone, setPhone] = useState("+251918184887");
  const [code, setCode] = useState("");
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function sendCode(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true); setError(null);
    try {
      const challenge = await requestOtp(phone.trim());
      setChallengeId(challenge.challengeId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not request a code.");
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(event: React.FormEvent) {
    event.preventDefault();
    if (!challengeId) return;
    setBusy(true); setError(null);
    try {
      onAuthenticated(await verifyOtp(phone.trim(), code.trim(), challengeId));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not verify the code.");
    } finally {
      setBusy(false);
    }
  }

  return <main className="login-shell">
    <section className="login-copy">
      <p className="eyebrow">DELIVERY_APP / MERCHANT</p>
      <h1>Run the counter.<br />We handle the route.</h1>
      <p className="lede">Accept orders, keep the menu accurate, and know exactly what you will be paid.</p>
      <div className="login-facts">
        <p><span>01</span> Opaque, revocable staff sessions</p>
        <p><span>02</span> ETB pricing in exact minor units</p>
        <p><span>03</span> Every fulfilment action is audited</p>
      </div>
    </section>
    <section className="login-card">
      <p className="eyebrow">STAFF SIGN IN</p>
      <h2>{challengeId ? "Enter the six-digit code" : "Start with your phone"}</h2>
      {!challengeId ? <form onSubmit={sendCode}>
        <label>Phone number<input value={phone} onChange={(event) => setPhone(event.target.value)} inputMode="tel" autoComplete="tel" placeholder="+251918184887" required /></label>
        <button disabled={busy}>{busy ? "Requesting…" : "Send verification code"}</button>
      </form> : <form onSubmit={submitCode}>
        <label>Verification code<input value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" placeholder="000000" pattern="\d{6}" required /></label>
        <button disabled={busy || code.length !== 6}>{busy ? "Verifying…" : "Open workspace"}</button>
        <button type="button" className="link-button" onClick={() => { setChallengeId(null); setCode(""); }}>Use another number</button>
      </form>}
      {error ? <p className="form-error">{error}</p> : null}
      <p className="fine-print">Development builds can use the OTP configured by <code>OTP_DEVELOPMENT_CODE</code>. Merchant accounts must already be linked by an operator.</p>
    </section>
  </main>;
}
