"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  api, apiBaseUrl, downloadCsv, loadSession, logout, money, requestOtp, saveSession, shortDate,
  verifyOtp, type Session
} from "../lib/api";
import { FloatingCategoryBar, FloatingDock, FloatingNav, type FloatingItem } from "./floating-bar";
import { LiveMap } from "./live-map";
import { SocialModeration } from "./social-moderation";

type Dashboard = {
  ordersToday: number; gmvTodayMinor: number; activeOrders: number; onlineCouriers: number;
  pendingMerchants: number; pendingCouriers: number; openTickets: number; pendingRefunds: number;
  deliveriesToday: number; newUsersToday: number;
};
type DailyRow = { day: string; orders: number; delivered: number; gmvMinor: number };
type Summary = {
  orders: number; delivered: number; cancelled: number; gmvMinor: number; deliveryFeesMinor: number;
  tipsMinor: number; commissionMinor: number; refundedMinor: number; newUsers: number;
  averageOrderMinor: number; averageDeliveryMinutes: number;
};
type Finance = {
  payments: { provider: string; status: string; count: number; totalMinor: number }[];
  refunds: { status: string; count: number; totalMinor: number }[];
  ledgerBalances: { accountCode: string; accountType: string; debitMinor: number; creditMinor: number; netMinor: number }[];
};
type OrderRow = {
  id: string; orderNumber: string; status: string; paymentStatus: string; totalMinor: number;
  currency: string; merchantName: string; customerPhone: string | null; courierPhone: string | null;
  createdAt: string; deliveredAt: string | null;
};
type MerchantRow = {
  id: string; slug: string; displayName: string; status: string; rating: number; ratingCount: number;
  orderCount: number; ownerPhone: string | null; createdAt: string;
  rejectionReason: string | null; suspensionReason: string | null; pendingDocuments: number;
};
type MerchantDocumentRow = { id: string; merchantId: string; documentType: string; storageKey: string; status: string; reviewNotes: string | null; reviewedAt: string | null; createdAt: string };
type CourierRow = {
  userId: string; status: string; fullName: string | null; phoneE164: string | null; vehicleType: string | null;
  vehiclePlate: string | null; rating: number; completedDeliveries: number; rejectionReason: string | null;
  isOnline: boolean; pendingDocuments: number; createdAt: string;
};
type DocumentRow = {
  id: string; document_type: string; storage_key: string; status: string;
  review_notes: string | null; reviewed_at: string | null; created_at: string;
};
type UserRow = {
  id: string; phoneE164: string | null; email: string | null; displayName: string | null;
  accountStatus: string; roles: string[]; createdAt: string;
};
type FlagRow = { key: string; description: string; enabled: boolean; updatedAt: string };
type ZoneRow = {
  id: string; slug: string; displayName: string; isActive: boolean;
  citySlug: string; cityName: string; boundary: unknown; operatingHours: unknown;
};
type AuditRow = {
  id: string; actorUserId: string | null; action: string; entityType: string; entityId: string | null;
  requestId: string | null; metadata: unknown; createdAt: string;
};
type MerchantSettlementRow = {
  id: string; merchantId: string; merchantName: string; periodStart: string; periodEnd: string;
  grossMinor: number; commissionMinor: number; refundsMinor: number; netPayableMinor: number;
  currency: string; status: string; orderCount: number; paymentReference: string | null;
  notes: string | null; paidAt: string | null; createdAt: string;
};
type CourierPayoutRow = {
  id: string; courierUserId: string; courierName: string | null; courierPhone: string | null;
  periodStart: string; periodEnd: string; grossMinor: number; deductionsMinor: number; tipsMinor: number;
  netPayableMinor: number; currency: string; status: string; orderCount: number;
  paymentReference: string | null; notes: string | null; paidAt: string | null; createdAt: string;
};
type SettlementPreviewItem = {
  merchantId?: string; merchantName?: string; courierUserId?: string; courierName?: string | null;
  courierPhone?: string | null; currency: string; orderCount: number; grossMinor: number;
  commissionMinor?: number; tipsMinor?: number; netPayableMinor: number;
};
type SettlementPreview = { kind: string; from: string; to: string; items: SettlementPreviewItem[] };
type PayoutAccountRow = { id: string; ownerType: string; ownerId: string; provider: string; accountName: string; accountNumberLast4: string | null; currency: string; status: string; verifiedAt: string | null; createdAt: string };
type PayoutBatchItemRow = { id: string; settlementKind: string; settlementId: string; payoutAccountId: string; amountMinor: number; currency: string; status: string; providerReference: string | null; failureReason: string | null; completedAt: string | null };
type PayoutBatchRow = { id: string; provider: string; currency: string; status: string; totalAmountMinor: number; itemCount: number; submittedAt: string | null; completedAt: string | null; createdAt: string; items?: PayoutBatchItemRow[] };
type CodRow = { id: string; orderId: string; amountMinor: number; currency: string; status: string; collectedBy: string | null; collectedAt: string | null; remittedAt: string | null; remittanceReference: string | null; reconciledAt: string | null; createdAt: string };
type SubscriptionPlanRow = { id: string; slug: string; name: string; amountMinor: number; currency: string; billingInterval: string; isActive: boolean };
type SubscriptionRow = { id: string; userId: string; planId: string; status: string; startsAt: string; endsAt: string | null; canceledAt: string | null; autoRenew: boolean; createdAt: string };
type LedgerEntryRow = { id: string; ledgerId: string; accountCode: string; accountType: string; debitMinor: number; creditMinor: number; currency: string; description: string | null; referenceType: string | null; referenceId: string | null; metadata: unknown; occurredAt: string; postedAt: string };
type LedgerBalance = { accountCode: string; accountType: string; debitMinor: number; creditMinor: number; netMinor: number };
type ReconciliationSummary = {
  counts: {
    pendingPayments: number; expiredPayments: number; invalidWebhooks: number; failedWebhooks: number;
    succeededUnreflected: number; paidWithoutPayment: number; pendingMerchantSettlements: number;
    pendingCourierPayouts: number;
  };
  issues: {
    succeededWithoutOrderPaid: Array<{
      payment_id: string; provider: string; payment_status: string; order_id: string;
      order_number: string; order_payment_status: string;
    }>;
    paidWithoutSucceededPayment: Array<{
      order_id: string; order_number: string; payment_status: string; status: string;
    }>;
  };
};
type BusinessAccount = { id: string; name: string; status: string; currency: string; role: string };
type FleetDriver = {
  userId: string; name: string | null; phoneE164: string | null; accountStatus: string;
  courierStatus: string | null; vehicleType: string | null; isOnline: boolean;
  hasActiveDelivery: boolean; eligible: boolean; available: boolean;
  deliveries: number; onTimeDeliveries: number; completedAssignments: number;
};
type FleetVehicle = {
  id: string; label: string; vehicleType: string; makeModel: string | null; plateNumber: string;
  registrationExpiresOn: string | null; insuranceExpiresOn: string | null;
  isActive: boolean; assigned: boolean; eligible: boolean;
};
type FleetDelivery = {
  assignmentId: string; orderId: string; orderNumber: string; status: string; merchantName: string;
  driverUserId: string; driverName: string | null; vehicleId: string; vehicleLabel: string;
  plateNumber: string; totalMinor: number; currency: string; createdAt: string;
  deliveredAt: string | null; deliveryEstimateMinutes: number | null; assignmentStatus: string;
};
type FleetEligibleOrder = {
  id: string; orderNumber: string; status: string; merchantName: string;
  totalMinor: number; currency: string; createdAt: string;
};
type FleetSnapshot = {
  account: BusinessAccount;
  drivers: FleetDriver[];
  vehicles: FleetVehicle[];
  deliveries: FleetDelivery[];
  eligibleOrders: FleetEligibleOrder[];
  performance: { assigned: number; delivered: number; failed: number; onTime: number; onTimeRate: number };
};

type OperatorDashboard = {
  ordersToday: number; gmvTodayMinor: number; activeOrders: number;
  onlineCouriers: number; availableCouriers: number; busyCouriers: number;
  unassignedOrders: number; pendingMerchants: number; pendingCouriers: number;
  openTickets: number; pendingRefunds: number; deliveriesToday: number; newUsersToday: number;
  collectedPaymentsMinor: number; platformRevenueMinor: number; refundLiabilityMinor: number;
  cancellationRateToday: number; paymentFailureRateToday: number;
  ordersByStatus: Record<string, number>;
  operationalAlerts: { level: "info" | "warning" | "critical"; message: string }[];
};

type LiveActiveOrder = {
  id: string; orderNumber: string; status: string; merchantName: string;
  ageMinutes: number; createdAt: string;
  courierUserId: string | null; courierName: string | null; courierPhone: string | null;
  courierLocation: { latitude: number; longitude: number; lastSeenAt: string | null } | null;
  deliveryEstimateMinutes: number | null;
};
type LiveUnassigned = { id: string; orderNumber: string; status: string; merchantName: string; ageMinutes: number; createdAt: string };
type LiveCourier = {
  userId: string; fullName: string | null; phoneE164: string;
  isOnline: boolean; acceptingOffers: boolean; hasActiveOrder: boolean;
  zoneName: string | null; vehicleType: string; rating: number;
  lastSeenAt: string | null; location: { latitude: number; longitude: number } | null;
};
type LiveException = { id: string; orderNumber: string; status: string; merchantName: string; ageMinutes: number; estimateMinutes: number | null; courierName: string | null; createdAt: string };
type LiveSnapshot = { activeOrders: LiveActiveOrder[]; unassignedOrders: LiveUnassigned[]; couriers: LiveCourier[]; exceptions: LiveException[] };

type TicketRow = {
  id: string; ticketNumber?: string | null; subject: string; category: string; subcategory?: string | null; status: string; priority: string;
  requesterPhone: string | null; requesterName?: string | null; requesterRole?: string | null; orderNumber: string | null;
  assignedTo: string | null; assigneeName?: string | null; lastMessagePreview?: string | null; lastMessageAt?: string | null; overdue?: boolean;
  firstResponseAt?: string | null; firstResponseDueAt?: string | null; resolutionDueAt?: string | null; slaBreachedAt?: string | null; escalatedAt?: string | null;
  createdAt: string; updatedAt: string;
};
type TicketMessage = { id: string; senderUserId: string | null; senderRole?: string | null; senderName?: string | null; body: string; isInternal: boolean; createdAt: string };
type TicketAttachment = { id: string; messageId: string | null; fileName: string; contentType: string; sizeBytes: number; createdAt: string };
type TicketEvent = { id: string; eventType: string; note: string | null; createdAt: string; actorName?: string | null; fromStatus?: string | null; toStatus?: string | null };
type TicketDetail = TicketRow & { orderId: string | null; requesterName: string | null; requesterRole?: string | null; description?: string | null; resolutionNote?: string | null; messages: TicketMessage[]; attachments?: TicketAttachment[]; events?: TicketEvent[]; canReopen?: boolean; canRate?: boolean; rating?: number | null };
type SupportStats = { total?: number; open: number; assigned?: number; inProgress: number; waitingCustomer?: number; waitingMerchant?: number; waitingCourier?: number; waitingThirdParty?: number; awaitingResponse?: number; escalated?: number; resolved: number; closed: number; reopened?: number; cancelled?: number; critical?: number; urgent: number; overdue?: number; opened24h: number; resolved24h: number; unassigned?: number; avgFirstResponseMinutes?: number; avgResolutionMinutes?: number; avgResolutionHours?: number; slaCompliancePct?: number };

type OperatorRow = {
  id: string; phoneE164: string | null; displayName: string | null;
  accountStatus: string; roles: string[]; activeSessions: number; createdAt: string;
};

type ZonePerf = { zoneId: string; zoneName: string; citySlug: string; cityName: string; orders: number; gmvMinor: number; avgDeliveryMinutes: number; delivered: number; cancelled: number; cancellationRate: number };
type CategoryPerf = { categorySlug: string; categoryName: string; orders: number; gmvMinor: number; delivered: number; cancelled: number; avgDeliveryMinutes: number; cancellationRate: number };
type WebhookEventRow = {
  id: string; provider: string; providerEventId: string; signatureValid: boolean;
  processedAt: string | null; processingError: string | null; createdAt: string; replayable: boolean;
};

const TABS = [
  ["overview", "Overview"], ["live", "Live operations"], ["orders", "Orders & reports"], ["merchants", "Merchants"],
  ["couriers", "Couriers"], ["users", "Users"], ["settlements", "Settlements"],
  ["payout-batches", "Payout Batches"], ["cod", "COD"], ["subscriptions", "Subscriptions"], ["social", "Social reports"],
  ["ledger", "Ledger"], ["reconciliation", "Reconciliation"], ["support", "Support"], ["config", "Configuration"], ["audit", "Audit trail"]
] as const;
type Tab = (typeof TABS)[number][0];

const ROLES = ["customer", "courier", "merchant_staff", "admin", "support", "operations", "finance", "business_admin"];
const USER_STATUSES = ["active", "suspended", "disabled", "pending", "deletion_requested"];

const ADMIN_NAV: FloatingItem[] = [
  { value: "overview", label: "Overview", icon: "overview" },
  { value: "live", label: "Live", icon: "live" },
  { value: "orders", label: "Orders", icon: "orders" },
  { value: "merchants", label: "Merchants", icon: "merchants" },
  { value: "couriers", label: "Couriers", icon: "couriers" },
  { value: "users", label: "Users", icon: "users" },
  { value: "settlements", label: "Settlements", icon: "settlements" },
  { value: "payout-batches", label: "Batches", icon: "batches" },
  { value: "cod", label: "COD", icon: "cod" },
  { value: "subscriptions", label: "Subscriptions", icon: "subscriptions" },
  { value: "social", label: "Social review", icon: "support" },
  { value: "ledger", label: "Ledger", icon: "ledger" },
  { value: "reconciliation", label: "Reconciliation", icon: "reconciliation" },
  { value: "support", label: "Support", icon: "support" },
  { value: "config", label: "Config", icon: "config" },
  { value: "audit", label: "Audit", icon: "audit" }
];

const STATUS_FILTERS: Partial<Record<Tab, FloatingItem[]>> = {
  orders: [
    { value: "", label: "All", icon: "all" },
    { value: "PENDING_CONFIRMATION", label: "New", icon: "new" },
    { value: "AWAITING_PAYMENT", label: "Awaiting", icon: "pending" },
    { value: "CONFIRMED", label: "Confirmed", icon: "accepted" },
    { value: "PREPARING", label: "Preparing", icon: "preparing" },
    { value: "READY_FOR_PICKUP", label: "Ready", icon: "ready" },
    { value: "PICKED_UP", label: "Picked up", icon: "delivered" },
    { value: "DELIVERED", label: "Delivered", icon: "delivered" },
    { value: "CANCELLED", label: "Cancelled", icon: "cancelled" }
  ],
  merchants: [
    { value: "", label: "All", icon: "all" },
    { value: "pending", label: "Pending", icon: "pending" },
    { value: "active", label: "Active", icon: "accepted" },
    { value: "suspended", label: "Suspended", icon: "cancelled" },
    { value: "closed", label: "Closed", icon: "failed" }
  ],
  couriers: [
    { value: "", label: "All", icon: "all" },
    { value: "pending", label: "Pending", icon: "pending" },
    { value: "approved", label: "Approved", icon: "approved" },
    { value: "rejected", label: "Rejected", icon: "cancelled" },
    { value: "suspended", label: "Suspended", icon: "failed" }
  ],
  settlements: [
    { value: "", label: "All", icon: "all" },
    { value: "PENDING", label: "Pending", icon: "pending" },
    { value: "APPROVED", label: "Approved", icon: "approved" },
    { value: "PAID", label: "Paid", icon: "paid" },
    { value: "FAILED", label: "Failed", icon: "failed" }
  ]
};

function inputDate(daysAgo = 0): string {
  const date = new Date();
  date.setDate(date.getDate() - daysAgo);
  return date.toISOString().slice(0, 10);
}

