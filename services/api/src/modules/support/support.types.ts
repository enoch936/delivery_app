export const SUPPORT_CATEGORIES = [
  { code: "order", label: "Order issue", subcategories: ["missing_items", "wrong_order", "late_delivery", "damaged_order", "cancelation", "other"] },
  { code: "delivery", label: "Delivery issue", subcategories: ["courier_delay", "courier_behavior", "pickup_issue", "delivery_address", "customer_unavailable", "damaged_in_transit", "failed_pickup", "failed_delivery", "incorrect_address", "other"] },
  { code: "payment", label: "Payment & refund", subcategories: ["payment_failed", "double_charge", "refund_request", "wallet_issue", "invoice", "settlement", "commission_discrepancy", "payout_delay", "other"] },
  { code: "merchant", label: "Merchant issue", subcategories: ["merchant_behavior", "product_quality", "store_unavailable", "account_access", "verification", "catalog_issue", "other"] },
  { code: "courier", label: "Courier issue", subcategories: ["misconduct", "unsafe_driving", "unprofessional_behavior", "other"] },
  { code: "account", label: "Account & access", subcategories: ["login", "profile", "phone_number", "security", "other"] },
  { code: "technical", label: "Technical problem", subcategories: ["app_bug", "notification_issue", "performance", "other"] },
  { code: "safety", label: "Safety / emergency report", subcategories: ["accident", "safety_incident", "harassment_threat", "medical_emergency", "vehicle_breakdown", "other"] },
  { code: "earnings", label: "Earnings / cash collection", subcategories: ["cash_collection", "payout_discrepancy", "missing_payment", "commission_discrepancy", "other"] },
  { code: "assignment", label: "Assignment / app issue", subcategories: ["assignment_problem", "app_issue", "navigation_issue", "account_access", "other"] },
  { code: "general", label: "General inquiry", subcategories: ["question", "feedback", "other"] }
] as const;

export type SupportCategory = (typeof SUPPORT_CATEGORIES)[number]["code"];

export const SUPPORT_TICKET_STATUSES = [
  "OPEN","ASSIGNED","IN_PROGRESS","WAITING_CUSTOMER","WAITING_MERCHANT","WAITING_COURIER","WAITING_THIRD_PARTY","ESCALATED","RESOLVED","CLOSED","REOPENED","CANCELLED",
] as const;
export type SupportTicketStatus = (typeof SUPPORT_TICKET_STATUSES)[number];

export const SUPPORT_TICKET_PRIORITIES = ["LOW","NORMAL","HIGH","CRITICAL"] as const;
export type SupportTicketPriority = (typeof SUPPORT_TICKET_PRIORITIES)[number];
export function normalizeSupportPriority(value: string): SupportTicketPriority {
  const v = value.trim().toUpperCase();
  if (v === "URGENT") return "CRITICAL";
  if ((SUPPORT_TICKET_PRIORITIES as readonly string[]).includes(v)) return v as SupportTicketPriority;
  throw new Error("Invalid ticket priority.");
}
export function isSupportTicketPriority(value: string): boolean {
  const v = value.trim().toUpperCase();
  return v === "URGENT" || (SUPPORT_TICKET_PRIORITIES as readonly string[]).includes(v);
}

export type SupportSlaPolicy = {
  enabled: boolean;
  timezone: string;
  businessHours: { days: number[]; start: string; end: string };
  firstResponseMinutes: Record<SupportTicketPriority, number>;
  resolutionMinutes: Record<SupportTicketPriority, number>;
  categoryOverrides: Record<string, Partial<Record<SupportTicketPriority, { firstResponseMinutes?: number; resolutionMinutes?: number }>>>;
  reopenWindowDays: number;
  maxReopens: number;
  autoEscalateOverdue: boolean;
  autoEscalateCritical: boolean;
};

export const DEFAULT_SUPPORT_SLA_POLICY: SupportSlaPolicy = {
  enabled: true,
  timezone: "Africa/Addis_Ababa",
  businessHours: { days: [1,2,3,4,5,6], start: "08:00", end: "20:00" },
  firstResponseMinutes: { LOW: 1440, NORMAL: 480, HIGH: 120, CRITICAL: 30 },
  resolutionMinutes: { LOW: 4320, NORMAL: 2880, HIGH: 1440, CRITICAL: 480 },
  categoryOverrides: {},
  reopenWindowDays: 14,
  maxReopens: 3,
  autoEscalateOverdue: true,
  autoEscalateCritical: true,
};


