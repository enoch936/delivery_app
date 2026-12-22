"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import {
  ApiError,
  api, apiBlob,
  apiBaseUrl,
  apiRaw,
  loadSession,
  logout,
  money,
  requestOtp,
  saveSession,
  verifyOtp,
  type Session
} from "../lib/api";
import { FloatingCategoryBar, FloatingDock, FloatingNav, type FloatingItem } from "./floating-bar";
import { BusinessNetwork } from "./business-network";
import { SocialStudio } from "./social-studio";
import { LiveMap } from "./live-map";
import { OrderDeliveryMap } from "./order-delivery-map";
import { playNewOrderAlert, startRealtime, subscribeRealtime, type RealtimeSnapshot } from "../lib/realtime";

type Tab = "overview" | "live" | "orders" | "menu" | "promotions" | "sales" | "settlements" | "finance" | "business" | "network" | "social" | "control";

const NAV_ITEMS: FloatingItem[] = [
  { value: "overview", label: "Overview", icon: "overview" },
  { value: "live", label: "Live", icon: "live" },
  { value: "orders", label: "Orders", icon: "orders" },
  { value: "menu", label: "Menu", icon: "menu" },
  { value: "promotions", label: "Campaigns", icon: "sales" },
  { value: "sales", label: "Sales", icon: "sales" },
  { value: "settlements", label: "Settlements", icon: "settlements" },
  { value: "finance", label: "Finance", icon: "finance" },
  { value: "business", label: "Business", icon: "business" },
  { value: "network", label: "Network", icon: "business" },
  { value: "social", label: "Social", icon: "business" },
  { value: "control", label: "Control", icon: "control" }
];

const ORDER_FILTERS: FloatingItem[] = [
  { value: "", label: "All", icon: "all" },
  { value: "PENDING_CONFIRMATION", label: "New", icon: "new" },
  { value: "ACCEPTED_BY_MERCHANT", label: "Accepted", icon: "accepted" },
  { value: "PREPARING", label: "Preparing", icon: "preparing" },
  { value: "READY_FOR_PICKUP", label: "Ready", icon: "ready" },
  { value: "DELIVERED", label: "Delivered", icon: "delivered" }
];

type MerchantLocation = {
  id: string; name: string; addressLine: string; latitude: number | null; longitude: number | null;
  openingHours: Record<string, unknown>; isActive: boolean;
};

type MerchantMe = {
  merchant: {
    id: string; slug: string; displayName: string; description: string | null; logoUrl: string | null; coverImageUrl: string | null;
    legalName: string | null; businessPhone: string | null; businessEmail: string | null; websiteUrl: string | null;
    taxId: string | null; registrationNumber: string | null; establishedAt: string | null; ownerDisplayName: string | null;
    verificationNote: string | null; galleryUrls: string[];
    businessKind?: string | null; storefrontEnabled?: boolean; storefrontSlug?: string | null; tags?: string[]; complianceFlags?: Record<string, unknown> | null;
    status: string; commissionBps: number; deliveryRadiusKm: number; cancellationPolicy: string | null;
    refundPolicy: string | null; minScheduleLeadMinutes: number; maxScheduleDays: number;
    rejectionReason: string | null; suspensionReason: string | null;
    supportsDelivery: boolean; supportsPickup: boolean; allowsCashAtPickup: boolean; pickupInstructions: string | null; allowsScheduling: boolean;
    acceptingOrders: boolean; availabilityNote: string | null;
  };
  membership: { role: string; permissions: string[] };
  locations: MerchantLocation[];
  categories: Array<{ id: string; slug: string; display_name: string; sort_order: number }>;
  stats: { todayOrders: number; pendingOrders: number; revenueTodayMinor: number };
};

type MerchantMember = { userId: string; phoneE164: string; email: string | null; displayName: string | null; role: string; permissions: string[]; isActive: boolean; activeSessions: number; joinedAt: string };
type StaffInvitation = { id: string; phoneE164: string; role: string; permissions: string[]; expiresAt: string; invitedByName: string | null };
type FulfillmentSettings = {
  supportsDelivery: boolean; supportsPickup: boolean; allowsScheduling: boolean; pickupInstructions: string | null;
  minScheduleLeadMinutes: number; maxScheduleDays: number; acceptingOrders: boolean; availabilityNote: string | null; allowsCashAtPickup: boolean;
};
type MerchantClosure = { id: string; locationId: string | null; locationName: string | null; startsAt: string; endsAt: string; reason: string | null; createdAt: string };
type NotificationPreferences = { pushEnabled: boolean; smsEnabled: boolean; emailEnabled: boolean; orderUpdates: boolean; promotions: boolean; securityAlerts: boolean };
type SupportTicket = { id: string; ticketNumber?: string; subject: string; description?: string | null; category: string; subcategory?: string | null; status: string; priority: string; orderNumber: string | null; orderId?: string | null; messageCount: number; createdAt: string; updatedAt: string; lastMessageAt?: string | null; rating?: number | null; resolutionNote?: string | null; canReopen?: boolean; canRate?: boolean };
type SupportAttachment = { id: string; messageId: string; fileName: string; contentType: string; sizeBytes: number; url: string; createdAt: string };
type SupportEvent = { id: string; type: string; fromStatus?: string | null; toStatus?: string | null; note?: string | null; createdAt: string };
type SupportTicketDetail = SupportTicket & {
  requesterName: string | null; requesterPhone: string | null; assigneeName?: string | null;
  messages: Array<{ id: string; senderUserId: string; body: string; isInternal?: boolean; attachments?: SupportAttachment[]; createdAt: string }>;
  events?: SupportEvent[];
};
type MerchantPromotion = {
  id: string; code: string; displayName: string; kind: "PERCENT" | "FIXED"; value: number; currency: string;
  minimumOrderMinor: number; maximumDiscountMinor: number | null; usageLimit: number | null; perUserLimit: number;
  startsAt: string; endsAt: string | null; isActive: boolean; totalRedemptions: number;
};
const MERCHANT_PERMISSIONS = [
  "orders:manage", "catalog:manage", "settings:manage", "staff:manage",
  "finance:view", "communication:manage", "social:manage", "support:manage", "audit:view"
] as const;

function defaultPermissions(role: "manager" | "staff"): string[] {
  return role === "manager"
    ? ["orders:manage", "catalog:manage", "settings:manage", "finance:view", "communication:manage", "social:manage", "support:manage", "audit:view"]
    : ["orders:manage", "communication:manage"];
}
type UserSession = { id: string; userAgent: string | null; isCurrent: boolean; createdAt: string; expiresAt: string };
type AuditEntry = { id: string; actorUserId: string; actorName: string | null; action: string; entityType: string; entityId: string | null; metadata: Record<string, unknown>; createdAt: string };

type MerchantOrder = {
  id: string; orderNumber: string; status: string; paymentStatus: string; totalMinor: number; currency: string;
  deliveryAddress: string | null; itemCount: number; deliveryEstimateMinutes: number | null; createdAt: string;
  fulfillmentType: "delivery" | "pickup"; orderType: "delivery" | "pickup" | "table";
  pickupLocationId: string | null; pickupLocationName: string | null; checkoutChannel?: string;
  tableReference?: string | null; menuQrCodeId?: string | null;
  customerName?: string | null; customerPhone?: string | null; customerAvatarUrl?: string | null;
  previewItems: Array<{ name: string; quantity: number; imageUrl: string | null }>;
};

type OrderEventRecord = { id: string; fromStatus: string | null; toStatus: string; actorUserId: string | null; metadata: Record<string, unknown>; createdAt: string };

type AvailableCourier = {
  courierId: string; displayName: string | null; vehicleType: string | null;
  rating: number; completedDeliveries: number; distanceToPickupMeters: number; estimatedPickupMinutes: number;
};

type CourierSelection = {
  orderStatus: string;
  items: AvailableCourier[];
  pendingRequest: { courierId: string; displayName: string | null; expiresAt: string } | null;
};

type MerchantOrderDetail = {
  id: string; orderNumber: string; status: string; paymentStatus: string; currency: string;
  fulfillmentType: string; checkoutChannel?: string; menuQrCodeId?: string | null; tableReference?: string | null;
  pickupLocation: { id: string; name: string; addressLine: string | null } | null;
  deliveryAddress: Record<string, unknown>; deliveryInstructions: string | null;
  scheduledFor: string | null; deliveryEstimateMinutes: number | null; deliveryCode: string | null; createdAt: string;
  totals: { itemsSubtotalMinor: number; deliveryFeeMinor: number; serviceFeeMinor: number; discountMinor: number; taxMinor: number; tipMinor: number; totalMinor: number; currency: string };
  items: Array<{ displayName: string; quantity: number; unitPriceMinor: number; lineTotalMinor: number; imageUrl: string | null; options: unknown }>;
  timeline: OrderEventRecord[];
  delivery: { status: string | null; courier: { displayName: string | null; phoneE164: string | null; vehicleType: string | null; rating: number | null } | null; acceptedAt: string | null; pickedUpAt: string | null; deliveredAt: string | null } | null;
  customer?: {
    id: string; displayName: string | null; avatarUrl: string | null; phoneE164: string | null;
    ratingAverage: number; ratingCount: number;
    orderHistory: { totalOrders: number; completedOrders: number; cancelledOrders: number; firstOrderAt: string | null; lastOrderAt: string | null };
    recentOrders: Array<{ id: string; orderNumber: string; status: string; totalMinor: number; currency: string; createdAt: string }>;
  } | null;
  refunds: Array<{ id: string; status: string; amountMinor: number; reason: string; createdAt: string }>;
};

type MenuCategory = { id: string; parentId: string | null; slug: string; displayName: string; description: string | null; imageUrl: string | null; icon: string | null; sortOrder: number; isActive: boolean; attributeDefinitions?: Array<{ id: string; key: string; label: string; fieldType: string; options: string[]; isRequired: boolean; sortOrder: number }> };
type MenuProductImage = { id: string; imageUrl: string; altText: string | null; sortOrder: number; isPrimary: boolean };
type MenuProduct = {
  id: string; categoryId: string | null; sku: string | null; displayName: string; description: string | null;
  imageUrl: string | null; basePriceMinor: number; compareAtPriceMinor?: number | null; currency: string; isAvailable: boolean; quantityAvailable: number; prepMinutes: number; archivedAt: string | null;
  brand?: string | null; attributes?: Record<string, unknown>; images?: MenuProductImage[];
};

type MenuResponse = {
  categories: MenuCategory[];
  products: MenuProduct[];
};

type MerchantOption = { id: string; displayName: string; priceDeltaMinor: number; isDefault: boolean; isAvailable: boolean; sortOrder: number };
type MerchantOptionGroup = { id: string; displayName: string; description?: string | null; selectionType: string; isRequired: boolean; minSelections: number; maxSelections: number; options: MerchantOption[] };
type MerchantOptionTemplate = { id: string; displayName: string; description: string | null; groups: Array<Omit<MerchantOptionGroup, "id" | "options"> & { options: Array<Omit<MerchantOption, "id" | "sortOrder" | "isAvailable">> }> };

type Settlement = {
  id: string; periodStart: string; periodEnd: string; grossMinor: number; commissionMinor: number;
  netPayableMinor: number; currency: string; status: string; paidAt: string | null;
};

type MerchantDocument = {
  id: string; merchantId: string; documentType: string; storageKey: string; status: string;
  reviewNotes: string | null; reviewedAt: string | null; createdAt: string;
};

type MerchantSalesSummary = {
  period: { from: string; to: string; days: number };
  currency: string;
  commissionBps: number;
  orders: { received: number; accepted: number; delivered: number; cancelled: number; acceptanceRate: number; avgPrepMinutes: number };
  grossSalesMinor: number; deliveryFeesMinor: number; serviceFeesMinor: number; taxMinor: number; tipsMinor: number;
  refundsMinor: number; commissionMinor: number; netAfterCommissionMinor: number; averageOrderMinor: number;
  calculationRules: { currency: string; commissionBps: number; commissionRatePercent: number; grossSalesFormula: string; commissionFormula: string; netFormula: string; refundFormula: string; averageOrderFormula: string };
};

type MerchantProductPerformance = {
  days: number; currency: string; grossSalesMinor: number;
  items: Array<{ productId: string; displayName: string; categoryLabel: string | null; quantity: number; revenueMinor: number; sharePercent: number }>;
  bestSellers: Array<{ productId: string; displayName: string; quantity: number; revenueMinor: number }>;
};

type MerchantReviewSummary = {
  average: number; count: number; distribution: Record<string, number>;
  items: Array<{
    id: string;
    authorRole: "customer" | "merchant" | "courier";
    rating: number;
    comment: string | null;
    authorName: string | null;
    authorAvatarUrl: string | null;
    orderNumber: string;
    createdAt: string;
  }>;
};

type ReviewTarget = {
  subjectType: "customer" | "merchant" | "courier";
  subjectId: string | null;
  name: string | null;
  avatarUrl: string | null;
  role: string;
  ratingAverage: number;
  ratingCount: number;
  canReview: boolean;
  reviewId: string | null;
  rating: number | null;
  comment: string | null;
  reviewedAt: string | null;
};

type OrderReviewContext = {
  orderId: string;
  orderNumber: string;
  status: string;
  authorRole: string;
  canReview: boolean;
  targets: ReviewTarget[];
  participants: Array<{ id: string; role: string; name: string | null; avatarUrl: string | null }>;
  reviews: Array<{
    id: string;
    authorRole: string;
    subjectType: string;
    authorName: string | null;
    authorAvatarUrl: string | null;
    subjectName: string | null;
    subjectAvatarUrl: string | null;
    rating: number;
    comment: string | null;
    createdAt: string;
  }>;
};

type ChatMember = {
  userId: string;
  role: string;
  displayName: string | null;
  phoneE164: string | null;
  avatarUrl: string | null;
  ratingAverage: number;
  ratingCount: number;
};

type ChatProfile = {
  id: string;
  name: string | null;
  avatarUrl: string | null;
  ratingAverage: number;
  ratingCount: number;
};

type ChatContext = {
  orderNumber: string;
  status: string;
  merchant: ChatProfile;
  customer: ChatProfile;
  courier: ChatProfile | null;
};

type Conversation = {
  id: string;
  orderId: string | null;
  members: ChatMember[];
  context: ChatContext | null;
};

type ChatMessage = {
  id: string;
  senderUserId: string;
  body: string;
  createdAt: string;
};

const MERCHANT_DOCUMENT_TYPES = ["business_registration", "tax_identification", "trading_license", "operating_permit", "insurance", "profile_photo"];
const BULK_IMPORT_PLACEHOLDER = '[{"displayName":"Tibs","basePriceMinor":24000,"currency":"ETB","initialStock":5}]';

export default function MerchantHome() {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setSession(loadSession());
    setReady(true);
  }, []);

  const signOut = useCallback(() => {
    void logout().finally(() => setSession(null));
  }, []);

  if (!ready) return <div className="boot">Loading workspace…</div>;
  if (!session) return <Login onAuthenticated={setSession} />;
  return <Workspace session={session} onSignOut={signOut} />;
}

function Login({ onAuthenticated }: { onAuthenticated: (session: Session) => void }) {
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

function Workspace({ session, onSignOut }: { session: Session; onSignOut: () => void }) {
  const [tab, setTab] = useState<Tab>("overview");
  const [orderStatus, setOrderStatus] = useState("");
  const [me, setMe] = useState<MerchantMe | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => startRealtime(), [session.accessToken]);

  const refresh = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      setMe(await api<MerchantMe>("/v1/merchant/me"));
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 403) {
        onSignOut();
        return;
      }
      setError(cause instanceof Error ? cause.message : "Could not load the merchant account.");
    } finally {
      setLoading(false);
    }
  }, [onSignOut]);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const name = me?.merchant.displayName ?? session.user.displayName ?? "Merchant";
  const navItems = NAV_ITEMS.filter((item) => item.value !== "promotions" || me?.membership.permissions.includes("catalog:manage") === true)
    .filter((item) => item.value !== "social" || me?.membership.permissions.includes("social:manage") === true).map((item) => item.value === "orders" && me?.stats.pendingOrders
    ? { ...item, badge: me.stats.pendingOrders }
    : item
  );

  return <div className="app-shell">
    <main className="workspace">
      <header className="workspace-topbar">
        <div className="brand"><span className="brand-mark">d</span><div><strong>delivery_app</strong><small>merchant</small></div></div>
        <div className="workspace-user">
          <AccountPhoto name={session.user.displayName} notify={setToast} />
          <div className="workspace-user-text">
            <strong>{session.user.displayName ?? session.user.phoneE164}</strong>
            <small>{me?.membership.role ?? "staff"}</small>
          </div>
          <a className="ghost" href="/supplier">Supplier portal</a>
          <a className="ghost" href="/ai-reviews">AI reviews</a>
          <button className="ghost" onClick={onSignOut}>Sign out</button>
        </div>
      </header>
      <header className="workspace-head">
        <div>
          <p className="eyebrow">{tab.toUpperCase()}</p>
          <h1>{tabTitle(tab, name)}</h1>
        </div>
        {me ? <div className={`status-pill ${me.merchant.status}`}>{me.merchant.status}</div> : null}
      </header>

      {tab === "orders" ? <div className="context-strip">
        <FloatingCategoryBar
          items={ORDER_FILTERS}
          value={orderStatus}
          onChange={setOrderStatus}
          label="Order status filters"
        />
      </div> : null}

      {loading && !me ? <div className="panel empty">Loading merchant…</div> : null}
      {error && !me ? <div className="panel empty">
        <h2>Workspace unavailable</h2>
        <p>{error}</p>
        <p className="muted">This phone must be linked to a merchant by an operator before staff can sign in.</p>
        <button onClick={() => void refresh()}>Try again</button>
      </div> : null}

      {me && tab === "overview" ? <Overview me={me} reload={refresh} notify={setToast} /> : null}
      {me && tab === "live" ? <section className="panel live-map">
        <div className="panel-head"><div><p className="eyebrow">DELIVERY TRACKING</p><h2>Live map</h2></div><span className="fine-print">Your active deliveries</span></div>
        <LiveMap session={session} />
      </section> : null}
      {me && tab === "orders" ? <Orders notify={setToast} status={orderStatus} /> : null}
      {me && tab === "menu" ? <Menu me={me} reload={refresh} notify={setToast} /> : null}
      {me && tab === "promotions" ? <Promotions notify={setToast} /> : null}
      {me && tab === "sales" ? <Sales notify={setToast} /> : null}
      {me && tab === "settlements" ? <Settlements /> : null}
      {me && tab === "finance" ? <Finance /> : null}
      {me && tab === "business" ? <Business me={me} reload={refresh} notify={setToast} /> : null}
      {me && tab === "network" ? <BusinessNetwork merchantId={me.merchant.id} merchantName={me.merchant.displayName} merchantOwner={me.membership.role === "owner"} notify={setToast} /> : null}
      {me && tab === "social" ? <SocialStudio merchantId={me.merchant.id} merchantName={me.merchant.displayName} notify={setToast} /> : null}
      {me && tab === "control" ? <ControlCenter me={me} notify={setToast} /> : null}
    </main>
    <FloatingDock>
      <MerchantRealtimeNav
        items={navItems}
        value={tab}
        onChange={(value) => {
          setTab(value as Tab);
          if (value !== "orders") setOrderStatus("");
        }}
        label="Merchant sections"
        onNewOrder={() => setToast("New order received")}
        onOrderChange={() => void refresh()}
      />
    </FloatingDock>
    {toast ? <div className="toast">{toast}</div> : null}
  </div>;
}

function MerchantRealtimeNav({
  items, value, onChange, label, onNewOrder, onOrderChange
}: {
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
    return subscribeRealtime((event) => {
      if (event.type === "snapshot") {
        const snapshot = event.data as unknown as RealtimeSnapshot;
        setPendingOrders(snapshot.pendingOrderCount ?? 0);
        return;
      }
      const notificationType = String(event.data.notificationType ?? "");
      const merchantOrder = event.type === "notification.created" && event.data.category === "order" && notificationType.startsWith("merchant.order.");
      if (merchantOrder && notificationType.endsWith(".created")) {
        playNewOrderAlert();
        newOrderRef.current();
      }
      if (merchantOrder || event.type === "order.created" || event.type === "order.status.changed") orderChangeRef.current();
    });
  }, []);

  const liveItems = items.map((item) => item.value === "orders" && pendingOrders !== null
    ? { ...item, badge: pendingOrders || null }
    : item);
  return <FloatingNav items={liveItems} value={value} onChange={onChange} label={label} />;
}

function tabTitle(tab: Tab, name: string): string {
  switch (tab) {
    case "overview": return name;
    case "live": return "Live delivery map";
    case "orders": return "Order queue";
    case "menu": return "Menu & stock";
    case "promotions": return "Campaigns & discounts";
    case "sales": return "Sales & analytics";
    case "settlements": return "Settlement history";
    case "finance": return "Finance";
    case "business": return "Store & business";
    case "network": return "Business network";
    case "social": return "Social studio";
    case "control": return "People, security & support";
  }
}

function businessKindLabel(value: string | null | undefined): string {
  const labels: Record<string, string> = {
    restaurant: "Restaurant",
    grocery: "Grocery",
    retail: "Retail",
    pharmacy: "Pharmacy",
    electronics: "Electronics",
    fashion: "Fashion",
    industrial: "Industrial supplier",
    agriculture: "Agriculture",
    wholesale: "Wholesale",
    services: "Services",
    logistics: "Logistics",
    individual_seller: "Independent seller",
    other: "Other business"
  };
  return labels[value ?? "restaurant"] ?? "Other business";
}

