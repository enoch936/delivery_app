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
