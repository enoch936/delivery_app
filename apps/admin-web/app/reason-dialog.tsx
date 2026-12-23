"use client";

import { useEffect, useState } from "react";

type Props = {
  open: boolean;
  title: string;
  description?: string | undefined;
  confirmLabel?: string | undefined;
  cancelLabel?: string | undefined;
  tone?: "default" | "danger" | undefined;
  reasonLabel?: string | undefined;
  reasonPlaceholder?: string | undefined;
  reasonRequired?: boolean | undefined;
  initialReason?: string | undefined;
  submitLabelBusy?: string | undefined;
  onConfirm: (reason: string) => void | Promise<void>;
  onCancel: () => void;
};

export function ReasonDialog({
  open,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  tone = "default",
  reasonLabel,
  reasonPlaceholder,
  reasonRequired = false,
  initialReason = "",
  onConfirm,
  onCancel
}: Props) {
  const [reason, setReason] = useState(initialReason);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState("");

  useEffect(() => {
    if (open) {
      setReason(initialReason);
      setBusy(false);
      setLocalError("");
    }
  }, [open, initialReason]);

  if (!open) return null;

  const needsReason = reasonLabel != null;
  const canSubmit = !busy && (!needsReason || !reasonRequired || reason.trim().length > 0);

  async function submit() {
    if (needsReason && reasonRequired && !reason.trim()) {
      setLocalError("A reason is required.");
      return;
    }
    setBusy(true);
    setLocalError("");
    try {
      await onConfirm(reason.trim());
    } finally {
      setBusy(false);
    }
  }

  return <div className="reason-dialog-backdrop" role="dialog" aria-modal="true" aria-label={title} onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onCancel(); }}>
    <div className="reason-dialog panel">
      <div className="panel-head">
        <div>
          <p className="eyebrow">CONFIRM ACTION</p>
          <h2>{title}</h2>
        </div>
      </div>
      {description ? <p className="muted" style={{ marginTop: 0 }}>{description}</p> : null}
      {needsReason ? <label>
        {reasonLabel}{reasonRequired ? " *" : " (optional)"}
        <textarea
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          placeholder={reasonPlaceholder}
          rows={3}
          maxLength={500}
          autoFocus
        />
      </label> : null}
      {localError ? <p className="form-error" role="alert">{localError}</p> : null}
      <div className="actions" style={{ justifyContent: "flex-end" }}>
        <button type="button" className="ghost" onClick={onCancel} disabled={busy}>{cancelLabel}</button>
        <button type="button" className={tone === "danger" ? "danger" : ""} onClick={() => void submit()} disabled={!canSubmit}>
          {busy ? "Working…" : confirmLabel}
        </button>
      </div>
    </div>
  </div>;
}
