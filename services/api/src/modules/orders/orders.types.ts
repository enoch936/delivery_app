import type { UserRole } from "../auth/auth.types.js";

export type OrderViewer = Readonly<{ userId: string; roles: readonly UserRole[] }>;

export type OrderTotals = Readonly<{
  itemsSubtotalMinor: number;
  deliveryFeeMinor: number;
  serviceFeeMinor: number;
  discountMinor: number;
  taxMinor: number;
  tipMinor: number;
  totalMinor: number;
  currency: string;
}>;

export type OrderItemRecord = Readonly<{
  id: string;
  productId: string | null;
  displayName: string;
  quantity: number;
  unitPriceMinor: number;
  lineTotalMinor: number;
  options: unknown;
}>;

export type OrderEventRecord = Readonly<{
  id: string;
  fromStatus: string | null;
  toStatus: string;
  actorUserId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}>;

export type OrderDeliveryRecord = Readonly<{
  assignmentId: string | null;
  status: string | null;
  courier: { id: string; displayName: string | null; phoneE164: string | null; avatarUrl: string | null; vehicleType: string | null; rating: number | null } | null;
  acceptedAt: string | null;
  pickedUpAt: string | null;
  deliveredAt: string | null;
  lastLocation: { latitude: number; longitude: number; recordedAt: string; stale: boolean } | null;
}>;

export type OrderCourierProfileRecord = Readonly<{
  orderId: string;
  orderStatus: string;
  assignment: {
    id: string;
    status: string;
    acceptedAt: string | null;
    pickedUpAt: string | null;
    deliveredAt: string | null;
  } | null;
  courier: {
    userId: string;
    displayName: string | null;
    avatarUrl: string | null;
    ratingAverage: number;
    ratingCount: number;
    verification: { status: string | null; verified: boolean; approvedAt: string | null };
    completedDeliveries: number;
    memberSince: string;
    vehicle: { type: string | null; plate: string | null; model: string | null };
    contact: { phoneE164: string | null; chatAvailable: boolean };
    reviews: {
      average: number;
      count: number;
      items: readonly {
        id: string;
        rating: number;
        comment: string | null;
        authorName: string | null;
        authorAvatarUrl: string | null;
        createdAt: string;
      }[];
    };
    live: {
      active: boolean;
      status: string;
      online: boolean;
      lastSeenAt: string | null;
      location: { latitude: number; longitude: number } | null;
    };
  } | null;
}>;

export type OrderProofRecord = Readonly<{
  id: string;
  type: string;
  storageKey: string | null;
  recipientName: string | null;
  notes: string | null;
  capturedBy: string | null;
  createdAt: string;
}>;

export type OrderIssueStatus = "OPEN" | "UNDER_REVIEW" | "RESOLVED" | "REJECTED";

export type OrderIssueRecord = Readonly<{
  id: string;
  category: string;
  description: string;
  status: OrderIssueStatus;
  priority: string;
  resolution: string | null;
  refundId: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
}>;

export type OrderDetailRecord = Readonly<{
  id: string;
  orderNumber: string;
  status: string;
  kind: string;
  checkoutChannel: "app" | "web_storefront" | "qr_table" | "qr_pickup";
  menuQrCodeId: string | null;
  tableReference: string | null;
  paymentStatus: string;
  paymentMethod: string | null;
  currency: string;
  merchant: { id: string; displayName: string; logoUrl?: string | null };
  totals: OrderTotals;
  items: readonly OrderItemRecord[];
  deliveryAddress: Record<string, unknown>;
  fulfillmentType: "delivery" | "pickup";
  pickupLocation: Readonly<{ id: string; name: string; addressLine: string | null }> | null;
  deliveryInstructions: string | null;
  scheduledFor: string | null;
  deliveryEstimateMinutes: number | null;
  distanceMeters: number | null;
  timeline: readonly OrderEventRecord[];
  delivery: OrderDeliveryRecord;
  proofOfDelivery: readonly OrderProofRecord[];
  issues: readonly OrderIssueRecord[];
  refunds: readonly { id: string; status: string; amountMinor: number; reason: string; createdAt: string }[];
  cancellationReason: string | null;
  /**
   * Operationally relevant customer details for the merchant fulfilling the
   * order, including this merchant's own order history with that customer.
   * Null for customers and couriers viewing the order.
   */
  customer: Readonly<{
    id: string;
    displayName: string | null;
    avatarUrl: string | null;
    phoneE164: string | null;
    ratingAverage: number;
    ratingCount: number;
    orderHistory: Readonly<{
      totalOrders: number;
      completedOrders: number;
      cancelledOrders: number;
      firstOrderAt: string | null;
      lastOrderAt: string | null;
    }>;
    recentOrders: readonly Readonly<{
      id: string;
      orderNumber: string;
      status: string;
      totalMinor: number;
      currency: string;
      createdAt: string;
    }>[];
  }> | null;
  capabilities: Readonly<{
    canCancel: boolean;
    canReview: boolean;
    canRate: boolean;
    canRequestRefund: boolean;
    canReportIssue: boolean;
    canConfirmHandoff: boolean;
    isOwner: boolean;
    isMerchant: boolean;
    isCourier: boolean;
    isAdmin: boolean;
  }>;
  reviews: Readonly<{
    authorRole: "customer" | "merchant" | "courier" | null;
    canReview: boolean;
    pendingTargets: readonly ("customer" | "merchant" | "courier")[];
    submittedTargets: readonly string[];
  }>;
  deliveryCode: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}>;

export type OrderListCounts = Readonly<{ all: number; active: number; past: number; cancelled: number; failed: number }>;

export type OrderSummaryRecord = Readonly<{
  id: string;
  orderNumber: string;
  status: string;
  paymentStatus: string;
  currency: string;
  totalMinor: number;
  merchantName: string;
  itemCount: number;
  deliveryEstimateMinutes: number | null;
  createdAt: string;
  updatedAt: string;
}>;