function dateRange(from: string, to: string): { from: string; to: string } {
  const start = new Date(`${from}T00:00:00`);
  const end = new Date(`${to}T00:00:00`);
  end.setDate(end.getDate() + 1);
  return { from: start.toISOString(), to: end.toISOString() };
}

function queryRange(from: string, to: string): string {
  const range = dateRange(from, to);
  return `from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`;
}

function canViewTab(tab: string, roles: readonly string[]): boolean {
  if (roles.includes("admin")) return true;
  if (roles.includes("operations")) return tab !== "ledger";
  if (roles.includes("finance")) return ["overview", "orders", "settlements", "payout-batches", "ledger", "reconciliation", "audit"].includes(tab);
  if (roles.includes("support")) return ["overview", "orders", "merchants", "couriers", "users", "support", "audit"].includes(tab);
  return false;
}

export default function AdminHome() {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [businessMembership, setBusinessMembership] = useState<boolean | null>(null);

  useEffect(() => {
    setSession(loadSession());
    setReady(true);
  }, []);

  useEffect(() => {
    const expire = () => setSession(null);
    window.addEventListener("delivery:session-expired", expire);
    return () => window.removeEventListener("delivery:session-expired", expire);
  }, []);

  const staffAccess = session?.user.roles.some((role) => ["admin", "operations", "finance", "support"].includes(role)) ?? false;
  useEffect(() => {
    if (!session || staffAccess) {
      setBusinessMembership(false);
      return;
    }
    let active = true;
    setBusinessMembership(null);
    void api<{ items: BusinessAccount[] }>("/v1/business/accounts")
      .then((result) => {
        if (active) setBusinessMembership(result.items.some((account) => ["owner", "admin", "driver"].includes(account.role)));
      })
      .catch(() => { if (active) setBusinessMembership(false); });
    return () => { active = false; };
  }, [session, staffAccess]);

  if (!ready) return <div className="boot">Loading operations console…</div>;
  if (!session) return <Login onSignedIn={setSession} />;
  if (!staffAccess && businessMembership === true) {
    return <FleetWorkspace session={session} onSignedOut={() => { saveSession(null); setSession(null); }} />;
  }
  if (businessMembership === null && !staffAccess) return <div className="boot">Checking business access…</div>;
  if (!staffAccess) return <NoWorkspace onSignedOut={() => { saveSession(null); setSession(null); }} />;
  return <Console session={session} onSignedOut={() => { saveSession(null); setSession(null); }} />;
}

function NoWorkspace({ onSignedOut }: { onSignedOut: () => void }) {
  return <main className="fleet-denied">
    <div className="brand"><span className="brand-mark">d</span><div><strong>delivery_app</strong><small>workspace access</small></div></div>
    <section className="panel"><p className="eyebrow">NO ACTIVE WORKSPACE</p><h1>Access is not configured.</h1><p className="muted">This account is not a member of an active business workspace or an operations role.</p><button className="ghost" onClick={onSignedOut}>Sign out</button></section>
  </main>;
}

function Login({ onSignedIn }: { onSignedIn: (session: Session) => void }) {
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

type SelfProfile = { displayName: string | null; avatarUrl: string | null; phoneE164: string | null };

function avatarSource(url: string | null): string | null {
  const raw = url?.trim();
  if (!raw) return null;
  // Photos are stored as server-relative paths; the console talks to a different origin.
  return raw.startsWith("/") ? new URL(raw, apiBaseUrl().replace(/\/api$/, "")).toString() : raw;
}

/** Downscale in the browser so uploads stay small, fast and within server limits. */
async function prepareAvatarUpload(file: File) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error("Choose a JPEG, PNG, or WebP image.");
  }
  if (file.size > 8 * 1024 * 1024) throw new Error("Choose a photo smaller than 8 MB.");
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width < 64 || bitmap.height < 64) throw new Error("Choose an image at least 64×64 pixels.");
    const scale = Math.min(1, 512 / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser cannot process images.");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.86));
    if (!blob) throw new Error("Could not prepare that photo.");
    if (blob.size > 2 * 1024 * 1024) throw new Error("The processed photo is too large. Try a smaller image.");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let index = 0; index < bytes.length; index += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    }
    return { fileName: "profile-photo.jpg", contentType: "image/jpeg", dataBase64: btoa(binary) };
  } finally {
    bitmap.close();
  }
}

function AccountPhoto({ name }: { name: string | null }) {
  const [profile, setProfile] = useState<SelfProfile | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void api<SelfProfile>("/v1/users/me")
      .then((loaded) => setProfile({ displayName: loaded.displayName, avatarUrl: loaded.avatarUrl, phoneE164: loaded.phoneE164 }))
      .catch(() => undefined);
  }, []);

  const label = profile?.displayName ?? name ?? "";
  const source = avatarSource(profile?.avatarUrl ?? null);

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const payload = await prepareAvatarUpload(file);
      setProfile(await api<SelfProfile>("/v1/users/me/avatar", { method: "POST", body: JSON.stringify(payload) }));
      setOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update the profile photo.");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      setProfile(await api<SelfProfile>("/v1/users/me/avatar", { method: "DELETE" }));
      setOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not remove the profile photo.");
    } finally {
      setBusy(false);
    }
  };

  return <div style={{ position: "relative" }}>
    <button
      type="button"
      onClick={() => setOpen((value) => !value)}
      disabled={busy}
      aria-label="Profile photo options"
      aria-expanded={open}
      style={{ background: "none", border: 0, padding: 0, cursor: busy ? "progress" : "pointer", display: "grid" }}
    >
      <span className="avatar" style={{
        backgroundImage: source ? `url(${source})` : undefined,
        backgroundSize: "cover",
        backgroundPosition: "center",
        color: source ? "transparent" : undefined
      }}>
        {source ? null : (label || "OP").slice(0, 2).toUpperCase()}
      </span>
    </button>
    <input
      ref={input}
      type="file"
      accept="image/jpeg,image/png,image/webp"
      hidden
      onChange={(event) => void upload(event.target.files?.[0])}
    />
    {open ? <div className="panel" style={{ position: "absolute", right: 0, top: "calc(100% + .5rem)", zIndex: 40, display: "grid", gap: ".3rem", padding: ".45rem", minWidth: 190 }}>
      <button className="ghost" disabled={busy} onClick={() => input.current?.click()}>
        {profile?.avatarUrl ? "Replace photo" : "Add photo"}
      </button>
      {profile?.avatarUrl ? <button className="ghost" disabled={busy} onClick={() => void remove()}>Remove photo</button> : null}
      {error ? <small style={{ color: "#b42318", padding: "0 .3rem", maxWidth: 240 }}>{error}</small> : null}
    </div> : null}
  </div>;
}

