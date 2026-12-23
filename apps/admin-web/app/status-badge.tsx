"use client";

export type StatusTone = "good" | "warn" | "bad" | "info" | "neutral";

const GOOD = new Set(["active", "approved", "paid", "succeeded", "delivered", "confirmed", "preparing", "ready_for_pickup", "picked_up", "reconciled", "collected", "available", "online", "open", "resolved"]);
const BAD = new Set(["cancelled", "failed", "refunded", "refund_pending", "rejected", "closed", "suspended", "disabled", "blocked", "hidden", "removed", "expired", "overdue", "critical"]);
const WARN = new Set(["pending", "pending_confirmation", "awaiting_payment", "pending_merchant", "waiting_customer", "waiting_merchant", "waiting_courier", "in_progress", "escalated", "under_review", "submitted", "queued", "processing", "remitting", "processing_refund"]);
const INFO = new Set(["assigned", "on_the_way", "accepted", "active_delivery", "new"]);

export function statusTone(status: string): StatusTone {
  const key = status.toLowerCase().replaceAll(" ", "_");
  if (GOOD.has(key)) return "good";
  if (BAD.has(key)) return "bad";
  if (WARN.has(key)) return "warn";
  if (INFO.has(key)) return "info";
  return "neutral";
}

export function StatusBadge({ status, label }: { status: string; label?: string | undefined }) {
  return <span className={`status-pill status-${statusTone(status)}`}>{label ?? status.replaceAll("_", " ").toLowerCase()}</span>;
}