export const SUPPORT_STATUS_TRANSITIONS: Readonly<Record<SupportTicketStatus, readonly SupportTicketStatus[]>> = {
  OPEN: ["ASSIGNED","IN_PROGRESS","WAITING_CUSTOMER","WAITING_MERCHANT","WAITING_COURIER","WAITING_THIRD_PARTY","ESCALATED","RESOLVED","CANCELLED"],
  ASSIGNED: ["OPEN","IN_PROGRESS","WAITING_CUSTOMER","WAITING_MERCHANT","WAITING_COURIER","WAITING_THIRD_PARTY","ESCALATED","RESOLVED","CANCELLED"],
  IN_PROGRESS: ["ASSIGNED","WAITING_CUSTOMER","WAITING_MERCHANT","WAITING_COURIER","WAITING_THIRD_PARTY","ESCALATED","RESOLVED","CANCELLED"],
  WAITING_CUSTOMER: ["ASSIGNED","IN_PROGRESS","WAITING_MERCHANT","WAITING_COURIER","WAITING_THIRD_PARTY","ESCALATED","RESOLVED","CANCELLED"],
  WAITING_MERCHANT: ["ASSIGNED","IN_PROGRESS","WAITING_CUSTOMER","WAITING_COURIER","WAITING_THIRD_PARTY","ESCALATED","RESOLVED","CANCELLED"],
  WAITING_COURIER: ["ASSIGNED","IN_PROGRESS","WAITING_CUSTOMER","WAITING_MERCHANT","WAITING_THIRD_PARTY","ESCALATED","RESOLVED","CANCELLED"],
  WAITING_THIRD_PARTY: ["ASSIGNED","IN_PROGRESS","WAITING_CUSTOMER","WAITING_MERCHANT","WAITING_COURIER","ESCALATED","RESOLVED","CANCELLED"],
  ESCALATED: ["ASSIGNED","IN_PROGRESS","WAITING_CUSTOMER","WAITING_MERCHANT","WAITING_COURIER","WAITING_THIRD_PARTY","RESOLVED","CANCELLED"],
  RESOLVED: ["CLOSED","REOPENED"],
  CLOSED: ["REOPENED"],
  REOPENED: ["ASSIGNED","IN_PROGRESS","WAITING_CUSTOMER","WAITING_MERCHANT","WAITING_COURIER","WAITING_THIRD_PARTY","ESCALATED","RESOLVED","CANCELLED"],
  CANCELLED: ["REOPENED"],
};

export function isSupportTicketStatus(value: string): value is SupportTicketStatus {
  return (SUPPORT_TICKET_STATUSES as readonly string[]).includes(value);
}
export function canTransitionSupportStatus(from: string, to: string): boolean {
  if (!isSupportTicketStatus(from) || !isSupportTicketStatus(to)) return false;
  if (from === to) return true;
  return SUPPORT_STATUS_TRANSITIONS[from].includes(to);
}
export function supportStatusRequiresReason(to: string): boolean {
  return ["WAITING_CUSTOMER","WAITING_MERCHANT","WAITING_COURIER","WAITING_THIRD_PARTY","ESCALATED","CANCELLED","REOPENED"].includes(to);
}
export function isTerminalSupportStatus(status: string): boolean { return status === "CLOSED" || status === "CANCELLED"; }
export function isClosedSupportStatus(status: string): boolean { return status === "CLOSED" || status === "CANCELLED"; }
export const SUPPORT_FAQS = [
  { id: "faq-order-late", category: "order", question: "My order is late. What should I do?", answer: "Open your order details and check live tracking first. If the courier is delayed beyond the estimate, create a support ticket from that order so we can investigate with full context." },
  { id: "faq-missing-item", category: "order", question: "An item was missing from my order", answer: "Report the issue from the order details screen and include a photo if possible. Support will review the order and arrange a refund or replacement when eligible." },
  { id: "faq-refund", category: "payment", question: "When will my refund arrive?", answer: "Approved refunds are returned to the original payment method. Processing times depend on the provider, but you can track status in the ticket and your order details." },
  { id: "faq-payment-failed", category: "payment", question: "My payment failed but money was deducted", answer: "Create a payment ticket and include the order number. We will verify the payment status and either confirm the order or initiate a refund." },
  { id: "faq-account", category: "account", question: "I can't access my account", answer: "Use the sign-in help flow first. If the issue continues, submit an account ticket with the phone number on the account and a screenshot of the error." }
] as const;

export const RUNTIME_CONFIG = Symbol("RUNTIME_CONFIG");
