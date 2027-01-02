export type MerchantLocation = {
  id: string; name: string; addressLine: string; latitude: number | null; longitude: number | null;
  openingHours: Record<string, unknown>; isActive: boolean;
};

export type MerchantMe = {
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

export type MerchantMember = { userId: string; phoneE164: string; email: string | null; displayName: string | null; role: string; permissions: string[]; isActive: boolean; activeSessions: number; joinedAt: string };
export type StaffInvitation = { id: string; phoneE164: string; role: string; permissions: string[]; expiresAt: string; invitedByName: string | null };
export type FulfillmentSettings = {
  supportsDelivery: boolean; supportsPickup: boolean; allowsScheduling: boolean; pickupInstructions: string | null;
  minScheduleLeadMinutes: number; maxScheduleDays: number; acceptingOrders: boolean; availabilityNote: string | null; allowsCashAtPickup: boolean;
};
export type MerchantClosure = { id: string; locationId: string | null; locationName: string | null; startsAt: string; endsAt: string; reason: string | null; createdAt: string };
export type NotificationPreferences = { pushEnabled: boolean; smsEnabled: boolean; emailEnabled: boolean; orderUpdates: boolean; promotions: boolean; securityAlerts: boolean };
export type SupportTicket = { id: string; ticketNumber?: string; subject: string; description?: string | null; category: string; subcategory?: string | null; status: string; priority: string; orderNumber: string | null; orderId?: string | null; messageCount: number; createdAt: string; updatedAt: string; lastMessageAt?: string | null; lastMessagePreview?: string | null; rating?: number | null; resolutionNote?: string | null; canReopen?: boolean; canRate?: boolean };
export type SupportAttachment = { id: string; messageId: string; fileName: string; contentType: string; sizeBytes: number; url: string; createdAt: string };
export type SupportEvent = { id: string; type: string; fromStatus?: string | null; toStatus?: string | null; note?: string | null; createdAt: string };
export type SupportTicketDetail = SupportTicket & {
  requesterName: string | null; requesterPhone: string | null; assigneeName?: string | null;
  messages: Array<{ id: string; senderUserId: string; body: string; isInternal?: boolean; attachments?: SupportAttachment[]; createdAt: string }>;
  events?: SupportEvent[];
};
export const MERCHANT_PERMISSIONS = [
  "orders:manage", "catalog:manage", "settings:manage", "staff:manage",
  "finance:view", "communication:manage", "social:manage", "support:manage", "audit:view"
] as const;

export function defaultPermissions(role: "manager" | "staff"): string[] {
  return role === "manager"
    ? ["orders:manage", "catalog:manage", "settings:manage", "finance:view", "communication:manage", "social:manage", "support:manage", "audit:view"]
    : ["orders:manage", "communication:manage"];
}
export type UserSession = { id: string; userAgent: string | null; isCurrent: boolean; createdAt: string; expiresAt: string };
export type AuditEntry = { id: string; actorUserId: string; actorName: string | null; action: string; entityType: string; entityId: string | null; metadata: Record<string, unknown>; createdAt: string };

export type MerchantOverview = {
  todayOrders: number;
  revenueTodayMinor: number;
  averagePrepMinutes: number;
  acceptanceRate: number;
  rating: { average: number; count: number };
  ordersPerHour: Array<{ hour: number; orders: number }>;
  todos: Array<{ id: string; label: string; detail: string; tab: string; tone: "warn" | "info" | "ok" }>;
};

export type MerchantOrder = {
  id: string; orderNumber: string; status: string; paymentStatus: string; totalMinor: number; currency: string;
  deliveryAddress: string | null; itemCount: number; deliveryEstimateMinutes: number | null; createdAt: string;
  fulfillmentType: "delivery" | "pickup"; orderType: "delivery" | "pickup" | "table";
  pickupLocationId: string | null; pickupLocationName: string | null; checkoutChannel?: string;
  tableReference?: string | null; menuQrCodeId?: string | null;
  customerName?: string | null; customerPhone?: string | null; customerAvatarUrl?: string | null;
  previewItems: Array<{
    name: string;
    quantity: number;
    imageUrl: string | null;
    options?: Array<{ displayName: string; priceDeltaMinor: number }>;
  }>;
};

export type OrderEventRecord = { id: string; fromStatus: string | null; toStatus: string; actorUserId: string | null; metadata: Record<string, unknown>; createdAt: string };

export type AvailableCourier = {
  courierId: string; displayName: string | null; vehicleType: string | null;
  rating: number; completedDeliveries: number; distanceToPickupMeters: number; estimatedPickupMinutes: number;
};

export type CourierSelection = {
  orderStatus: string;
  items: AvailableCourier[];
  pendingRequest: { courierId: string; displayName: string | null; expiresAt: string } | null;
};

export type MerchantOrderDetail = {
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

export type MenuCategory = { id: string; parentId: string | null; slug: string; displayName: string; description: string | null; imageUrl: string | null; icon: string | null; sortOrder: number; isActive: boolean; attributeDefinitions?: Array<{ id: string; key: string; label: string; fieldType: string; options: string[]; isRequired: boolean; sortOrder: number }> };
export type MenuProductImage = { id: string; imageUrl: string; altText: string | null; sortOrder: number; isPrimary: boolean };
export type MenuProduct = {
  id: string; categoryId: string | null; sku: string | null; displayName: string; description: string | null;
  imageUrl: string | null; basePriceMinor: number; compareAtPriceMinor?: number | null; currency: string; isAvailable: boolean; quantityAvailable: number; prepMinutes: number; archivedAt: string | null;
  brand?: string | null; attributes?: Record<string, unknown>; images?: MenuProductImage[];
};

export type MenuResponse = {
  categories: MenuCategory[];
  products: MenuProduct[];
};

export type MerchantOption = { id: string; displayName: string; description?: string | null; priceDeltaMinor: number; isPaidExtra: boolean; isDefault: boolean; isAvailable: boolean; sortOrder: number };
export type MerchantOptionGroup = { id: string; displayName: string; description?: string | null; selectionType: string; isRequired: boolean; minSelections: number; maxSelections: number; templateId?: string | null; templateGroupIndex?: number | null; options: MerchantOption[] };
export type MerchantOptionTemplate = { id: string; displayName: string; description: string | null; groups: Array<Omit<MerchantOptionGroup, "id" | "options"> & { options: Array<Omit<MerchantOption, "id" | "sortOrder" | "isAvailable">> }> };


export type MerchantDocument = {
  id: string; merchantId: string; documentType: string; storageKey: string; status: string;
  reviewNotes: string | null; reviewedAt: string | null; createdAt: string;
};

export type ReviewTarget = {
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

export type OrderReviewContext = {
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

export type ChatMember = {
  userId: string;
  role: string;
  displayName: string | null;
  phoneE164: string | null;
  avatarUrl: string | null;
  ratingAverage: number;
  ratingCount: number;
};

export type ChatProfile = {
  id: string;
  name: string | null;
  avatarUrl: string | null;
  ratingAverage: number;
  ratingCount: number;
};

export type ChatContext = {
  orderNumber: string;
  status: string;
  merchant: ChatProfile;
  customer: ChatProfile;
  courier: ChatProfile | null;
};

export type Conversation = {
  id: string;
  orderId: string | null;
  members: ChatMember[];
  context: ChatContext | null;
};

export type ChatAttachment = {
  id?: string;
  storageKey: string;
  contentType: string;
  sizeBytes: number;
  fileName?: string | null;
};

export type ChatMessage = {
  id: string;
  senderUserId: string;
  body: string;
  attachments?: ChatAttachment[];
  status?: "sending" | "sent" | "delivered" | "read";
  createdAt: string;
};

export const MERCHANT_DOCUMENT_TYPES = ["business_registration", "tax_identification", "trading_license", "operating_permit", "insurance", "profile_photo"];
export const BULK_IMPORT_PLACEHOLDER = '[{"displayName":"Tibs","basePriceMinor":24000,"currency":"ETB","initialStock":5}]';
