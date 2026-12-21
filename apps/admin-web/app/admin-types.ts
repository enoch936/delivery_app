import type { FloatingItem } from "./floating-bar";

export type Dashboard = {
  ordersToday: number; gmvTodayMinor: number; activeOrders: number; onlineCouriers: number;
  pendingMerchants: number; pendingCouriers: number; openTickets: number; pendingRefunds: number;
  deliveriesToday: number; newUsersToday: number;
};
export type DailyRow = { day: string; orders: number; delivered: number; gmvMinor: number };
export type Summary = {
  orders: number; delivered: number; cancelled: number; gmvMinor: number; deliveryFeesMinor: number;
  tipsMinor: number; commissionMinor: number; refundedMinor: number; newUsers: number;
  averageOrderMinor: number; averageDeliveryMinutes: number;
};
export type Finance = {
  payments: { provider: string; status: string; count: number; totalMinor: number }[];
  refunds: { status: string; count: number; totalMinor: number }[];
  ledgerBalances: { accountCode: string; accountType: string; debitMinor: number; creditMinor: number; netMinor: number }[];
};
export type OrderRow = {
  id: string; orderNumber: string; status: string; paymentStatus: string; totalMinor: number;
  currency: string; merchantName: string; customerPhone: string | null; courierPhone: string | null;
  createdAt: string; deliveredAt: string | null;
};
export type MerchantRow = {
  id: string; slug: string; displayName: string; status: string; rating: number; ratingCount: number;
  orderCount: number; ownerPhone: string | null; createdAt: string;
  rejectionReason: string | null; suspensionReason: string | null; pendingDocuments: number;
};
export type MerchantDocumentRow = { id: string; merchantId: string; documentType: string; storageKey: string; status: string; reviewNotes: string | null; reviewedAt: string | null; createdAt: string };
export type CourierRow = {
  userId: string; status: string; fullName: string | null; phoneE164: string | null; vehicleType: string | null;
  vehiclePlate: string | null; rating: number; completedDeliveries: number; rejectionReason: string | null;
  isOnline: boolean; pendingDocuments: number; createdAt: string;
};
export type DocumentRow = {
  id: string; document_type: string; storage_key: string; status: string;
  review_notes: string | null; reviewed_at: string | null; created_at: string;
};
export type UserRow = {
  id: string; phoneE164: string | null; email: string | null; displayName: string | null;
  accountStatus: string; roles: string[]; createdAt: string;
};
export type FlagRow = { key: string; description: string; enabled: boolean; updatedAt: string };
export type ZoneRow = {
  id: string; slug: string; displayName: string; isActive: boolean;
  citySlug: string; cityName: string; boundary: unknown; operatingHours: unknown;
};
export type AuditRow = {
  id: string; actorUserId: string | null; action: string; entityType: string; entityId: string | null;
  requestId: string | null; metadata: unknown; createdAt: string;
};
export type MerchantSettlementRow = {
  id: string; merchantId: string; merchantName: string; periodStart: string; periodEnd: string;
  grossMinor: number; commissionMinor: number; refundsMinor: number; netPayableMinor: number;
  currency: string; status: string; orderCount: number; paymentReference: string | null;
  notes: string | null; paidAt: string | null; createdAt: string;
};
export type CourierPayoutRow = {
  id: string; courierUserId: string; courierName: string | null; courierPhone: string | null;
  periodStart: string; periodEnd: string; grossMinor: number; deductionsMinor: number; tipsMinor: number;
  netPayableMinor: number; currency: string; status: string; orderCount: number;
  paymentReference: string | null; notes: string | null; paidAt: string | null; createdAt: string;
};
export type SettlementPreviewItem = {
  merchantId?: string; merchantName?: string; courierUserId?: string; courierName?: string | null;
  courierPhone?: string | null; currency: string; orderCount: number; grossMinor: number;
  commissionMinor?: number; tipsMinor?: number; netPayableMinor: number;
};
export type SettlementPreview = { kind: string; from: string; to: string; items: SettlementPreviewItem[] };
export type PayoutAccountRow = { id: string; ownerType: string; ownerId: string; provider: string; accountName: string; accountNumberLast4: string | null; currency: string; status: string; verifiedAt: string | null; createdAt: string };
export type PayoutBatchItemRow = { id: string; settlementKind: string; settlementId: string; payoutAccountId: string; amountMinor: number; currency: string; status: string; providerReference: string | null; failureReason: string | null; completedAt: string | null };
export type PayoutBatchRow = { id: string; provider: string; currency: string; status: string; totalAmountMinor: number; itemCount: number; submittedAt: string | null; completedAt: string | null; createdAt: string; items?: PayoutBatchItemRow[] };
export type CodRow = { id: string; orderId: string; amountMinor: number; currency: string; status: string; collectedBy: string | null; collectedAt: string | null; remittedAt: string | null; remittanceReference: string | null; reconciledAt: string | null; createdAt: string };
export type SubscriptionPlanRow = { id: string; slug: string; name: string; amountMinor: number; currency: string; billingInterval: string; isActive: boolean };
export type SubscriptionRow = { id: string; userId: string; planId: string; status: string; startsAt: string; endsAt: string | null; canceledAt: string | null; autoRenew: boolean; createdAt: string };
export type LedgerEntryRow = { id: string; ledgerId: string; accountCode: string; accountType: string; debitMinor: number; creditMinor: number; currency: string; description: string | null; referenceType: string | null; referenceId: string | null; metadata: unknown; occurredAt: string; postedAt: string };
export type LedgerBalance = { accountCode: string; accountType: string; debitMinor: number; creditMinor: number; netMinor: number };
export type ReconciliationSummary = {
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
export type BusinessAccount = { id: string; name: string; status: string; currency: string; role: string };
export type FleetDriver = {
  userId: string; name: string | null; phoneE164: string | null; accountStatus: string;
  courierStatus: string | null; vehicleType: string | null; isOnline: boolean;
  hasActiveDelivery: boolean; eligible: boolean; available: boolean;
  deliveries: number; onTimeDeliveries: number; completedAssignments: number;
};
export type FleetVehicle = {
  id: string; label: string; vehicleType: string; makeModel: string | null; plateNumber: string;
  registrationExpiresOn: string | null; insuranceExpiresOn: string | null;
  isActive: boolean; assigned: boolean; eligible: boolean;
};
export type FleetDelivery = {
  assignmentId: string; orderId: string; orderNumber: string; status: string; merchantName: string;
  driverUserId: string; driverName: string | null; vehicleId: string; vehicleLabel: string;
  plateNumber: string; totalMinor: number; currency: string; createdAt: string;
  deliveredAt: string | null; deliveryEstimateMinutes: number | null; assignmentStatus: string;
};
export type FleetEligibleOrder = {
  id: string; orderNumber: string; status: string; merchantName: string;
  totalMinor: number; currency: string; createdAt: string;
};
export type FleetSnapshot = {
  account: BusinessAccount;
  drivers: FleetDriver[];
  vehicles: FleetVehicle[];
  deliveries: FleetDelivery[];
  eligibleOrders: FleetEligibleOrder[];
  performance: { assigned: number; delivered: number; failed: number; onTime: number; onTimeRate: number };
};

export type OperatorDashboard = {
  ordersToday: number; gmvTodayMinor: number; activeOrders: number;
  onlineCouriers: number; availableCouriers: number; busyCouriers: number;
  unassignedOrders: number; pendingMerchants: number; pendingCouriers: number;
  openTickets: number; pendingRefunds: number; deliveriesToday: number; newUsersToday: number;
  collectedPaymentsMinor: number; platformRevenueMinor: number; refundLiabilityMinor: number;
  cancellationRateToday: number; paymentFailureRateToday: number;
  ordersByStatus: Record<string, number>;
  operationalAlerts: { level: "info" | "warning" | "critical"; message: string }[];
};

export type LiveActiveOrder = {
  id: string; orderNumber: string; status: string; merchantName: string;
  ageMinutes: number; createdAt: string;
  courierUserId: string | null; courierName: string | null; courierPhone: string | null;
  courierLocation: { latitude: number; longitude: number; lastSeenAt: string | null } | null;
  deliveryEstimateMinutes: number | null;
};
export type LiveUnassigned = { id: string; orderNumber: string; status: string; merchantName: string; ageMinutes: number; createdAt: string };
export type LiveCourier = {
  userId: string; fullName: string | null; phoneE164: string;
  isOnline: boolean; acceptingOffers: boolean; hasActiveOrder: boolean;
  zoneName: string | null; vehicleType: string; rating: number;
  lastSeenAt: string | null; location: { latitude: number; longitude: number } | null;
};
export type LiveException = { id: string; orderNumber: string; status: string; merchantName: string; ageMinutes: number; estimateMinutes: number | null; courierName: string | null; createdAt: string };
export type LiveSnapshot = { activeOrders: LiveActiveOrder[]; unassignedOrders: LiveUnassigned[]; couriers: LiveCourier[]; exceptions: LiveException[] };

export type TicketRow = {
  id: string; ticketNumber?: string | null; subject: string; category: string; subcategory?: string | null; status: string; priority: string;
  requesterPhone: string | null; requesterName?: string | null; requesterRole?: string | null; orderNumber: string | null;
  assignedTo: string | null; assigneeName?: string | null; lastMessagePreview?: string | null; lastMessageAt?: string | null; overdue?: boolean;
  firstResponseAt?: string | null; firstResponseDueAt?: string | null; resolutionDueAt?: string | null; slaBreachedAt?: string | null; escalatedAt?: string | null;
  createdAt: string; updatedAt: string;
};
export type TicketMessage = { id: string; senderUserId: string | null; senderRole?: string | null; senderName?: string | null; body: string; isInternal: boolean; createdAt: string };
export type TicketAttachment = { id: string; messageId: string | null; fileName: string; contentType: string; sizeBytes: number; createdAt: string };
export type TicketEvent = { id: string; eventType: string; note: string | null; createdAt: string; actorName?: string | null; fromStatus?: string | null; toStatus?: string | null };
export type TicketDetail = TicketRow & { orderId: string | null; requesterName: string | null; requesterRole?: string | null; description?: string | null; resolutionNote?: string | null; messages: TicketMessage[]; attachments?: TicketAttachment[]; events?: TicketEvent[]; canReopen?: boolean; canRate?: boolean; rating?: number | null };
export type SupportStats = { total?: number; open: number; assigned?: number; inProgress: number; waitingCustomer?: number; waitingMerchant?: number; waitingCourier?: number; waitingThirdParty?: number; awaitingResponse?: number; escalated?: number; resolved: number; closed: number; reopened?: number; cancelled?: number; critical?: number; urgent: number; overdue?: number; opened24h: number; resolved24h: number; unassigned?: number; avgFirstResponseMinutes?: number; avgResolutionMinutes?: number; avgResolutionHours?: number; slaCompliancePct?: number };

export type OperatorRow = {
  id: string; phoneE164: string | null; displayName: string | null;
  accountStatus: string; roles: string[]; activeSessions: number; createdAt: string;
};

export type ZonePerf = { zoneId: string; zoneName: string; citySlug: string; cityName: string; orders: number; gmvMinor: number; avgDeliveryMinutes: number; delivered: number; cancelled: number; cancellationRate: number };
export type CategoryPerf = { categorySlug: string; categoryName: string; orders: number; gmvMinor: number; delivered: number; cancelled: number; avgDeliveryMinutes: number; cancellationRate: number };
export type WebhookEventRow = {
  id: string; provider: string; providerEventId: string; signatureValid: boolean;
  processedAt: string | null; processingError: string | null; createdAt: string; replayable: boolean;
};

export const TABS = [
  ["overview", "Overview"], ["live", "Live operations"], ["orders", "Orders & reports"], ["merchants", "Merchants"],
  ["couriers", "Couriers"], ["users", "Users"], ["settlements", "Settlements"],
  ["payout-batches", "Payout Batches"], ["cod", "COD"], ["subscriptions", "Subscriptions"], ["social", "Social reports"],
  ["ledger", "Ledger"], ["reconciliation", "Reconciliation"], ["support", "Support"], ["config", "Configuration"], ["audit", "Audit trail"]
] as const;
export type Tab = (typeof TABS)[number][0];

export const ROLES = ["customer", "courier", "merchant_staff", "admin", "support", "operations", "finance", "business_admin"];
export const USER_STATUSES = ["active", "suspended", "disabled", "pending", "deletion_requested"];

export const ADMIN_NAV: FloatingItem[] = [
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

export const STATUS_FILTERS: Partial<Record<Tab, FloatingItem[]>> = {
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

export function inputDate(daysAgo = 0): string {
  const date = new Date();
  date.setDate(date.getDate() - daysAgo);
  return date.toISOString().slice(0, 10);
}

export function dateRange(from: string, to: string): { from: string; to: string } {
  const start = new Date(`${from}T00:00:00`);
  const end = new Date(`${to}T00:00:00`);
  end.setDate(end.getDate() + 1);
  return { from: start.toISOString(), to: end.toISOString() };
}

export function queryRange(from: string, to: string): string {
  const range = dateRange(from, to);
  return `from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`;
}

export function canViewTab(tab: string, roles: readonly string[]): boolean {
  if (roles.includes("admin")) return true;
  if (roles.includes("operations")) return tab !== "ledger";
  if (roles.includes("finance")) return ["overview", "orders", "settlements", "payout-batches", "ledger", "reconciliation", "audit"].includes(tab);
  if (roles.includes("support")) return ["overview", "orders", "merchants", "couriers", "users", "support", "audit"].includes(tab);
  return false;
}