function Overview({ me, reload, notify }: { me: MerchantMe; reload: () => Promise<void>; notify: (message: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [displayName, setDisplayName] = useState(me.merchant.displayName);
  const [description, setDescription] = useState(me.merchant.description ?? "");
  const [businessKind, setBusinessKind] = useState(me.merchant.businessKind ?? "restaurant");
  const [storefrontEnabled, setStorefrontEnabled] = useState(me.merchant.storefrontEnabled ?? true);
  const [storefrontSlug, setStorefrontSlug] = useState(me.merchant.storefrontSlug ?? "");
  const [tagsText, setTagsText] = useState((me.merchant.tags ?? []).join(", "));
  const [saving, setSaving] = useState(false);
  const [savingLocationId, setSavingLocationId] = useState<string | null>(null);

  async function saveProfile(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      const tags = tagsText.split(",").map((t) => t.trim().toLowerCase()).filter((t) => t.length > 0).slice(0, 20);
      await api("/v1/merchant/me", {
        method: "PATCH",
        body: JSON.stringify({
          displayName,
          description,
          businessKind,
          storefrontEnabled,
          storefrontSlug: storefrontSlug.trim() ? storefrontSlug.trim() : null,
          tags
        })
      });
      notify("Merchant profile updated.");
      setEditing(false);
      await reload();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the profile.");
    } finally {
      setSaving(false);
    }
  }

  async function toggleLocation(location: MerchantLocation) {
    setSavingLocationId(location.id);
    try {
      await api(`/v1/merchant/locations/${location.id}`, { method: "PATCH", body: JSON.stringify({ active: !location.isActive }) });
      notify(`${location.name} is now ${location.isActive ? "closed" : "open"}.`);
      await reload();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the location.");
    } finally {
      setSavingLocationId(null);
    }
  }

  const m = me.merchant;
  const canEdit = me.membership.role === "owner" || me.membership.permissions.includes("settings:manage");

  return <>
    {m.status !== "active" ? <section className="panel">
      <div className="panel-head">
        <div><p className="eyebrow">APPLICATION</p><h2>{m.status === "pending" ? "Awaiting operator approval" : m.status}</h2></div>
        <span className={`status-pill ${m.status}`}>{m.status}</span>
      </div>
      <p className="muted">
        {m.status === "pending" ? "The operations team is reviewing this merchant application. You will be able to fulfil orders once approved."
          : m.status === "suspended" ? "This merchant account is suspended. Store operations are paused until an operator reactivates it."
          : m.status === "closed" ? "This merchant account is closed." : "This merchant account is not active."}
      </p>
      {m.rejectionReason ? <p className="form-error">Rejection reason: {m.rejectionReason}</p> : null}
      {m.suspensionReason ? <p className="form-error">Suspension reason: {m.suspensionReason}</p> : null}
      {m.status === "pending" ? <p className="fine-print">No orders can be accepted until an authorised operator approves the application. Verification documents and store details may still be submitted below.</p> : null}
    </section> : null}

    <section className="metric-grid">
      <article className="metric"><span>Today</span><strong>{me.stats.todayOrders}</strong><p>orders received</p></article>
      <article className="metric accent"><span>Needs action</span><strong>{me.stats.pendingOrders}</strong><p>orders waiting on the kitchen</p></article>
      <article className="metric"><span>Revenue today</span><strong>{money(me.stats.revenueTodayMinor)}</strong><p>before platform fees</p></article>
      <article className="metric"><span>Commission</span><strong>{(me.merchant.commissionBps / 100).toFixed(1)}%</strong><p>on item subtotal</p></article>
    </section>

    <div className="two-column">
      <section className="panel">
        <div className="panel-head">
          <div><p className="eyebrow">PROFILE</p><h2>{me.merchant.displayName}</h2></div>
          <div className="toolbar-inline">
            {m.storefrontEnabled !== false && m.status === "active" ? <a className="ghost" href={`/store/${encodeURIComponent(m.storefrontSlug || m.id)}`} target="_blank" rel="noopener noreferrer">View storefront</a> : null}
            {canEdit ? <button className="ghost" onClick={() => setEditing((value) => !value)}>{editing ? "Cancel" : "Edit"}</button> : null}
          </div>
        </div>
        {editing ? <form className="stack" onSubmit={saveProfile}>
          <label>Display name<input value={displayName} onChange={(event) => setDisplayName(event.target.value)} minLength={2} maxLength={120} required /></label>
          <label>Description<textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={4} maxLength={2000} /></label>
          <label>Business type
            <select value={businessKind} onChange={(event) => setBusinessKind(event.target.value)}>
              <option value="restaurant">Restaurant</option><option value="grocery">Grocery</option><option value="retail">Retail</option><option value="pharmacy">Pharmacy</option><option value="electronics">Electronics</option><option value="fashion">Fashion</option><option value="industrial">Industrial</option><option value="agriculture">Agriculture</option><option value="wholesale">Wholesale</option><option value="services">Services</option><option value="logistics">Logistics</option><option value="individual_seller">Individual seller</option><option value="other">Other</option>
            </select>
            {businessKind === "pharmacy" ? <small className="muted">A public pharmacy storefront requires an operator-approved operating permit.</small> : null}
          </label>
          <label><input type="checkbox" checked={storefrontEnabled} onChange={(event) => setStorefrontEnabled(event.target.checked)} /> Storefront enabled</label>
          <label>Public storefront slug (optional)<input value={storefrontSlug} onChange={(event) => setStorefrontSlug(event.target.value)} placeholder="my-shop-slug" pattern="[a-z0-9]+(?:-[a-z0-9]+)*" /><small className="muted">Your public link uses this slug. Leave it empty to use the store ID link.</small></label>
          <label>Tags (comma-separated)<input value={tagsText} onChange={(event) => setTagsText(event.target.value)} placeholder="halal, fast, delivery" /></label>
          <button disabled={saving}>{saving ? "Saving…" : "Save profile"}</button>
        </form> : <>
          <p className="muted">{me.merchant.description ?? "No public description yet."}</p>
          <dl className="detail-list">
            <div><dt>Slug</dt><dd>/{me.merchant.slug}</dd></div>
            <div><dt>Business type</dt><dd>{businessKindLabel(me.merchant.businessKind)}</dd></div>
            <div><dt>Storefront</dt><dd>{me.merchant.storefrontEnabled === false ? "Disabled" : "Enabled"}{me.merchant.storefrontSlug ? ` (/${me.merchant.storefrontSlug})` : ""}</dd></div>
            {me.merchant.storefrontEnabled !== false && m.status === "active" ? <div><dt>Public link</dt><dd><a href={`/store/${encodeURIComponent(m.storefrontSlug || m.id)}`} target="_blank" rel="noopener noreferrer">Open storefront</a></dd></div> : null}
            <div><dt>Tags</dt><dd>{(me.merchant.tags ?? []).length ? (me.merchant.tags ?? []).join(", ") : "None"}</dd></div>
            <div><dt>Your role</dt><dd>{me.membership.role}</dd></div>
            <div><dt>Locations</dt><dd>{me.locations.length}</dd></div>
            <div><dt>Menu categories</dt><dd>{me.categories.length}</dd></div>
            <div><dt>Delivery radius</dt><dd>{me.merchant.deliveryRadiusKm} km</dd></div>
            <div><dt>Cancellation policy</dt><dd>{me.merchant.cancellationPolicy ?? "Not set"}</dd></div>
            <div><dt>Refund policy</dt><dd>{me.merchant.refundPolicy ?? "Not set"}</dd></div>
          </dl>
        </>}
      </section>

      <section className="panel">
        <div className="panel-head"><div><p className="eyebrow">LOCATIONS</p><h2>Availability</h2></div></div>
        {me.locations.length === 0 ? <p className="muted">No locations have been configured.</p> : <div className="location-list">
          {me.locations.map((location) => <article key={location.id} className="location-row">
            <div><strong>{location.name}</strong><p>{location.addressLine}</p></div>
            <button className={location.isActive ? "toggle on" : "toggle"} disabled={savingLocationId === location.id} onClick={() => void toggleLocation(location)}>{savingLocationId === location.id ? "Saving…" : location.isActive ? "Open" : "Closed"}</button>
          </article>)}
        </div>}
      </section>
    </div>
  </>
}

function Orders({ notify, status }: { notify: (message: string) => void; status: string }) {
  const [orders, setOrders] = useState<MerchantOrder[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const query = status ? `?status=${encodeURIComponent(status)}` : "";
      const result = await api<{ items: MerchantOrder[]; total: number }>(`/v1/merchant/orders${query}`);
      setOrders(result.items); setTotal(result.total);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load orders.");
    } finally {
      setLoading(false);
    }
  }, [status]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => subscribeRealtime((event) => {
    const notificationType = String(event.data.notificationType ?? "");
    if ((event.type === "notification.created" && event.data.category === "order" && notificationType.startsWith("merchant.order.")) || event.type === "order.created" || event.type === "order.status.changed") void load();
  }), [load]);

  async function transition(order: MerchantOrder, action: "accept" | "prepare" | "ready" | "reject" | "collected") {
    let reason: string | undefined;
    let pickupCode: string | undefined;
    if (action === "reject") {
      reason = window.prompt("Why are you rejecting this order?")?.trim();
      if (!reason) return;
    }
    if (action === "collected") {
      pickupCode = window.prompt("Ask the customer for the 6-digit pickup code shown in their app.")?.trim();
      if (!pickupCode) return;
      if (!/^\d{6}$/.test(pickupCode)) {
        notify("Enter the customer's 6-digit pickup code.");
        return;
      }
    }
    setBusyId(order.id);
    try {
      await api(`/v1/merchant/orders/${order.id}/${action}`, {
        method: "POST",
        body: JSON.stringify({ ...(reason ? { reason } : {}), ...(pickupCode ? { pickupCode } : {}) })
      });
      notify(`Order ${order.orderNumber} updated.`);
      await load();
      if (action === "ready") setSelectedId(order.id);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the order.");
    } finally {
      setBusyId(null);
    }
  }

  const visibleOrders = orders.filter((order) => !search.trim() || order.orderNumber.toLowerCase().includes(search.trim().toLowerCase()));

  if (selectedId) {
    return <OrderDetail orderId={selectedId} onBack={() => setSelectedId(null)} notify={notify} />;
  }

  return (
    <>
      <section className="panel">
        <div className="panel-head">
          <div><p className="eyebrow">FULFILMENT</p><h2>{total} orders</h2></div>
          <div className="toolbar-inline">
            <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search order number" />
            <button className="ghost" onClick={() => void load()}>Refresh</button>
          </div>
        </div>
    {loading ? <p className="muted">Loading orders…</p> : error ? <p className="form-error">{error}</p> : visibleOrders.length === 0 ? <div className="empty"><h3>No orders here</h3><p>The queue is clear for this filter.</p></div> : <div className="order-list">
      {visibleOrders.map((order) => <article key={order.id} className="order-card">
        <div className="order-head">
          <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
            <ProfileAvatar name={order.customerName ?? null} url={order.customerAvatarUrl ?? null} size={34} />
            <div><strong>{order.customerName?.trim() || "Customer"}</strong><p>{order.orderNumber} · {new Date(order.createdAt).toLocaleString()}</p></div>
          </div>
          <div className="order-total"><strong>{money(order.totalMinor, order.currency)}</strong><span className={`status-text ${order.status.toLowerCase()}`}>{order.status.replaceAll("_", " ")}</span></div>
        </div>
        <div className="order-meta">
          <span className={`fulfillment-badge ${order.orderType}`}>
            {order.orderType === "table" ? `Table service · ${order.tableReference}` : order.orderType === "pickup" ? "Pickup" : "Delivery"}
          </span>
          <span>{order.orderType === "delivery" ? order.deliveryAddress ?? "Address unavailable" : order.pickupLocationName ?? "Store counter"}</span>
          <span>{order.paymentStatus.replaceAll("_", " ")}</span>
          {order.deliveryEstimateMinutes ? <span>~{order.deliveryEstimateMinutes} min</span> : null}
        </div>
        <div className="order-preview-items" aria-label={`${order.itemCount} ordered items`}>
          {order.previewItems.slice(0, 3).map((item, index) => (
            <div className="order-preview-item" key={`${order.id}-${index}`}>
              <OrderProductThumb imageUrl={item.imageUrl} name={item.name} size={34} />
              <span>{item.quantity} × {item.name}</span>
            </div>
          ))}
          {order.itemCount > order.previewItems.length ? <small>and {order.itemCount - order.previewItems.length} more</small> : null}
        </div>
        <div className="order-actions">
          <button className="ghost" onClick={() => setSelectedId(order.id)}>{order.status === "READY_FOR_PICKUP" && order.fulfillmentType === "delivery" ? "Choose courier" : "View"}</button>
          {["PENDING_CONFIRMATION", "AWAITING_PAYMENT", "CONFIRMED"].includes(order.status) ? <button disabled={busyId === order.id} onClick={() => void transition(order, "accept")}>Accept</button> : null}
          {order.status === "ACCEPTED_BY_MERCHANT" ? <button disabled={busyId === order.id} onClick={() => void transition(order, "prepare")}>Start preparing</button> : null}
          {order.status === "PREPARING" ? <button disabled={busyId === order.id} onClick={() => void transition(order, "ready")}>Mark ready</button> : null}
          {order.status === "READY_FOR_PICKUP" && order.fulfillmentType === "pickup" ? <button disabled={busyId === order.id} onClick={() => void transition(order, "collected")}>Confirm pickup</button> : null}
          {!["DELIVERED", "CANCELLED", "REFUNDED", "REFUND_PENDING", "FAILED", "PICKED_UP", "IN_TRANSIT"].includes(order.status) ? <button className="danger" disabled={busyId === order.id} onClick={() => void transition(order, "reject")}>Reject</button> : null}
        </div>
      </article>)}
        </div>}
      </section>
    </>
  );
}

function OrderDetail({ orderId, onBack, notify }: { orderId: string; onBack: () => void; notify: (message: string) => void }) {
  const [detail, setDetail] = useState<MerchantOrderDetail | null>(null);
  const [couriers, setCouriers] = useState<CourierSelection | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [courierBusy, setCourierBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const readyForPickupCollection = detail?.status === "READY_FOR_PICKUP" && detail.fulfillmentType === "pickup";
  const readyForCourier = detail?.status === "READY_FOR_PICKUP" && detail.fulfillmentType === "delivery" && !detail.delivery?.courier;

  const loadCouriers = useCallback(async () => {
    try {
      setCouriers(await api<CourierSelection>(`/v1/orders/${orderId}/couriers`));
    } catch {
      setCouriers(null);
    }
  }, [orderId]);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const fetched = (await api(`/v1/merchant/orders/${orderId}`)) as MerchantOrderDetail;
      setDetail(fetched);
      setError(null);
      if (fetched.status === "READY_FOR_PICKUP" && fetched.fulfillmentType === "delivery" && !fetched.delivery?.courier) {
        await loadCouriers();
      } else {
        setCouriers(null);
      }
    } catch (cause) {
      if (!quiet) setError(cause instanceof Error ? cause.message : "Could not load the order.");
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [orderId, loadCouriers]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    return subscribeRealtime((event) => {
      const notificationType = String(event.data.notificationType ?? "");
      const eventOrderId = String(event.data.orderId ?? "");
      if (event.type === "connection.open" || eventOrderId === orderId && (
        event.type === "order.created" || event.type === "order.status.changed" ||
        event.type === "notification.created" && notificationType.startsWith("merchant.order.")
      )) void load(true);
    });
  }, [orderId, load]);

  useEffect(() => {
    if (!couriers?.pendingRequest) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [couriers?.pendingRequest]);

  async function requestCourier(courier: AvailableCourier) {
    setCourierBusy(true);
    try {
      await api(`/v1/orders/${orderId}/courier-requests`, {
        method: "POST",
        body: JSON.stringify({ courierId: courier.courierId })
      });
      notify(`Request sent to ${courier.displayName ?? "the courier"}. They can accept or decline.`);
      setNow(Date.now());
      await load(true);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not request the courier.");
    } finally {
      setCourierBusy(false);
    }
  }

  async function manualRefresh() {
    setRefreshing(true);
    await load(true);
    setRefreshing(false);
  }

  async function markCollected() {
    const pickupCode = window.prompt("Ask the customer for the 6-digit pickup code shown in their app.")?.trim();
    if (!pickupCode) return;
    if (!/^\d{6}$/.test(pickupCode)) {
      notify("Enter the customer's 6-digit pickup code.");
      return;
    }
    setCourierBusy(true);
    try {
      await api(`/v1/merchant/orders/${orderId}/collected`, {
        method: "POST",
        body: JSON.stringify({ pickupCode })
      });
      notify("Pickup order marked collected.");
      await load(true);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not complete this pickup.");
    } finally {
      setCourierBusy(false);
    }
  }

  const pending = couriers?.pendingRequest ?? null;
  const pendingSeconds = pending ? Math.max(0, Math.ceil((new Date(pending.expiresAt).getTime() - now) / 1000)) : 0;

  if (loading) {
    return <section className="panel empty"><p className="muted">Loading order…</p></section>;
  }

  if (error || !detail) {
    return <section className="panel empty">
      <h2>Order unavailable</h2>
      <p>{error ?? "The order could not be loaded."}</p>
      <div className="detail-topbar">
        <button className="ghost" onClick={onBack}>← Back to orders</button>
        <button onClick={() => void load()}>Try again</button>
      </div>
    </section>;
  }

  return <section className="panel stack order-detail">
    <div className="detail-topbar">
      <button className="ghost" onClick={onBack}>← Back to orders</button>
      <button className="ghost" disabled={refreshing} onClick={() => void manualRefresh()}>{refreshing ? "Refreshing…" : "Refresh"}</button>
    </div>

    <div className="detail-heading">
      <div>
        <p className="eyebrow">ORDER {detail.orderNumber}</p>
        <h2>{readyForCourier ? "Choose a courier" : readyForPickupCollection ? "Ready for customer pickup" : "Order detail"}</h2>
        <p className="muted">{new Date(detail.createdAt).toLocaleString()} · {detail.fulfillmentType.replaceAll("_", " ")} · {detail.paymentStatus.replaceAll("_", " ")}</p>
      </div>
      <span className={`status-pill ${detail.status === "READY_FOR_PICKUP" ? "active" : ""}`}>{detail.status.replaceAll("_", " ")}</span>
    </div>

    {readyForPickupCollection ? <div className="flag-row">
      <div><strong>{detail.pickupLocation?.name ?? "Store pickup"}</strong><small className="block">Confirm collection only after handing the order to the customer.</small></div>
      <button disabled={courierBusy} onClick={() => void markCollected()}>{courierBusy ? "Saving…" : "Confirm pickup"}</button>
    </div> : null}

    {readyForCourier ? <section className="courier-panel">
      <div className="panel-head">
        <div>
          <p className="eyebrow">DISPATCH</p>
          <h3>Nearby couriers</h3>
          <p className="muted">Live availability within your delivery radius. Refreshes automatically every 15 seconds.</p>
        </div>
      </div>
      {pending ? (
        <div className="pending-card">
          <span className="courier-avatar">{(pending.displayName ?? "C").trim().charAt(0).toUpperCase()}</span>
          <div>
            <strong>Waiting for {pending.displayName ?? "the courier"} to respond</strong>
            <p className="muted">{pendingSeconds > 0 ? `${pendingSeconds}s left. If they ignore it, the request expires and the order opens for another courier.` : "The request is expiring now. A fresh list will appear shortly."}</p>
          </div>
        </div>
      ) : couriers && couriers.items.length > 0 ? <div className="courier-grid">
        {couriers.items.map((courier) => {
          const name = courier.displayName ?? "Courier";
          const distanceKm = (courier.distanceToPickupMeters / 1000).toFixed(1);
          return <article className="courier-card" key={courier.courierId}>
            <div className="courier-identity">
              <span className="courier-avatar">{name.trim().charAt(0).toUpperCase()}</span>
              <div>
                <strong>{name}</strong>
                <small className="block">{courier.vehicleType?.replaceAll("_", " ") ?? "Courier"} · ★ {courier.rating.toFixed(1)} · {courier.completedDeliveries} deliveries</small>
              </div>
            </div>
            <div className="courier-metrics">
              <span><strong>{distanceKm} km</strong><small>away</small></span>
              <span><strong>~{courier.estimatedPickupMinutes} min</strong><small>to pickup</small></span>
            </div>
            <button disabled={courierBusy} onClick={() => void requestCourier(courier)}>{courierBusy ? "Sending…" : "Ask to deliver"}</button>
          </article>;
        })}
      </div> : <div className="empty compact">
        <h3>No courier is online nearby</h3>
        <p>Couriers show up here when they go online within 8 km of the store. Keep this page open — it checks again automatically.</p>
        <button className="ghost" onClick={() => void manualRefresh()}>Check again</button>
      </div>}
    </section> : null}

    <div className="order-meta">
      <span>Status</span><span>{detail.status.replaceAll("_", " ")}</span>
      <span>Payment</span><span>{detail.paymentStatus.replaceAll("_", " ")}</span>
      <span>Fulfillment</span><span>{detail.fulfillmentType}</span>
      <span>Order source</span><span>{(detail.checkoutChannel ?? "app").replaceAll("_", " ")}</span>
      {detail.tableReference ? <><span>Table</span><span>{detail.tableReference}</span></> : null}
      {detail.pickupLocation ? <><span>Pickup location</span><span>{detail.pickupLocation.name}{detail.pickupLocation.addressLine ? ` · ${detail.pickupLocation.addressLine}` : ""}</span></> : null}
      <span>Delivery estimate</span><span>{detail.deliveryEstimateMinutes ? `~${detail.deliveryEstimateMinutes} min` : "—"}</span>
      <span>Scheduled</span><span>{detail.scheduledFor ? new Date(detail.scheduledFor).toLocaleString() : "—"}</span>
    </div>

    {detail.fulfillmentType === "delivery" && <OrderDeliveryMap orderId={detail.id} />}

    {detail.customer ? <section className="panel">
      <div className="panel-head"><div><p className="eyebrow">CUSTOMER</p><h2>Customer & delivery</h2></div></div>
      <div className="flag-row">
        <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
          <ProfileAvatar name={detail.customer.displayName} url={detail.customer.avatarUrl} size={44} />
          <div>
            <strong>{detail.customer.displayName?.trim() || "Customer"}</strong>
            <small className="block">
              {detail.customer.phoneE164 ? <a href={`tel:${detail.customer.phoneE164}`}>{detail.customer.phoneE164}</a> : "No phone on file"}
            </small>
            <small className="block">
              {detail.customer.ratingCount > 0 ? `★ ${detail.customer.ratingAverage.toFixed(1)} (${detail.customer.ratingCount} reviews)` : "No customer rating yet"}
            </small>
          </div>
        </div>
        <div style={{ textAlign: "right" }}>
          <strong>{detail.customer.orderHistory.totalOrders} orders here</strong>
          <small className="block">{detail.customer.orderHistory.completedOrders} delivered · {detail.customer.orderHistory.cancelledOrders} cancelled</small>
          <small className="block">{detail.customer.orderHistory.lastOrderAt ? `Last order ${new Date(detail.customer.orderHistory.lastOrderAt).toLocaleDateString()}` : "First order with you"}</small>
        </div>
      </div>
      <div className="order-meta">
        <span>Delivery address</span>
        <span>
          {[snapshotText(detail.deliveryAddress, "addressLine"), snapshotText(detail.deliveryAddress, "recipientName")].filter(Boolean).join(" · ") || "—"}
        </span>
        <span>Delivery pin</span>
        <span>
          {snapshotText(detail.deliveryAddress, "latitude") && snapshotText(detail.deliveryAddress, "longitude") ? (
            <a
              href={`https://www.google.com/maps?q=${snapshotText(detail.deliveryAddress, "latitude")},${snapshotText(detail.deliveryAddress, "longitude")}`}
              target="_blank"
              rel="noreferrer"
            >
              {`${snapshotText(detail.deliveryAddress, "latitude")}, ${snapshotText(detail.deliveryAddress, "longitude")} · Open in maps`}
            </a>
          ) : "—"}
        </span>
        <span>Delivery instructions</span>
        <span>{detail.deliveryInstructions || snapshotText(detail.deliveryAddress, "deliveryInstructions") || "—"}</span>
        <span>First order</span>
        <span>{detail.customer.orderHistory.firstOrderAt ? new Date(detail.customer.orderHistory.firstOrderAt).toLocaleDateString() : "—"}</span>
      </div>
      {detail.customer.recentOrders.length > 0 ? <div className="stack" style={{ marginTop: 12 }}>
        <p className="eyebrow">RECENT ORDERS AT THIS STORE</p>
        {detail.customer.recentOrders.map((recent) => (
          <div className="flag-row" key={recent.id}>
            <div><strong>{recent.orderNumber}</strong><small className="block">{new Date(recent.createdAt).toLocaleString()} · {recent.status.replaceAll("_", " ")}</small></div>
            <span>{money(recent.totalMinor, recent.currency)}</span>
          </div>
        ))}
      </div> : null}
    </section> : null}

    <div className="metric-grid">
      <article className="metric"><span>Items subtotal</span><strong>{money(detail.totals.itemsSubtotalMinor, detail.totals.currency)}</strong></article>
      <article className="metric"><span>Delivery fee</span><strong>{money(detail.totals.deliveryFeeMinor, detail.totals.currency)}</strong></article>
      <article className="metric"><span>Service fee</span><strong>{money(detail.totals.serviceFeeMinor, detail.totals.currency)}</strong></article>
      <article className="metric"><span>Discount</span><strong>{money(detail.totals.discountMinor, detail.totals.currency)}</strong></article>
      <article className="metric"><span>Tax</span><strong>{money(detail.totals.taxMinor, detail.totals.currency)}</strong></article>
      <article className="metric"><span>Tip</span><strong>{money(detail.totals.tipMinor, detail.totals.currency)}</strong></article>
      <article className="metric accent"><span>Total</span><strong>{money(detail.totals.totalMinor, detail.totals.currency)}</strong></article>
    </div>

    <section className="panel">
      <div className="panel-head"><div><p className="eyebrow">ITEMS</p><h2>Line items</h2></div></div>
      <div className="stack">
        {(detail.items ?? []).length === 0 ? <p className="muted">No line items recorded.</p> : (detail.items ?? []).map((item) => (
          <div className="flag-row" key={`${item.displayName}-${item.quantity}`}>
          <div className="order-detail-line">
            <OrderProductThumb imageUrl={item.imageUrl} name={item.displayName} size={52} />
            <div><strong>{item.displayName}</strong><small className="block">×{item.quantity} · {money(item.unitPriceMinor, detail.totals.currency)} each</small>
              {formatOrderOptions(item.options) ? <small className="block">{formatOrderOptions(item.options)}</small> : null}
            </div>
          </div>
            <span>{money(item.lineTotalMinor, detail.totals.currency)}</span>
          </div>
        ))}
      </div>
    </section>

    <section className="panel">
      <div className="panel-head"><div><p className="eyebrow">{detail.fulfillmentType === "pickup" ? "PICKUP" : "DELIVERY"}</p><h2>{detail.fulfillmentType === "pickup" ? "Store collection" : "Courier & handoff"}</h2></div></div>
      <div className="order-meta">
        <span>Assignment</span><span>{detail.delivery?.status ? detail.delivery.status.replaceAll("_", " ") : "—"}</span>
        <span>Courier</span><span>{detail.delivery?.courier ? [
          detail.delivery.courier.displayName ?? "Unknown",
          detail.delivery.courier.phoneE164,
          detail.delivery.courier.vehicleType?.replaceAll("_", " "),
          detail.delivery.courier.rating ? `★ ${detail.delivery.courier.rating.toFixed(1)}` : null
        ].filter(Boolean).join(" · ") : "—"}</span>
        <span>Picked up</span><span>{detail.delivery?.pickedUpAt ? new Date(detail.delivery.pickedUpAt).toLocaleString() : "—"}</span>
        <span>Delivered</span><span>{detail.delivery?.deliveredAt ? new Date(detail.delivery.deliveredAt).toLocaleString() : "—"}</span>
      </div>
    </section>

    <section className="panel">
      <div className="panel-head"><div><p className="eyebrow">HISTORY</p><h2>Order timeline</h2></div></div>
      <div className="stack">
        {(detail.timeline ?? []).length === 0 ? <p className="muted">No status events recorded yet.</p> : (detail.timeline ?? []).map((event) => (
          <div className="flag-row" key={event.id}>
            <div><strong>{event.toStatus.replaceAll("_", " ")}</strong><small className="block">{event.fromStatus ? `from ${event.fromStatus.replaceAll("_", " ")}` : "initial"}</small><small className="block">{new Date(event.createdAt).toLocaleString()}</small></div>
          </div>
        ))}
      </div>
    </section>

    <OrderChatPanel orderId={orderId} notify={notify} />

    {detail.status === "DELIVERED" ? <OrderReviewPanel orderId={orderId} notify={notify} /> : null}
  </section>;
}