function FleetWorkspace({ session, onSignedOut }: { session: Session; onSignedOut: () => void }) {
  const [accounts, setAccounts] = useState<BusinessAccount[]>([]);
  const [selectedAccountId, setSelectedAccountId] = useState("");
  const [fleet, setFleet] = useState<FleetSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [vehicleDraft, setVehicleDraft] = useState({
    label: "", vehicleType: "van", makeModel: "", plateNumber: "",
    registrationExpiresOn: "", insuranceExpiresOn: ""
  });
  const [assignmentDraft, setAssignmentDraft] = useState({ orderId: "", driverUserId: "", vehicleId: "" });
  const [driverPhone, setDriverPhone] = useState("");
  const [editingVehicle, setEditingVehicle] = useState<FleetVehicle | null>(null);
  const [vehicleEditDraft, setVehicleEditDraft] = useState({
    label: "", vehicleType: "", makeModel: "", plateNumber: "",
    registrationExpiresOn: "", insuranceExpiresOn: ""
  });

  const notify = (message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(""), 3500);
  };

  const loadAccounts = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await api<{ items: BusinessAccount[] }>("/v1/business/accounts");
      setAccounts(result.items);
      setSelectedAccountId((current) => current && result.items.some((account) => account.id === current)
        ? current
        : result.items[0]?.id ?? "");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load your business accounts.");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadFleet = useCallback(async () => {
    if (!selectedAccountId) {
      setFleet(null);
      return;
    }
    setLoading(true);
    setError("");
    try {
      setFleet(await api<FleetSnapshot>(`/v1/business/accounts/${selectedAccountId}/fleet`));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load the fleet.");
    } finally {
      setLoading(false);
    }
  }, [selectedAccountId]);

  useEffect(() => { void loadAccounts(); }, [loadAccounts]);
  useEffect(() => { if (selectedAccountId) void loadFleet(); }, [selectedAccountId, loadFleet]);

  const canManage = fleet?.account.status === "active" && ["owner", "admin"].includes(fleet.account.role);
  const selectedOrder = fleet?.eligibleOrders.find((order) => order.id === assignmentDraft.orderId);
  const selectedDriver = fleet?.drivers.find((driver) => driver.userId === assignmentDraft.driverUserId);
  const assignableVehicles = fleet?.vehicles.filter((vehicle) =>
    vehicle.eligible && !vehicle.assigned && (!selectedDriver?.vehicleType || vehicle.vehicleType === selectedDriver.vehicleType)
  ) ?? [];

  useEffect(() => {
    if (assignmentDraft.vehicleId && !assignableVehicles.some((vehicle) => vehicle.id === assignmentDraft.vehicleId)) {
      setAssignmentDraft((current) => ({ ...current, vehicleId: "" }));
    }
  }, [assignmentDraft.vehicleId, assignableVehicles]);

  async function addVehicle(event: FormEvent) {
    event.preventDefault();
    if (!fleet || !canManage) return;
    setSaving(true);
    setError("");
    try {
      await api(`/v1/business/accounts/${fleet.account.id}/fleet/vehicles`, {
        method: "POST",
        body: JSON.stringify({
          ...vehicleDraft,
          makeModel: vehicleDraft.makeModel || undefined,
          registrationExpiresOn: vehicleDraft.registrationExpiresOn || null,
          insuranceExpiresOn: vehicleDraft.insuranceExpiresOn || null
        })
      });
      setVehicleDraft({ label: "", vehicleType: "van", makeModel: "", plateNumber: "", registrationExpiresOn: "", insuranceExpiresOn: "" });
      notify("Vehicle added to fleet.");
      await loadFleet();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not add vehicle.");
    } finally {
      setSaving(false);
    }
  }

  async function toggleVehicle(vehicle: FleetVehicle) {
    if (!fleet || !canManage) return;
    setError("");
    try {
      await api(`/v1/business/accounts/${fleet.account.id}/fleet/vehicles/${vehicle.id}`, {
        method: "PATCH",
        body: JSON.stringify({ isActive: !vehicle.isActive })
      });
      notify(`${vehicle.label} ${vehicle.isActive ? "paused" : "reactivated"}.`);
      await loadFleet();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update vehicle.");
    }
  }

  async function addDriver(event: FormEvent) {
    event.preventDefault();
    if (!fleet || !canManage) return;
    setSaving(true);
    setError("");
    try {
      await api(`/v1/business/accounts/${fleet.account.id}/members`, {
        method: "POST",
        body: JSON.stringify({ phoneE164: driverPhone.trim(), role: "driver" })
      });
      setDriverPhone("");
      notify("Driver added to the business roster.");
      await loadFleet();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not add driver.");
    } finally {
      setSaving(false);
    }
  }

  async function removeDriver(driver: FleetDriver) {
    if (!fleet || !canManage || !window.confirm(`Remove ${driver.name ?? driver.phoneE164 ?? "this driver"} from this fleet?`)) return;
    setError("");
    try {
      await api(`/v1/business/accounts/${fleet.account.id}/members/${driver.userId}`, { method: "DELETE" });
      notify("Driver removed from fleet eligibility.");
      await loadFleet();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not remove driver.");
    }
  }

  async function saveVehicle(event: FormEvent) {
    event.preventDefault();
    if (!fleet || !canManage || !editingVehicle) return;
    setSaving(true);
    setError("");
    try {
      await api(`/v1/business/accounts/${fleet.account.id}/fleet/vehicles/${editingVehicle.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          ...vehicleEditDraft,
          makeModel: vehicleEditDraft.makeModel,
          registrationExpiresOn: vehicleEditDraft.registrationExpiresOn || null,
          insuranceExpiresOn: vehicleEditDraft.insuranceExpiresOn || null
        })
      });
      setEditingVehicle(null);
      notify("Vehicle eligibility details updated.");
      await loadFleet();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update vehicle.");
    } finally {
      setSaving(false);
    }
  }

  async function assignDelivery(event: FormEvent) {
    event.preventDefault();
    if (!fleet || !canManage || !assignmentDraft.orderId || !assignmentDraft.driverUserId || !assignmentDraft.vehicleId) return;
    setSaving(true);
    setError("");
    try {
      await api(`/v1/business/accounts/${fleet.account.id}/fleet/assignments`, {
        method: "POST",
        body: JSON.stringify(assignmentDraft)
      });
      setAssignmentDraft({ orderId: "", driverUserId: "", vehicleId: "" });
      notify(`${selectedOrder?.orderNumber ?? "Delivery"} assigned to ${selectedDriver?.name ?? "driver"}.`);
      await loadFleet();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not assign delivery.");
      await loadFleet();
    } finally {
      setSaving(false);
    }
  }

  async function signOut() {
    await logout();
    onSignedOut();
  }

  const account = fleet?.account ?? accounts.find((item) => item.id === selectedAccountId);
  const activeAssignments = fleet?.deliveries.filter((delivery) => !["DELIVERED", "FAILED", "CANCELLED", "REFUNDED"].includes(delivery.status)).length ?? 0;
  const eligibleDrivers = fleet?.drivers.filter((driver) => driver.eligible).length ?? 0;
  const eligibleVehicles = fleet?.vehicles.filter((vehicle) => vehicle.eligible).length ?? 0;

  return <div className="app-shell fleet-shell">
    <main className="workspace">
      <header className="workspace-topbar">
        <div className="brand"><span className="brand-mark">d</span><div><strong>delivery_app</strong><small>business fleet</small></div></div>
        <div className="workspace-user">
          <AccountPhoto name={session.user.displayName} />
          <div className="workspace-user-text"><strong>{session.user.displayName ?? session.user.phoneE164 ?? "Fleet manager"}</strong><small>Business access</small></div>
          <button className="ghost" onClick={() => void signOut()}>Sign out</button>
        </div>
      </header>
      <header className="workspace-head fleet-heading">
        <div><p className="eyebrow">FLEET OPERATIONS</p><h1>{account?.name ?? "Fleet management"}</h1></div>
        <label className="fleet-account-select">Business account
          <select value={selectedAccountId} onChange={(event) => setSelectedAccountId(event.target.value)} aria-label="Business account">
            {accounts.map((item) => <option value={item.id} key={item.id}>{item.name} · {item.status}</option>)}
          </select>
        </label>
        <button className="ghost" onClick={() => void loadFleet()} disabled={loading || !selectedAccountId}>{loading ? "Refreshing…" : "Refresh"}</button>
      </header>
      {error && <p className="form-error">{error}</p>}
      {loading && !fleet ? <div className="panel fleet-empty">Loading fleet records…</div> : !accounts.length ? <div className="panel fleet-empty"><h2>No business accounts</h2><p className="muted">This sign-in is not a member of an account with fleet access.</p></div> : fleet ? <>
        {fleet.account.status !== "active" && <div className="fleet-notice"><strong>Fleet changes are paused.</strong><span>This account must be active before vehicles or deliveries can be assigned.</span></div>}
        {fleet.account.role === "driver" && <div className="fleet-notice"><strong>Driver view</strong><span>You can review your assigned deliveries and performance. Fleet changes are reserved for business owners and admins.</span></div>}
        <section className="metric-grid fleet-metrics">
          <Metric label="Active deliveries" value={String(activeAssignments)} note="Assigned fleet work" accent />
          <Metric label="Eligible drivers" value={String(eligibleDrivers)} note="Approved courier profiles" />
          <Metric label="Eligible vehicles" value={String(eligibleVehicles)} note="Current documents" />
          <Metric label="On-time delivery" value={`${Math.round((fleet.performance.onTimeRate || 0) * 100)}%`} note={`${fleet.performance.onTime} on time of ${fleet.performance.delivered} delivered`} />
        </section>
        <section className="fleet-columns">
          <div className="stack">
            <div className="panel table-wrap">
              <div className="panel-head"><div><p className="eyebrow">PEOPLE</p><h2>Drivers</h2></div><span className="fine-print">Eligible drivers are approved courier accounts</span></div>
              {canManage && <form className="fleet-inline-form" onSubmit={addDriver}>
                <label>Add driver by account phone<input value={driverPhone} onChange={(event) => setDriverPhone(event.target.value)} placeholder="+2519XXXXXXXX" required pattern="\+[1-9][0-9]{7,14}" /></label>
                <button className="ghost" disabled={saving}>{saving ? "Adding…" : "Add driver"}</button>
              </form>}
              <table><thead><tr><th>Driver</th><th>Vehicle</th><th>Availability</th><th>Performance</th><th /></tr></thead><tbody>
                {fleet.drivers.map((driver) => <tr key={driver.userId}>
                  <td><strong>{driver.name ?? "Unnamed driver"}</strong><small className="block">{driver.phoneE164 ?? "No phone"}</small></td>
                  <td>{driver.vehicleType ?? "—"}</td>
                  <td><span className={`status-pill ${driver.available ? "active" : driver.eligible ? "pending" : "suspended"}`}>{driver.available ? "Available" : driver.eligible ? driver.hasActiveDelivery ? "On delivery" : driver.isOnline ? "Unavailable" : "Offline" : "Not eligible"}</span></td>
                  <td>{driver.deliveries} delivered<small className="block">{driver.deliveries ? Math.round(driver.onTimeDeliveries / driver.deliveries * 100) : 0}% on time</small></td>
                  <td>{canManage && <button className="ghost danger" type="button" disabled={driver.hasActiveDelivery} onClick={() => void removeDriver(driver)}>Remove</button>}</td>
                </tr>)}
              </tbody></table>
              {!fleet.drivers.length && <p className="empty">Add a business member with the driver role, then ensure their courier profile is approved.</p>}
            </div>
            <div className="panel table-wrap">
              <div className="panel-head"><div><p className="eyebrow">VEHICLES</p><h2>Fleet vehicles</h2></div><span className="fine-print">Expired documents block assignment</span></div>
              {editingVehicle && <form className="fleet-vehicle-edit" onSubmit={saveVehicle}>
                <strong>Edit {editingVehicle.label}</strong>
                <div className="fleet-form-grid">
                  <label>Fleet label<input value={vehicleEditDraft.label} onChange={(event) => setVehicleEditDraft({ ...vehicleEditDraft, label: event.target.value })} required /></label>
                  <label>Type<select value={vehicleEditDraft.vehicleType} onChange={(event) => setVehicleEditDraft({ ...vehicleEditDraft, vehicleType: event.target.value })}><option value="motorcycle">Motorcycle</option><option value="car">Car</option><option value="van">Van</option><option value="bicycle">Bicycle</option></select></label>
                  <label>Make / model<input value={vehicleEditDraft.makeModel} onChange={(event) => setVehicleEditDraft({ ...vehicleEditDraft, makeModel: event.target.value })} /></label>
                  <label>Plate number<input value={vehicleEditDraft.plateNumber} onChange={(event) => setVehicleEditDraft({ ...vehicleEditDraft, plateNumber: event.target.value })} required /></label>
                  <label>Registration expiry<input type="date" value={vehicleEditDraft.registrationExpiresOn} onChange={(event) => setVehicleEditDraft({ ...vehicleEditDraft, registrationExpiresOn: event.target.value })} /></label>
                  <label>Insurance expiry<input type="date" value={vehicleEditDraft.insuranceExpiresOn} onChange={(event) => setVehicleEditDraft({ ...vehicleEditDraft, insuranceExpiresOn: event.target.value })} /></label>
                </div>
                <div className="actions"><button className="ghost" type="button" onClick={() => setEditingVehicle(null)}>Cancel</button><button disabled={saving}>{saving ? "Saving…" : "Save vehicle"}</button></div>
              </form>}
              <table><thead><tr><th>Vehicle</th><th>Plate</th><th>Documents</th><th>Eligibility</th><th /></tr></thead><tbody>
                {fleet.vehicles.map((vehicle) => <tr key={vehicle.id}>
                  <td><strong>{vehicle.label}</strong><small className="block">{vehicle.makeModel ?? vehicle.vehicleType}</small></td>
                  <td>{vehicle.plateNumber}</td>
                  <td><small className="block">Registration: {vehicle.registrationExpiresOn ?? "No expiry"}</small><small className="block">Insurance: {vehicle.insuranceExpiresOn ?? "No expiry"}</small></td>
                  <td><span className={`status-pill ${vehicle.eligible ? "active" : "suspended"}`}>{vehicle.assigned ? "Assigned" : vehicle.eligible ? "Eligible" : vehicle.isActive ? "Documents expired" : "Inactive"}</span></td>
                  <td className="actions">{canManage && <><button className="ghost" type="button" onClick={() => { setEditingVehicle(vehicle); setVehicleEditDraft({ label: vehicle.label, vehicleType: vehicle.vehicleType, makeModel: vehicle.makeModel ?? "", plateNumber: vehicle.plateNumber, registrationExpiresOn: vehicle.registrationExpiresOn ?? "", insuranceExpiresOn: vehicle.insuranceExpiresOn ?? "" }); }}>Edit</button><button className="ghost" type="button" disabled={vehicle.assigned} onClick={() => void toggleVehicle(vehicle)}>{vehicle.isActive ? "Pause" : "Activate"}</button></>}</td>
                </tr>)}
              </tbody></table>
              {!fleet.vehicles.length && <p className="empty">No vehicles registered.</p>}
            </div>
          </div>
          <div className="stack">
            {canManage && <>
              <form className="panel fleet-form" onSubmit={addVehicle}>
                <div className="panel-head"><div><p className="eyebrow">VEHICLE REGISTER</p><h2>Add a vehicle</h2></div></div>
                <div className="fleet-form-grid">
                  <label>Fleet label<input value={vehicleDraft.label} onChange={(event) => setVehicleDraft({ ...vehicleDraft, label: event.target.value })} required maxLength={100} placeholder="East route van" /></label>
                  <label>Type<select value={vehicleDraft.vehicleType} onChange={(event) => setVehicleDraft({ ...vehicleDraft, vehicleType: event.target.value })}><option value="motorcycle">Motorcycle</option><option value="car">Car</option><option value="van">Van</option><option value="bicycle">Bicycle</option></select></label>
                  <label>Make / model<input value={vehicleDraft.makeModel} onChange={(event) => setVehicleDraft({ ...vehicleDraft, makeModel: event.target.value })} maxLength={100} /></label>
                  <label>Plate number<input value={vehicleDraft.plateNumber} onChange={(event) => setVehicleDraft({ ...vehicleDraft, plateNumber: event.target.value })} required maxLength={32} /></label>
                  <label>Registration expiry<input type="date" value={vehicleDraft.registrationExpiresOn} onChange={(event) => setVehicleDraft({ ...vehicleDraft, registrationExpiresOn: event.target.value })} /></label>
                  <label>Insurance expiry<input type="date" value={vehicleDraft.insuranceExpiresOn} onChange={(event) => setVehicleDraft({ ...vehicleDraft, insuranceExpiresOn: event.target.value })} /></label>
                </div>
                <button disabled={saving}>{saving ? "Saving…" : "Add vehicle"}</button>
              </form>
              <form className="panel fleet-form" onSubmit={assignDelivery}>
                <div className="panel-head"><div><p className="eyebrow">DISPATCH</p><h2>Assign delivery</h2></div></div>
                <label>Ready business delivery<select value={assignmentDraft.orderId} onChange={(event) => setAssignmentDraft({ orderId: event.target.value, driverUserId: "", vehicleId: "" })} required><option value="">Select eligible delivery</option>{fleet.eligibleOrders.map((order) => <option value={order.id} key={order.id}>{order.orderNumber} · {order.merchantName}</option>)}</select></label>
                <label>Available driver<select value={assignmentDraft.driverUserId} onChange={(event) => setAssignmentDraft({ ...assignmentDraft, driverUserId: event.target.value, vehicleId: "" })} required><option value="">Select driver</option>{fleet.drivers.filter((driver) => driver.available).map((driver) => <option value={driver.userId} key={driver.userId}>{driver.name ?? driver.phoneE164} · {driver.vehicleType}</option>)}</select></label>
                <label>Eligible vehicle<select value={assignmentDraft.vehicleId} onChange={(event) => setAssignmentDraft({ ...assignmentDraft, vehicleId: event.target.value })} required><option value="">Select vehicle</option>{assignableVehicles.map((vehicle) => <option value={vehicle.id} key={vehicle.id}>{vehicle.label} · {vehicle.plateNumber}</option>)}</select></label>
                <button disabled={saving || !fleet.eligibleOrders.length || !fleet.drivers.some((driver) => driver.available) || !assignableVehicles.length}>{saving ? "Assigning…" : "Assign driver and vehicle"}</button>
              </form>
            </>}
            <div className="panel table-wrap">
              <div className="panel-head"><div><p className="eyebrow">DELIVERY RECORD</p><h2>Recent fleet work</h2></div><span className="fine-print">Last 100 assigned deliveries</span></div>
              <table><thead><tr><th>Delivery</th><th>Driver / vehicle</th><th>Status</th><th>Assigned</th></tr></thead><tbody>
                {fleet.deliveries.map((delivery) => <tr key={delivery.assignmentId}>
                  <td><strong>{delivery.orderNumber}</strong><small className="block">{delivery.merchantName}</small></td>
                  <td>{delivery.driverName ?? "Driver"}<small className="block">{delivery.vehicleLabel} · {delivery.plateNumber}</small></td>
                  <td><span className={`status-pill ${delivery.status === "DELIVERED" ? "active" : ["FAILED", "CANCELLED"].includes(delivery.status) ? "failed" : "pending"}`}>{delivery.status.replaceAll("_", " ")}</span></td>
                  <td>{shortDate(delivery.createdAt)}</td>
                </tr>)}
              </tbody></table>
              {!fleet.deliveries.length && <p className="empty">No fleet deliveries yet.</p>}
            </div>
          </div>
        </section>
      </> : null}
    </main>
    {toast && <div className="toast" role="status">{toast}</div>}
  </div>;
}

function AdminRealtimeNav({
  session, items, value, onChange, label, onNewOrder, onOrderChange
}: {
  session: Session;
  items: FloatingItem[];
  value: string;
  onChange: (value: string) => void;
  label: string;
  onNewOrder: () => void;
  onOrderChange: () => void;
}) {
  const [pendingOrders, setPendingOrders] = useState<number | null>(null);
  const newOrderRef = useRef(onNewOrder);
  const orderChangeRef = useRef(onOrderChange);
  newOrderRef.current = onNewOrder;
  orderChangeRef.current = onOrderChange;

  useEffect(() => {
    let stopped = false;
    let socket: WebSocket | null = null;
    let timer = 0;
    let retry = 0;
    const catchUp = () => {
      void api<{ pendingOrderCount: number }>("/v1/realtime/snapshot")
        .then((snapshot) => setPendingOrders(snapshot.pendingOrderCount))
        .catch(() => undefined);
    };
    const connect = () => {
      const current = loadSession();
      if (stopped || !current) return;
      const base = new URL(apiBaseUrl());
      base.protocol = base.protocol === "https:" ? "wss:" : "ws:";
      base.pathname = `${base.pathname.replace(/\/$/, "")}/v1/social/ws`;
      base.search = new URLSearchParams({ access_token: current.accessToken }).toString();
      socket = new WebSocket(base);
      socket.onopen = () => { retry = 0; catchUp(); };
      socket.onmessage = (event) => {
        try {
          const message = JSON.parse(String(event.data)) as { type?: string };
          if (message.type === "order.created") newOrderRef.current();
          if (message.type === "order.created" || message.type === "order.status.changed") {
            catchUp();
            orderChangeRef.current();
          }
        } catch { /* ignore malformed events */ }
      };
      socket.onclose = () => { if (!stopped) timer = window.setTimeout(connect, Math.min(30_000, 1000 * 2 ** Math.min(retry++, 5))); };
      socket.onerror = () => socket?.close();
    };
    connect();
    return () => { stopped = true; window.clearTimeout(timer); socket?.close(); };
  }, [session.accessToken]);

  const liveItems = items.map((item) => item.value === "orders" && pendingOrders !== null
    ? { ...item, badge: pendingOrders || null }
    : item);
  return <FloatingNav items={liveItems} value={value} onChange={onChange} label={label} />;
}

function Console({ session, onSignedOut }: { session: Session; onSignedOut: () => void }) {
  const [tab, setTab] = useState<Tab>("overview");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [from, setFrom] = useState(inputDate(29));
  const [to, setTo] = useState(inputDate());
  const [statusFilter, setStatusFilter] = useState("");
  const [search, setSearch] = useState("");
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [daily, setDaily] = useState<DailyRow[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [finance, setFinance] = useState<Finance | null>(null);
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [merchants, setMerchants] = useState<MerchantRow[]>([]);
  const [merchantDocuments, setMerchantDocuments] = useState<{ merchant: MerchantRow; items: MerchantDocumentRow[] } | null>(null);
  const [couriers, setCouriers] = useState<CourierRow[]>([]);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [flags, setFlags] = useState<FlagRow[]>([]);
  const [zones, setZones] = useState<ZoneRow[]>([]);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [merchantSettlements, setMerchantSettlements] = useState<MerchantSettlementRow[]>([]);
  const [courierPayouts, setCourierPayouts] = useState<CourierPayoutRow[]>([]);
  const [merchantPreview, setMerchantPreview] = useState<SettlementPreview | null>(null);
  const [courierPreview, setCourierPreview] = useState<SettlementPreview | null>(null);
  const [reconciliation, setReconciliation] = useState<ReconciliationSummary | null>(null);
  const [webhookEvents, setWebhookEvents] = useState<WebhookEventRow[]>([]);
  const [documents, setDocuments] = useState<{ courier: CourierRow; items: DocumentRow[] } | null>(null);
  const [editingUser, setEditingUser] = useState<UserRow | null>(null);
  const [draftRoles, setDraftRoles] = useState<string[]>([]);
  const [pricing, setPricing] = useState({
    baseDeliveryFeeMinor: 0, perKmFeeMinor: 0, minimumDeliveryFeeMinor: 0,
    maximumDeliveryFeeMinor: 0, serviceFeeMinor: 0, nightSurchargeMinor: 0,
    commissionBps: 1500, currency: "ETB"
  });
  const [payoutAccounts, setPayoutAccounts] = useState<PayoutAccountRow[]>([]);
  const [payoutBatches, setPayoutBatches] = useState<PayoutBatchRow[]>([]);
  const [payoutBatchDetail, setPayoutBatchDetail] = useState<PayoutBatchRow | null>(null);
  const [codRows, setCodRows] = useState<CodRow[]>([]);
  const [subscriptionPlans, setSubscriptionPlans] = useState<SubscriptionPlanRow[]>([]);
  const [subscriptions, setSubscriptions] = useState<SubscriptionRow[]>([]);
  const [ledgerEntries, setLedgerEntries] = useState<LedgerEntryRow[]>([]);
  const [ledgerBalances, setLedgerBalances] = useState<LedgerBalance[]>([]);
  const [live, setLive] = useState<LiveSnapshot | null>(null);
  const [supportTickets, setSupportTickets] = useState<TicketRow[]>([]);
  const [supportStats, setSupportStats] = useState<SupportStats | null>(null);
  const [ticketDetail, setTicketDetail] = useState<TicketDetail | null>(null);
  const [ticketContext, setTicketContext] = useState<any | null>(null);
  const [ticketReply, setTicketReply] = useState("");
  useEffect(() => { try { const raw = window.localStorage.getItem("admin-support-reply-draft-v1"); if (raw) setTicketReply((current) => current || raw); } catch {} }, []);
  useEffect(() => { try { if (ticketReply.trim()) window.localStorage.setItem("admin-support-reply-draft-v1", ticketReply); else window.localStorage.removeItem("admin-support-reply-draft-v1"); } catch {} }, [ticketReply]);
  const [ticketInternal, setTicketInternal] = useState(false);
  const TICKET_STATUSES = ["OPEN","ASSIGNED","IN_PROGRESS","WAITING_CUSTOMER","WAITING_MERCHANT","WAITING_COURIER","WAITING_THIRD_PARTY","ESCALATED","RESOLVED","CLOSED","REOPENED","CANCELLED"];
  const [ticketStatus, setTicketStatus] = useState("OPEN");
  const [ticketStatusReason, setTicketStatusReason] = useState("");
  const [ticketPriority, setTicketPriority] = useState("NORMAL");
  const TICKET_PRIORITIES = ["LOW","NORMAL","HIGH","CRITICAL"];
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
  const [supportCategories, setSupportCategories] = useState<Array<{code:string;label:string;subcategories:string[]}>>([]);
  const [supportReport, setSupportReport] = useState<any | null>(null);
  const [supportAgents, setSupportAgents] = useState<OperatorRow[]>([]);
  const [slaDraft, setSlaDraft] = useState<any | null>(null);
  const isAdmin = session?.user.roles.includes("admin") ?? false;

  function notify(message: string) {
    setToast(message);
    window.setTimeout(() => setToast(""), 4000);
  }

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      if (tab === "overview") {
        const range = queryRange(from, to);
        const [dash, days, fin] = await Promise.all([
          api<Dashboard>("/v1/admin/dashboard"),
          api<{ items: DailyRow[] }>(`/v1/admin/reports/daily?${range}`),
          api<Finance>(`/v1/admin/reports/finance?${range}`)
        ]);
        setDashboard(dash); setDaily(days.items); setFinance(fin);
      } else if (tab === "live") {
        setLive(await api<LiveSnapshot>("/v1/operator/live"));
      } else if (tab === "orders") {
        const range = queryRange(from, to);
        const status = statusFilter ? `&status=${encodeURIComponent(statusFilter)}` : "";
        const [sum, rows] = await Promise.all([
          api<Summary>(`/v1/admin/reports/summary?${range}`),
          api<{ items: OrderRow[] }>(`/v1/admin/reports/orders?${range}${status}&limit=100`)
        ]);
        setSummary(sum); setOrders(rows.items);
      } else if (tab === "merchants") {
        const status = statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : "";
        setMerchants((await api<{ items: MerchantRow[] }>(`/v1/admin/merchants${status}`)).items);
      } else if (tab === "couriers") {
        const status = statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : "";
        setCouriers((await api<{ items: CourierRow[] }>(`/v1/admin/couriers${status}`)).items);
      } else if (tab === "users") {
        const term = search ? `?search=${encodeURIComponent(search)}` : "";
        setUsers((await api<{ items: UserRow[] }>(`/v1/admin/users${term}`)).items);
      } else if (tab === "settlements") {
        const range = dateRange(from, to);
        const status = statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : "";
        const [merchantsResult, couriersResult, merchantPreviewResult, courierPreviewResult] = await Promise.all([
          api<{ items: MerchantSettlementRow[] }>(`/v1/admin/settlements/merchants${status}`),
          api<{ items: CourierPayoutRow[] }>(`/v1/admin/settlements/couriers${status}`),
          api<SettlementPreview>(`/v1/admin/settlements/preview?kind=merchant&from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`),
          api<SettlementPreview>(`/v1/admin/settlements/preview?kind=courier&from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`)
        ]);
        setMerchantSettlements(merchantsResult.items); setCourierPayouts(couriersResult.items);
        setMerchantPreview(merchantPreviewResult); setCourierPreview(courierPreviewResult);
      } else if (tab === "payout-batches") {
        const [accounts, batches] = await Promise.all([
          api<{ items: PayoutAccountRow[] }>(`/v1/admin/payouts/accounts?ownerType=merchant&ownerId=all`),
          api<{ items: PayoutBatchRow[] }>("/v1/admin/payouts/batches")
        ]);
        setPayoutAccounts(accounts.items ?? []);
        setPayoutBatches(batches.items ?? []);
      } else if (tab === "cod") {
        setCodRows((await api<{ items: CodRow[] }>("/v1/admin/cod")).items ?? []);
      } else if (tab === "subscriptions") {
        const [plans, subs] = await Promise.all([
          api<{ items: SubscriptionPlanRow[] }>("/v1/admin/subscriptions/plans"),
          api<{ items: SubscriptionRow[] }>("/v1/admin/subscriptions")
        ]);
        setSubscriptionPlans(plans.items ?? []);
        setSubscriptions(subs.items ?? []);
      } else if (tab === "ledger") {
        const [balances, entries] = await Promise.all([
          api<{ items: LedgerBalance[] }>("/v1/admin/ledger/balances"),
          api<{ items: LedgerEntryRow[] }>("/v1/admin/ledger/entries?limit=100")
        ]);
        setLedgerBalances(balances.items ?? []);
        setLedgerEntries(entries.items ?? []);
      } else if (tab === "reconciliation") {
        const [summaryResult, eventsResult] = await Promise.all([
          api<ReconciliationSummary>("/v1/admin/reconciliation/summary"),
          api<{ items: WebhookEventRow[] }>("/v1/admin/reconciliation/webhooks?status=failed")
        ]);
        setReconciliation(summaryResult); setWebhookEvents(eventsResult.items);
      } else if (tab === "support") {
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
        setSupportTickets(ticketsResult.items); setSupportStats(statsResult);
        setSupportCategories((catsResult.items ?? []).map((c: any) => ({ code: c.code, label: c.label, subcategories: (c.subcategories ?? []).map((s: any) => s.code) })));
        setSupportReport(reportResult); setSupportAgents(agentsResult.items ?? []); if (slaResult) setSlaDraft(slaResult);
      } else if (tab === "social") {
        // The moderation panel owns its filtered report loading and review state.
      } else if (tab === "config") {
        const [flagResult, zoneResult] = await Promise.all([
          api<{ items: FlagRow[] }>("/v1/admin/feature-flags"),
          api<{ items: ZoneRow[] }>("/v1/admin/zones")
        ]);
        setFlags(flagResult.items); setZones(zoneResult.items);
      } else if (tab === "audit") {
        setAudit((await api<{ items: AuditRow[] }>("/v1/admin/audit-log")).items);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load this view.");
    } finally { setLoading(false); }
  }, [tab, from, to, statusFilter, search]);

  useEffect(() => { void load(); }, [load]);

  async function setMerchantStatus(merchant: MerchantRow, status: "active" | "suspended" | "closed", reason?: string) {
    try {
      await api(`/v1/admin/merchants/${merchant.id}/status`, { method: "PATCH", body: JSON.stringify({ status, reason: reason ?? null }) });
      notify(`${merchant.displayName} is now ${status}.`); void load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update merchant."); }
  }

  async function rejectMerchant(merchant: MerchantRow) {
    const reason = window.prompt("Rejection reason for the merchant");
    if (reason === null) return;
    try {
      await api(`/v1/admin/merchants/${merchant.id}/status`, { method: "PATCH", body: JSON.stringify({ status: "closed", reason }) });
      notify(`${merchant.displayName} rejected.`);
      void load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not reject merchant."); }
  }

  async function openMerchantDocuments(merchant: MerchantRow) {
    try {
      const result = await api<{ items: MerchantDocumentRow[] }>(`/v1/admin/merchants/${merchant.id}/documents`);
      setMerchantDocuments({ merchant, items: result.items });
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load merchant documents."); }
  }

  async function reviewMerchantDocument(document: MerchantDocumentRow, status: "approved" | "rejected") {
    try {
      await api(`/v1/admin/merchant-documents/${document.id}/review`, { method: "PATCH", body: JSON.stringify({ status, notes: status === "rejected" ? window.prompt("Review notes (optional)") ?? undefined : undefined }) });
      notify(`Document ${status}.`);
      if (merchantDocuments) await openMerchantDocuments(merchantDocuments.merchant);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not review merchant document."); }
  }

  async function reviewCourier(courier: CourierRow, decision: "approve" | "reject" | "suspend") {
    try {
      await api(`/v1/admin/couriers/${courier.userId}/review`, { method: "POST", body: JSON.stringify({ decision }) });
      notify(`${courier.fullName ?? "Courier"} ${decision === "approve" ? "approved" : decision === "reject" ? "rejected" : "suspended"}.`);
      setDocuments(null); void load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not review courier."); }
  }

  async function openDocuments(courier: CourierRow) {
    try {
      const result = await api<{ items: DocumentRow[] }>(`/v1/admin/couriers/${courier.userId}/documents`);
      setDocuments({ courier, items: result.items });
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load documents."); }
  }

  async function reviewDocument(document: DocumentRow, status: "approved" | "rejected") {
    try {
      await api(`/v1/admin/courier-documents/${document.id}/review`, { method: "PATCH", body: JSON.stringify({ status }) });
      notify(`Document ${status}.`);
      if (documents) await openDocuments(documents.courier);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not review document."); }
  }

  async function setUserStatus(user: UserRow, accountStatus: string) {
    try {
      await api(`/v1/admin/users/${user.id}/status`, { method: "PATCH", body: JSON.stringify({ accountStatus }) });
      notify(`${user.displayName ?? user.phoneE164 ?? "User"} is now ${accountStatus}.`); void load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update user."); }
  }

  async function saveRoles() {
    if (!editingUser) return;
    try {
      await api(`/v1/admin/users/${editingUser.id}/roles`, { method: "PATCH", body: JSON.stringify({ roles: draftRoles }) });
      notify("Roles updated."); setEditingUser(null); void load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update roles."); }
  }

  async function toggleFlag(flag: FlagRow) {
    try {
      await api(`/v1/admin/feature-flags/${encodeURIComponent(flag.key)}`, { method: "PATCH", body: JSON.stringify({ enabled: !flag.enabled }) });
      notify(`${flag.key} ${flag.enabled ? "disabled" : "enabled"}.`); void load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update flag."); }
  }

  async function toggleZone(zone: ZoneRow) {
    try {
      await api(`/v1/admin/zones/${zone.id}/active`, { method: "PATCH", body: JSON.stringify({ isActive: !zone.isActive }) });
      notify(`${zone.displayName} ${zone.isActive ? "paused" : "activated"}.`); void load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update zone."); }
  }

  async function savePricing(event: FormEvent) {
    event.preventDefault();
    try {
      await api("/v1/admin/pricing-rules", { method: "PUT", body: JSON.stringify({ ...pricing, serviceCategorySlug: null }) });
      notify("New pricing rule published.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not publish pricing."); }
  }

  async function exportOrders() {
    try {
      await downloadCsv(`/v1/admin/reports/orders.csv?${queryRange(from, to)}`, "orders.csv");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not export orders."); }
  }

  async function generateSettlements(kind: "merchant" | "courier") {
    try {
      const range = dateRange(from, to);
      const result = await api<{ generated: unknown[]; skipped: unknown[] }>("/v1/admin/settlements/generate", {
        method: "POST", body: JSON.stringify({ kind, ...range })
      });
      notify(`${result.generated.length} ${kind} settlement${result.generated.length === 1 ? "" : "s"} generated${result.skipped.length ? `, ${result.skipped.length} skipped` : ""}.`);
      void load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not generate settlements."); }
  }

  async function transitionSettlement(kind: "merchant" | "courier", id: string, decision: "approve" | "fail" | "pay") {
    let paymentReference: string | undefined;
    if (decision === "pay") {
      const reference = window.prompt("Bank or wallet payment reference");
      if (!reference) return;
      paymentReference = reference;
    }
    try {
      await api(`/v1/admin/settlements/${kind === "merchant" ? "merchants" : "couriers"}/${id}/transition`, {
        method: "POST", body: JSON.stringify({ decision, paymentReference })
      });
      notify(`${kind === "merchant" ? "Settlement" : "Payout"} ${decision === "pay" ? "marked paid" : decision === "approve" ? "approved" : "failed"}.`);
      void load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update settlement."); }
  }

  async function runReconciliation() {
    try {
      const result = await api<{ checked: number; succeeded: number; failed: number; pending: number; errors: number }>(
        "/v1/admin/reconciliation/payments/run", { method: "POST", body: JSON.stringify({ limit: 100 }) }
      );
      notify(`Rechecked ${result.checked}: ${result.succeeded} succeeded, ${result.failed} failed, ${result.pending} pending, ${result.errors} errors.`);
      void load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not run reconciliation."); }
  }

  async function assignLiveOrder(orderId: string, courierUserId: string, reassign = false) {
    try {
      const path = reassign ? `/v1/operator/orders/${orderId}/reassign` : `/v1/operator/orders/${orderId}/assign`;
      await api(path, { method: "POST", body: JSON.stringify({ courierUserId, ...(reassign ? { reason: "Operator reassignment" } : {}) }) });
      notify(reassign ? "Delivery reassigned." : "Delivery assigned.");
      void load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not assign delivery."); }
  }

  async function requestLiveCourier(orderId: string, courierUserId: string) {
    try {
      await api(`/v1/orders/${orderId}/courier-requests`, { method: "POST", body: JSON.stringify({ courierId: courierUserId }) });
      notify("Courier request sent. They can accept or decline.");
      void load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not request the courier."); }
  }

  async function cancelLiveOrder(orderId: string) {
    const reason = window.prompt("Cancellation reason");
    if (!reason) return;
    try {
      await api(`/v1/operator/orders/${orderId}/cancel`, { method: "POST", body: JSON.stringify({ reason }) });
      notify("Order cancelled and audit logged.");
      void load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not cancel order."); }
  }

  const [supportOffset, setSupportOffset] = useState(0);
  const [supportHasMore, setSupportHasMore] = useState(false);
  const [supportLoadingMore, setSupportLoadingMore] = useState(false);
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
        const [statsResult, reportResult] = await Promise.all([api<SupportStats>("/v1/admin/support/stats").catch(()=>null), api<any>("/v1/admin/support/report").catch(()=>null)]);
        if (statsResult) setSupportStats(statsResult); if (reportResult) setSupportReport(reportResult);
      }
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not load support tickets."); }
    finally { setSupportLoadingMore(false); }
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
      const saved = await api<any>("/v1/admin/support/sla", { method: "PUT", body: JSON.stringify(payload) }); setSlaDraft(saved); notify("SLA policy saved.");
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not save SLA policy."); }
  }
  const [ticketMsgLimit, setTicketMsgLimit] = useState(60);
  const [ticketLoading, setTicketLoading] = useState(false);
  async function openTicket(ticketId: string, full = false) {
    setTicketLoading(true);
    try {
      const lim = full ? 500 : 60;
      if (full) setTicketMsgLimit(500); else setTicketMsgLimit(60);
      const [detail, context] = await Promise.all([
        api<TicketDetail>(`/v1/admin/support/tickets/${ticketId}?messageLimit=${lim}`),
        api<any>(`/v1/admin/support/tickets/${ticketId}/context`).catch(() => null)
      ]);
      setTicketDetail(detail); setTicketContext(context);
      void api(`/v1/admin/support/tickets/${ticketId}/read`, { method: "POST" }).catch(() => undefined);
      setTicketStatus(detail.status === "OPEN" ? "IN_PROGRESS" : detail.status);
      setTicketPriority((detail.priority === "URGENT" ? "CRITICAL" : detail.priority) as any);
      setTicketCategory(detail.category || "general");
      setTicketSubcategory(detail.subcategory ?? "");
      setTicketAssignee(detail.assignedTo ?? "");
      setTicketResolution(detail.resolutionNote ?? "");
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load ticket."); }
    finally { setTicketLoading(false); }
  }

  async function replyToTicket(event: FormEvent) {
    event.preventDefault();
    if (!ticketDetail || !ticketReply.trim()) return;
    const wasInternal = ticketInternal;
    try {
      await api(`/v1/admin/support/tickets/${ticketDetail.id}/messages`, { method: "POST", body: JSON.stringify({ body: ticketReply.trim(), internal: wasInternal }) });
      setTicketReply(""); setTicketInternal(false);
      try { window.localStorage.removeItem("admin-support-reply-draft-v1"); } catch {}
      await openTicket(ticketDetail.id, ticketMsgLimit >= 500);
      notify(wasInternal ? "Internal note added." : "Support reply sent.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not reply to ticket."); }
  }
  async function openAttachment(attachmentId: string, fileName: string) {
    try {
      const base = (process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
      const token = loadSession()?.accessToken;
      const res = await fetch(`${base}/v1/support/attachments/${attachmentId}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!res.ok) throw new Error(`Download failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = fileName || 'attachment'; a.click();
      URL.revokeObjectURL(url);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not download attachment."); }
  }
  async function updateTicketStatus() {
    if (!ticketDetail) return;
    try {
      await api(`/v1/admin/support/tickets/${ticketDetail.id}/status`, { method: "PATCH", body: JSON.stringify({ status: ticketStatus, resolutionNote: (ticketStatusReason || ticketResolution).trim() || undefined }) });
      setTicketStatusReason("");
      await openTicket(ticketDetail.id);
      await load();
      notify("Ticket updated.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update ticket."); }
  }

  async function replayWebhook(event: WebhookEventRow) {
    try {
      await api(`/v1/admin/reconciliation/webhooks/${event.id}/replay`, { method: "POST" });
      notify("Webhook replayed.");
      void load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not replay webhook."); }
  }

  async function submitPayoutBatch(batchId: string) {
    try {
      await api(`/v1/admin/payouts/batches/${batchId}/submit`, { method: "POST" });
      notify("Payout batch submitted.");
      void load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not submit batch."); }
  }

  async function completePayoutItem(batchId: string, itemId: string, status: "succeeded" | "failed") {
    try {
      const providerReference = status === "succeeded" ? window.prompt("Provider reference") ?? undefined : undefined;
      const failureReason = status === "failed" ? window.prompt("Failure reason") ?? undefined : undefined;
      await api(`/v1/admin/payouts/batches/${batchId}/items/${itemId}/complete`, { method: "POST", body: JSON.stringify({ status, providerReference, failureReason }) });
      notify(`Item ${status}.`);
      void load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not complete item."); }
  }

  async function viewPayoutBatch(batchId: string) {
    try {
      const batch = await api<PayoutBatchRow>(`/v1/admin/payouts/batches/${batchId}`);
      setPayoutBatchDetail(batch);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load batch."); }
  }

  async function codAction(orderId: string, action: "collect" | "reconcile", remittanceReference?: string) {
    try {
      if (action === "collect") await api(`/v1/admin/cod/${orderId}/collect`, { method: "POST" });
      if (action === "reconcile") await api(`/v1/admin/cod/${orderId}/reconcile`, { method: "POST" });
      if (remittanceReference) await api(`/v1/admin/cod/${orderId}/remit`, { method: "POST", body: JSON.stringify({ remittanceReference }) });
      notify("COD updated.");
      void load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update COD."); }
  }

  async function signOut() {
    await logout();
    onSignedOut();
  }

  const maxDaily = Math.max(1, ...daily.map((day) => day.gmvMinor));
  const visibleNav = ADMIN_NAV.filter((item) => canViewTab(item.value, session.user.roles));

  return <div className="app-shell">
    <main className="workspace">
      <header className="workspace-topbar">
        <div className="brand"><span className="brand-mark">d</span><div><strong>delivery_app</strong><small>operations</small></div></div>
        <div className="workspace-user">
          <AccountPhoto name={session.user.displayName} />
          <div className="workspace-user-text">
            <strong>{session.user.displayName ?? session.user.phoneE164 ?? "Staff"}</strong>
            <small>{session.user.roles.join(", ") || "No assigned operator role"}</small>
          </div>
          {session.user.roles.some((role) => role === "admin" || role === "operations") ? <a className="ghost" href="/operator">Operator</a> : null}
          {session.user.roles.includes("admin") ? <a className="ghost" href="/integrations">Integrations</a> : null}
          {session.user.roles.some((role) => role === "admin" || role === "finance") ? <a className="ghost" href="/finance-overview">Finance overview</a> : null}
          {session.user.roles.some((role) => role === "admin" || role === "support" || role === "operations") ? <a className="ghost" href="/ai-reviews">AI reviews</a> : null}
          <button className="ghost" onClick={() => void signOut()}>Sign out</button>
        </div>
      </header>
      <header className="workspace-head">
        <div><p className="eyebrow">{TABS.find(([key]) => key === tab)?.[1]}</p><h1>{tab === "overview" ? "City pulse" : tab === "config" ? "System controls" : tab === "audit" ? "Audit trail" : TABS.find(([key]) => key === tab)?.[1]}</h1></div>
        <button className="ghost" onClick={() => void load()} disabled={loading}>{loading ? "Loading…" : "Refresh"}</button>
      </header>
      {STATUS_FILTERS[tab] ? <div className="context-strip">
        <FloatingCategoryBar
          items={STATUS_FILTERS[tab] ?? []}
          value={statusFilter}
          onChange={setStatusFilter}
          label="Status filters"
        />
      </div> : null}
      {error && <p className="form-error">{error}</p>}

      {tab === "overview" && <Overview dashboard={dashboard} daily={daily} finance={finance} maxDaily={maxDaily} from={from} to={to} setFrom={setFrom} setTo={setTo} />}

      {tab === "live" && <section className="stack">
        <div className="metric-grid">
          <Metric label="Active deliveries" value={String(live?.activeOrders.length ?? 0)} note="In progress" accent />
          <Metric label="Unassigned" value={String(live?.unassignedOrders.length ?? 0)} note="Dispatch queue" />
          <Metric label="Online couriers" value={String(live?.couriers.length ?? 0)} note={`${live?.couriers.filter((courier) => courier.acceptingOffers).length ?? 0} accepting offers`} />
          <Metric label="Exceptions" value={String(live?.exceptions.length ?? 0)} note="Over delivery estimate" />
        </div>
        <div className="panel live-map"><div className="panel-head"><div><p className="eyebrow">LOCATION ACCESS</p><h2>Live delivery map</h2></div><span className="fine-print">Operational view · role-scoped participants</span></div><LiveMap session={session} /></div>
        <div className="two-column"><div className="panel table-wrap"><div className="panel-head"><div><p className="eyebrow">DISPATCH</p><h2>Unassigned orders</h2></div></div><table><thead><tr><th>Order</th><th>Merchant</th><th>Age</th><th>Courier</th></tr></thead><tbody>{live?.unassignedOrders.map((order) => <tr key={order.id}><td><strong>{order.orderNumber}</strong><small className="block">{order.status}</small></td><td>{order.merchantName}</td><td>{order.ageMinutes} min</td><td><div className="inline-form"><select defaultValue="" aria-label={`Courier for ${order.orderNumber}`}><option value="" disabled>Select</option>{live.couriers.filter((courier) => courier.acceptingOffers && !courier.hasActiveOrder).map((courier) => <option value={courier.userId} key={courier.userId}>{courier.fullName ?? courier.phoneE164}</option>)}</select><button className="ghost" onClick={(event) => { const select = event.currentTarget.previousElementSibling as HTMLSelectElement; if (select.value) void assignLiveOrder(order.id, select.value); }}>Assign</button><button className="ghost" onClick={(event) => { const select = event.currentTarget.parentElement?.querySelector("select") as HTMLSelectElement | null; if (select?.value) void requestLiveCourier(order.id, select.value); }}>Request</button></div></td></tr>)}</tbody></table>{!live?.unassignedOrders.length && <p className="empty">No unassigned orders.</p>}</div><div className="panel table-wrap"><div className="panel-head"><div><p className="eyebrow">EXCEPTIONS</p><h2>Delayed deliveries</h2></div></div><table><thead><tr><th>Order</th><th>Courier</th><th>Age</th><th /></tr></thead><tbody>{live?.exceptions.map((exception) => <tr key={exception.id}><td><strong>{exception.orderNumber}</strong><small className="block">{exception.merchantName}</small></td><td>{exception.courierName ?? "Unassigned"}</td><td>{exception.ageMinutes} min</td><td><button className="ghost danger" onClick={() => void cancelLiveOrder(exception.id)}>Cancel</button></td></tr>)}</tbody></table>{!live?.exceptions.length && <p className="empty">No delayed deliveries.</p>}</div></div>
      </section>}

      {tab === "orders" && <section className="stack">
        <div className="panel">
          <div className="panel-head">
            <div><p className="eyebrow">REPORT WINDOW</p><h2>Orders & revenue</h2></div>
            <button className="ghost" onClick={() => void exportOrders()}>Export CSV</button>
          </div>
          <div className="toolbar">
            <label>From<input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
            <label>To<input type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label>
          </div>
        </div>
        {summary && <div className="metric-grid">
          <Metric label="GMV" value={money(summary.gmvMinor)} note={`${summary.orders} orders`} accent />
          <Metric label="Delivered" value={String(summary.delivered)} note={`${summary.cancelled} cancelled`} />
          <Metric label="Commission" value={money(summary.commissionMinor)} note={`Tips ${money(summary.tipsMinor)}`} />
          <Metric label="Refunded" value={money(summary.refundedMinor)} note={`Avg order ${money(summary.averageOrderMinor)}`} />
        </div>}
        <div className="panel table-wrap">
          <table><thead><tr><th>Order</th><th>Merchant</th><th>Customer</th><th>Courier</th><th>Status</th><th>Total</th><th>Created</th></tr></thead>
            <tbody>{orders.map((order) => <tr key={order.id}>
              <td><strong>{order.orderNumber}</strong></td><td>{order.merchantName}</td>
              <td>{order.customerPhone ?? "—"}</td><td>{order.courierPhone ?? "—"}</td>
              <td><span className={`status-text ${order.status.toLowerCase()}`}>{order.status.replaceAll("_", " ")}</span><small className="block">{order.paymentStatus}</small></td>
              <td>{money(order.totalMinor, order.currency)}</td><td>{shortDate(order.createdAt)}</td>
            </tr>)}</tbody>
          </table>
          {orders.length === 0 && <p className="empty">No orders in this window.</p>}
        </div>
      </section>}

      {tab === "merchants" && <section className="stack">
        <div className="panel table-wrap">
          <table><thead><tr><th>Merchant</th><th>Owner</th><th>Orders</th><th>Rating</th><th>Status</th><th>Joined</th><th /></tr></thead>
            <tbody>{merchants.map((merchant) => <tr key={merchant.id}>
              <td><strong>{merchant.displayName}</strong><small className="block">{merchant.slug}</small></td>
              <td>{merchant.ownerPhone ?? "—"}</td><td>{merchant.orderCount}</td>
              <td>{merchant.rating.toFixed(1)} <small>({merchant.ratingCount})</small></td>
              <td><span className={`status-pill ${merchant.status}`}>{merchant.status}</span>{merchant.rejectionReason ? <small className="block">{merchant.rejectionReason}</small> : null}{merchant.suspensionReason ? <small className="block">{merchant.suspensionReason}</small> : null}</td>
              <td>{shortDate(merchant.createdAt)}</td>
              <td className="actions">
                {merchant.status === "pending" && <button className="ghost" onClick={() => void setMerchantStatus(merchant, "active")}>Approve</button>}
                {merchant.status === "pending" && <button className="ghost danger" onClick={() => void rejectMerchant(merchant)}>Reject</button>}
                {merchant.status === "suspended" && <button className="ghost" onClick={() => void setMerchantStatus(merchant, "active")}>Reactivate</button>}
                {merchant.status !== "closed" && <button className="ghost danger" onClick={() => void setMerchantStatus(merchant, "suspended")}>Suspend</button>}
                <button className="ghost" onClick={() => void openMerchantDocuments(merchant)}>{merchant.pendingDocuments} docs</button>
              </td>
            </tr>)}</tbody>
          </table>
          {merchants.length === 0 && <p className="empty">No merchants match this filter.</p>}
        </div>
        {merchantDocuments && <div className="panel">
          <div className="panel-head">
            <div><p className="eyebrow">MERCHANT DOCUMENTS</p><h2>{merchantDocuments.merchant.displayName}</h2></div>
            <button className="ghost" onClick={() => setMerchantDocuments(null)}>Close</button>
          </div>
          {merchantDocuments.items.length === 0 ? <p className="muted">No documents uploaded.</p> : <div className="stack">
            {merchantDocuments.items.map((document) => <div className="document-row" key={document.id}>
              <div><strong>{document.documentType.replaceAll("_", " ")}</strong><small className="block">{document.storageKey}</small>{document.reviewNotes ? <small className="block">Review: {document.reviewNotes}</small> : null}</div>
              <span className={`status-pill ${document.status}`}>{document.status}</span>
              <div className="actions">
                <button className="ghost" onClick={() => void reviewMerchantDocument(document, "approved")}>Approve</button>
                <button className="ghost danger" onClick={() => void reviewMerchantDocument(document, "rejected")}>Reject</button>
              </div>
            </div>)}
          </div>}
        </div>}
      </section>}

      {tab === "couriers" && <section className="stack">
        <div className="panel table-wrap">
          <table><thead><tr><th>Courier</th><th>Vehicle</th><th>Rating</th><th>Deliveries</th><th>Docs</th><th>Status</th><th /></tr></thead>
            <tbody>{couriers.map((courier) => <tr key={courier.userId}>
              <td><strong>{courier.fullName ?? "Unnamed courier"}</strong><small className="block">{courier.phoneE164}{courier.isOnline ? " · online" : ""}</small></td>
              <td>{courier.vehicleType ?? "—"}<small className="block">{courier.vehiclePlate ?? ""}</small></td>
              <td>{courier.rating.toFixed(1)}</td><td>{courier.completedDeliveries}</td>
              <td><button className="ghost" onClick={() => void openDocuments(courier)}>{courier.pendingDocuments} pending</button></td>
              <td><span className={`status-pill ${courier.status}`}>{courier.status}</span></td>
              <td className="actions">
                {courier.status !== "approved" && <button className="ghost" onClick={() => void reviewCourier(courier, "approve")}>Approve</button>}
                {courier.status === "pending" && <button className="ghost danger" onClick={() => void reviewCourier(courier, "reject")}>Reject</button>}
                {courier.status === "approved" && <button className="ghost danger" onClick={() => void reviewCourier(courier, "suspend")}>Suspend</button>}
              </td>
            </tr>)}</tbody>
          </table>
          {couriers.length === 0 && <p className="empty">No couriers match this filter.</p>}
        </div>
        {documents && <div className="panel">
          <div className="panel-head">
            <div><p className="eyebrow">DOCUMENT REVIEW</p><h2>{documents.courier.fullName ?? "Courier"}</h2></div>
            <button className="ghost" onClick={() => setDocuments(null)}>Close</button>
          </div>
          {documents.items.length === 0 ? <p className="muted">No documents uploaded.</p> : <div className="stack">
            {documents.items.map((document) => <div className="document-row" key={document.id}>
              <div><strong>{document.document_type.replaceAll("_", " ")}</strong><small className="block">{document.storage_key}</small></div>
              <span className={`status-pill ${document.status}`}>{document.status}</span>
              <div className="actions">
                <button className="ghost" onClick={() => void reviewDocument(document, "approved")}>Approve</button>
                <button className="ghost danger" onClick={() => void reviewDocument(document, "rejected")}>Reject</button>
              </div>
            </div>)}
          </div>}
        </div>}
      </section>}

      {tab === "users" && <section className="stack">
        <form className="toolbar-inline" onSubmit={(event) => { event.preventDefault(); void load(); }}>
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search phone, email or name" />
          <button>Search</button>
        </form>
        {editingUser && <div className="panel">
          <div className="panel-head"><div><p className="eyebrow">ROLE ASSIGNMENT</p><h2>{editingUser.displayName ?? editingUser.phoneE164}</h2></div><button className="ghost" onClick={() => setEditingUser(null)}>Cancel</button></div>
          <div className="role-grid">{ROLES.map((role) => <label className="check" key={role}><input type="checkbox" checked={draftRoles.includes(role)} onChange={(event) => setDraftRoles((current) => event.target.checked ? [...current, role] : current.filter((item) => item !== role))} /> {role.replaceAll("_", " ")}</label>)}</div>
          <button onClick={() => void saveRoles()}>Save roles</button>
        </div>}
        <div className="panel table-wrap">
          <table><thead><tr><th>User</th><th>Contact</th><th>Roles</th><th>Status</th><th>Joined</th><th /></tr></thead>
            <tbody>{users.map((user) => <tr key={user.id}>
              <td><strong>{user.displayName ?? "Unnamed"}</strong></td><td>{user.phoneE164 ?? "—"}<small className="block">{user.email ?? ""}</small></td>
              <td>{Array.isArray(user.roles) ? user.roles.join(", ") || "—" : "—"}</td>
              <td><select value={user.accountStatus} onChange={(event) => void setUserStatus(user, event.target.value)}>{USER_STATUSES.map((status) => <option key={status} value={status}>{status.replaceAll("_", " ")}</option>)}</select></td>
              <td>{shortDate(user.createdAt)}</td>
              <td><button className="ghost" onClick={() => { setEditingUser(user); setDraftRoles(user.roles); }}>Edit roles</button></td>
            </tr>)}</tbody>
          </table>
          {users.length === 0 && <p className="empty">No users found.</p>}
        </div>
      </section>}

      {tab === "settlements" && <section className="stack">
        <div className="panel">
          <div className="panel-head">
            <div><p className="eyebrow">SETTLEMENT RUN</p><h2>Close the period, pay the partners</h2></div>
            <button className="ghost" onClick={() => void load()} disabled={loading}>{loading ? "Loading…" : "Refresh"}</button>
          </div>
          <div className="toolbar">
            <label>From<input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
            <label>To<input type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label>
          </div>
          <div className="metric-grid">
            <Metric label="Merchant payable" value={money(merchantPreview?.items.reduce((sum, item) => sum + item.netPayableMinor, 0) ?? 0)} note={`${merchantPreview?.items.length ?? 0} merchants ready`} accent />
            <Metric label="Courier payable" value={money(courierPreview?.items.reduce((sum, item) => sum + item.netPayableMinor, 0) ?? 0)} note={`${courierPreview?.items.length ?? 0} couriers ready`} />
            <Metric label="Merchant settlements" value={String(merchantSettlements.length)} note={`${merchantSettlements.filter((row) => row.status === "PENDING").length} pending`} />
            <Metric label="Courier payouts" value={String(courierPayouts.length)} note={`${courierPayouts.filter((row) => row.status === "PENDING").length} pending`} />
          </div>
          <div className="actions">
            <button onClick={() => void generateSettlements("merchant")}>Generate merchant settlements</button>
            <button className="ghost" onClick={() => void generateSettlements("courier")}>Generate courier payouts</button>
          </div>
          <p className="fine-print">Only delivered orders paid through the platform are included. Each order can be settled once; pending periods can be topped up before approval.</p>
        </div>

        <div className="panel table-wrap">
          <div className="panel-head"><div><p className="eyebrow">MERCHANTS</p><h2>Settlement batches</h2></div></div>
          <table><thead><tr><th>Period</th><th>Merchant</th><th>Orders</th><th>Gross</th><th>Commission</th><th>Net</th><th>Status</th><th /></tr></thead>
            <tbody>{merchantSettlements.map((row) => <tr key={row.id}>
              <td>{new Date(row.periodStart).toLocaleDateString()} → {new Date(row.periodEnd).toLocaleDateString()}</td>
              <td><strong>{row.merchantName}</strong>{row.paymentReference ? <small className="block">{row.paymentReference}</small> : null}</td>
              <td>{row.orderCount}</td><td>{money(row.grossMinor, row.currency)}</td><td>{money(row.commissionMinor, row.currency)}</td>
              <td><strong>{money(row.netPayableMinor, row.currency)}</strong></td>
              <td><span className={`status-pill ${row.status.toLowerCase()}`}>{row.status}</span></td>
              <td className="actions">
                {row.status === "PENDING" && <button className="ghost" onClick={() => void transitionSettlement("merchant", row.id, "approve")}>Approve</button>}
                {row.status === "APPROVED" && <button onClick={() => void transitionSettlement("merchant", row.id, "pay")}>Mark paid</button>}
                {(row.status === "PENDING" || row.status === "APPROVED") && <button className="ghost danger" onClick={() => void transitionSettlement("merchant", row.id, "fail")}>Fail</button>}
              </td>
            </tr>)}</tbody>
          </table>
          {merchantSettlements.length === 0 && <p className="empty">No merchant settlements in this filter.</p>}
        </div>

        <div className="panel table-wrap">
          <div className="panel-head"><div><p className="eyebrow">COURIERS</p><h2>Payout batches</h2></div></div>
          <table><thead><tr><th>Period</th><th>Courier</th><th>Orders</th><th>Earnings</th><th>Tips</th><th>Net</th><th>Status</th><th /></tr></thead>
            <tbody>{courierPayouts.map((row) => <tr key={row.id}>
              <td>{new Date(row.periodStart).toLocaleDateString()} → {new Date(row.periodEnd).toLocaleDateString()}</td>
              <td><strong>{row.courierName ?? "Unnamed courier"}</strong><small className="block">{row.courierPhone ?? ""}{row.paymentReference ? ` · ${row.paymentReference}` : ""}</small></td>
              <td>{row.orderCount}</td><td>{money(row.grossMinor, row.currency)}</td><td>{money(row.tipsMinor, row.currency)}</td>
              <td><strong>{money(row.netPayableMinor, row.currency)}</strong></td>
              <td><span className={`status-pill ${row.status.toLowerCase()}`}>{row.status}</span></td>
              <td className="actions">
                {row.status === "PENDING" && <button className="ghost" onClick={() => void transitionSettlement("courier", row.id, "approve")}>Approve</button>}
                {row.status === "APPROVED" && <button onClick={() => void transitionSettlement("courier", row.id, "pay")}>Mark paid</button>}
                {(row.status === "PENDING" || row.status === "APPROVED") && <button className="ghost danger" onClick={() => void transitionSettlement("courier", row.id, "fail")}>Fail</button>}
              </td>
            </tr>)}</tbody>
          </table>
          {courierPayouts.length === 0 && <p className="empty">No courier payouts in this filter.</p>}
        </div>
      </section>}

      {tab === "reconciliation" && <section className="stack">
        <div className="panel">
          <div className="panel-head">
            <div><p className="eyebrow">RECONCILIATION</p><h2>Match the ledger to the providers</h2></div>
            <button onClick={() => void runReconciliation()}>Run payment reconciliation</button>
          </div>
          <div className="metric-grid">
            <Metric label="Pending payments" value={String(reconciliation?.counts.pendingPayments ?? 0)} note={`${reconciliation?.counts.expiredPayments ?? 0} past expiry`} accent />
            <Metric label="Failed webhooks" value={String(reconciliation?.counts.failedWebhooks ?? 0)} note={`${reconciliation?.counts.invalidWebhooks ?? 0} invalid signatures`} />
            <Metric label="Payment / order drift" value={String((reconciliation?.counts.succeededUnreflected ?? 0) + (reconciliation?.counts.paidWithoutPayment ?? 0))} note="Needs manual review" />
            <Metric label="Open settlements" value={String((reconciliation?.counts.pendingMerchantSettlements ?? 0) + (reconciliation?.counts.pendingCourierPayouts ?? 0))} note={`${reconciliation?.counts.pendingMerchantSettlements ?? 0} merchant · ${reconciliation?.counts.pendingCourierPayouts ?? 0} courier`} />
          </div>
          <p className="fine-print">Reconciliation asks Chapa and Stripe for the current status of pending payments older than two minutes. Amount mismatches and provider errors are left untouched for manual review.</p>
        </div>

        <div className="panel table-wrap">
          <div className="panel-head"><div><p className="eyebrow">WEBHOOKS</p><h2>Failed events</h2></div></div>
          <table><thead><tr><th>When</th><th>Provider</th><th>Event</th><th>Error</th><th /></tr></thead>
            <tbody>{webhookEvents.map((event) => <tr key={event.id}>
              <td>{shortDate(event.createdAt)}</td><td>{event.provider}</td>
              <td><small>{event.providerEventId}</small></td>
              <td>{event.processingError ?? "—"}</td>
              <td className="actions">{event.replayable && <button className="ghost" onClick={() => void replayWebhook(event)}>Replay</button>}</td>
            </tr>)}</tbody>
          </table>
          {webhookEvents.length === 0 && <p className="empty">No failed webhook events. Good.</p>}
        </div>

        <div className="two-column">
          <div className="panel table-wrap">
            <div className="panel-head"><div><p className="eyebrow">PAYMENTS</p><h2>Provider paid, order not marked</h2></div></div>
            <table><thead><tr><th>Order</th><th>Provider</th><th>Payment</th><th>Order</th></tr></thead>
              <tbody>{reconciliation?.issues.succeededWithoutOrderPaid.map((issue) => <tr key={issue.payment_id}>
                <td>{issue.order_number}</td><td>{issue.provider}</td><td>{issue.payment_status}</td><td>{issue.order_payment_status}</td>
              </tr>)}</tbody>
            </table>
            {!reconciliation?.issues.succeededWithoutOrderPaid.length && <p className="empty">No drift found.</p>}
          </div>
          <div className="panel table-wrap">
            <div className="panel-head"><div><p className="eyebrow">ORDERS</p><h2>Paid without a payment</h2></div></div>
            <table><thead><tr><th>Order</th><th>Status</th><th>Payment</th></tr></thead>
              <tbody>{reconciliation?.issues.paidWithoutSucceededPayment.map((issue) => <tr key={issue.order_id}>
                <td>{issue.order_number}</td><td>{issue.status}</td><td>{issue.payment_status}</td>
              </tr>)}</tbody>
            </table>
            {!reconciliation?.issues.paidWithoutSucceededPayment.length && <p className="empty">No drift found.</p>}
          </div>
        </div>
      </section>}

      {tab === "support" && <section className="stack">
        <div className="panel"><div className="panel-head"><div><p className="eyebrow">SUPPORT OPERATIONS</p><h2>Advanced support dashboard</h2><p className="muted">Role-gated case management with SLA, audit trail, internal notes, and evidence review. Admin/support actions are server-validated.</p></div><span className="status-pill active">{supportStats?.open ?? 0} open · {supportStats?.critical ?? supportStats?.urgent ?? 0} critical</span></div>
          <div className="metric-grid">
            <Metric label="Total tickets" value={String(supportStats?.total ?? 0)} note="All cases" />
            <Metric label="Open tickets" value={String(supportStats?.open ?? 0)} note="Needs action" accent />
            <Metric label="Unassigned" value={String(supportStats?.unassigned ?? 0)} note="Queue risk" />
            <Metric label="Critical tickets" value={String(supportStats?.critical ?? supportStats?.urgent ?? 0)} note="High impact" />
            <Metric label="Overdue tickets" value={String(supportStats?.overdue ?? 0)} note="SLA breached / due" />
            <Metric label="Awaiting response" value={String(supportStats?.awaitingResponse ?? ((supportStats?.waitingCustomer ?? 0)+(supportStats?.waitingMerchant ?? 0)+(supportStats?.waitingCourier ?? 0)+(supportStats?.waitingThirdParty ?? 0)))} note="Waiting parties" />
            <Metric label="Resolved tickets" value={String(supportStats?.resolved ?? 0)} note={`${supportStats?.closed ?? 0} closed`} />
            <Metric label="SLA compliance" value={`${supportStats?.slaCompliancePct ?? 100}%`} note={`Avg first response ${(supportStats?.avgFirstResponseMinutes ?? 0)}m`} />
          </div>
        </div>

        <div className="panel"><div className="panel-head"><div><p className="eyebrow">SEARCH & FILTERS</p><h2>Ticket queue</h2></div><button className="ghost" onClick={() => void loadSupportTickets(true)}>Refresh</button></div>
          <div className="inline-form" style={{marginBottom:12, flexWrap:'wrap', gap:8}}>
            <input defaultValue={supportQuery} onChange={(e) => { const v = e.target.value; window.clearTimeout((window as any).__adminSupportSearchT); (window as any).__adminSupportSearchT = window.setTimeout(() => setSupportQuery(v), 300); }} placeholder="Search subject/order/phone/category/ticket #" style={{minWidth:260}} />
            <select value={supportRole} onChange={(e)=>setSupportRole(e.target.value)}><option value="">All roles</option>{['customer','merchant','courier','admin','support','operations'].map(r=><option key={r} value={r}>{r}</option>)}</select>
            <select value={supportCategory} onChange={(e) => setSupportCategory(e.target.value)}><option value="">All categories</option>{supportCategories.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}</select>
            <select value={supportPriority} onChange={(e) => setSupportPriority(e.target.value)}><option value="">All priorities</option>{['LOW','NORMAL','HIGH','CRITICAL','URGENT'].map((s) => <option key={s} value={s}>{s}</option>)}</select>
            <select value={supportStatus} onChange={(e) => setSupportStatus(e.target.value)}><option value="">All statuses</option>{TICKET_STATUSES.map((s) => <option key={s} value={s}>{s.replaceAll('_',' ')}</option>)}</select>
            <select value={supportAssignee} onChange={(e)=>setSupportAssignee(e.target.value)}><option value="">All agents</option>{supportAgents.map(a=><option key={a.id} value={a.id}>{a.displayName ?? a.phoneE164 ?? a.id.slice(0,8)}</option>)}</select>
            <label className="check-row"><input type="checkbox" checked={supportUnassigned} onChange={(e)=>setSupportUnassigned(e.target.checked)} /> Unassigned</label>
            <label className="check-row"><input type="checkbox" checked={supportOverdue} onChange={(e)=>setSupportOverdue(e.target.checked)} /> Overdue</label>
            <label>From<input type="date" value={supportFrom} onChange={(e)=>setSupportFrom(e.target.value)} /></label>
            <label>To<input type="date" value={supportTo} onChange={(e)=>setSupportTo(e.target.value)} /></label>
            <button type="button" onClick={() => void loadSupportTickets(true)}>Apply</button>
          </div>
          <div className="table-wrap"><table><thead><tr><th>Ticket</th><th>Role</th><th>Category</th><th>Priority</th><th>Status</th><th>Assignee</th><th>SLA</th><th>Updated</th></tr></thead><tbody>{supportTickets.map((ticket) => <tr key={ticket.id} onClick={() => void openTicket(ticket.id)} className="clickable-row"><td><strong>{ticket.ticketNumber ? `${ticket.ticketNumber} · ` : ""}{ticket.subject}</strong><small className="block">{ticket.requesterName ?? ticket.requesterPhone ?? "Unknown"} · {ticket.orderNumber ?? "No order"}</small></td><td>{ticket.requesterRole ?? "—"}</td><td>{ticket.category}{ticket.subcategory ? `/${ticket.subcategory}` : ""}</td><td><span className={`status-pill ${ticket.priority === 'CRITICAL' || ticket.priority === 'URGENT' || ticket.priority === 'HIGH' ? 'urgent' : ''}`}>{ticket.priority}</span></td><td><span className="status-text">{ticket.status.replaceAll('_',' ')}</span></td><td>{ticket.assigneeName ?? (ticket.assignedTo ? ticket.assignedTo.slice(0,8) : 'Unassigned')}</td><td>{ticket.overdue ? <span className="status-pill danger">Overdue</span> : <span className="status-pill">On track</span>}</td><td>{shortDate(ticket.updatedAt)}</td></tr>)}</tbody></table>{!supportTickets.length && <p className="empty">No support cases match these filters.</p>}{supportHasMore ? <div style={{padding:'8px 0'}}><button type="button" className="ghost" disabled={supportLoadingMore} onClick={() => void loadSupportTickets(false)}>{supportLoadingMore ? 'Loading…' : 'Load more'}</button></div> : null}</div>
        </div>

        <div className="two-column">
        <div className="panel stack">{ticketDetail ? <><div className="panel-head"><div><p className="eyebrow">CASE {ticketDetail.ticketNumber ?? ticketDetail.id.slice(0, 8)}</p><h2>{ticketDetail.subject}</h2><p className="muted">{ticketDetail.requesterName ?? ticketDetail.requesterPhone ?? "Unknown requester"}{ticketDetail.requesterRole ? ` · ${ticketDetail.requesterRole}` : ""} · {ticketDetail.category}{ticketDetail.subcategory ? ` / ${ticketDetail.subcategory}` : ""}</p>{ticketDetail.orderNumber ? <p className="muted">Order {ticketDetail.orderNumber}</p> : <p className="muted">No linked order</p>}{ticketDetail.description ? <p className="muted">{ticketDetail.description}</p> : null}</div><span className={`status-pill ${ticketDetail.overdue ? 'danger' : ''}`}>{ticketDetail.status.replaceAll('_',' ')}</span></div>
          <div className="form-grid">
            <label>Status<select value={ticketStatus} onChange={(e) => setTicketStatus(e.target.value)}>{TICKET_STATUSES.map((s) => <option key={s} value={s}>{s.replaceAll('_',' ')}</option>)}</select></label>
            <label>Priority<select value={ticketPriority} onChange={(e) => setTicketPriority(e.target.value)}>{['LOW','NORMAL','HIGH','CRITICAL'].map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
            <label>Category<select value={ticketCategory} onChange={(e) => { setTicketCategory(e.target.value); setTicketSubcategory(''); }}>{supportCategories.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}</select></label>
            <label>Subcategory<select value={ticketSubcategory} onChange={(e) => setTicketSubcategory(e.target.value)}><option value="">(none)</option>{(supportCategories.find((c)=>c.code===ticketCategory)?.subcategories ?? []).map((s) => <option key={s} value={s}>{s.replaceAll('_',' ')}</option>)}</select></label>
            <label>Assign agent<select value={ticketAssignee} onChange={(e) => setTicketAssignee(e.target.value)}><option value="">Unassigned</option>{supportAgents.map(a=><option key={a.id} value={a.id}>{(a.displayName ?? a.phoneE164 ?? a.id.slice(0,8)) + ` (${a.roles.join('/')})`}</option>)}</select></label>
            <label>Resolution / action note<input value={ticketResolution} onChange={(e) => setTicketResolution(e.target.value)} placeholder="Required for resolve/escalate/waiting states" maxLength={2000} /></label>
          </div>
          <div className="toolbar-inline" style={{flexWrap:'wrap', gap:8}}>
            <button type="button" onClick={() => void updateTicketStatus()}>Update status</button>
            <button type="button" className="ghost" onClick={() => void updateTicketPriority()}>Update priority</button>
            <button type="button" className="ghost" onClick={() => void updateTicketCategory()}>Update category</button>
            <button type="button" className="ghost" onClick={() => void assignTicket()}>Assign</button>
            <button type="button" className="ghost" onClick={() => void escalateTicket()}>Escalate</button>
            <button type="button" className="ghost" onClick={() => void adminReopenTicket()}>Reopen</button>
          </div>
          <div className="inline-form"><input value={ticketEvidenceRequest} onChange={(e)=>setTicketEvidenceRequest(e.target.value)} placeholder="Request more evidence / info from requester" maxLength={2000} /><button type="button" className="ghost" onClick={() => void requestEvidence()}>Request evidence</button></div>
          <div className="stack"><p className="eyebrow">CONVERSATION / INTERNAL NOTES</p>{ticketMsgLimit < 500 && ticketDetail.messages.length >= 60 ? <button type="button" className="ghost" disabled={ticketLoading} onClick={() => void openTicket(ticketDetail.id, true)}>{ticketLoading ? 'Loading…' : 'Load earlier messages'}</button> : null}<div className="message-list">{ticketDetail.messages.map((message) => <article className="message" key={message.id}><strong>{message.isInternal ? "Internal note" : (message.senderName ?? (message.senderRole === 'CUSTOMER' ? 'Customer' : 'Support/Staff'))}</strong><p>{message.body}</p>{(ticketDetail.attachments ?? []).filter((a) => a.messageId === message.id).map((a) => <small key={a.id} className="block">Evidence: <button type="button" className="link-button" onClick={() => void openAttachment(a.id, a.fileName)}>{a.fileName}</button> <span className="muted">({a.contentType}, {Math.max(1, Math.round(a.sizeBytes/1024))} KB)</span></small>)}<small>{shortDate(message.createdAt)}</small></article>)}{!ticketDetail.messages.length && <p className="empty">No messages yet.</p>}</div></div>
          <form className="inline-form" onSubmit={replyToTicket}><input value={ticketReply} onChange={(event) => setTicketReply(event.target.value)} placeholder="Reply to requester / add internal note" maxLength={4000} required /><label className="check-row"><input type="checkbox" checked={ticketInternal} onChange={(e)=>setTicketInternal(e.target.checked)} /> Internal note</label><button>Send</button></form>
        </> : <div className="empty"><h3>Select a case</h3><p>Open a support ticket to investigate, reply, escalate, or resolve.</p></div>}</div>

        <div className="panel stack"><div className="panel-head"><div><p className="eyebrow">INVESTIGATION CONTEXT</p><h2>Order, payment, delivery, dispute</h2></div></div>
          {ticketContext ? <>
            <div className="stack"><strong>Requester</strong><small className="block">{ticketContext.requester?.displayName ?? ticketDetail?.requesterName ?? "—"} · {ticketContext.requester?.phoneE164 ?? ticketDetail?.requesterPhone ?? "—"}</small><small className="block">Role: {ticketContext.ticket?.requesterRole ?? ticketDetail?.requesterRole ?? "—"} · User: {ticketContext.requester?.id ?? "—"}</small></div>
            <div className="stack"><strong>Order / payment</strong>{ticketContext.order ? <><small className="block">Order {(ticketContext.order as any).order_number} · {(ticketContext.order as any).status} · payment {(ticketContext.order as any).payment_status ?? "—"}</small><small className="block">Merchant: {(ticketContext.order as any).merchant_name ?? "—"} · Customer: {(ticketContext.order as any).customer_name ?? "—"} {(ticketContext.order as any).customer_phone ?? ""}</small><small className="block">Total: {(ticketContext.order as any).total_minor ?? 0} {(ticketContext.order as any).currency ?? ""}</small></> : <small className="block">No linked order.</small>}</div>
            <div className="stack"><strong>Payments</strong>{((ticketContext.payments as any[]) ?? []).length ? (ticketContext.payments as any[]).slice(0,5).map((p:any)=><small key={p.id} className="block">{p.provider} · {p.status} · {p.amountMinor} {p.currency} {p.failureReason ? `· ${p.failureReason}` : ""}</small>) : <small className="block">No payments.</small>}</div>
            <div className="stack"><strong>Refunds</strong>{((ticketContext.refunds as any[]) ?? []).length ? (ticketContext.refunds as any[]).slice(0,5).map((r:any)=><small key={r.id} className="block">{r.status} · {r.amountMinor} {r.currency} {r.reason ? `· ${r.reason}` : ""}</small>) : <small className="block">No refunds.</small>}</div>
            <div className="stack"><strong>Deliveries / courier</strong>{((ticketContext.deliveries as any[]) ?? []).length ? (ticketContext.deliveries as any[]).slice(0,5).map((d:any)=><small key={d.id} className="block">{d.status} · {d.courierName ?? d.courierUserId ?? "Courier"} {d.courierPhone ?? ""}</small>) : <small className="block">No delivery assignment.</small>}</div>
            <div className="stack"><strong>Related tickets (dispute context)</strong>{((ticketContext.relatedTickets as any[]) ?? []).length ? (ticketContext.relatedTickets as any[]).slice(0,6).map((t:any)=><small key={t.id} className="block">{t.ticketNumber ?? t.id.slice(0,8)} · {t.status} · {t.priority} · {t.subject}</small>) : <small className="block">No related tickets.</small>}</div>
            <div className="stack"><strong>Timeline / audit</strong>{(ticketDetail?.events ?? []).length ? (ticketDetail?.events ?? []).slice().reverse().slice(0,12).map((ev) => <small key={ev.id} className="block">{shortDate(ev.createdAt)} · {ev.actorName ?? "System"} · {ev.eventType}{ev.fromStatus || ev.toStatus ? ` (${ev.fromStatus ?? "—"} → ${ev.toStatus ?? "—"})` : ""}{ev.note ? ` · ${ev.note}` : ""}</small>) : <small className="block">No timeline events.</small>}</div>
          </> : <p className="muted">Select a ticket to load investigation context.</p>}
        </div>
        </div>

        <div className="two-column">
          <div className="panel stack"><div className="panel-head"><div><p className="eyebrow">SLA POLICY</p><h2>Response & resolution targets</h2></div>{!isAdmin ? <span className="status-pill">Admin only</span> : null}</div>
            {slaDraft ? <><div className="form-grid">
              <label className="check-row"><input type="checkbox" checked={!!slaDraft.enabled} onChange={(e)=>setSlaDraft({...slaDraft, enabled:e.target.checked})} /> SLA enabled</label>
              <label>Timezone<input value={slaDraft.timezone ?? "Africa/Addis_Ababa"} onChange={(e)=>setSlaDraft({...slaDraft, timezone:e.target.value})} /></label>
              <label>Reopen window (days)<input type="number" value={slaDraft.reopenWindowDays ?? 14} onChange={(e)=>setSlaDraft({...slaDraft, reopenWindowDays:Number(e.target.value)})} /></label>
              <label>Max reopens<input type="number" value={slaDraft.maxReopens ?? 3} onChange={(e)=>setSlaDraft({...slaDraft, maxReopens:Number(e.target.value)})} /></label>
            </div><small className="muted">Auto-escalation: overdue {String(slaDraft.autoEscalateOverdue ?? true)} · critical {String(slaDraft.autoEscalateCritical ?? true)} (configured via API policy).</small><button type="button" disabled={!isAdmin} onClick={()=>void saveSlaPolicy()}>Save SLA policy</button></> : <p className="muted">Loading SLA…</p>}
          </div>
          <div className="panel stack"><div className="panel-head"><div><p className="eyebrow">SUPPORT PERFORMANCE</p><h2>Analytics</h2></div></div>
            {supportReport ? <div className="stack">
              <small className="block">Avg first response: {supportReport.metrics?.avgFirstResponseMinutes ?? 0} min · Avg resolution: {supportReport.metrics?.avgResolutionMinutes ?? 0} min · Overdue: {supportReport.metrics?.overdueCount ?? 0} · Reopened: {supportReport.metrics?.reopenedCount ?? 0} ({supportReport.metrics?.reopenedRatePct ?? 0}%) · Rating: {supportReport.metrics?.avgRating ?? 0} ({supportReport.metrics?.ratedCount ?? 0})</small>
              <small className="block">By status: {(supportReport.byStatus ?? []).map((r:any)=>`${r.status}:${r.count}`).join(" · ") || "—"}</small>
              <small className="block">By priority: {(supportReport.byPriority ?? []).map((r:any)=>`${r.priority}:${r.count}`).join(" · ") || "—"}</small>
              <small className="block">By role: {(supportReport.byRole ?? []).map((r:any)=>`${r.role}:${r.count}`).join(" · ") || "—"}</small>
              <small className="block">Top categories: {(supportReport.byCategory ?? []).slice(0,6).map((r:any)=>`${r.category}:${r.count}`).join(" · ") || "—"}</small>
              <div className="two-column">
                <div className="table-wrap"><table><thead><tr><th>Agent workload</th><th>Active</th><th>Resolved</th></tr></thead><tbody>{(supportReport.agentWorkload ?? []).slice(0,6).map((r:any)=><tr key={r.userId}><td>{r.name}</td><td>{r.activeCount}</td><td>{r.resolvedCount}</td></tr>)}</tbody></table>{!(supportReport.agentWorkload ?? []).length && <p className="empty">No assignments yet.</p>}</div>
                <div className="table-wrap"><table><thead><tr><th>Day</th><th>Created</th><th>Resolved</th></tr></thead><tbody>{(supportReport.byDay ?? []).slice(-7).map((r:any)=><tr key={r.day}><td>{r.day}</td><td>{r.created}</td><td>{r.resolved}</td></tr>)}</tbody></table>{!(supportReport.byDay ?? []).length && <p className="empty">No recent volume.</p>}</div>
              </div>
              <div className="table-wrap"><table><thead><tr><th>Overdue case</th><th>Priority</th><th>Status</th><th>Due</th></tr></thead><tbody>{(supportReport.overdue ?? []).slice(0,6).map((t:any)=><tr key={t.id} className="clickable-row" onClick={()=>void openTicket(t.id)}><td>{t.ticketNumber ?? t.id.slice(0,8)} · {t.subject}</td><td>{t.priority}</td><td>{String(t.status).replaceAll('_',' ')}</td><td>{shortDate(t.resolutionDueAt ?? t.firstResponseDueAt ?? t.createdAt)}</td></tr>)}</tbody></table>{!(supportReport.overdue ?? []).length && <p className="empty">No overdue cases.</p>}</div>
            </div> : <p className="muted">No report yet.</p>}
          </div>
        </div>
      </section>}

      {tab === "social" && <SocialModeration notify={notify} />}

      {tab === "config" && <section className="stack">
        <div className="two-column">
          <div className="panel">
            <p className="eyebrow">FEATURE FLAGS</p><h2>Release controls</h2>
            <div className="stack">{flags.map((flag) => <div className="flag-row" key={flag.key}>
              <div><strong>{flag.key}</strong><p>{flag.description}</p></div>
              <button className={flag.enabled ? "toggle on" : "toggle"} onClick={() => void toggleFlag(flag)}>{flag.enabled ? "Enabled" : "Disabled"}</button>
            </div>)}</div>
            {flags.length === 0 && <p className="muted">No flags configured.</p>}
          </div>
          <form className="panel stack" onSubmit={(event) => void savePricing(event)}>
            <div><p className="eyebrow">PRICING</p><h2>Publish a pricing rule</h2><p className="muted">Publishing deactivates the current default rule for your launch city.</p></div>
            <div className="form-grid">
              <label>Base fee (minor)<input type="number" min={0} value={pricing.baseDeliveryFeeMinor} onChange={(event) => setPricing({ ...pricing, baseDeliveryFeeMinor: Number(event.target.value) })} /></label>
              <label>Per km (minor)<input type="number" min={0} value={pricing.perKmFeeMinor} onChange={(event) => setPricing({ ...pricing, perKmFeeMinor: Number(event.target.value) })} /></label>
              <label>Minimum fee (minor)<input type="number" min={0} value={pricing.minimumDeliveryFeeMinor} onChange={(event) => setPricing({ ...pricing, minimumDeliveryFeeMinor: Number(event.target.value) })} /></label>
              <label>Maximum fee (minor)<input type="number" min={0} value={pricing.maximumDeliveryFeeMinor} onChange={(event) => setPricing({ ...pricing, maximumDeliveryFeeMinor: Number(event.target.value) })} /></label>
              <label>Service fee (minor)<input type="number" min={0} value={pricing.serviceFeeMinor} onChange={(event) => setPricing({ ...pricing, serviceFeeMinor: Number(event.target.value) })} /></label>
              <label>Night surcharge (minor)<input type="number" min={0} value={pricing.nightSurchargeMinor} onChange={(event) => setPricing({ ...pricing, nightSurchargeMinor: Number(event.target.value) })} /></label>
              <label>Commission (bps)<input type="number" min={0} max={10000} value={pricing.commissionBps} onChange={(event) => setPricing({ ...pricing, commissionBps: Number(event.target.value) })} /></label>
              <label>Currency<input value={pricing.currency} maxLength={3} onChange={(event) => setPricing({ ...pricing, currency: event.target.value.toUpperCase() })} /></label>
            </div>
            <button>Publish pricing rule</button>
          </form>
        </div>
        <div className="panel">
          <div className="panel-head"><div><p className="eyebrow">SERVICE ZONES</p><h2>Delivery boundaries</h2></div></div>
          <div className="stack">{zones.map((zone) => <div className="flag-row" key={zone.id}>
            <div><strong>{zone.displayName}</strong><p>{zone.cityName} · {zone.slug}</p></div>
            <button className={zone.isActive ? "toggle on" : "toggle"} onClick={() => void toggleZone(zone)}>{zone.isActive ? "Active" : "Paused"}</button>
          </div>)}</div>
          {zones.length === 0 && <p className="muted">No service zones configured.</p>}
        </div>
      </section>}

      {tab === "payout-batches" && <section className="stack">
        <div className="panel">
          <div className="panel-head"><div><p className="eyebrow">PAYOUTS</p><h2>Payout accounts & batches</h2></div><button className="ghost" onClick={() => void load()}>Refresh</button></div>
          <div className="metric-grid">
            <Metric label="Accounts" value={String(payoutAccounts.length)} note="Configured payout accounts" />
            <Metric label="Batches" value={String(payoutBatches.length)} note={`${payoutBatches.filter((b) => b.status === "PENDING").length} pending`} />
          </div>
        </div>
        <div className="panel table-wrap">
          <div className="panel-head"><div><p className="eyebrow">ACCOUNTS</p><h2>Payout accounts</h2></div></div>
          <table><thead><tr><th>Owner</th><th>Provider</th><th>Account</th><th>Currency</th><th>Status</th><th>Verified</th></tr></thead>
            <tbody>{payoutAccounts.map((account) => <tr key={account.id}>
              <td><strong>{account.ownerType}</strong><small className="block">{account.ownerId}</small></td>
              <td>{account.provider}</td>
              <td>{account.accountName}{account.accountNumberLast4 ? <small className="block">****{account.accountNumberLast4}</small> : null}</td>
              <td>{account.currency}</td>
              <td><span className={`status-pill ${account.status.toLowerCase()}`}>{account.status}</span></td>
              <td>{account.verifiedAt ? shortDate(account.verifiedAt) : "—"}</td>
            </tr>)}</tbody>
          </table>
          {payoutAccounts.length === 0 && <p className="empty">No payout accounts configured.</p>}
        </div>
        <div className="panel table-wrap">
          <div className="panel-head"><div><p className="eyebrow">BATCHES</p><h2>Payout batches</h2></div></div>
          <table><thead><tr><th>Batch</th><th>Provider</th><th>Items</th><th>Total</th><th>Status</th><th>Created</th><th /></tr></thead>
            <tbody>{payoutBatches.map((batch) => <tr key={batch.id}>
              <td><small>{batch.id.slice(0, 8)}…</small></td>
              <td>{batch.provider}</td>
              <td>{batch.itemCount}</td>
              <td><strong>{money(batch.totalAmountMinor, batch.currency)}</strong></td>
              <td><span className={`status-pill ${batch.status.toLowerCase()}`}>{batch.status}</span></td>
              <td>{shortDate(batch.createdAt)}</td>
              <td className="actions">
                <button className="ghost" onClick={() => void viewPayoutBatch(batch.id)}>View</button>
                {batch.status === "PENDING" && <button onClick={() => void submitPayoutBatch(batch.id)}>Submit</button>}
              </td>
            </tr>)}</tbody>
          </table>
          {payoutBatches.length === 0 && <p className="empty">No payout batches.</p>}
        </div>
        {payoutBatchDetail && <div className="panel table-wrap">
          <div className="panel-head"><div><p className="eyebrow">BATCH ITEMS</p><h2>{payoutBatchDetail.id.slice(0, 8)}… · {payoutBatchDetail.status}</h2></div><button className="ghost" onClick={() => setPayoutBatchDetail(null)}>Close</button></div>
          <table><thead><tr><th>Kind</th><th>Settlement</th><th>Account</th><th>Amount</th><th>Status</th><th>Reference</th><th /></tr></thead>
            <tbody>{(payoutBatchDetail.items ?? []).map((item) => <tr key={item.id}>
              <td>{item.settlementKind}</td>
              <td><small>{item.settlementId.slice(0, 8)}…</small></td>
              <td><small>{item.payoutAccountId.slice(0, 8)}…</small></td>
              <td>{money(item.amountMinor, item.currency)}</td>
              <td><span className={`status-pill ${item.status.toLowerCase()}`}>{item.status}</span></td>
              <td>{item.providerReference ?? item.failureReason ?? "—"}</td>
              <td className="actions">
                {item.status === "QUEUED" && <><button className="ghost" onClick={() => void completePayoutItem(payoutBatchDetail.id, item.id, "succeeded")}>Mark succeeded</button><button className="ghost danger" onClick={() => void completePayoutItem(payoutBatchDetail.id, item.id, "failed")}>Mark failed</button></>}
              </td>
            </tr>)}</tbody>
          </table>
        </div>}
      </section>}

      {tab === "cod" && <section className="stack">
        <div className="panel">
          <div className="panel-head"><div><p className="eyebrow">COD</p><h2>Cash on delivery</h2></div><button className="ghost" onClick={() => void load()}>Refresh</button></div>
          <div className="metric-grid">
            <Metric label="Entries" value={String(codRows.length)} note={`${codRows.filter((c) => c.status === "PENDING").length} pending`} />
            <Metric label="Collected" value={String(codRows.filter((c) => c.status === "COLLECTED" || c.status === "REMITTED" || c.status === "RECONCILED").length)} note="Cash collected" />
            <Metric label="Remitted" value={String(codRows.filter((c) => c.status === "REMITTED" || c.status === "RECONCILED").length)} note="Cash remitted" />
          </div>
        </div>
        <div className="panel table-wrap">
          <table><thead><tr><th>Order</th><th>Amount</th><th>Status</th><th>Collected</th><th>Remitted</th><th>Ref</th><th /></tr></thead>
            <tbody>{codRows.map((row) => <tr key={row.id}>
              <td><small>{row.orderId.slice(0, 8)}…</small></td>
              <td><strong>{money(row.amountMinor, row.currency)}</strong></td>
              <td><span className={`status-pill ${row.status.toLowerCase()}`}>{row.status}</span></td>
              <td>{row.collectedAt ? shortDate(row.collectedAt) : "—"}</td>
              <td>{row.remittedAt ? shortDate(row.remittedAt) : "—"}</td>
              <td>{row.remittanceReference ?? "—"}</td>
              <td className="actions">
                {row.status === "PENDING" && <button className="ghost" onClick={() => void codAction(row.orderId, "collect")}>Collect</button>}
                {row.status === "COLLECTED" && <button onClick={() => { const ref = window.prompt("Remittance reference"); if (ref) void codAction(row.orderId, "collect", ref); }}>Remit</button>}
                {(row.status === "REMITTED") && <button className="ghost" onClick={() => void codAction(row.orderId, "reconcile")}>Reconcile</button>}
              </td>
            </tr>)}</tbody>
          </table>
          {codRows.length === 0 && <p className="empty">No COD entries.</p>}
        </div>
      </section>}

      {tab === "subscriptions" && <section className="stack">
        <div className="panel">
          <div className="panel-head"><div><p className="eyebrow">SUBSCRIPTIONS</p><h2>Plans & subscriptions</h2></div><button className="ghost" onClick={() => void load()}>Refresh</button></div>
          <div className="metric-grid">
            <Metric label="Plans" value={String(subscriptionPlans.length)} note="Configured plans" />
            <Metric label="Subscriptions" value={String(subscriptions.length)} note={`${subscriptions.filter((s) => s.status === "ACTIVE").length} active`} />
          </div>
        </div>
        <div className="two-column">
          <div className="panel table-wrap">
            <div className="panel-head"><div><p className="eyebrow">PLANS</p><h2>Subscription plans</h2></div></div>
            <table><thead><tr><th>Plan</th><th>Amount</th><th>Interval</th><th>Active</th></tr></thead>
              <tbody>{subscriptionPlans.map((plan) => <tr key={plan.id}>
                <td><strong>{plan.name}</strong><small className="block">{plan.slug}</small></td>
                <td>{money(plan.amountMinor, plan.currency)}</td>
                <td>{plan.billingInterval}</td>
                <td>{plan.isActive ? "Yes" : "No"}</td>
              </tr>)}</tbody>
            </table>
            {subscriptionPlans.length === 0 && <p className="empty">No plans.</p>}
          </div>
          <div className="panel table-wrap">
            <div className="panel-head"><div><p className="eyebrow">SUBSCRIPTIONS</p><h2>User subscriptions</h2></div></div>
            <table><thead><tr><th>User</th><th>Plan</th><th>Status</th><th>Starts</th><th>Ends</th></tr></thead>
              <tbody>{subscriptions.map((sub) => <tr key={sub.id}>
                <td><small>{sub.userId.slice(0, 8)}…</small></td>
                <td><small>{sub.planId.slice(0, 8)}…</small></td>
                <td><span className={`status-pill ${sub.status.toLowerCase()}`}>{sub.status}</span></td>
                <td>{shortDate(sub.startsAt)}</td>
                <td>{sub.endsAt ? shortDate(sub.endsAt) : "—"}</td>
              </tr>)}</tbody>
            </table>
            {subscriptions.length === 0 && <p className="empty">No subscriptions.</p>}
          </div>
        </div>
      </section>}

      {tab === "ledger" && <section className="stack">
        <div className="panel">
          <div className="panel-head"><div><p className="eyebrow">LEDGER</p><h2>Double-entry ledger</h2></div><button className="ghost" onClick={() => void load()}>Refresh</button></div>
          <div className="metric-grid">
            <Metric label="Accounts" value={String(ledgerBalances.length)} note="Ledger accounts" />
          </div>
        </div>
        <div className="panel table-wrap">
          <div className="panel-head"><div><p className="eyebrow">BALANCES</p><h2>Account balances</h2></div></div>
          <table><thead><tr><th>Account</th><th>Type</th><th>Debit</th><th>Credit</th><th>Net</th></tr></thead>
            <tbody>{ledgerBalances.map((bal) => <tr key={bal.accountCode}>
              <td><strong>{bal.accountCode}</strong></td>
              <td>{bal.accountType}</td>
              <td>{money(bal.debitMinor)}</td>
              <td>{money(bal.creditMinor)}</td>
              <td><strong>{money(bal.netMinor)}</strong></td>
            </tr>)}</tbody>
          </table>
          {ledgerBalances.length === 0 && <p className="empty">No balances.</p>}
        </div>
        <div className="panel table-wrap">
          <div className="panel-head"><div><p className="eyebrow">ENTRIES</p><h2>Recent ledger entries</h2></div></div>
          <table><thead><tr><th>When</th><th>Account</th><th>Description</th><th>Debit</th><th>Credit</th><th>Ref</th></tr></thead>
            <tbody>{ledgerEntries.map((entry) => <tr key={entry.id}>
              <td>{shortDate(entry.occurredAt)}</td>
              <td><strong>{entry.accountCode}</strong><small className="block">{entry.accountType}</small></td>
              <td>{entry.description ?? "—"}</td>
              <td>{entry.debitMinor ? money(entry.debitMinor, entry.currency) : "—"}</td>
              <td>{entry.creditMinor ? money(entry.creditMinor, entry.currency) : "—"}</td>
              <td>{entry.referenceType ? <small>{entry.referenceType}/{entry.referenceId?.slice(0, 8)}</small> : "—"}</td>
            </tr>)}</tbody>
          </table>
          {ledgerEntries.length === 0 && <p className="empty">No ledger entries.</p>}
        </div>
      </section>}

      {tab === "audit" && <div className="panel table-wrap">
        <table><thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Entity</th><th>Request</th></tr></thead>
          <tbody>{audit.map((entry) => <tr key={entry.id}>
            <td>{shortDate(entry.createdAt)}</td><td>{entry.actorUserId ?? "system"}</td>
            <td><strong>{entry.action}</strong></td><td>{entry.entityType}{entry.entityId ? <small className="block">{entry.entityId}</small> : null}</td>
            <td>{entry.requestId ?? "—"}</td>
          </tr>)}</tbody>
        </table>
        {audit.length === 0 && <p className="empty">No audit entries yet.</p>}
      </div>}
    </main>

    <FloatingDock>
      <AdminRealtimeNav
        session={session}
        items={visibleNav}
        value={tab}
        onChange={(value) => { setTab(value as Tab); setStatusFilter(""); setError(""); }}
        label="Operations sections"
        onNewOrder={() => notify("New order received")}
        onOrderChange={() => void load()}
      />
    </FloatingDock>

    {toast && <div className="toast">{toast}</div>}
  </div>;
}

function Overview({ dashboard, daily, finance, maxDaily, from, to, setFrom, setTo }: {
  dashboard: Dashboard | null; daily: DailyRow[]; finance: Finance | null; maxDaily: number;
  from: string; to: string; setFrom: (value: string) => void; setTo: (value: string) => void;
}) {
  return <section className="stack">
    <div className="toolbar-inline">
      <label>From<input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
      <label>To<input type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label>
    </div>
    <div className="metric-grid">
      <Metric label="Orders today" value={String(dashboard?.ordersToday ?? 0)} note={`${dashboard?.deliveriesToday ?? 0} delivered`} accent />
      <Metric label="GMV today" value={money(dashboard?.gmvTodayMinor ?? 0)} note={`${dashboard?.activeOrders ?? 0} active orders`} />
      <Metric label="Couriers online" value={String(dashboard?.onlineCouriers ?? 0)} note={`${dashboard?.pendingCouriers ?? 0} awaiting review`} />
      <Metric label="Needs attention" value={String((dashboard?.pendingRefunds ?? 0) + (dashboard?.openTickets ?? 0))} note={`${dashboard?.pendingRefunds ?? 0} refunds · ${dashboard?.openTickets ?? 0} tickets`} />
    </div>
    <div className="two-column">
      <div className="panel">
        <div className="panel-head"><div><p className="eyebrow">REVENUE TREND</p><h2>Daily GMV</h2></div></div>
        {daily.length === 0 ? <p className="muted">No activity in this window.</p> : <div className="bars">
          {daily.map((day) => <div className="bar-row" key={day.day}>
            <span>{new Date(day.day).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span>
            <div className="bar-track"><div className="bar-fill" style={{ width: `${Math.max(2, day.gmvMinor / maxDaily * 100)}%` }} /></div>
            <strong>{money(day.gmvMinor)}</strong><small>{day.orders} orders</small>
          </div>)}
        </div>}
      </div>
      <div className="panel">
        <div className="panel-head"><div><p className="eyebrow">MONEY MOVEMENT</p><h2>Payments</h2></div></div>
        {finance?.payments.length ? <table><thead><tr><th>Provider</th><th>Status</th><th>Count</th><th>Total</th></tr></thead>
          <tbody>{finance.payments.map((payment) => <tr key={`${payment.provider}-${payment.status}`}><td>{payment.provider}</td><td>{payment.status}</td><td>{payment.count}</td><td>{money(payment.totalMinor)}</td></tr>)}</tbody>
        </table> : <p className="muted">No payments in this window.</p>}
        {finance?.refunds.length ? <div className="sub-panel">
          <p className="eyebrow">REFUNDS</p>
          {finance.refunds.map((refund) => <div className="detail-line" key={refund.status}><span>{refund.status}</span><strong>{money(refund.totalMinor)} <small>({refund.count})</small></strong></div>)}
        </div> : null}
      </div>
    </div>
  </section>;
}

function Metric({ label, value, note, accent = false }: { label: string; value: string; note: string; accent?: boolean }) {
  return <article className={accent ? "metric accent" : "metric"}><span>{label}</span><strong>{value}</strong><p>{note}</p></article>;
}