function StarPicker({ value, onChange }: { value: number; onChange?: (value: number) => void }) {
  return <div style={{ display: "flex", gap: 2 }}>
    {[1, 2, 3, 4, 5].map((star) => (
      <button
        key={star}
        type="button"
        aria-label={`${star} star${star === 1 ? "" : "s"}`}
        disabled={!onChange}
        onClick={() => onChange?.(star)}
        style={{
          background: "transparent",
          border: 0,
          padding: 0,
          lineHeight: 1,
          fontSize: "1.5rem",
          cursor: onChange ? "pointer" : "default",
          color: value >= star ? "#E8613D" : "#c9cfc8"
        }}
      >★</button>
    ))}
  </div>;
}

function roleLabel(role: string | null | undefined): string {
  switch (role) {
    case "customer": return "Customer";
    case "courier": return "Courier";
    case "merchant": return "Merchant";
    default: return (role ?? "Participant").replaceAll("_", " ");
  }
}

function snapshotText(snapshot: Record<string, unknown>, key: string): string | null {
  const value = snapshot[key];
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text.length > 0 ? text : null;
}

function apiAssetUrl(value: string | null | undefined): string | null {
  const raw = value?.trim();
  if (!raw) return null;
  if (raw.startsWith("/")) return new URL(raw, apiBaseUrl().replace(/\/api\/?$/, "")).toString();
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function OrderProductThumb({ imageUrl, name, size }: { imageUrl: string | null; name: string; size: number }) {
  const src = apiAssetUrl(imageUrl);
  return src ? <img src={src} alt={name} width={size} height={size} loading="lazy" className="order-product-thumb" />
    : <span className="order-product-thumb placeholder" style={{ width: size, height: size }} aria-label={`${name} photo unavailable`}><span aria-hidden="true">▧</span></span>;
}

function formatOrderOptions(value: unknown): string {
  let options: unknown = value;
  if (typeof options === "string") {
    try { options = JSON.parse(options) as unknown; } catch { return ""; }
  }
  if (!Array.isArray(options)) return "";
  return options.map((entry) => {
    if (!entry || typeof entry !== "object") return "";
    const option = entry as Record<string, unknown>;
    const name = typeof option.displayName === "string" ? option.displayName : typeof option.name === "string" ? option.name : "";
    const delta = Number(option.priceDeltaMinor ?? option.price_delta_minor ?? 0);
    return name ? `${name}${delta > 0 ? ` (+${money(delta)})` : ""}` : "";
  }).filter(Boolean).join(" · ");
}

function ProfileAvatar({ name, url, size = 40 }: { name: string | null; url: string | null; size?: number }) {
  const initial = (name ?? "").trim().charAt(0).toUpperCase() || "?";
  const raw = url?.trim();
  // Profile photos are stored as server-relative paths; the portal talks to a different origin.
  const trimmed = apiAssetUrl(raw);
  const style: React.CSSProperties = {
    width: size,
    height: size,
    borderRadius: "50%",
    display: "grid",
    placeItems: "center",
    background: "#3b4a40",
    color: "#fff",
    fontWeight: 800,
    fontSize: size * 0.38,
    flex: "0 0 auto",
    backgroundSize: "cover",
    backgroundPosition: "center",
    ...(trimmed ? { backgroundImage: `url(${trimmed})`, color: "transparent" } : {})
  };
  return <span style={style}>{trimmed ? null : initial}</span>;
}

type SelfProfile = { displayName: string | null; avatarUrl: string | null; phoneE164: string | null };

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

/** Product photos are re-encoded on the server; this only trims upload bandwidth. */
async function prepareProductImageUpload(file: File) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error("Choose a JPEG, PNG, or WebP image.");
  }
  if (file.size > 8 * 1024 * 1024) throw new Error("Choose a photo smaller than 8 MB.");
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width < 64 || bitmap.height < 64) throw new Error("Choose an image at least 64×64 pixels.");
    const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser cannot process images.");
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
    if (!blob) throw new Error("Could not prepare that photo.");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let index = 0; index < bytes.length; index += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    }
    return { fileName: "product-photo.jpg", contentType: "image/jpeg", dataBase64: btoa(binary) };
  } finally {
    bitmap.close();
  }
}

function AccountPhoto({ name, notify, size = 34 }: { name: string | null; notify: (message: string) => void; size?: number }) {
  const [profile, setProfile] = useState<SelfProfile | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void api<SelfProfile>("/v1/users/me")
      .then((loaded) => setProfile({ displayName: loaded.displayName, avatarUrl: loaded.avatarUrl, phoneE164: loaded.phoneE164 }))
      .catch(() => undefined);
  }, []);

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      const payload = await prepareAvatarUpload(file);
      const updated = await api<SelfProfile>("/v1/users/me/avatar", { method: "POST", body: JSON.stringify(payload) });
      setProfile(updated);
      notify("Profile photo updated.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the profile photo.");
    } finally {
      setBusy(false);
      setOpen(false);
      if (input.current) input.current.value = "";
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      const updated = await api<SelfProfile>("/v1/users/me/avatar", { method: "DELETE" });
      setProfile(updated);
      notify("Profile photo removed.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not remove the profile photo.");
    } finally {
      setBusy(false);
      setOpen(false);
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
      <ProfileAvatar name={profile?.displayName ?? name} url={profile?.avatarUrl ?? null} size={size} />
    </button>
    <input
      ref={input}
      type="file"
      accept="image/jpeg,image/png,image/webp"
      hidden
      onChange={(event) => void upload(event.target.files?.[0])}
    />
    {open ? <div className="panel" style={{ position: "absolute", right: 0, top: "calc(100% + .5rem)", zIndex: 40, display: "grid", gap: ".3rem", padding: ".45rem", minWidth: 180 }}>
      <button className="ghost" disabled={busy} onClick={() => input.current?.click()}>
        {profile?.avatarUrl ? "Replace photo" : "Add photo"}
      </button>
      {profile?.avatarUrl ? <button className="ghost" disabled={busy} onClick={() => void remove()}>Remove photo</button> : null}
    </div> : null}
  </div>;
}

function OrderReviewPanel({ orderId, notify }: { orderId: string; notify: (message: string) => void }) {
  const [context, setContext] = useState<OrderReviewContext | null>(null);
  const [ratings, setRatings] = useState<Record<string, number>>({});
  const [comments, setComments] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setContext(await api<OrderReviewContext>(`/v1/reviews/order/${orderId}`));
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load reviews.");
    }
  }, [orderId]);

  useEffect(() => { void load(); }, [load]);

  const pendingTargets = (context?.targets ?? []).filter((target) => target.canReview);

  async function submit() {
    const selected = pendingTargets.filter((target) => (ratings[target.subjectType] ?? 0) > 0);
    if (selected.length === 0) {
      setError("Select a star rating before submitting.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      for (const target of selected) {
        await api("/v1/reviews", {
          method: "POST",
          body: JSON.stringify({
            orderId,
            subjectType: target.subjectType,
            rating: ratings[target.subjectType],
            comment: comments[target.subjectType]?.trim() || null
          })
        });
      }
      notify("Thanks! Your review was submitted.");
      setRatings({});
      setComments({});
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not submit the review.");
    } finally {
      setBusy(false);
    }
  }

  if (!context) {
    return error ? <section className="panel"><p className="form-error">{error}</p></section> : null;
  }

  return <section className="panel">
    <div className="panel-head">
      <div>
        <p className="eyebrow">REVIEWS</p>
        <h2>Rate the customer & courier</h2>
        <p className="muted">Your feedback is visible to the delivery network.</p>
      </div>
    </div>
    {pendingTargets.length === 0 ? <p className="muted">You have reviewed everyone on this order.</p> : <div className="stack">
      {context.targets.map((target) => (
        <div className="flag-row" key={target.subjectType}>
          <div style={{ flex: 1 }}>
            <div style={{ display: "flex", alignItems: "center", gap: ".6rem" }}>
              <ProfileAvatar name={target.name} url={target.avatarUrl} size={36} />
              <div>
                <strong>{target.name ?? roleLabel(target.subjectType)}</strong>
                <small className="block">{roleLabel(target.subjectType)}{target.ratingCount > 0 ? ` · ★ ${target.ratingAverage.toFixed(1)} (${target.ratingCount})` : ""}</small>
              </div>
            </div>
            {target.canReview ? <div className="stack" style={{ marginTop: ".5rem" }}>
              <StarPicker value={ratings[target.subjectType] ?? 0} onChange={(value) => setRatings((prev) => ({ ...prev, [target.subjectType]: value }))} />
              <textarea
                rows={2}
                placeholder="Comment (optional)"
                value={comments[target.subjectType] ?? ""}
                onChange={(event) => setComments((prev) => ({ ...prev, [target.subjectType]: event.target.value }))}
              />
            </div> : target.reviewId ? <small className="block" style={{ marginTop: ".35rem" }}>Reviewed ★ {target.rating}{target.comment ? ` · "${target.comment}"` : ""}</small> : null}
          </div>
        </div>
      ))}
      <div className="toolbar-inline">
        <button disabled={busy} onClick={() => void submit()}>{busy ? "Submitting…" : "Submit review"}</button>
      </div>
      {error ? <p className="form-error">{error}</p> : null}
    </div>}
  </section>;
}

function OrderChatPanel({ orderId, notify }: { orderId: string; notify: (message: string) => void }) {
  const [open, setOpen] = useState(false);
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const currentUserId = useMemo(() => loadSession()?.user.id ?? null, []);

  const loadMessages = useCallback(async () => {
    const id = conversation?.id;
    if (!id) return;
    try {
      const result = await api<{ items: ChatMessage[] }>(`/v1/conversations/${id}/messages?limit=100`);
      setMessages(result.items);
      void api(`/v1/conversations/${id}/read`, { method: "POST" }).catch(() => undefined);
    } catch {
      // Keep the last messages when a poll fails.
    }
  }, [conversation?.id]);

  const openChat = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await api<Conversation>(`/v1/conversations/orders/${orderId}?channel=merchant`, { method: "POST" });
      setConversation(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not open the conversation.");
    } finally {
      setBusy(false);
    }
  }, [orderId]);

  useEffect(() => {
    if (open && !conversation && !busy) void openChat();
  }, [open, conversation, busy, openChat]);

  useEffect(() => {
    if (!conversation) return;
    void loadMessages();
    return subscribeRealtime((event) => {
      if (event.type === "connection.open" || (event.type === "message.new" || event.type === "message.read") && event.data.conversationId === conversation.id) void loadMessages();
    });
  }, [conversation, loadMessages]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length]);

  async function send() {
    const id = conversation?.id;
    const body = draft.trim();
    if (!id || !body || busy) return;
    setBusy(true);
    try {
      await api(`/v1/conversations/${id}/messages`, { method: "POST", body: JSON.stringify({ body }) });
      setDraft("");
      await loadMessages();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not send the message.");
    } finally {
      setBusy(false);
    }
  }

  const customer = conversation?.context?.customer ?? null;
  const customerMember = conversation?.members.find((member) => member.role === "customer") ?? null;
  const memberName = (userId: string) => conversation?.members.find((member) => member.userId === userId)?.displayName ?? null;
  const memberAvatar = (userId: string) => conversation?.members.find((member) => member.userId === userId)?.avatarUrl ?? null;

  return <section className="panel">
    <div className="panel-head">
      <div>
        <p className="eyebrow">MESSAGES</p>
        <h2>Customer conversation</h2>
        <p className="muted">Chat about substitutions, handoff and delivery updates.</p>
      </div>
      <button className="ghost" onClick={() => setOpen((value) => !value)}>{open ? "Close chat" : "Open chat"}</button>
    </div>
    {open ? <div className="stack">
      {error ? <p className="form-error">{error}</p> : null}
      {customer || customerMember ? <div className="pending-card">
        <ProfileAvatar name={customer?.name ?? customerMember?.displayName ?? null} url={customer?.avatarUrl ?? customerMember?.avatarUrl ?? null} />
        <div>
          <strong>{customer?.name ?? customerMember?.displayName ?? "Customer"}</strong>
          <small className="block">
            Customer
            {(customer?.ratingCount ?? customerMember?.ratingCount ?? 0) > 0 ? ` · ★ ${(customer?.ratingAverage ?? customerMember?.ratingAverage ?? 0).toFixed(1)} (${customer?.ratingCount ?? customerMember?.ratingCount})` : ""}
            {customerMember?.phoneE164 ? ` · ${customerMember.phoneE164}` : ""}
          </small>
        </div>
      </div> : null}
      {!conversation ? <p className="muted">{busy ? "Connecting…" : "Chat is unavailable right now."}</p> : <>
        <div className="stack" style={{ maxHeight: 360, overflowY: "auto", paddingRight: 4 }}>
          {messages.length === 0 ? <p className="muted">No messages yet. Say hello to the customer.</p> : messages.map((message) => {
            const mine = message.senderUserId === currentUserId;
            return <div key={message.id} style={{ display: "flex", gap: ".5rem", alignItems: "flex-start", justifyContent: mine ? "flex-end" : "flex-start" }}>
              {!mine ? <ProfileAvatar name={memberName(message.senderUserId)} url={memberAvatar(message.senderUserId)} size={30} /> : null}
              <div style={{ maxWidth: "70%" }}>
                {!mine ? <small className="block" style={{ marginBottom: 2 }}>{memberName(message.senderUserId) ?? "Customer"}</small> : null}
                <div style={{
                  background: mine ? "#2F6B4F" : "#eef1ea",
                  color: mine ? "#fff" : "#20261F",
                  padding: ".55rem .8rem",
                  borderRadius: 12,
                  whiteSpace: "pre-wrap"
                }}>{message.body}</div>
                <small className="block" style={{ marginTop: 2, textAlign: mine ? "right" : "left" }}>{new Date(message.createdAt).toLocaleTimeString()}</small>
              </div>
              {mine ? <ProfileAvatar name={memberName(message.senderUserId)} url={memberAvatar(message.senderUserId)} size={30} /> : null}
            </div>;
          })}
          <div ref={bottomRef} />
        </div>
        <div style={{ display: "flex", gap: ".5rem", alignItems: "flex-end" }}>
          <textarea
            rows={2}
            placeholder="Write a message…"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void send();
              }
            }}
            style={{ flex: 1 }}
          />
          <button disabled={busy || draft.trim().length === 0} onClick={() => void send()}>{busy ? "Sending…" : "Send"}</button>
        </div>
      </>}
    </div> : null}
  </section>;
}

type MenuQrRow = { id: string; code: string; label: string | null; locationId: string | null; isActive: boolean; fulfillmentMode: "pickup" | "table"; tableLabel: string | null; createdAt: string };

function downloadMenuQr(id: string, code: string) {
  const svg = document.getElementById(`menu-qr-${id}`);
  if (!(svg instanceof SVGSVGElement)) return;
  const source = new XMLSerializer().serializeToString(svg);
  const url = URL.createObjectURL(new Blob([source], { type: "image/svg+xml;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `digital-menu-${code}.svg`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function menuQrPublicUrl(code: string) {
  if (typeof window === "undefined") return `/menu/qr/${code}`;
  return `${window.location.origin}/menu/qr/${code}`;
}

function Menu({ me, reload, notify }: { me: MerchantMe; reload: () => Promise<void>; notify: (message: string) => void }) {
  const [menu, setMenu] = useState<MenuResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [compareAtPrice, setCompareAtPrice] = useState("");
  const [stock, setStock] = useState("0");
  const [categoryId, setCategoryId] = useState("");
  const [creating, setCreating] = useState(false);
  const [categoryName, setCategoryName] = useState("");
  const [categoryParentId, setCategoryParentId] = useState("");
  const [categoryDescription, setCategoryDescription] = useState("");
  const [selectedCategoryId, setSelectedCategoryId] = useState("all");
  const [productSearch, setProductSearch] = useState("");
  const [brand, setBrand] = useState("");
  const [description, setDescription] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [sku, setSku] = useState("");
  const [prepMinutes, setPrepMinutes] = useState("15");
  const [attributesJson, setAttributesJson] = useState("{}");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ displayName: string; description: string; imageUrl: string; basePriceMinor: string; compareAtPriceMinor: string; categoryId: string; isAvailable: boolean; prepMinutes: string; brand: string; attributesJson: string } | null>(null);
  const [newImageUrl, setNewImageUrl] = useState("");
  const [imageBusy, setImageBusy] = useState(false);
  const [bulkText, setBulkText] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [editingCategoryId, setEditingCategoryId] = useState<string | null>(null);
  const [categoryDraft, setCategoryDraft] = useState<{ displayName: string; sortOrder: string; parentId: string; description: string } | null>(null);
  const [savingCategory, setSavingCategory] = useState(false);
  const [attrDraft, setAttrDraft] = useState({ key: "", label: "", fieldType: "text", options: "", isRequired: false });
  const [optionGroups, setOptionGroups] = useState<MerchantOptionGroup[]>([]);
  const [optionGroupName, setOptionGroupName] = useState("");
  const [optionGroupDescription, setOptionGroupDescription] = useState("");
  const [optionTemplateName, setOptionTemplateName] = useState("");
  const [optionTemplateDescription, setOptionTemplateDescription] = useState("");
  const [optionTemplates, setOptionTemplates] = useState<MerchantOptionTemplate[]>([]);
  const [selectedOptionTemplateId, setSelectedOptionTemplateId] = useState("");
  const [optionName, setOptionName] = useState("");
  const [optionPriceDelta, setOptionPriceDelta] = useState("0");
  const [busyOption, setBusyOption] = useState(false);
  const [qrCodes, setQrCodes] = useState<MenuQrRow[]>([]);
  const [qrLabel, setQrLabel] = useState("");
  const [qrLocationId, setQrLocationId] = useState(() => me.locations.find((location) => location.isActive)?.id ?? "");
  const [qrMode, setQrMode] = useState<"pickup" | "table">("pickup");
  const [qrTableLabel, setQrTableLabel] = useState("");
  const [qrBusy, setQrBusy] = useState(false);

  useEffect(() => {
    if (me.locations.some((location) => location.id === qrLocationId && location.isActive)) return;
    setQrLocationId(me.locations.find((location) => location.isActive)?.id ?? "");
  }, [me.locations, qrLocationId]);

  const load = useCallback(async (): Promise<MenuResponse | null> => {
    setLoading(true); setError(null);
    try {
      const [m, qr] = await Promise.all([
        api<MenuResponse>("/v1/merchant/menu"),
        api<{ items: MenuQrRow[] }>("/v1/merchant/menu-qr").catch(() => ({ items: [] as MenuQrRow[] }))
      ]);
      setMenu(m);
      setQrCodes(qr.items ?? []);
      return m;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load the menu.");
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function createProduct(event: React.FormEvent) {
    event.preventDefault();
    const priceMinor = Math.round(Number(price) * 100);
    if (!Number.isFinite(priceMinor) || priceMinor < 0) return notify("Enter a valid ETB price.");
    const compareAt = compareAtPrice.trim() ? Math.round(Number(compareAtPrice) * 100) : undefined;
    let attributes: Record<string, unknown> | undefined;
    if (attributesJson.trim()) {
      try { attributes = JSON.parse(attributesJson) as Record<string, unknown>; } catch { return notify("Attributes must be valid JSON."); }
    }
    setCreating(true);
    try {
      await api("/v1/merchant/products", {
        method: "POST",
        body: JSON.stringify({
          displayName: name.trim(), basePriceMinor: priceMinor, compareAtPriceMinor: Number.isFinite(compareAt) ? compareAt : undefined,
          currency: "ETB", initialStock: Number(stock) || 0, categoryId: categoryId || undefined,
          brand: brand.trim() || undefined, description: description.trim() || undefined, imageUrl: imageUrl.trim() || undefined,
          sku: sku.trim() || undefined, prepMinutes: Number(prepMinutes) || 0, attributes
        })
      });
      notify(`${name} added to the menu.`);
      setName(""); setPrice(""); setStock("0"); setCompareAtPrice(""); setBrand(""); setDescription(""); setImageUrl(""); setSku(""); setPrepMinutes("15"); setAttributesJson("{}");
      await Promise.all([load(), reload()]);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not create the product.");
    } finally {
      setCreating(false);
    }
  }

  async function createCategory(event: React.FormEvent) {
    event.preventDefault();
    const slug = categoryName.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    if (!slug) return notify("Enter a category name.");
    try {
      await api("/v1/merchant/categories", { method: "POST", body: JSON.stringify({ slug, displayName: categoryName.trim(), parentId: categoryParentId || undefined, description: categoryDescription.trim() || undefined }) });
      notify("Category created.");
      setCategoryName(""); setCategoryParentId(""); setCategoryDescription("");
      const [refreshedMenu] = await Promise.all([load(), reload()]);
      const createdCategory = refreshedMenu?.categories.find((category) => category.slug === slug);
      if (createdCategory) setSelectedCategoryId(createdCategory.id);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not create the category.");
    }
  }

  async function startEditCategory(category: { id: string; displayName: string; sortOrder: number; parentId?: string | null; description?: string | null }) {
    setEditingCategoryId(category.id);
    setCategoryDraft({ displayName: category.displayName, sortOrder: String(category.sortOrder), parentId: category.parentId ?? "", description: category.description ?? "" });
  }

  async function addCategoryAttribute(categoryId: string) {
    if (!attrDraft.label.trim()) return notify("Enter an attribute label.");
    const key = (attrDraft.key.trim() || attrDraft.label.toLowerCase().trim().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""));
    const options = attrDraft.options.split(",").map((v)=>v.trim()).filter(Boolean);
    try {
      await api(`/v1/merchant/categories/${categoryId}/attributes`, { method: "POST", body: JSON.stringify({ key, label: attrDraft.label.trim(), fieldType: attrDraft.fieldType, isRequired: attrDraft.isRequired, options: options.length ? options : undefined }) });
      setAttrDraft({ key: "", label: "", fieldType: "text", options: "", isRequired: false });
      notify("Attribute added.");
      await load();
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not add attribute."); }
  }

  async function removeCategoryAttribute(attributeId: string) {
    try { await api(`/v1/merchant/category-attributes/${attributeId}`, { method: "DELETE" }); notify("Attribute removed."); await load(); }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Could not remove attribute."); }
  }

  async function saveCategoryEdit(event: React.FormEvent) {
    event.preventDefault();
    if (!editingCategoryId || !categoryDraft) return;
    setSavingCategory(true);
    try {
      await api(`/v1/merchant/categories/${editingCategoryId}`, { method: "PATCH", body: JSON.stringify({ displayName: categoryDraft.displayName, sortOrder: Number(categoryDraft.sortOrder) || 0, parentId: categoryDraft.parentId || null, description: categoryDraft.description || null }) });
      notify("Category updated.");
      setEditingCategoryId(null); setCategoryDraft(null);
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the category.");
    } finally {
      setSavingCategory(false);
    }
  }

  async function archiveCategory(category: { id: string; displayName: string }) {
    try {
      await api(`/v1/merchant/categories/${category.id}/archive`, { method: "POST" });
      notify(`${category.displayName} archived.`);
      if (selectedCategoryId === category.id) setSelectedCategoryId("all");
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not archive the category.");
    }
  }

  async function setInventory(product: MenuProduct, quantity: number) {
    try {
      await api(`/v1/merchant/products/${product.id}/inventory`, { method: "PATCH", body: JSON.stringify({ quantity }) });
      notify(`${product.displayName} stock set to ${quantity}.`);
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update stock.");
    }
  }

  async function toggleProduct(product: MenuProduct) {
    try {
      await api(`/v1/merchant/products/${product.id}`, { method: "PATCH", body: JSON.stringify({ isAvailable: !product.isAvailable }) });
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the product.");
    }
  }

  async function startEdit(product: MenuProduct) {
    setEditingId(product.id);
    setEdit({
      displayName: product.displayName, description: product.description ?? "", imageUrl: product.imageUrl ?? "",
      basePriceMinor: (product.basePriceMinor / 100).toFixed(2),
      compareAtPriceMinor: product.compareAtPriceMinor ? (product.compareAtPriceMinor / 100).toFixed(2) : "",
      categoryId: product.categoryId ?? "", isAvailable: product.isAvailable, prepMinutes: String(product.prepMinutes ?? 0),
      brand: product.brand ?? "", attributesJson: JSON.stringify(product.attributes ?? {}, null, 0)
    });
    setOptionGroups([]);
    try {
      const [result, templates] = await Promise.all([
        api<{ groups: MerchantOptionGroup[] }>(`/v1/merchant/products/${product.id}/options`),
        api<{ items: MerchantOptionTemplate[] }>("/v1/merchant/option-templates")
      ]);
      setOptionGroups(result.groups ?? []);
      setOptionTemplates(templates.items ?? []);
    } catch { setOptionGroups([]); setOptionTemplates([]); }
  }

  async function createOptionGroup(event: React.FormEvent) {
    event.preventDefault();
    if (!editingId) return;
    const displayName = optionGroupName.trim();
    if (!displayName) return notify("Enter an option group name.");
    try {
      const result = await api<{ id: string; displayName: string }>(`/v1/merchant/products/${editingId}/options`, { method: "POST", body: JSON.stringify({ displayName, description: optionGroupDescription.trim() || undefined }) });
      notify(`Option group "${result.displayName}" created.`);
      setOptionGroupName(""); setOptionGroupDescription("");
      const refreshed = await api<{ groups: MerchantOptionGroup[] }>(`/v1/merchant/products/${editingId}/options`);
      setOptionGroups(refreshed.groups ?? []);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not create the option group.");
    }
  }

  async function saveOptionTemplate() {
    const displayName = optionTemplateName.trim();
    if (!displayName || !optionGroups.length) return notify("Name the template and add at least one option group first.");
    try {
      const result = await api<{ id: string; displayName: string }>("/v1/merchant/option-templates", {
        method: "POST",
        body: JSON.stringify({
          displayName,
          description: optionTemplateDescription.trim() || undefined,
          groups: optionGroups.map((group) => ({
            displayName: group.displayName,
            description: group.description || undefined,
            selectionType: group.selectionType,
            isRequired: group.isRequired,
            minSelections: group.minSelections,
            maxSelections: group.maxSelections,
            options: group.options.map((option) => ({ displayName: option.displayName, priceDeltaMinor: option.priceDeltaMinor, isDefault: option.isDefault }))
          }))
        })
      });
      const refreshed = await api<{ items: MerchantOptionTemplate[] }>("/v1/merchant/option-templates");
      setOptionTemplates(refreshed.items ?? []); setOptionTemplateName(""); setOptionTemplateDescription("");
      notify(`Saved option template "${result.displayName}".`);
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not save the option template."); }
  }

  async function applyOptionTemplate() {
    if (!editingId || !selectedOptionTemplateId) return;
    try {
      const result = await api<{ templateName: string }>(`/v1/merchant/products/${editingId}/options/templates/${selectedOptionTemplateId}/apply`, { method: "POST" });
      const refreshed = await api<{ groups: MerchantOptionGroup[] }>(`/v1/merchant/products/${editingId}/options`);
      setOptionGroups(refreshed.groups ?? []); setSelectedOptionTemplateId("");
      notify(`Applied "${result.templateName}".`);
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not apply the option template."); }
  }

  async function createOption(groupId: string, event: React.FormEvent) {
    event.preventDefault();
    const displayName = optionName.trim();
    const priceDelta = Math.round(Number(optionPriceDelta) * 100);
    if (!displayName || !Number.isFinite(priceDelta) || priceDelta < 0) return notify("Enter a valid option name and price delta.");
    setBusyOption(true);
    try {
      await api(`/v1/merchant/products/${editingId}/options/${groupId}`, { method: "POST", body: JSON.stringify({ displayName, priceDeltaMinor: priceDelta }) });
      notify(`${displayName} option added.`);
      setOptionName(""); setOptionPriceDelta("0");
      const refreshed = await api<{ groups: MerchantOptionGroup[] }>(`/v1/merchant/products/${editingId}/options`);
      setOptionGroups(refreshed.groups ?? []);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not add the option.");
    } finally {
      setBusyOption(false);
    }
  }

  async function toggleOption(optionId: string, available: boolean) {
    try {
      await api(`/v1/merchant/products/options/${optionId}`, { method: "PATCH", body: JSON.stringify({ isAvailable: available }) });
      const refreshed = await api<{ groups: MerchantOptionGroup[] }>(`/v1/merchant/products/${editingId}/options`);
      setOptionGroups(refreshed.groups ?? []);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the option.");
    }
  }

  async function deleteOption(optionId: string) {
    try {
      await api(`/v1/merchant/products/options/${optionId}`, { method: "DELETE" });
      const refreshed = await api<{ groups: MerchantOptionGroup[] }>(`/v1/merchant/products/${editingId}/options`);
      setOptionGroups(refreshed.groups ?? []);
      notify("Option deleted.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not delete the option.");
    }
  }

  async function saveEdit(event: React.FormEvent) {
    event.preventDefault();
    if (!editingId || !edit) return;
    const priceMinor = Math.round(Number(edit.basePriceMinor) * 100);
    if (!Number.isFinite(priceMinor) || priceMinor < 0) return notify("Enter a valid ETB price.");
    const compareAt = edit.compareAtPriceMinor.trim() ? Math.round(Number(edit.compareAtPriceMinor) * 100) : null;
    let attributes: Record<string, unknown> = {};
    try { attributes = JSON.parse(edit.attributesJson || "{}") as Record<string, unknown>; } catch { return notify("Attributes must be valid JSON."); }
    setCreating(true);
    try {
      await api(`/v1/merchant/products/${editingId}`, { method: "PATCH", body: JSON.stringify({ displayName: edit.displayName, description: edit.description, imageUrl: edit.imageUrl, basePriceMinor: priceMinor, compareAtPriceMinor: Number.isFinite(compareAt as number) ? compareAt : null, categoryId: edit.categoryId || null, isAvailable: edit.isAvailable, prepMinutes: Number(edit.prepMinutes) || 0, brand: edit.brand || undefined, attributes }) });
      notify("Product updated."); setEditingId(null); setEdit(null); await Promise.all([load(), reload()]);
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not update the product."); } finally { setCreating(false); }
  }
  async function addProductImage() {
    if (!editingId || !newImageUrl.trim()) return;
    try { await api(`/v1/merchant/products/${editingId}/images`, { method: "POST", body: JSON.stringify({ imageUrl: newImageUrl.trim(), isPrimary: !(editingProduct?.images?.length) }) }); setNewImageUrl(""); notify("Image added."); await load(); }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Could not add image."); }
  }
  async function uploadProductImageFile(file: File | undefined) {
    if (!file || !editingId) return;
    setImageBusy(true);
    try {
      const payload = await prepareProductImageUpload(file);
      await api(`/v1/merchant/products/${editingId}/images/upload`, {
        method: "POST",
        body: JSON.stringify({ ...payload, isPrimary: !(editingProduct?.images?.length) })
      });
      notify("Product photo uploaded and optimized.");
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not upload the product photo.");
    } finally {
      setImageBusy(false);
    }
  }

  async function removeProductImage(imageId: string) {
    try { await api(`/v1/merchant/product-images/${imageId}`, { method: "DELETE" }); notify("Image removed."); await load(); }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Could not remove image."); }
  }

  async function archiveProduct(product: MenuProduct) {
    try {
      await api(`/v1/merchant/products/${product.id}/archive`, { method: "POST" });
      notify(`${product.displayName} archived.`);
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not archive the product.");
    }
  }

  async function restoreProduct(product: MenuProduct) {
    try {
      await api(`/v1/merchant/products/${product.id}/restore`, { method: "POST" });
      notify(`${product.displayName} restored.`);
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not restore the product.");
    }
  }

  async function runBulkImport(event: React.FormEvent) {
    event.preventDefault();
    let parsed: Array<Record<string, unknown>>;
    try { parsed = JSON.parse(bulkText); } catch { return notify("Bulk import must be a JSON array of product rows."); }
    if (!Array.isArray(parsed) || parsed.length === 0) return notify("Bulk import needs at least one product row.");
    setBulkBusy(true);
    try {
      const items = (parsed as Array<Record<string, unknown>>).map((row) => ({
        displayName: String(row.displayName ?? ""),
        basePriceMinor: Number(row.basePriceMinor ?? 0),
        currency: String(row.currency ?? "ETB"),
        categoryId: typeof row.categoryId === "string" ? row.categoryId : undefined,
        sku: typeof row.sku === "string" ? row.sku : undefined,
        description: typeof row.description === "string" ? row.description : undefined,
        imageUrl: typeof row.imageUrl === "string" ? row.imageUrl : undefined,
        initialStock: typeof row.initialStock === "number" ? row.initialStock : undefined
      }));
      const result = await api<{ created: number; failed: Array<{ displayName: string; error: string }> }>("/v1/merchant/products/bulk", { method: "POST", body: JSON.stringify({ items }) });
      notify(`Imported ${result.created} products${result.failed && result.failed.length ? `; ${result.failed.length} failed` : ""}.`);
      setBulkText("");
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not run the bulk import.");
    } finally {
      setBulkBusy(false);
    }
  }

  async function exportMenu() {
    try {
      const result = await api<{ items: Array<Record<string, unknown>> }>("/v1/merchant/products/export");
      const blob = new Blob([JSON.stringify(result.items, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url; anchor.download = "merchant-menu-export.json"; anchor.click(); URL.revokeObjectURL(url);
      notify(`Exported ${result.items.length} products.`);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not export the menu.");
    }
  }

  async function createMenuQr(event: React.FormEvent) {
    event.preventDefault();
    setQrBusy(true);
    try {
      const created = await api<{ id: string; code: string }>("/v1/merchant/menu-qr", {
        method: "POST",
        body: JSON.stringify({
          label: qrLabel.trim() || undefined,
          locationId: qrLocationId,
          fulfillmentMode: qrMode,
          ...(qrMode === "table" ? { tableLabel: qrTableLabel.trim() } : {})
        })
      });
      notify(`QR code created: ${created.code}`);
      setQrLabel("");
      setQrTableLabel("");
      const qr = await api<{ items: MenuQrRow[] }>("/v1/merchant/menu-qr").catch(() => ({ items: [] as MenuQrRow[] }));
      setQrCodes(qr.items ?? []);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not create QR code.");
    } finally {
      setQrBusy(false);
    }
  }

  async function setMenuQrActive(qr: MenuQrRow, isActive: boolean) {
    try {
      await api(`/v1/merchant/menu-qr/${qr.id}`, { method: "PATCH", body: JSON.stringify({ isActive }) });
      const result = await api<{ items: MenuQrRow[] }>("/v1/merchant/menu-qr");
      setQrCodes(result.items);
      notify(isActive ? "Menu QR code reactivated." : "Menu QR code disabled.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the menu QR code.");
    }
  }

  const categoriesById = useMemo(() => new Map((menu?.categories ?? []).map((category) => [category.id, category.displayName])), [menu]);
  const productCountsByCategory = useMemo(() => {
    const counts = new Map<string, number>();
    for (const product of menu?.products ?? []) {
      if (product.categoryId) counts.set(product.categoryId, (counts.get(product.categoryId) ?? 0) + 1);
    }
    return counts;
  }, [menu]);
  const selectedCategory = menu?.categories.find((category) => category.id === selectedCategoryId) ?? null;
  const visibleProducts = (menu?.products ?? []).filter((product) => {
    const matchesCategory = selectedCategoryId === "all" || product.categoryId === selectedCategoryId;
    const matchesSearch = product.displayName.toLowerCase().includes(productSearch.trim().toLowerCase());
    return matchesCategory && matchesSearch;
  });
  const editingProduct = menu?.products.find((product) => product.id === editingId) ?? null;
  const editingCategory = menu?.categories.find((category) => category.id === editingCategoryId) ?? null;

  return <div className="menu-layout category-management-layout">
    <aside className="side-stack">
      <section className="panel category-create-panel">
        <p className="eyebrow">STORE CATEGORIES</p><h2>Create a category</h2>
        <p className="muted">Organize your storefront menu into easy-to-browse sections.</p>
        <form className="stack" onSubmit={createCategory}>
          <label>Category name<input value={categoryName} onChange={(event) => setCategoryName(event.target.value)} placeholder="e.g. Electronics" maxLength={80} required /></label>
          <label>Description<textarea value={categoryDescription} onChange={(event) => setCategoryDescription(event.target.value)} placeholder="A short description for shoppers" maxLength={500} rows={3} /></label>
          <label>Parent category<select value={categoryParentId} onChange={(event) => setCategoryParentId(event.target.value)}><option value="">No parent (top level)</option>{(menu?.categories ?? []).map((category) => <option key={category.id} value={category.id}>{category.displayName}</option>)}</select></label>
          <button disabled={!categoryName.trim()}>+ Create category</button>
        </form>
        {editingCategory ? <div className="category-edit-panel">
          <div className="panel-head"><div><p className="eyebrow">EDIT CATEGORY</p><h3>{editingCategory.displayName}</h3></div><button className="ghost" type="button" onClick={() => { setEditingCategoryId(null); setCategoryDraft(null); }}>Close</button></div>
          <form className="stack" onSubmit={saveCategoryEdit}>
            <label>Name<input value={categoryDraft?.displayName ?? ""} onChange={(event) => setCategoryDraft((current) => current ? { ...current, displayName: event.target.value } : current)} required /></label>
            <label>Parent<select value={categoryDraft?.parentId ?? ""} onChange={(event) => setCategoryDraft((current) => current ? { ...current, parentId: event.target.value } : current)}><option value="">No parent</option>{(menu?.categories ?? []).filter((category) => category.id !== editingCategoryId).map((category) => <option key={category.id} value={category.id}>{category.displayName}</option>)}</select></label>
            <label>Description<input value={categoryDraft?.description ?? ""} onChange={(event) => setCategoryDraft((current) => current ? { ...current, description: event.target.value } : current)} maxLength={500} /></label>
            <label>Sort order<input value={categoryDraft?.sortOrder ?? "0"} onChange={(event) => setCategoryDraft((current) => current ? { ...current, sortOrder: event.target.value } : current)} type="number" min={0} /></label>
            <button disabled={savingCategory}>{savingCategory ? "Saving…" : "Save category"}</button>
          </form>
          <div className="category-attributes">
            <p className="eyebrow">CATEGORY ATTRIBUTES</p>
            {(editingCategory.attributeDefinitions ?? []).map((attr) => <div className="flag-row" key={attr.id}><div><strong>{attr.label}</strong><small className="block">{attr.key} · {attr.fieldType}{attr.isRequired ? " · required" : ""}{attr.options?.length ? ` · ${attr.options.join(", ")}` : ""}</small></div><button className="ghost danger" type="button" onClick={() => void removeCategoryAttribute(attr.id)}>Remove</button></div>)}
            {!(editingCategory.attributeDefinitions ?? []).length ? <p className="muted">No attributes defined.</p> : null}
            <div className="form-grid"><label>Label<input value={attrDraft.label} onChange={(event) => setAttrDraft((draft) => ({ ...draft, label: event.target.value }))} placeholder="Size" /></label><label>Key<input value={attrDraft.key} onChange={(event) => setAttrDraft((draft) => ({ ...draft, key: event.target.value }))} placeholder="size" /></label></div>
            <div className="form-grid"><label>Type<select value={attrDraft.fieldType} onChange={(event) => setAttrDraft((draft) => ({ ...draft, fieldType: event.target.value }))}><option value="text">Text</option><option value="number">Number</option><option value="boolean">Boolean</option><option value="select">Select</option><option value="multiselect">Multi-select</option></select></label><label>Options<input value={attrDraft.options} onChange={(event) => setAttrDraft((draft) => ({ ...draft, options: event.target.value }))} placeholder="S, M, L" /></label></div>
            <label className="check-row"><input type="checkbox" checked={attrDraft.isRequired} onChange={(event) => setAttrDraft((draft) => ({ ...draft, isRequired: event.target.checked }))} />Required</label>
            <button type="button" className="ghost" onClick={() => void addCategoryAttribute(editingCategory.id)}>Add attribute</button>
          </div>
        </div> : null}
        <p className="fine-print">{menu?.categories.length ?? 0} categories on your storefront.</p>
      </section>
    </aside>
    <section className="panel category-browser-panel">
      <div className="panel-head"><div><p className="eyebrow">CATALOGUE</p><h2>Menu categories <span className="category-total">{menu?.categories.length ?? 0}</span></h2></div><div className="toolbar-inline"><a className="ghost" href={`/store/${encodeURIComponent(me.merchant.storefrontSlug || me.merchant.id)}`} target="_blank" rel="noopener noreferrer">View storefront</a><button className="ghost" onClick={() => void load()}>Refresh</button></div></div>
      <div className="category-tabs" role="group" aria-label="Filter products by category">
        <button type="button" aria-pressed={selectedCategoryId === "all"} className={selectedCategoryId === "all" ? "category-tab active" : "category-tab"} onClick={() => setSelectedCategoryId("all")}><span>All products</span><small>{menu?.products.length ?? 0}</small></button>
        {(menu?.categories ?? []).map((category) => <button type="button" aria-pressed={selectedCategoryId === category.id} className={selectedCategoryId === category.id ? "category-tab active" : "category-tab"} key={category.id} onClick={() => setSelectedCategoryId(category.id)}><span>{category.displayName}</span><small>{productCountsByCategory.get(category.id) ?? 0}</small></button>)}
      </div>
      <div className="selected-category-summary">
        <div><div className="selected-category-title"><h3>{selectedCategory?.displayName ?? "All menu items"}</h3>{selectedCategory ? <span className={selectedCategory.isActive ? "category-status" : "category-status inactive"}>{selectedCategory.isActive ? "Active" : "Archived"}</span> : null}</div>
          <p>{selectedCategory?.description || (selectedCategory ? "Products shoppers can find in this category." : "Browse and manage every product in your storefront menu.")}</p>
          <small>{selectedCategory ? `${productCountsByCategory.get(selectedCategory.id) ?? 0} products` : `${menu?.products.length ?? 0} products across all categories`}</small>
        </div>
        {selectedCategory ? <div className="category-actions"><button className="ghost" type="button" onClick={() => void startEditCategory(selectedCategory)}>Edit category</button><button className="ghost danger" type="button" onClick={() => void archiveCategory(selectedCategory)}>Archive</button></div> : null}
      </div>
      <div className="category-products-head"><div><h3>Products in {selectedCategory?.displayName ?? "your menu"}</h3><p>{visibleProducts.length} of {selectedCategory ? productCountsByCategory.get(selectedCategory.id) ?? 0 : menu?.products.length ?? 0} products</p></div><input className="product-search" type="search" value={productSearch} onChange={(event) => setProductSearch(event.target.value)} placeholder="Search products" aria-label="Search products" /></div>
      {loading ? <p className="muted">Loading menu…</p> : error ? <p className="form-error">{error}</p> : menu && menu.products.length > 0 ? (
        <div className="product-list">
          {visibleProducts.map((product) => (
            <article key={product.id} className="product-row">
              {(() => {
                const image = product.images?.find((item) => item.isPrimary)?.imageUrl ?? product.images?.[0]?.imageUrl ?? product.imageUrl;
                const imageUrl = image && image.startsWith("/") ? `${apiBaseUrl().replace(/\/$/, "")}${image}` : image;
                return imageUrl ? <img className="product-row-thumb" src={imageUrl} alt="" loading="lazy" /> : <span className="product-row-thumb product-row-thumb-empty" aria-hidden="true">▧</span>;
              })()}
              <div className="product-main">
                <strong>{product.displayName}</strong>
                <p>{categoriesById.get(product.categoryId ?? "") ?? "Uncategorised"} · {money(product.basePriceMinor, product.currency)} · prep {product.prepMinutes} min</p>
              </div>
              <div className="stock-control">
                <label>Stock<input type="number" min={0} defaultValue={product.quantityAvailable} onBlur={(event) => { const value = Number(event.target.value); if (Number.isInteger(value) && value >= 0 && value !== product.quantityAvailable) void setInventory(product, value); }} /></label>
                <button className={product.isAvailable ? "toggle on" : "toggle"} onClick={() => void toggleProduct(product)}>{product.isAvailable ? "Available" : "Hidden"}</button>
              </div>
              <div className="product-actions">
                <button className="ghost" onClick={() => void startEdit(product)}>{editingId === product.id ? "Close" : "Edit"}</button>
                {product.archivedAt ? <button className="ghost" onClick={() => void restoreProduct(product)}>Restore</button> : <button className="ghost danger" onClick={() => void archiveProduct(product)}>Archive</button>}
              </div>
            </article>
          ))}
          {!visibleProducts.length ? <div className="empty category-empty"><h3>No products here yet</h3><p>Add a product or choose another category.</p></div> : null}
          {editingProduct && visibleProducts.some((product) => product.id === editingProduct.id) ? (
            <section className="panel stack">
              <div className="panel-head">
                <div><p className="eyebrow">EDIT PRODUCT</p><h2>{editingProduct.displayName}</h2></div>
                <button className="ghost" onClick={() => { setEditingId(null); setEdit(null); }}>Close</button>
              </div>
              <form className="stack" onSubmit={saveEdit}>
                <label>Name<input value={edit?.displayName ?? ""} onChange={(event) => setEdit((current) => current ? { ...current, displayName: event.target.value } : current)} minLength={2} maxLength={160} required /></label>
                <label>Description<textarea value={edit?.description ?? ""} onChange={(event) => setEdit((current) => current ? { ...current, description: event.target.value } : current)} rows={3} maxLength={2000} /></label>
                <div className="form-grid">
                  <label>Price (ETB)<input value={edit?.basePriceMinor ?? ""} onChange={(event) => setEdit((current) => current ? { ...current, basePriceMinor: event.target.value } : current)} inputMode="decimal" required /></label>
                  <label>Compare-at price (ETB)<input value={edit?.compareAtPriceMinor ?? ""} onChange={(event) => setEdit((current) => current ? { ...current, compareAtPriceMinor: event.target.value } : current)} inputMode="decimal" placeholder="Optional" /></label>
                </div>
                <div className="form-grid">
                  <label>Prep minutes<input value={edit?.prepMinutes ?? "0"} onChange={(event) => setEdit((current) => current ? { ...current, prepMinutes: event.target.value } : current)} type="number" min={0} /></label>
                  <label>Brand<input value={edit?.brand ?? ""} onChange={(event) => setEdit((current) => current ? { ...current, brand: event.target.value } : current)} maxLength={120} /></label>
                </div>
                <div className="form-grid">
                  <label>Category<select value={edit?.categoryId ?? ""} onChange={(event) => setEdit((current) => current ? { ...current, categoryId: event.target.value } : current)}><option value="">Uncategorised</option>{menu?.categories.map((category) => <option key={category.id} value={category.id}>{category.parentId ? `? ${category.displayName}` : category.displayName}</option>)}</select></label>
                  <div className="stack" style={{ gap: "0.3rem" }}><span>Availability</span><div className="stack" style={{ flexDirection: "row", gap: "0.5rem" }}><button type="button" className={edit?.isAvailable ? "toggle on" : "toggle"} onClick={() => setEdit((current) => current ? { ...current, isAvailable: true } : current)}>Available</button><button type="button" className={!edit?.isAvailable ? "toggle on" : "toggle"} onClick={() => setEdit((current) => current ? { ...current, isAvailable: false } : current)}>Hidden</button></div></div>
                </div>
                <label>Primary image URL<input value={edit?.imageUrl ?? ""} onChange={(event) => setEdit((current) => current ? { ...current, imageUrl: event.target.value } : current)} maxLength={2000000} placeholder="https://... or pick file below" /></label>
                <label>Attributes (JSON)<textarea value={edit?.attributesJson ?? "{}"} onChange={(event) => setEdit((current) => current ? { ...current, attributesJson: event.target.value } : current)} rows={3} /></label>
                <button disabled={creating}>{creating ? "Saving?" : "Save product"}</button>
              </form>
              <section className="panel stack">
                <div className="panel-head"><div><p className="eyebrow">IMAGES</p><h2>Product gallery</h2></div></div>
                <div className="stack">{(editingProduct.images ?? []).map((img) => <div className="flag-row" key={img.id}><div style={{display:"flex",gap:10,alignItems:"center"}}>{img.imageUrl ? <img src={img.imageUrl} alt={img.altText ?? "Product image"} style={{width:52,height:52,objectFit:"cover",borderRadius:10,border:"1px solid #eee"}} /> : null}<small style={{wordBreak:"break-all"}}>{img.isPrimary ? "Primary ? " : ""}{img.imageUrl.startsWith("data:") ? "Uploaded image" : img.imageUrl}</small></div><button className="ghost danger" type="button" onClick={() => void removeProductImage(img.id)}>Remove</button></div>)}{!(editingProduct.images ?? []).length ? <p className="muted">No gallery images yet.</p> : null}</div>
                <div className="inline-form"><input value={newImageUrl.startsWith("data:") ? "" : newImageUrl} onChange={(event) => setNewImageUrl(event.target.value)} placeholder="https://image-url" maxLength={2000000} /><button type="button" className="ghost" onClick={() => void addProductImage()}>Add image</button></div>
                <label className="ghost" style={{display:"inline-block",cursor:imageBusy?"progress":"pointer",width:"fit-content",opacity:imageBusy?0.6:1}}>{imageBusy ? "Uploading…" : "Upload image file"}<input type="file" accept="image/jpeg,image/png,image/webp" disabled={imageBusy} style={{display:"none"}} onChange={(event)=>{ void uploadProductImageFile(event.target.files?.[0]); event.target.value=""; }} /></label>
                <small className="muted">Files are resized to at most 1600px and converted to WebP by the server.</small>
              </section>
              <section className="panel stack">
                <div className="panel-head"><div><p className="eyebrow">OPTIONS</p><h2>Variants & customisations</h2></div></div>
                <p className="muted">Sizes, packs and customisation extras with price adjustments. Customers pick one option per line at checkout.</p>
                <div className="inline-form">
                  <select value={selectedOptionTemplateId} onChange={(event) => setSelectedOptionTemplateId(event.target.value)}>
                    <option value="">Apply a saved option template</option>
                    {optionTemplates.map((template) => <option key={template.id} value={template.id}>{template.displayName}</option>)}
                  </select>
                  <button type="button" className="ghost" disabled={!selectedOptionTemplateId} onClick={() => void applyOptionTemplate()}>Apply to product</button>
                </div>
                {optionGroups.length === 0 ? <p className="muted">No option groups for this product yet.</p> : optionGroups.map((group) => (
                  <div className="stack" key={group.id}>
                    <div className="order-head">
                      <div><strong>{group.displayName}</strong><small className="block">{group.description ? `${group.description} · ` : ""}{group.selectionType} · required {group.isRequired ? "yes" : "no"}{group.minSelections ? ` · min ${group.minSelections}` : ""}{group.maxSelections ? ` · max ${group.maxSelections}` : ""}</small></div>
                    </div>
                    <div className="stack">
                      {group.options.map((option) => (
                        <div className="flag-row" key={option.id}>
                          <div><strong>{option.displayName}</strong><small className="block">price adjustment {option.priceDeltaMinor ? `+${money(option.priceDeltaMinor)}` : "+0 ETB"}</small></div>
                          <div className="actions">
                            <button className="ghost" onClick={() => void toggleOption(option.id, !option.isAvailable)}>{option.isAvailable ? "Available" : "Hidden"}</button>
                            <button className="ghost danger" onClick={() => void deleteOption(option.id)}>Delete</button>
                          </div>
                        </div>
                      ))}
                      {group.options.length === 0 ? <p className="muted">No options in this group yet.</p> : null}
                    </div>
                    <form className="inline-form" onSubmit={(event) => void createOption(group.id, event)}>
                      <input value={optionName} onChange={(event) => setOptionName(event.target.value)} placeholder="Large" maxLength={120} />
                      <input value={optionPriceDelta} onChange={(event) => setOptionPriceDelta(event.target.value)} placeholder="0.00" inputMode="decimal" />
                      <button disabled={busyOption || !optionName.trim()}>Add option</button>
                    </form>
                  </div>
                ))}
                <form className="inline-form" onSubmit={(event) => void createOptionGroup(event)}>
                  <input value={optionGroupName} onChange={(event) => setOptionGroupName(event.target.value)} placeholder="Size" maxLength={120} />
                  <input value={optionGroupDescription} onChange={(event) => setOptionGroupDescription(event.target.value)} placeholder="Customer-facing description (optional)" maxLength={500} />
                  <button disabled={!optionGroupName.trim()}>Add group</button>
                </form>
                {optionGroups.length ? <div className="inline-form">
                  <input value={optionTemplateName} onChange={(event) => setOptionTemplateName(event.target.value)} placeholder="Reusable template name" maxLength={120} />
                  <input value={optionTemplateDescription} onChange={(event) => setOptionTemplateDescription(event.target.value)} placeholder="Template note (optional)" maxLength={500} />
                  <button type="button" className="ghost" disabled={!optionTemplateName.trim()} onClick={() => void saveOptionTemplate()}>Save current options as template</button>
                </div> : null}
              </section>
            </section>
          ) : null}
        </div>
      ) : (
        <div className="empty"><h3>No products yet</h3><p>Add the first item using the form.</p></div>
      )}
    </section>

    <aside className="side-stack category-extra-panels">
      <section className="panel">
        <p className="eyebrow">NEW PRODUCT</p><h2>Add to menu</h2>
        <form className="stack" onSubmit={createProduct}>
          <label>Name<input value={name} onChange={(event) => setName(event.target.value)} required maxLength={160} placeholder="Chicken tibs" /></label>
          <div className="form-grid">
            <label>Price (ETB)<input value={price} onChange={(event) => setPrice(event.target.value)} inputMode="decimal" required placeholder="240.00" /></label>
            <label>Opening stock<input value={stock} onChange={(event) => setStock(event.target.value)} type="number" min={0} /></label>
          </div>
          <label>Category<select value={categoryId} onChange={(event) => setCategoryId(event.target.value)}><option value="">Uncategorised</option>{menu?.categories.map((category) => <option key={category.id} value={category.id}>{category.displayName}</option>)}</select></label>
          <button disabled={creating}>{creating ? "Adding…" : "Add product"}</button>
        </form>
      </section>
      <section className="panel">
        <p className="eyebrow">DIGITAL MENU / QR</p><h2>QR codes</h2>
        <p className="muted">Publish a location-bound digital menu for table service or pickup. Customers scan it, customize products, and send orders into your existing order queue.</p>
        <form className="stack" onSubmit={(event) => void createMenuQr(event)}>
          <label>Order mode<select value={qrMode} onChange={(event) => setQrMode(event.target.value as "pickup" | "table")}>
            <option value="pickup">Pickup / counter collection</option>
            <option value="table">Table service</option>
          </select></label>
          <label>Business location<select value={qrLocationId} onChange={(event) => setQrLocationId(event.target.value)} required>
            {me.locations.filter((location) => location.isActive).map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
          </select></label>
          {qrMode === "table" ? <label>Table label<input value={qrTableLabel} onChange={(event) => setQrTableLabel(event.target.value)} required maxLength={48} placeholder="Table A3" /></label> : null}
          <label>Label (optional)<input value={qrLabel} onChange={(e) => setQrLabel(e.target.value)} placeholder="Front counter" maxLength={120} /></label>
          <button disabled={qrBusy || !qrLocationId || (qrMode === "table" && !qrTableLabel.trim())}>{qrBusy ? "Creating…" : "Publish digital menu QR"}</button>
        </form>
        {qrCodes.length === 0 ? <p className="muted">No QR codes yet.</p> : (
          <ul className="stack" style={{ listStyle: "none", padding: 0 }}>
            {qrCodes.map((q) => (
              <li key={q.id} className="flag-row" style={{ flexWrap: "wrap", gap: 8 }}>
                <QRCodeSVG id={`menu-qr-${q.id}`} value={menuQrPublicUrl(q.code)} size={144} level="M" marginSize={2} title={q.label ?? (q.fulfillmentMode === "table" ? "Table-service digital menu" : "Pickup digital menu")} />
                <div style={{ flex: "1 1 200px" }}><strong>{q.label || q.tableLabel || q.code}</strong><small className="block">{q.fulfillmentMode === "table" ? `Table ${q.tableLabel ?? ""}` : "Pickup menu"} · {me.locations.find((location) => location.id === q.locationId)?.name ?? "Location unavailable"}</small><small className="block muted">{menuQrPublicUrl(q.code)}</small></div>
                <button className="ghost" type="button" onClick={() => downloadMenuQr(q.id, q.code)}>Download QR</button>
                <span className="tag">{q.isActive ? "Active" : "Off"}</span>
                <button className="ghost" type="button" onClick={() => void setMenuQrActive(q, !q.isActive)}>{q.isActive ? "Disable" : "Reactivate"}</button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="panel">
        <p className="eyebrow">CATALOGUE OPS</p><h2>Bulk import / export</h2>
        <form className="stack" onSubmit={(event) => void runBulkImport(event)}>
          <label>Bulk import (JSON array of product rows)<textarea rows={6} value={bulkText} onChange={(event) => setBulkText(event.target.value)} placeholder={BULK_IMPORT_PLACEHOLDER} /></label>
          <button disabled={bulkBusy}>{bulkBusy ? "Importing…" : "Run bulk import"}</button>
        </form>
        <button className="ghost" onClick={() => void exportMenu()}>Export menu JSON</button>
      </section>
    </aside>
  </div>;
}

function Promotions({ notify }: { notify: (message: string) => void }) {
  const [items, setItems] = useState<MerchantPromotion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState({ code: "", displayName: "", kind: "PERCENT" as "PERCENT" | "FIXED", value: "10", currency: "ETB", minimumOrder: "0", maximumDiscount: "", usageLimit: "", startsAt: "", endsAt: "" });

  const load = useCallback(async () => {
    try {
      const result = await api<{ items: MerchantPromotion[] }>("/v1/merchant/promotions");
      setItems(result.items);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load campaigns.");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function create(event: React.FormEvent) {
    event.preventDefault();
    const value = Number(draft.value);
    const minimumOrder = Number(draft.minimumOrder || "0");
    const maximumDiscount = draft.maximumDiscount.trim() ? Number(draft.maximumDiscount) : null;
    if (!Number.isFinite(value) || value < 1 || (draft.kind === "PERCENT" && value > 100)
      || !Number.isFinite(minimumOrder) || minimumOrder < 0
      || (maximumDiscount !== null && (!Number.isFinite(maximumDiscount) || maximumDiscount < 0))) {
      notify("Enter a valid discount, minimum spend, and discount limit.");
      return;
    }
    setBusy(true);
    try {
      await api("/v1/merchant/promotions", { method: "POST", body: JSON.stringify({
        code: draft.code.trim().toUpperCase(), displayName: draft.displayName.trim(), kind: draft.kind,
        value: draft.kind === "PERCENT" ? Math.round(value) : Math.round(value * 100),
        currency: draft.currency.trim().toUpperCase(), minimumOrderMinor: Math.round(minimumOrder * 100),
        maximumDiscountMinor: maximumDiscount === null ? undefined : Math.round(maximumDiscount * 100),
        usageLimit: draft.usageLimit.trim() ? Number(draft.usageLimit) : undefined,
        startsAt: draft.startsAt ? new Date(draft.startsAt).toISOString() : undefined,
        endsAt: draft.endsAt ? new Date(draft.endsAt).toISOString() : undefined
      }) });
      setDraft({ code: "", displayName: "", kind: "PERCENT", value: "10", currency: "ETB", minimumOrder: "0", maximumDiscount: "", usageLimit: "", startsAt: "", endsAt: "" });
      notify("Campaign created.");
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not create the campaign.");
    } finally {
      setBusy(false);
    }
  }

  async function toggle(promotion: MerchantPromotion) {
    try {
      await api(`/v1/merchant/promotions/${promotion.id}`, { method: "PATCH", body: JSON.stringify({ isActive: !promotion.isActive }) });
      await load();
      notify(promotion.isActive ? "Campaign paused." : "Campaign activated.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the campaign.");
    }
  }

  function stateOf(promotion: MerchantPromotion): string {
    if (!promotion.isActive) return "Paused";
    if (new Date(promotion.startsAt).getTime() > Date.now()) return "Scheduled";
    if (promotion.endsAt && new Date(promotion.endsAt).getTime() <= Date.now()) return "Ended";
    return "Live";
  }

  return <div className="stack">
    <section className="panel stack">
      <div className="panel-head"><div><p className="eyebrow">MERCHANT CAMPAIGNS</p><h2>Create a discount</h2></div></div>
      <p className="muted">Campaigns are attached to this merchant account. Discount limits are checked again during checkout.</p>
      <form className="stack" onSubmit={(event) => void create(event)}>
        <div className="form-grid">
          <label>Campaign name<input required maxLength={120} value={draft.displayName} onChange={(event) => setDraft({ ...draft, displayName: event.target.value })} /></label>
          <label>Promotion code<input required minLength={3} maxLength={40} pattern="[A-Za-z0-9-]+" value={draft.code} onChange={(event) => setDraft({ ...draft, code: event.target.value })} placeholder="HARVEST10" /></label>
        </div>
        <div className="form-grid">
          <label>Discount type<select value={draft.kind} onChange={(event) => setDraft({ ...draft, kind: event.target.value as "PERCENT" | "FIXED" })}><option value="PERCENT">Percentage</option><option value="FIXED">Fixed amount</option></select></label>
          <label>{draft.kind === "PERCENT" ? "Percent off" : "Amount off"}<input type="number" min="1" max={draft.kind === "PERCENT" ? 100 : undefined} step={draft.kind === "PERCENT" ? 1 : 0.01} required value={draft.value} onChange={(event) => setDraft({ ...draft, value: event.target.value })} /></label>
        </div>
        <div className="form-grid">
          <label>Currency<input required minLength={3} maxLength={3} pattern="[A-Z]{3}" value={draft.currency} onChange={(event) => setDraft({ ...draft, currency: event.target.value.toUpperCase() })} /></label>
          <label>Minimum order amount<input type="number" min="0" step="0.01" value={draft.minimumOrder} onChange={(event) => setDraft({ ...draft, minimumOrder: event.target.value })} /></label>
        </div>
        <div className="form-grid">
          <label>Maximum discount amount<input type="number" min="0" step="0.01" value={draft.maximumDiscount} onChange={(event) => setDraft({ ...draft, maximumDiscount: event.target.value })} /></label>
          <label>Total uses limit<input type="number" min="1" step="1" value={draft.usageLimit} onChange={(event) => setDraft({ ...draft, usageLimit: event.target.value })} placeholder="No limit" /></label>
        </div>
        <div className="form-grid">
          <label>Starts at (optional)<input type="datetime-local" value={draft.startsAt} onChange={(event) => setDraft({ ...draft, startsAt: event.target.value })} /></label>
          <label>Ends at (optional)<input type="datetime-local" value={draft.endsAt} onChange={(event) => setDraft({ ...draft, endsAt: event.target.value })} /></label>
        </div>
        <div><button disabled={busy}>{busy ? "Creating…" : "Create campaign"}</button></div>
      </form>
    </section>
    <section className="panel stack">
      <div className="panel-head"><div><p className="eyebrow">CAMPAIGN PERFORMANCE</p><h2>Campaigns</h2></div><button className="ghost" onClick={() => void load()}>Refresh</button></div>
      {error ? <p className="form-error">{error}</p> : items === null ? <p className="muted">Loading campaigns…</p> : items.length === 0 ? <div className="empty"><h3>No campaigns yet</h3><p>Create a discount to publish an offer on your storefront.</p></div> : <div className="table-wrap"><table><thead><tr><th>Campaign</th><th>Discount</th><th>Uses</th><th>Status</th><th /></tr></thead><tbody>{items.map((promotion) => <tr key={promotion.id}>
        <td><strong>{promotion.displayName}</strong><small className="block">{promotion.code} · {promotion.currency}</small></td>
        <td>{promotion.kind === "PERCENT" ? `${promotion.value}%` : money(promotion.value, promotion.currency)}{promotion.maximumDiscountMinor !== null ? <small className="block">Up to {money(promotion.maximumDiscountMinor, promotion.currency)}</small> : null}</td>
        <td>{promotion.totalRedemptions}{promotion.usageLimit === null ? "" : ` / ${promotion.usageLimit}`}</td>
        <td><span className="status-pill">{stateOf(promotion)}</span></td>
        <td><button className="ghost" onClick={() => void toggle(promotion)}>{promotion.isActive ? "Pause" : "Activate"}</button></td>
      </tr>)}</tbody></table></div>}
    </section>
  </div>;
}

function Sales({ notify }: { notify: (message: string) => void }) {
  const [days, setDays] = useState(30);
  const [summary, setSummary] = useState<MerchantSalesSummary | null>(null);
  const [products, setProducts] = useState<MerchantProductPerformance | null>(null);
  const [reviews, setReviews] = useState<MerchantReviewSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const [sales, productRows, merchantReviewSummary] = await Promise.all([
        api<MerchantSalesSummary>(`/v1/merchant/analytics/sales?days=${days}`),
        api<MerchantProductPerformance>(`/v1/merchant/analytics/products?days=${days}`),
        api<MerchantReviewSummary>(`/v1/merchant/reviews?limit=20`)
      ]);
      setSummary(sales);
      setProducts(productRows);
      setReviews(merchantReviewSummary);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load sales analytics.");
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => { void load(); }, [load]);

  async function downloadReport() {
    try {
      const csv = await apiRaw(`/v1/merchant/reports/sales.csv?days=${days}`);
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `merchant-sales-${days}d.csv`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      notify("Sales report downloaded.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not download the sales report.");
    }
  }

  const distribution = reviews?.distribution ?? {};
  const maxRatingCount = Math.max(1, ...[1, 2, 3, 4, 5].map((rating) => Number(distribution[String(rating)] ?? distribution[String(rating)] ?? 0)));

  return (
    <div className="stack">
      <section className="panel">
        <div className="panel-head">
          <div><p className="eyebrow">SALES</p><h2>Sales & finance dashboard</h2></div>
          <div className="toolbar-inline">
            <div className="filter-row" style={{ marginBottom: 0 }}>
              {[7, 30, 365].map((option) => (
                <button key={option} type="button" className={days === option ? "chip active" : "chip"} onClick={() => setDays(option)}>{option} days</button>
              ))}
            </div>
            <button className="ghost" onClick={() => void load()} disabled={loading}>{loading ? "Loading…" : "Refresh"}</button>
            <button className="ghost" onClick={() => void downloadReport()}>Download CSV</button>
          </div>
        </div>
        {error ? <p className="form-error">{error}</p> : null}
        {loading && !summary ? <p className="muted">Loading sales analytics…</p> : null}
        {summary ? (
          <>
            <div className="metric-grid">
              <article className="metric accent"><span>Gross sales</span><strong>{money(summary.grossSalesMinor, summary.currency)}</strong><p>period gross merchandise value</p></article>
              <article className="metric"><span>Net after commission</span><strong>{money(summary.netAfterCommissionMinor, summary.currency)}</strong><p>after commission & refunds</p></article>
              <article className="metric"><span>Refunds issued</span><strong>{money(summary.refundsMinor, summary.currency)}</strong><p>successfully refunded</p></article>
              <article className="metric"><span>Tips received</span><strong>{money(summary.tipsMinor, summary.currency)}</strong><p>from customers</p></article>
              <article className="metric"><span>Delivery fees</span><strong>{money(summary.deliveryFeesMinor, summary.currency)}</strong><p>collected</p></article>
              <article className="metric"><span>Avg order value</span><strong>{money(summary.averageOrderMinor, summary.currency)}</strong><p>across {summary.orders.received} orders</p></article>
            </div>
            <div className="two-column">
              <section className="panel">
                <div className="panel-head"><div><p className="eyebrow">ORDERS</p><h2>Order health</h2></div></div>
                <div className="metric-grid">
                  <article className="metric"><span>Received</span><strong>{summary.orders.received}</strong><p>orders in period</p></article>
                  <article className="metric"><span>Accepted</span><strong>{summary.orders.accepted}</strong><p>by the merchant</p></article>
                  <article className="metric"><span>Delivered</span><strong>{summary.orders.delivered}</strong><p>orders delivered</p></article>
                  <article className="metric"><span>Cancelled</span><strong>{summary.orders.cancelled}</strong><p>orders cancelled</p></article>
                </div>
                <dl className="detail-list">
                  <div><dt>Acceptance rate</dt><dd>{summary.orders.acceptanceRate}%</dd></div>
                  <div><dt>Avg preparation time</dt><dd>{summary.orders.avgPrepMinutes} min</dd></div>
                </dl>
              </section>
              <section className="panel">
                <div className="panel-head"><div><p className="eyebrow">CALCULATION RULES</p><h2>How the numbers are derived</h2></div></div>
                <p className="muted">Currency: {summary.currency}. Platform commission: {(summary.calculationRules.commissionRatePercent ?? 0)}% ({(summary.commissionBps / 100).toFixed(1)}%).</p>
                <dl className="detail-list">
                  <div><dt>Gross sales</dt><dd>{summary.calculationRules.grossSalesFormula}</dd></div>
                  <div><dt>Commission</dt><dd>{summary.calculationRules.commissionFormula}</dd></div>
                  <div><dt>Refunds</dt><dd>{summary.calculationRules.refundFormula}</dd></div>
                  <div><dt>Net after commission</dt><dd>{summary.calculationRules.netFormula}</dd></div>
                  <div><dt>Average order</dt><dd>{summary.calculationRules.averageOrderFormula}</dd></div>
                </dl>
              </section>
            </div>
          </>
        ) : null}
      </section>

      <section className="panel">
        <div className="panel-head"><div><p className="eyebrow">COMMISSION</p><h2>Commission & net payout</h2></div></div>
        {summary ? (
          <>
            <dl className="detail-list">
              <div><dt>Gross sales</dt><dd>{money(summary.grossSalesMinor, summary.currency)}</dd></div>
              <div><dt>Platform commission</dt><dd>{(summary.calculationRules.commissionRatePercent ?? 0)}% ({(summary.commissionBps / 100).toFixed(1)}%)</dd></div>
              <div><dt>Commission amount</dt><dd>−{money(summary.commissionMinor, summary.currency)}</dd></div>
              <div><dt>Refunds</dt><dd>−{money(summary.refundsMinor, summary.currency)}</dd></div>
              <div><dt>Net after commission</dt><dd><strong>{money(summary.netAfterCommissionMinor, summary.currency)}</strong></dd></div>
            </dl>
            <p className="fine-print">Net payable = gross sales − commission − refunds. Merchants tune their commission rate from the Store & business tab.</p>
          </>
        ) : null}
      </section>

      <section className="panel">
        <div className="panel-head"><div><p className="eyebrow">PRODUCTS</p><h2>Product performance</h2></div></div>
        {loading && !products ? <p className="muted">Loading product performance…</p> : null}
        {products ? (
          products.items.length === 0 ? <div className="empty"><h3>No sales yet</h3><p>Product performance appears once paid orders include these items.</p></div> : (
            <div className="table-wrap"><table>
              <thead><tr><th>#</th><th>Product</th><th>Category</th><th>Qty sold</th><th>Revenue</th><th>Share</th></tr></thead>
              <tbody>
                {products.items.map((item, index) => (
                  <tr key={item.productId}>
                    <td>{index + 1}</td>
                    <td>{item.displayName}</td>
                    <td>{item.categoryLabel ?? "Uncategorised"}</td>
                    <td>{item.quantity}</td>
                    <td>{money(item.revenueMinor, products.currency)}</td>
                    <td>{item.sharePercent}%</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )
        ) : null}
        {products && products.bestSellers.length > 0 ? (
          <div className="stack">
            <h3>Best sellers</h3>
            <div className="stack">
              {products.bestSellers.map((item) => (
                <div className="flag-row" key={item.productId}>
                  <div><strong>{item.displayName}</strong><small className="block">×{item.quantity} sold</small></div>
                  <span>{money(item.revenueMinor, products.currency)}</span>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </section>

      <section className="panel">
        <div className="panel-head"><div><p className="eyebrow">RATINGS</p><h2>Customer ratings & feedback</h2></div></div>
        {loading && !reviews ? <p className="muted">Loading ratings…</p> : null}
        {reviews ? (
          reviews.count === 0 ? <div className="empty"><h3>No ratings yet</h3><p>Completed orders with courier & merchant ratings will appear here.</p></div> : (
            <>
              <div className="metric-grid">
                <article className="metric accent"><span>Average rating</span><strong>{reviews.average.toFixed(1)} / 5</strong><p>{reviews.count} reviews</p></article>
              </div>
              <div className="stack">
                {[1, 2, 3, 4, 5].map((rating) => {
                  const count = Number(distribution[String(rating)] ?? distribution[String(rating)] ?? 0);
                  const width = maxRatingCount > 0 ? Math.round((count / maxRatingCount) * 100) : 0;
                  return (
                    <div key={rating} className="rating-row">
                      <span>{rating} ★</span>
                      <div className="rating-track"><span style={{ width: `${width}%` }} /></div>
                      <span>{count}</span>
                    </div>
                  );
                })}
              </div>
              <div className="stack">
                {reviews.items.map((review) => (
                  <div className="flag-row" key={review.id}>
                    <div>
                      <strong>{review.authorName ?? review.authorRole}</strong>
                      <small className="block">{review.authorRole.replaceAll("_", " ")} · {review.orderNumber}</small>
                      <small className="block">{review.comment ?? "No comment provided."}</small>
                      <small className="block">{new Date(review.createdAt).toLocaleDateString()}</small>
                    </div>
                    <span>★ {review.rating}</span>
                  </div>
                ))}
              </div>
            </>
          )
        ) : null}
      </section>
    </div>
  );
}

function Settlements() {
  const [items, setItems] = useState<Settlement[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ items: Settlement[] }>("/v1/merchant/settlements")
      .then((result) => setItems(result.items))
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Could not load settlements."));
  }, []);

  return <section className="panel">
    <div className="panel-head"><div><p className="eyebrow">PAYOUTS</p><h2>Settlement history</h2></div></div>
    {error ? <p className="form-error">{error}</p> : items === null ? <p className="muted">Loading settlements…</p> : items.length === 0 ? <div className="empty"><h3>No settlements yet</h3><p>Settlements appear after the finance team closes a payout period.</p></div> : <div className="table-wrap"><table>
      <thead><tr><th>Period</th><th>Gross</th><th>Commission</th><th>Net payable</th><th>Status</th></tr></thead>
      <tbody>{items.map((settlement) => <tr key={settlement.id}>
        <td>{new Date(settlement.periodStart).toLocaleDateString()} – {new Date(settlement.periodEnd).toLocaleDateString()}</td>
        <td>{money(settlement.grossMinor, settlement.currency)}</td>
        <td>−{money(settlement.commissionMinor, settlement.currency)}</td>
        <td><strong>{money(settlement.netPayableMinor, settlement.currency)}</strong></td>
        <td><span className={`status-text ${settlement.status.toLowerCase()}`}>{settlement.status}</span></td>
      </tr>)}</tbody>
    </table></div>}
  </section>;
}

function Finance() {
  const [settlements, setSettlements] = useState<Settlement[]>([]);
  const [ledger, setLedger] = useState<Array<{ id: string; accountCode: string; debitMinor: number; creditMinor: number; currency: string; description: string | null; occurredAt: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const s = await api<{ items: Settlement[] }>("/v1/merchant/settlements");
      setSettlements(s.items);
      try {
        const l = await api<{ items: Array<{ id: string; accountCode: string; debitMinor: number; creditMinor: number; currency: string; description: string | null; occurredAt: string }> }>("/v1/merchant/ledger?limit=50");
        setLedger(l.items ?? []);
      } catch {
        setLedger([]);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load finance data.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const totalNet = useMemo(() => settlements.reduce((sum, item) => sum + item.netPayableMinor, 0), [settlements]);

  return <section className="stack">
    <div className="panel">
      <div className="panel-head">
        <div><p className="eyebrow">FINANCE</p><h2>Earnings & payouts</h2></div>
        <button className="ghost" onClick={() => void load()} disabled={loading}>{loading ? "Loading…" : "Refresh"}</button>
      </div>
      <div className="metric-grid">
        <article className="metric accent"><span>Total net payable</span><strong>{money(totalNet)}</strong><p>{settlements.length} settlements</p></article>
        <article className="metric"><span>Paid</span><strong>{money(settlements.filter((item) => item.status === "PAID").reduce((sum, item) => sum + item.netPayableMinor, 0))}</strong><p>Completed settlements</p></article>
        <article className="metric"><span>Pending</span><strong>{money(settlements.filter((item) => item.status !== "PAID").reduce((sum, item) => sum + item.netPayableMinor, 0))}</strong><p>Awaiting payment</p></article>
      </div>
      {error ? <p className="form-error">{error}</p> : null}
    </div>
    <div className="panel table-wrap">
      <div className="panel-head"><div><p className="eyebrow">SETTLEMENTS</p><h2>Settlement history</h2></div></div>
      <table>
        <thead><tr><th>Period</th><th>Gross</th><th>Commission</th><th>Net</th><th>Status</th><th>Paid</th></tr></thead>
        <tbody>
          {settlements.map((item) => (
            <tr key={item.id}>
              <td>{new Date(item.periodStart).toLocaleDateString()} – {new Date(item.periodEnd).toLocaleDateString()}</td>
              <td>{money(item.grossMinor, item.currency)}</td>
              <td>−{money(item.commissionMinor, item.currency)}</td>
              <td><strong>{money(item.netPayableMinor, item.currency)}</strong></td>
              <td><span className={`status-text ${item.status.toLowerCase()}`}>{item.status}</span></td>
              <td>{item.paidAt ? new Date(item.paidAt).toLocaleDateString() : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {settlements.length === 0 ? <p className="empty">No settlements recorded yet.</p> : null}
    </div>
    {ledger.length > 0 ? <div className="panel table-wrap">
      <div className="panel-head"><div><p className="eyebrow">LEDGER</p><h2>Recent activity</h2></div></div>
      <table>
        <thead><tr><th>When</th><th>Account</th><th>Description</th><th>Debit</th><th>Credit</th></tr></thead>
        <tbody>
          {ledger.map((entry) => (
            <tr key={entry.id}>
              <td>{new Date(entry.occurredAt).toLocaleString()}</td>
              <td>{entry.accountCode}</td>
              <td>{entry.description ?? "—"}</td>
              <td>{entry.debitMinor ? money(entry.debitMinor, entry.currency) : "—"}</td>
              <td>{entry.creditMinor ? money(entry.creditMinor, entry.currency) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div> : null}
  </section>;
}

function Business({ me, reload, notify }: { me: MerchantMe; reload: () => Promise<void>; notify: (message: string) => void }) {
  const m = me.merchant;
  const [displayName, setDisplayName] = useState(m.displayName);
  const [description, setDescription] = useState(m.description ?? "");
  const [logoUrl, setLogoUrl] = useState(m.logoUrl ?? "");
  const [coverImageUrl, setCoverImageUrl] = useState(m.coverImageUrl ?? "");
  const [legalName, setLegalName] = useState(m.legalName ?? "");
  const [businessPhone, setBusinessPhone] = useState(m.businessPhone ?? "");
  const [businessEmail, setBusinessEmail] = useState(m.businessEmail ?? "");
  const [websiteUrl, setWebsiteUrl] = useState(m.websiteUrl ?? "");
  const [taxId, setTaxId] = useState(m.taxId ?? "");
  const [registrationNumber, setRegistrationNumber] = useState(m.registrationNumber ?? "");
  const [establishedAt, setEstablishedAt] = useState(m.establishedAt ?? "");
  const [ownerDisplayName, setOwnerDisplayName] = useState(m.ownerDisplayName ?? "");
  const [verificationNote, setVerificationNote] = useState(m.verificationNote ?? "");
  const [galleryText, setGalleryText] = useState((m.galleryUrls ?? []).join("\n"));
  const [commissionBps, setCommissionBps] = useState(String(m.commissionBps ?? 1500));
  const [deliveryRadiusKm, setDeliveryRadiusKm] = useState(String(m.deliveryRadiusKm ?? 8));
  const [cancellationPolicy, setCancellationPolicy] = useState(m.cancellationPolicy ?? "");
  const [refundPolicy, setRefundPolicy] = useState(m.refundPolicy ?? "");
  const [saving, setSaving] = useState(false);

  const [savingLocationId, setSavingLocationId] = useState<string | null>(null);
  const [hoursDrafts, setHoursDrafts] = useState<Record<string, string>>({});

  const [documentType, setDocumentType] = useState(MERCHANT_DOCUMENT_TYPES[0]);
  const [storageKey, setStorageKey] = useState("");
  const [documents, setDocuments] = useState<MerchantDocument[] | null>(null);
  const [savingDocument, setSavingDocument] = useState(false);

  const [acceptingOrders, setAcceptingOrders] = useState(m.acceptingOrders);
  const [availabilityNote, setAvailabilityNote] = useState(m.availabilityNote ?? "");
  const [closures, setClosures] = useState<MerchantClosure[]>([]);
  const [closureLocationId, setClosureLocationId] = useState("");
  const [closureStartsAt, setClosureStartsAt] = useState("");
  const [closureEndsAt, setClosureEndsAt] = useState("");
  const [closureReason, setClosureReason] = useState("");
  const [savingAvailability, setSavingAvailability] = useState(false);

  const loadDocuments = useCallback(async () => {
    try {
      const result = await api<{ items: MerchantDocument[] }>("/v1/merchant/documents");
      setDocuments(result.items);
    } catch {
      setDocuments([]);
    }
  }, []);

  const loadClosures = useCallback(async () => {
    try {
      const result = await api<{ items: MerchantClosure[] }>("/v1/merchant/closures");
      setClosures(result.items);
    } catch {
      setClosures([]);
    }
  }, []);

  useEffect(() => { void loadDocuments(); }, [loadDocuments]);
  useEffect(() => { void loadClosures(); }, [loadClosures]);

  async function saveStore(event: React.FormEvent) {
    event.preventDefault();
    const commission = Number(commissionBps);
    const radius = Number(deliveryRadiusKm);
    if (!Number.isFinite(commission) || commission < 0 || commission > 10000) return notify("Commission must be between 0 and 10000 basis points.");
    if (!Number.isFinite(radius) || radius < 0 || radius > 200) return notify("Delivery radius must be between 0 and 200 km.");
    const galleryUrls = galleryText.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
    setSaving(true);
    try {
      await api("/v1/merchant/me", { method: "PATCH", body: JSON.stringify({
        displayName, description, logoUrl: logoUrl || undefined, coverImageUrl: coverImageUrl || undefined,
        legalName, businessPhone, businessEmail, websiteUrl,
        taxId, registrationNumber, establishedAt: establishedAt || undefined, ownerDisplayName, verificationNote,
        galleryUrls,
        commissionBps: commission, deliveryRadiusKm: radius,
        cancellationPolicy, refundPolicy
      }) });
      notify("Store profile, contract and commission updated.");
      await reload();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the store.");
    } finally {
      setSaving(false);
    }
  }

  async function toggleLocation(location: MerchantLocation) {
    setSavingLocationId(location.id);
    try {
      await api(`/v1/merchant/locations/${location.id}`, { method: "PATCH", body: JSON.stringify({ active: !location.isActive }) });
      notify(`${location.name} is now ${location.isActive ? "closed" : "open"}.`);
      await reload();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the location.");
    } finally {
      setSavingLocationId(null);
    }
  }

  async function saveLocationHours(location: MerchantLocation) {
    const raw = hoursDrafts[location.id];
    if (raw === undefined) return;
    let openingHours: Record<string, unknown>;
    try {
      openingHours = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return notify("Opening hours must be valid JSON before saving.");
    }
    setSavingLocationId(location.id);
    try {
      await api(`/v1/merchant/locations/${location.id}/hours`, { method: "PATCH", body: JSON.stringify({ openingHours }) });
      notify(`${location.name} opening hours updated.`);
      await reload();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the opening hours.");
    } finally {
      setSavingLocationId(null);
    }
  }

  async function uploadDocument(event: React.FormEvent) {
    event.preventDefault();
    if (!storageKey.trim()) return notify("Storage key is required for document uploads.");
    setSavingDocument(true);
    try {
      await api("/v1/merchant/documents", { method: "POST", body: JSON.stringify({ documentType, storageKey: storageKey.trim() }) });
      notify("Document uploaded and queued for operator review.");
      setStorageKey("");
      await loadDocuments();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not upload the document.");
    } finally {
      setSavingDocument(false);
    }
  }

  async function saveAvailability(next?: boolean) {
    const accepting = next ?? acceptingOrders;
    setSavingAvailability(true);
    try {
      const result = await api<FulfillmentSettings>("/v1/merchant/settings/availability", {
        method: "PATCH",
        body: JSON.stringify({ acceptingOrders: accepting, note: availabilityNote })
      });
      setAcceptingOrders(result.acceptingOrders);
      setAvailabilityNote(result.availabilityNote ?? "");
      notify(accepting ? "Store is accepting orders." : "New orders are paused.");
      await reload();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update store availability.");
    } finally {
      setSavingAvailability(false);
    }
  }

  async function createClosure(event: React.FormEvent) {
    event.preventDefault();
    if (!closureStartsAt || !closureEndsAt) return notify("Choose the closure start and end times.");
    try {
      await api("/v1/merchant/closures", {
        method: "POST",
        body: JSON.stringify({
          locationId: closureLocationId || undefined,
          startsAt: new Date(closureStartsAt).toISOString(),
          endsAt: new Date(closureEndsAt).toISOString(),
          reason: closureReason
        })
      });
      notify("Temporary closure scheduled.");
      setClosureStartsAt(""); setClosureEndsAt(""); setClosureReason("");
      await loadClosures();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not schedule the closure.");
    }
  }

  async function deleteClosure(closureId: string) {
    try {
      await api(`/v1/merchant/closures/${closureId}`, { method: "DELETE" });
      notify("Closure removed.");
      await loadClosures();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not remove the closure.");
    }
  }

  const canManageSettings = me.membership.role === "owner" || me.membership.permissions.includes("settings:manage");

  return <div className="stack">
    <section className="panel">
      <div className="panel-head">
        <div><p className="eyebrow">ONBOARDING</p><h2>Application & status</h2></div>
        <span className={`status-pill ${m.status}`}>{m.status}</span>
      </div>
      <dl className="detail-list">
        <div><dt>Application status</dt><dd>{m.status}</dd></div>
        <div><dt>Commission</dt><dd>{(m.commissionBps / 100).toFixed(1)}%</dd></div>
        <div><dt>Delivery radius</dt><dd>{m.deliveryRadiusKm} km</dd></div>
        <div><dt>Schedule lead window</dt><dd>{m.minScheduleLeadMinutes} min · max {m.maxScheduleDays} days</dd></div>
      </dl>
      {m.rejectionReason ? <p className="form-error">Rejection reason: {m.rejectionReason}</p> : null}
      {m.suspensionReason ? <p className="form-error">Suspension reason: {m.suspensionReason}</p> : null}
      {m.status === "pending" ? <p className="fine-print">Operators review applications and verification documents. No fulfilment actions should be taken before approval.</p> : null}
    </section>

    <section className="panel stack">
      <div className="panel-head"><div><p className="eyebrow">STORE</p><h2>Merchant profile, contract & commission</h2></div></div>
      {!canManageSettings ? <p className="muted">Your role ({me.membership.role}) can view store settings. Only owners and managers can change the profile, contract or commission.</p> : <form className="stack" onSubmit={saveStore}>
        <div className="form-grid">
          <label>Display name<input value={displayName} onChange={(event) => setDisplayName(event.target.value)} minLength={2} maxLength={120} required /></label>
          <label>Legal / registered name<input value={legalName} onChange={(event) => setLegalName(event.target.value)} maxLength={160} /></label>
          <label>Owner / contact person<input value={ownerDisplayName} onChange={(event) => setOwnerDisplayName(event.target.value)} maxLength={120} /></label>
          <label>Established date<input type="date" value={establishedAt} onChange={(event) => setEstablishedAt(event.target.value)} /></label>
          <label>Business phone<input value={businessPhone} onChange={(event) => setBusinessPhone(event.target.value)} maxLength={40} /></label>
          <label>Business email<input type="email" value={businessEmail} onChange={(event) => setBusinessEmail(event.target.value)} maxLength={160} /></label>
          <label>Website<input value={websiteUrl} onChange={(event) => setWebsiteUrl(event.target.value)} maxLength={300} placeholder="https://..." /></label>
          <label>Tax ID<input value={taxId} onChange={(event) => setTaxId(event.target.value)} maxLength={120} /></label>
          <label>Registration number<input value={registrationNumber} onChange={(event) => setRegistrationNumber(event.target.value)} maxLength={120} /></label>
        </div>
        <label>Description / Our Story<textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={4} maxLength={2000} /></label>
        <div className="form-grid">
          <label>Logo URL<input value={logoUrl} onChange={(event) => setLogoUrl(event.target.value)} maxLength={500} placeholder="https://cdn.example.com/logo.png" /></label>
          <label>Cover image URL<input value={coverImageUrl} onChange={(event) => setCoverImageUrl(event.target.value)} maxLength={500} placeholder="https://cdn.example.com/cover.jpg" /></label>
        </div>
        <label>Gallery image or video URLs (one per line)<textarea value={galleryText} onChange={(event) => setGalleryText(event.target.value)} rows={4} maxLength={6000} placeholder="https://..." /><small className="muted">Use HTTPS links where available. MP4, WebM, and OGG videos play in your public storefront.</small></label>
        <label>Private verification note<textarea value={verificationNote} onChange={(event) => setVerificationNote(event.target.value)} rows={2} maxLength={1000} /><small className="muted">Visible only in your merchant workspace.</small></label>
        <div className="form-grid">
          <label>Commission (bps)<input type="number" min={0} max={10000} value={commissionBps} onChange={(event) => setCommissionBps(event.target.value)} /></label>
          <label>Delivery radius (km)<input type="number" min={0} max={200} value={deliveryRadiusKm} onChange={(event) => setDeliveryRadiusKm(event.target.value)} /></label>
        </div>
        <label>Cancellation policy<textarea value={cancellationPolicy} onChange={(event) => setCancellationPolicy(event.target.value)} rows={3} maxLength={1000} placeholder="Free cancellation within 2 minutes of ordering." /></label>
        <label>Refund policy<textarea value={refundPolicy} onChange={(event) => setRefundPolicy(event.target.value)} rows={3} maxLength={1000} placeholder="Refunds return to the original payment method within 5 business days." /></label>
        <button disabled={saving}>{saving ? "Saving…" : "Save store profile"}</button>
      </form>}
    </section>

    <section className="panel stack">
      <div className="panel-head"><div><p className="eyebrow">STORE</p><h2>Locations, hours & coverage</h2></div></div>
      {me.locations.length === 0 ? <p className="muted">No locations have been configured yet.</p> : <div className="location-list">
        {me.locations.map((location) => (
          <article key={location.id} className="location-row">
            <div>
              <strong>{location.name}</strong>
              <p>{location.addressLine}</p>
              <div className="stack" style={{ gap: "0.5rem", marginTop: "0.5rem" }}>
                <div className="inline-form">
                  <label className="stack" style={{ gap: "0.3rem" }}><span>Opening hours (JSON)</span>
                    <textarea rows={4} value={hoursDrafts[location.id] ?? JSON.stringify(location.openingHours ?? {}, null, 2)} onChange={(event) => setHoursDrafts((current) => ({ ...current, [location.id]: event.target.value }))} />
                  </label>
                  <button className="ghost" disabled={savingLocationId === location.id} onClick={() => void saveLocationHours(location)}>Save hours</button>
                </div>
              </div>
            </div>
            <button className={location.isActive ? "toggle on" : "toggle"} disabled={savingLocationId === location.id} onClick={() => void toggleLocation(location)}>
              {savingLocationId === location.id ? "Saving…" : location.isActive ? "Open" : "Closed"}
            </button>
          </article>
        ))}
      </div>}
      <p className="fine-print">Opening hours use the weekly window JSON accepted by the platform, for example {`{ "mon": { "open": "08:00", "close": "17:00" }, "default": { "closed": true } }`}. Closed days and temporary closures use the <code>closed</code> flag.</p>
    </section>

    <section className="panel stack">
      <div className="panel-head">
        <div><p className="eyebrow">AVAILABILITY</p><h2>Order intake & temporary closures</h2></div>
        <span className={`status-pill ${acceptingOrders ? "active" : "suspended"}`}>{acceptingOrders ? "Accepting orders" : "Paused"}</span>
      </div>
      <label className="check-row">
        <input type="checkbox" checked={acceptingOrders} disabled={!canManageSettings || savingAvailability} onChange={(event) => { setAcceptingOrders(event.target.checked); void saveAvailability(event.target.checked); }} />
        Accept new orders
      </label>
      <label>Availability note (shown to customers when paused)
        <input value={availabilityNote} onChange={(event) => setAvailabilityNote(event.target.value)} maxLength={300} placeholder="Kitchen is closed for maintenance until 4 PM." disabled={!canManageSettings} />
      </label>
      {canManageSettings ? <button className="ghost" disabled={savingAvailability} onClick={() => void saveAvailability()}>{savingAvailability ? "Saving…" : "Save availability note"}</button> : null}
      <div className="panel-head"><div><h3>Scheduled closures</h3></div></div>
      {closures.length === 0 ? <p className="muted">No upcoming closures.</p> : <div className="stack">{closures.map((closure) => <div className="flag-row" key={closure.id}>
        <div><strong>{closure.locationName ?? "All locations"}</strong><p>{new Date(closure.startsAt).toLocaleString()} → {new Date(closure.endsAt).toLocaleString()}{closure.reason ? ` · ${closure.reason}` : ""}</p></div>
        {canManageSettings ? <button className="ghost danger" onClick={() => void deleteClosure(closure.id)}>Remove</button> : null}
      </div>)}</div>}
      {canManageSettings ? <form className="stack" onSubmit={createClosure}>
        <div className="form-grid">
          <label>Location<select value={closureLocationId} onChange={(event) => setClosureLocationId(event.target.value)}><option value="">All locations</option>{me.locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label>
          <label>Reason<input value={closureReason} onChange={(event) => setClosureReason(event.target.value)} maxLength={300} placeholder="Public holiday" /></label>
          <label>Starts<input type="datetime-local" value={closureStartsAt} onChange={(event) => setClosureStartsAt(event.target.value)} required /></label>
          <label>Ends<input type="datetime-local" value={closureEndsAt} onChange={(event) => setClosureEndsAt(event.target.value)} required /></label>
        </div>
        <button>Schedule closure</button>
      </form> : null}
    </section>

    <section className="panel stack">
      <div className="panel-head"><div><p className="eyebrow">VERIFICATION</p><h2>Business documents</h2></div></div>
      {documents === null ? <p className="muted">Loading documents…</p> : documents.length === 0 ? <p className="muted">No documents uploaded yet.</p> : <div className="stack">
        {documents.map((document) => <div className="flag-row" key={document.id}>
          <div>
            <strong>{document.documentType.replaceAll("_", " ")}</strong>
            <p><small className="block">{document.storageKey}</small>{document.reviewNotes ? <small className="block">Review: {document.reviewNotes}</small> : null}</p>
          </div>
          <span className={`status-pill ${document.status}`}>{document.status}</span>
        </div>)}
      </div>}
      <form className="stack" onSubmit={uploadDocument}>
        <div className="form-grid">
          <label>Document type
            <select value={documentType} onChange={(event) => setDocumentType(event.target.value)}>
              {MERCHANT_DOCUMENT_TYPES.map((type) => <option key={type} value={type}>{type.replaceAll("_", " ")}</option>)}
            </select>
          </label>
          <label>Storage key<input value={storageKey} onChange={(event) => setStorageKey(event.target.value)} placeholder="merchants/<merchant-id>/business_registration.pdf" required /></label>
        </div>
        <button disabled={savingDocument}>{savingDocument ? "Uploading…" : "Upload for review"}</button>
      </form>
    </section>
  </div>;
}

type MemberDraft = { role: "manager" | "staff"; permissions: string[]; isActive: boolean };

function ControlCenter({ me, notify }: { me: MerchantMe; notify: (message: string) => void }) {
  const canManageStaff = me.membership.role === "owner" || me.membership.permissions.includes("staff:manage");
  const canManageSettings = me.membership.role === "owner" || me.membership.permissions.includes("settings:manage");
  const canViewAudit = me.membership.role === "owner" || me.membership.permissions.includes("audit:view");
  const [members, setMembers] = useState<MerchantMember[]>([]);
  const [invitations, setInvitations] = useState<StaffInvitation[]>([]);
  const [drafts, setDrafts] = useState<Record<string, MemberDraft>>({});
  const [fulfillment, setFulfillment] = useState<FulfillmentSettings | null>(null);
  const [preferences, setPreferences] = useState<NotificationPreferences | null>(null);
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [ticketDetail, setTicketDetail] = useState<SupportTicketDetail | null>(null);
  const [sessions, setSessions] = useState<UserSession[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [phone, setPhone] = useState("");
  const [role, setRole] = useState<"manager" | "staff">("staff");
  const [invitePermissions, setInvitePermissions] = useState<string[]>([]);
  const [ticketSubject, setTicketSubject] = useState("");
  const [ticketCategory, setTicketCategory] = useState("merchant_store");
  const [ticketSubcategory, setTicketSubcategory] = useState("");
  const [ticketPriority, setTicketPriority] = useState<"LOW"|"NORMAL"|"HIGH"|"URGENT">("NORMAL");
  const [ticketOrderId, setTicketOrderId] = useState("");
  const [ticketMessage, setTicketMessage] = useState("");
  const [ticketFiles, setTicketFiles] = useState<File[]>([]);
  const [reply, setReply] = useState("");
  const [replyFiles, setReplyFiles] = useState<File[]>([]);
  const [rating, setRating] = useState(5);
  const [ratingComment, setRatingComment] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyTicket, setBusyTicket] = useState(false);
  const [ticketQuery, setTicketQuery] = useState("");
  const [ticketFilter, setTicketFilter] = useState<"all" | "active" | "waiting" | "resolved">("all");

  const [ticketMsgLimit, setTicketMsgLimit] = useState(60);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem("merchant-support-draft-v1");
      if (!raw) return;
      const d = JSON.parse(raw) as any;
      if (d?.ticketSubject) setTicketSubject(String(d.ticketSubject));
      if (d?.ticketMessage) setTicketMessage(String(d.ticketMessage));
      if (d?.ticketCategory) setTicketCategory(String(d.ticketCategory));
      if (d?.ticketSubcategory) setTicketSubcategory(String(d.ticketSubcategory));
      if (d?.ticketPriority) setTicketPriority(String(d.ticketPriority) as any);
      if (d?.ticketOrderId) setTicketOrderId(String(d.ticketOrderId));
      if (d?.reply) setReply(String(d.reply));
    } catch {}
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    try {
      const payload = { ticketSubject, ticketMessage, ticketCategory, ticketSubcategory, ticketPriority, ticketOrderId, reply };
      const has = Object.values(payload).some((v) => String(v ?? "").trim().length > 0 && !(v === "merchant_store" || v === "NORMAL"));
      if (!has) window.localStorage.removeItem("merchant-support-draft-v1");
      else window.localStorage.setItem("merchant-support-draft-v1", JSON.stringify(payload));
    } catch {}
  }, [ticketSubject, ticketMessage, ticketCategory, ticketSubcategory, ticketPriority, ticketOrderId, reply]);
  const openTicket = useCallback(async (ticketId: string, full = false) => {
    try {
      const lim = full ? 500 : 60;
      if (full) setTicketMsgLimit(500);
      setTicketDetail(await api<SupportTicketDetail>(`/v1/merchant/support/tickets/${ticketId}?messageLimit=${lim}`));
      void api("/v1/support/tickets/" + ticketId + "/read", { method: "POST", body: JSON.stringify({}) }).catch(() => undefined);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not load the support ticket.");
    }
  }, [notify]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [staffResult, fulfillmentResult, preferenceResult, ticketResult, sessionResult, auditResult] = await Promise.all([
        canManageStaff ? api<{ items: MerchantMember[]; invitations: StaffInvitation[] }>("/v1/merchant/staff") : Promise.resolve({ items: [], invitations: [] }),
        optional(api<FulfillmentSettings>("/v1/merchant/settings/fulfillment"), null),
        optional(api<NotificationPreferences>("/v1/notifications/preferences"), null),
        optional(api<{ items: SupportTicket[] }>("/v1/merchant/support/tickets"), { items: [] }),
        optional(api<{ items: UserSession[] }>("/v1/users/me/sessions"), { items: [] }),
        canViewAudit ? optional(api<{ items: AuditEntry[] }>("/v1/merchant/audit-log"), { items: [] }) : Promise.resolve({ items: [] })
      ]);
      setMembers(staffResult.items);
      setInvitations(staffResult.invitations);
      setDrafts(Object.fromEntries(staffResult.items.filter((member) => member.role !== "owner").map((member) => [member.userId, {
        role: member.role as "manager" | "staff", permissions: member.permissions, isActive: member.isActive
      }])));
      setFulfillment(fulfillmentResult);
      setPreferences(preferenceResult);
      setTickets(ticketResult.items);
      setSessions(sessionResult.items);
      setAudit(auditResult.items);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not load control center.");
    } finally { setLoading(false); }
  }, [canManageStaff, canViewAudit, notify]);

  useEffect(() => { void load(); }, [load]);

  function updateDraft(userId: string, patch: Partial<MemberDraft>) {
    setDrafts((current) => {
      const existing = current[userId];
      if (!existing) return current;
      return { ...current, [userId]: { ...existing, ...patch } };
    });
  }

  async function inviteMember(event: React.FormEvent) {
    event.preventDefault();
    try {
      await api("/v1/merchant/staff/invitations", {
        method: "POST",
        body: JSON.stringify({ phoneE164: phone.trim(), role, permissions: invitePermissions.length > 0 ? invitePermissions : undefined })
      });
      notify("Staff invitation sent.");
      setPhone(""); setInvitePermissions([]);
      await load();
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not invite the staff member."); }
  }

  async function saveMember(userId: string) {
    const draft = drafts[userId];
    if (!draft) return;
    try {
      await api(`/v1/merchant/staff/${userId}`, { method: "PATCH", body: JSON.stringify(draft) });
      notify("Staff access updated.");
      await load();
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not update staff access."); }
  }

  async function removeMember(userId: string) {
    try { await api(`/v1/merchant/staff/${userId}`, { method: "DELETE" }); notify("Staff access revoked."); await load(); }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Could not revoke staff access."); }
  }

  async function revokeInvitation(invitationId: string) {
    try { await api(`/v1/merchant/staff/invitations/${invitationId}/revoke`, { method: "POST" }); notify("Invitation revoked."); await load(); }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Could not revoke the invitation."); }
  }

  async function saveFulfillment(event: React.FormEvent) {
    event.preventDefault();
    if (!fulfillment) return;
    try {
      setFulfillment(await api<FulfillmentSettings>("/v1/merchant/settings/fulfillment", { method: "PATCH", body: JSON.stringify({
        supportsDelivery: fulfillment.supportsDelivery,
        supportsPickup: fulfillment.supportsPickup,
        allowsScheduling: fulfillment.allowsScheduling,
        allowsCashAtPickup: fulfillment.allowsCashAtPickup,
        pickupInstructions: fulfillment.pickupInstructions,
        minScheduleLeadMinutes: fulfillment.minScheduleLeadMinutes,
        maxScheduleDays: fulfillment.maxScheduleDays
      }) }));
      notify("Fulfillment settings updated.");
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not update fulfillment settings."); }
  }

  async function savePreferences(event: React.FormEvent) {
    event.preventDefault();
    if (!preferences) return;
    try { await api("/v1/notifications/preferences", { method: "PATCH", body: JSON.stringify(preferences) }); notify("Notification preferences saved."); }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Could not save notification preferences."); }
  }

  async function uploadSupportFiles(files: File[]) {
    const ids: string[] = [];
    for (const file of files.slice(0, 5)) {
      if (file.size > 5 * 1024 * 1024) throw new Error(`${file.name} is larger than 5 MB.`);
      const dataBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
        reader.onload = () => {
          const result = String(reader.result ?? "");
          resolve(result.includes(",") ? result.split(",").pop() ?? "" : result);
        };
        reader.readAsDataURL(file);
      });
      const uploaded = await api<{ id: string }>("/v1/support/attachments", {
        method: "POST",
        body: JSON.stringify({ fileName: file.name, contentType: file.type || "application/octet-stream", dataBase64 })
      });
      ids.push(uploaded.id);
    }
    return ids;
  }

  async function downloadAttachment(attachment: SupportAttachment) {
    try {
      const blob = await apiBlob(`/v1/support/attachments/${attachment.id}`);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = attachment.fileName;
      link.click();
      URL.revokeObjectURL(url);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not download attachment.");
    }
  }

  async function createTicket(event: React.FormEvent) {
    event.preventDefault();
    setBusyTicket(true);
    try {
      const attachmentIds = await uploadSupportFiles(ticketFiles);
      const created = await api<{ id: string }>("/v1/merchant/support/tickets", {
        method: "POST",
        body: JSON.stringify({
          subject: ticketSubject.trim(),
          category: ticketCategory,
          subcategory: ticketSubcategory || undefined,
          orderId: ticketOrderId.trim() || undefined,
          priority: ticketPriority,
          message: ticketMessage.trim(),
          attachmentIds
        })
      });
      notify("Support ticket opened.");
      setTicketSubject(""); setTicketMessage(""); setTicketSubcategory(""); setTicketOrderId(""); setTicketFiles([]); setTicketPriority("NORMAL");
      try { window.localStorage.removeItem("merchant-support-draft-v1"); } catch {}
      await load();
      await openTicket(created.id);
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not open support ticket."); }
    finally { setBusyTicket(false); }
  }

  async function sendReply(event: React.FormEvent) {
    event.preventDefault();
    if (!ticketDetail || !reply.trim()) return;
    setBusyTicket(true);
    try {
      const attachmentIds = await uploadSupportFiles(replyFiles);
      await api(`/v1/merchant/support/tickets/${ticketDetail.id}/messages`, { method: "POST", body: JSON.stringify({ body: reply.trim(), attachmentIds }) });
      notify("Reply sent.");
      setReply(""); setReplyFiles([]);
      await openTicket(ticketDetail.id);
      await load();
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not send reply."); }
    finally { setBusyTicket(false); }
  }

  async function setTicketStatus(status: "OPEN" | "IN_PROGRESS" | "RESOLVED" | "CLOSED") {
    if (!ticketDetail) return;
    try {
      await api(`/v1/merchant/support/tickets/${ticketDetail.id}/status`, { method: "PATCH", body: JSON.stringify({ status }) });
      notify(`Ticket marked ${status.replace("_", " ").toLowerCase()}.`);
      await openTicket(ticketDetail.id);
      await load();
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not update the ticket."); }
  }

  async function reopenTicket() {
    if (!ticketDetail) return;
    const reason = window.prompt("Reason for reopening this ticket (optional):") ?? "";
    setBusyTicket(true);
    try {
      await api(`/v1/merchant/support/tickets/${ticketDetail.id}/reopen`, { method: "POST", body: JSON.stringify({ reason: reason.trim() || undefined }) });
      notify("Ticket reopened.");
      await openTicket(ticketDetail.id);
      await load();
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not reopen the ticket."); }
    finally { setBusyTicket(false); }
  }

  async function submitRating() {
    if (!ticketDetail) return;
    setBusyTicket(true);
    try {
      await api(`/v1/merchant/support/tickets/${ticketDetail.id}/rating`, { method: "POST", body: JSON.stringify({ rating, comment: ratingComment.trim() || undefined }) });
      notify("Thanks for rating support.");
      setRatingComment("");
      await openTicket(ticketDetail.id);
      await load();
    } catch (cause) { notify(cause instanceof Error ? cause.message : "Could not submit rating."); }
    finally { setBusyTicket(false); }
  }

  async function revokeSession(sessionId: string) {
    try { await api(`/v1/users/me/sessions/${sessionId}/revoke`, { method: "POST" }); notify("Session revoked."); await load(); }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Could not revoke session."); }
  }

  async function revokeOthers() {
    try { await api("/v1/users/me/sessions/revoke-others", { method: "POST" }); notify("Other sessions revoked."); await load(); }
    catch (cause) { notify(cause instanceof Error ? cause.message : "Could not revoke other sessions."); }
  }

  const merchantCategories = [
    { code: "order", label: "Order / cancellation / incorrect order", subs: ["cancelation","wrong_order","missing_items","damaged_order","other"] },
    { code: "delivery", label: "Courier collection / delivery problem", subs: ["pickup_issue","courier_delay","courier_behavior","delivery_address","other"] },
    { code: "payment", label: "Payment settlement / commission", subs: ["wallet_issue","invoice","double_charge","refund_request","other"] },
    { code: "merchant", label: "Merchant account / store issue", subs: ["store_unavailable","merchant_behavior","product_quality","other"] },
    { code: "account", label: "Account access / security", subs: ["login","profile","phone_number","security","other"] },
    { code: "technical", label: "Technical issue", subs: ["app_bug","notification_issue","performance","other"] },
    { code: "general", label: "General", subs: ["question","feedback","other"] }
  ] as const;
  const selectedCategory = merchantCategories.find((item) => item.code === ticketCategory) ?? merchantCategories[0];

  return <div className="stack">
    {loading ? <div className="panel empty">Loading control center…</div> : null}
    <div className="two-column">
      <section className="panel stack">
        <div className="panel-head"><div><p className="eyebrow">ACCESS</p><h2>Staff accounts</h2></div><span className="status-pill active">{members.length} members</span></div>
        {canManageStaff ? <form className="stack" onSubmit={inviteMember}>
          <div className="inline-form">
            <input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+251911000001" pattern="\\+[1-9]\\d{7,14}" required />
            <select value={role} onChange={(event) => setRole(event.target.value as "manager" | "staff")}><option value="staff">Limited staff</option><option value="manager">Manager</option></select>
            <button>Invite</button>
          </div>
          <PermissionPicker value={invitePermissions} onChange={setInvitePermissions} />
          <p className="fine-print">Leave permissions empty to use the role defaults. Existing users are linked immediately; new users are linked after they verify their phone.</p>
        </form> : <p className="muted">Your role can view staff but cannot change access.</p>}
        <div className="stack">{members.map((member) => {
          const draft = drafts[member.userId];
          return <div className="flag-row" key={member.userId}>
            <div className="stack" style={{ gap: "0.4rem", flex: 1 }}>
              <div><strong>{member.displayName ?? member.phoneE164}</strong><p>{member.phoneE164} · {member.activeSessions} active sessions</p></div>
              {canManageStaff && member.role !== "owner" && draft ? <>
                <div className="inline-form">
                  <select value={draft.role} onChange={(event) => {
                    const nextRole = event.target.value as "manager" | "staff";
                    updateDraft(member.userId, { role: nextRole, permissions: defaultPermissions(nextRole) });
                  }}><option value="staff">Limited staff</option><option value="manager">Manager</option></select>
                  <label className="check-row"><input type="checkbox" checked={draft.isActive} onChange={(event) => updateDraft(member.userId, { isActive: event.target.checked })} /> Active</label>
                </div>
                <PermissionPicker value={draft.permissions} onChange={(permissions) => updateDraft(member.userId, { permissions })} />
                <div className="toolbar-inline"><button className="ghost" onClick={() => void saveMember(member.userId)}>Save access</button><button className="ghost danger" onClick={() => void removeMember(member.userId)}>Remove</button></div>
              </> : <span className="status-text">{member.role}{member.isActive ? "" : " · deactivated"}</span>}
            </div>
            {member.role === "owner" ? <span className="status-pill active">Owner</span> : null}
          </div>;
        })}</div>
        {invitations.length > 0 ? <>
          <div className="panel-head"><div><h3>Pending invitations</h3></div></div>
          {invitations.map((invitation) => <div className="flag-row" key={invitation.id}>
            <div><strong>{invitation.phoneE164}</strong><p>{invitation.role} · expires {new Date(invitation.expiresAt).toLocaleDateString()} · invited by {invitation.invitedByName ?? "merchant"}</p></div>
            {canManageStaff ? <button className="ghost danger" onClick={() => void revokeInvitation(invitation.id)}>Revoke</button> : null}
          </div>)}
        </> : null}
      </section>
      <section className="panel stack">
        <div className="panel-head"><div><p className="eyebrow">FULFILLMENT</p><h2>How customers receive orders</h2></div></div>
        {fulfillment ? <form className="stack" onSubmit={saveFulfillment}>
          <label className="check-row"><input type="checkbox" checked={fulfillment.supportsDelivery} disabled={!canManageSettings} onChange={(event) => setFulfillment({ ...fulfillment, supportsDelivery: event.target.checked })} /> Offer delivery</label>
          <label className="check-row"><input type="checkbox" checked={fulfillment.supportsPickup} disabled={!canManageSettings} onChange={(event) => setFulfillment({ ...fulfillment, supportsPickup: event.target.checked })} /> Offer customer pickup</label>
          <label className="check-row"><input type="checkbox" checked={fulfillment.allowsCashAtPickup} disabled={!canManageSettings} onChange={(event) => setFulfillment({ ...fulfillment, allowsCashAtPickup: event.target.checked })} /> Accept cash at pickup or at QR tables</label>
          <label className="check-row"><input type="checkbox" checked={fulfillment.allowsScheduling} disabled={!canManageSettings} onChange={(event) => setFulfillment({ ...fulfillment, allowsScheduling: event.target.checked })} /> Accept scheduled orders</label>
          <div className="form-grid">
            <label>Minimum lead (minutes)<input type="number" min={0} max={10080} value={fulfillment.minScheduleLeadMinutes} disabled={!canManageSettings} onChange={(event) => setFulfillment({ ...fulfillment, minScheduleLeadMinutes: Number(event.target.value) })} /></label>
            <label>Maximum days ahead<input type="number" min={0} max={30} value={fulfillment.maxScheduleDays} disabled={!canManageSettings} onChange={(event) => setFulfillment({ ...fulfillment, maxScheduleDays: Number(event.target.value) })} /></label>
          </div>
          <label>Pickup instructions<textarea value={fulfillment.pickupInstructions ?? ""} disabled={!canManageSettings} onChange={(event) => setFulfillment({ ...fulfillment, pickupInstructions: event.target.value })} rows={3} maxLength={1000} placeholder="Where should customers collect their order?" /></label>
          {canManageSettings ? <button>Save fulfillment settings</button> : <p className="muted">Your role can view fulfillment settings.</p>}
        </form> : <p className="muted">Loading fulfillment settings…</p>}
      </section>
    </div>

    <div className="two-column">
      <section className="panel stack"><div className="panel-head"><div><p className="eyebrow">NOTIFICATIONS</p><h2>Operational alerts</h2></div></div>{preferences ? <form className="stack" onSubmit={savePreferences}>{(["pushEnabled", "smsEnabled", "emailEnabled", "orderUpdates", "promotions", "securityAlerts"] as const).map((key) => <label className="check-row" key={key}><input type="checkbox" checked={preferences[key]} onChange={(event) => setPreferences({ ...preferences, [key]: event.target.checked })} /> {key.replace(/([A-Z])/g, " $1")}</label>)}<button>Save notification preferences</button></form> : <p className="muted">Loading notification preferences…</p>}</section>
      <section className="panel stack"><div className="panel-head"><div><p className="eyebrow">SUPPORT</p><h2>Platform support</h2></div></div>
        <form className="stack" onSubmit={createTicket}>
          <div className="form-grid">
            <label>Category<select value={ticketCategory} onChange={(event) => { setTicketCategory(event.target.value); setTicketSubcategory(""); }}>{merchantCategories.map((item) => <option key={item.code} value={item.code}>{item.label}</option>)}</select></label>
            <label>Subcategory<select value={ticketSubcategory} onChange={(event) => setTicketSubcategory(event.target.value)}><option value="">Select subcategory</option>{selectedCategory.subs.map((sub) => <option key={sub} value={sub}>{sub.replaceAll("_", " ")}</option>)}</select></label>
            <label>Priority<select value={ticketPriority} onChange={(event) => setTicketPriority(event.target.value as "LOW"|"NORMAL"|"HIGH"|"URGENT")}><option value="LOW">Low</option><option value="NORMAL">Normal</option><option value="HIGH">High</option><option value="URGENT">Urgent</option></select></label>
            <label>Related order ID (optional)<input value={ticketOrderId} onChange={(event) => setTicketOrderId(event.target.value)} placeholder="Order UUID for disputes/collection issues" /></label>
          </div>
          <label>Subject<input value={ticketSubject} onChange={(event) => setTicketSubject(event.target.value)} minLength={3} maxLength={160} required /></label>
          <label>Message<textarea value={ticketMessage} onChange={(event) => setTicketMessage(event.target.value)} rows={4} maxLength={4000} required placeholder="Describe the issue clearly. For settlement/commission issues include dates and amounts." /></label>
          <label>Evidence attachments (images/PDF/text, max 5)<input type="file" multiple accept="image/jpeg,image/png,image/webp,application/pdf,text/plain" onChange={(event) => setTicketFiles(Array.from(event.target.files ?? []).slice(0,5))} /></label>
          {ticketFiles.length > 0 ? <p className="fine-print">{ticketFiles.map((file) => file.name).join(", ")}</p> : null}
          <button disabled={busyTicket}>{busyTicket ? "Submitting…" : "Open ticket"}</button>
        </form>
        <div className="inline-form">
          <input defaultValue={ticketQuery} onChange={(event) => { const v = event.target.value; window.clearTimeout((window as any).__supportTicketSearchT); (window as any).__supportTicketSearchT = window.setTimeout(() => setTicketQuery(v), 300); }} placeholder="Search tickets or order #" />
          <select value={ticketFilter} onChange={(event) => setTicketFilter(event.target.value as "all" | "active" | "waiting" | "resolved")}>
            <option value="all">All tickets</option>
            <option value="active">Active</option>
            <option value="waiting">Waiting for you</option>
            <option value="resolved">Resolved/Closed</option>
          </select>
        </div>
        <div className="stack">{tickets.filter((ticket) => {
          const q = ticketQuery.trim().toLowerCase();
          const status = ticket.status;
          const matchesFilter = ticketFilter === "all" ? true
            : ticketFilter === "waiting" ? ["WAITING_MERCHANT", "WAITING_CUSTOMER"].includes(status)
            : ticketFilter === "resolved" ? ["RESOLVED", "CLOSED", "CANCELLED"].includes(status)
            : !["RESOLVED", "CLOSED", "CANCELLED"].includes(status);
          const hay = `${ticket.ticketNumber ?? ""} ${ticket.subject ?? ""} ${ticket.orderNumber ?? ""} ${ticket.category ?? ""} ${status}`.toLowerCase();
          return matchesFilter && (q === "" || hay.includes(q));
        }).map((ticket) => <button className="ticket-row" key={ticket.id} onClick={() => void openTicket(ticket.id)}><span><strong>{ticket.ticketNumber ?? ticket.id.slice(0,8)} · {ticket.subject}</strong><small>{ticket.category}{ticket.subcategory ? ` / ${ticket.subcategory}` : ""} · {ticket.messageCount} messages{ticket.orderNumber ? ` · ${ticket.orderNumber}` : ""} · updated {new Date(ticket.updatedAt ?? ticket.createdAt).toLocaleString()}</small></span><span className="status-text">{ticket.status.replaceAll("_", " ")}</span></button>)}</div>
      {ticketDetail ? <div className="stack">
        <div className="panel-head"><div><h3>{ticketDetail.ticketNumber ?? ticketDetail.id.slice(0,8)} · {ticketDetail.subject}</h3><p>{ticketDetail.category}{ticketDetail.subcategory ? ` / ${ticketDetail.subcategory}` : ""} · {ticketDetail.priority}{ticketDetail.orderNumber ? ` · ${ticketDetail.orderNumber}` : ""}</p></div><span className="status-pill">{ticketDetail.status}</span></div>
        {ticketDetail.resolutionNote ? <p className="fine-print"><strong>Resolution:</strong> {ticketDetail.resolutionNote}</p> : null}
        {ticketMsgLimit < 500 && ticketDetail.messages.length >= 60 ? <button type="button" className="ghost" onClick={() => void openTicket(ticketDetail.id, true)}>Load earlier messages</button> : null}
        <div className="stack">{ticketDetail.messages.map((message) => <div className="flag-row" key={message.id}><div><p>{message.body}</p>{(message.attachments ?? []).length > 0 ? <div className="toolbar-inline" style={{flexWrap:"wrap"}}>{(message.attachments ?? []).map((attachment) => <button key={attachment.id} type="button" className="ghost" onClick={() => void downloadAttachment(attachment)}>{attachment.fileName}</button>)}</div> : null}<small>{new Date(message.createdAt).toLocaleString()}</small></div></div>)}</div>
        {(ticketDetail.events ?? []).length > 0 ? <details><summary>Progress timeline</summary><div className="stack">{(ticketDetail.events ?? []).map((event) => <div key={event.id} className="flag-row"><div><strong>{event.type.replaceAll("_"," ")}</strong><p>{event.note ?? [event.fromStatus, event.toStatus].filter(Boolean).join(" → ")}</p><small>{new Date(event.createdAt).toLocaleString()}</small></div></div>)}</div></details> : null}
        <div className="toolbar-inline">{(["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"] as const).map((status) => <button key={status} className="ghost" disabled={ticketDetail.status === status || busyTicket} onClick={() => void setTicketStatus(status)}>{status.replace("_", " ")}</button>)}{ticketDetail.canReopen ? <button className="ghost" disabled={busyTicket} onClick={() => void reopenTicket()}>Reopen</button> : null}</div>
        <form className="stack" onSubmit={sendReply}>
          <label>Reply<textarea value={reply} onChange={(event) => setReply(event.target.value)} placeholder="Reply to support" maxLength={4000} rows={3} required /></label>
          <label>Reply attachments<input type="file" multiple accept="image/jpeg,image/png,image/webp,application/pdf,text/plain" onChange={(event) => setReplyFiles(Array.from(event.target.files ?? []).slice(0,5))} /></label>
          {replyFiles.length > 0 ? <p className="fine-print">{replyFiles.map((file) => file.name).join(", ")}</p> : null}
          <button disabled={busyTicket}>{busyTicket ? "Sending…" : "Send reply"}</button>
        </form>
        {ticketDetail.canRate ? <div className="stack"><h4>Rate support</h4><div className="inline-form"><select value={rating} onChange={(event) => setRating(Number(event.target.value))}>{[5,4,3,2,1].map((value) => <option key={value} value={value}>{value} star{value===1?"":"s"}</option>)}</select><input value={ratingComment} onChange={(event) => setRatingComment(event.target.value)} maxLength={1000} placeholder="Optional feedback" /><button type="button" className="ghost" disabled={busyTicket} onClick={() => void submitRating()}>Submit rating</button></div></div> : ticketDetail.rating ? <p className="fine-print">Rated: {ticketDetail.rating}/5</p> : null}
      </div> : null}
      </section>
    </div>

    <div className="two-column">
      <section className="panel stack"><div className="panel-head"><div><p className="eyebrow">SECURITY</p><h2>Active sessions</h2></div><button className="ghost" onClick={() => void revokeOthers()}>Revoke others</button></div>{sessions.map((item) => <div className="flag-row" key={item.id}><div><strong>{item.isCurrent ? "This device" : item.userAgent ?? "Unknown device"}</strong><p>Created {new Date(item.createdAt).toLocaleString()} · expires {new Date(item.expiresAt).toLocaleDateString()}</p></div>{item.isCurrent ? <span className="status-text active">Current</span> : <button className="ghost danger" onClick={() => void revokeSession(item.id)}>Revoke</button>}</div>)}</section>
      <section className="panel stack"><div className="panel-head"><div><p className="eyebrow">AUDIT</p><h2>Important changes</h2></div></div>{!canViewAudit ? <p className="muted">Your role does not include audit access.</p> : audit.length === 0 ? <p className="muted">No merchant changes recorded yet.</p> : <div className="table-wrap"><table><thead><tr><th>When</th><th>Actor</th><th>Action</th></tr></thead><tbody>{audit.map((entry) => <tr key={entry.id}><td>{new Date(entry.createdAt).toLocaleString()}</td><td>{entry.actorName ?? entry.actorUserId}</td><td>{entry.action.replace("merchant.", "")}</td></tr>)}</tbody></table></div>}</section>
    </div>
  </div>;
}

function PermissionPicker({ value, onChange }: { value: string[]; onChange: (value: string[]) => void }) {
  return <div className="form-grid">
    {MERCHANT_PERMISSIONS.map((permission) => <label className="check-row" key={permission}>
      <input
        type="checkbox"
        checked={value.includes(permission)}
        onChange={(event) => onChange(event.target.checked
          ? [...value, permission]
          : value.filter((item) => item !== permission))}
      />
      {permission.replace(":", " ")}
    </label>)}
  </div>;
}

async function optional<T>(promise: Promise<T>, fallback: T): Promise<T> {
  try { return await promise; } catch { return fallback; }
}
