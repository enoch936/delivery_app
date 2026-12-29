import type { BusinessKind } from "@delivery-app/domain";

export const DISCOVERY_REPOSITORY = Symbol("DISCOVERY_REPOSITORY");
export const RUNTIME_CONFIG = Symbol("RUNTIME_CONFIG");

export type MerchantSort = "recommended" | "distance" | "rating" | "eta" | "name";

export type ServiceCategoryRecord = Readonly<{
  id: string;
  slug: string;
  displayName: string;
  description?: string | null;
  isPaidExtra?: boolean;
  sortOrder: number;
  merchantCount: number;
}>;

export type MerchantDayHours = Readonly<{ closed: boolean; open: string | null; close: string | null }>;

export type MerchantWeeklyHours = Readonly<{
  day: string;
  label: string;
  open: string | null;
  close: string | null;
  closed: boolean;
}>;

export type MerchantSummaryRecord = Readonly<{
  id: string;
  createdAt?: string;
  slug: string;
  displayName: string;
  description?: string | null;
  logoUrl: string | null;
  coverImageUrl: string | null;
  serviceCategorySlugs: readonly string[];
  primaryLocationName: string | null;
  rating: number;
  ratingCount: number;
  priceLevel: number;
  deliveryFeeMinor: number;
  minOrderMinor: number;
  deliveryRadiusKm: number;
  etaMinMinutes: number;
  etaMaxMinutes: number;
  isFeatured: boolean;
  tags: readonly string[];
  businessKind: string | null;
  storefrontEnabled: boolean;
  storefrontSlug: string | null;
  isOpen: boolean;
  isDeliverable: boolean;
  distanceKm: number | null;
  todayHours: MerchantDayHours | null;
  nextOpenAt: string | null;
}>;

export type MerchantPolicyRecord = Readonly<{
  cancellationPolicy: string | null;
  refundPolicy: string | null;
}>;

export type MerchantFulfillmentRecord = Readonly<{
  supportsPickup: boolean;
  allowsCashAtPickup?: boolean;
  pickupInstructions: string | null;
  allowsScheduling: boolean;
  minScheduleLeadMinutes: number;
  maxScheduleDays: number;
}>;

export type PickupLocationRecord = Readonly<{
  id: string;
  name: string;
  addressLine: string | null;
  latitude: number | null;
  longitude: number | null;
}>;

export type MerchantDetailRecord = MerchantSummaryRecord &
  Readonly<{
    openingHours: Record<string, unknown>;
    weeklyHours: readonly MerchantWeeklyHours[];
    addressLine: string | null;
    latitude: number | null;
    longitude: number | null;
    deliveryUnavailableReason: string | null;
    policy: MerchantPolicyRecord;
    fulfillment: MerchantFulfillmentRecord;
    pickupLocations: readonly PickupLocationRecord[];
    legalName: string | null;
    businessPhone: string | null;
    businessEmail: string | null;
    websiteUrl: string | null;
    establishedAt: string | null;
    ownerDisplayName: string | null;
    /** Resolved organization owner (from the merchant's owner membership), with name and profile photo. */
    owner: Readonly<{ name: string | null; avatarUrl: string | null }> | null;
    /** Merchant operating status (pending/active/suspended/closed). */
    status: string | null;
    verificationStatus: string;
    /** True when an operator has approved at least one business document. */
    isVerified: boolean;
    /** Delivered orders, shown publicly as business history. */
    completedOrders: number;
    galleryUrls: readonly string[];
  }>;

export type ProductOptionRecord = Readonly<{
  id: string;
  sku: string | null;
  displayName: string;
  priceDeltaMinor: number;
  isDefault: boolean;
  isAvailable: boolean;
}>;

export type ProductOptionGroupRecord = Readonly<{
  id: string;
  slug: string;
  displayName: string;
  selectionType: "single" | "multi";
  isRequired: boolean;
  minSelections: number;
  maxSelections: number;
  options: readonly ProductOptionRecord[];
}>;

export type ProductStockState = "in_stock" | "low_stock" | "out_of_stock";

export type CategoryAttributeDefinitionRecord = Readonly<{
  id: string;
  key: string;
  label: string;
  fieldType: "text" | "number" | "boolean" | "select" | "multiselect";
  options: readonly string[];
  isRequired: boolean;
  sortOrder: number;
}>;

export type ProductCategoryRecord = Readonly<{
  id: string;
  parentId: string | null;
  slug: string;
  displayName: string;
  description: string | null;
  imageUrl: string | null;
  icon: string | null;
  sortOrder: number;
  isActive: boolean;
  productCount: number;
  children?: readonly ProductCategoryRecord[];
  attributeDefinitions?: readonly CategoryAttributeDefinitionRecord[];
}>;

export type FavoriteProductRecord = Readonly<{
  id: string;
  merchantId: string;
  merchantName: string;
  displayName: string;
  imageUrl: string | null;
  basePriceMinor: number;
  currency: string;
  isAvailable: boolean;
  quantityAvailable: number | null;
  stockState: ProductStockState;
}>;

export type ProductImageRecord = Readonly<{
  id: string;
  imageUrl: string;
  altText: string | null;
  sortOrder: number;
  isPrimary: boolean;
}>;

export type ProductRecord = Readonly<{
  id: string;
  merchantId: string;
  sku: string | null;
  displayName: string;
  description: string | null;
  imageUrl: string | null;
  images: readonly ProductImageRecord[];
  basePriceMinor: number;
  compareAtPriceMinor: number | null;
  currency: string;
  isAvailable: boolean;
  quantityAvailable: number | null;
  stockState: ProductStockState;
  brand: string | null;
  attributes: Readonly<Record<string, unknown>>;
  optionGroups: readonly ProductOptionGroupRecord[];
}>;

export type SearchProductRecord = ProductRecord &
  Readonly<{
    merchant: Pick<MerchantSummaryRecord, "id" | "slug" | "displayName" | "logoUrl" | "coverImageUrl" | "rating">;
  }>;

export type MerchantCatalogProductRecord = ProductRecord &
  Readonly<{
    categoryId: string | null;
  }>;

export type MerchantCatalogRecord = Readonly<{
  items: readonly MerchantCatalogProductRecord[];
  total: number;
  categories: readonly ProductCategoryRecord[];
}>;

export type SearchHitRecord = Readonly<
  | { type: "merchant"; merchant: MerchantSummaryRecord }
  | { type: "product"; product: SearchProductRecord; merchant: SearchProductRecord["merchant"] }
  | { type: "service"; service: ServiceCategoryRecord }
>;

export type DiscoveryBannerRecord = Readonly<{
  id: string;
  title: string;
  subtitle: string;
  code: string | null;
  ctaLabel: string;
  imageUrl: string | null;
  accentColor: string;
  targetCategorySlug: string | null;
  targetMerchantId: string | null;
}>;

export type RecentlyOrderedRecord = Readonly<{
  orderId: string;
  orderNumber: string;
  orderedAt: string;
  status: string;
  merchant: Pick<MerchantSummaryRecord, "id" | "slug" | "displayName" | "logoUrl" | "coverImageUrl">;
  items: readonly Readonly<{ displayName: string; quantity: number }>[];
}>;

export type DiscoveryOfferRecord = Readonly<{
  id: string;
  code: string;
  displayName: string;
  kind: string;
  value: number;
  currency: string;
  minimumOrderMinor: number;
  maximumDiscountMinor: number | null;
  merchantId: string | null;
}>;

export type DiscoveryHomeRecord = Readonly<{
  banners: readonly DiscoveryBannerRecord[];
  offers: readonly DiscoveryOfferRecord[];
  categories: readonly ServiceCategoryRecord[];
  featured: readonly MerchantSummaryRecord[];
  recommendations: readonly MerchantSummaryRecord[];
  popularProducts: readonly SearchProductRecord[];
  recentlyOrdered: readonly RecentlyOrderedRecord[];
  recentlyOrderedProducts: readonly SearchProductRecord[];
  stats: Readonly<{ merchantCount: number; openNowCount: number }>;
}>;

export type MerchantListInput = Readonly<{
  citySlug: string;
  categorySlug: string | null;
  businessKind: BusinessKind | null;
  query: string | null;
  limit: number;
  offset: number;
  sort: MerchantSort;
  openNow: boolean;
  featuredOnly: boolean;
  favoritesUserId: string | null;
  recommendationUserId: string | null;
  latitude: number | null;
  longitude: number | null;
}>;

export type SearchInput = Readonly<{
  citySlug: string;
  query: string;
  type: "all" | "merchant" | "product" | "service";
  categorySlug: string | null;
  businessKind: BusinessKind | null;
  limit: number;
  offset: number;
  sort: MerchantSort;
  openNow: boolean;
  favoritesUserId: string | null;
  latitude: number | null;
  longitude: number | null;
}>;

export type SearchResultRecord = Readonly<{
  query: string;
  items: readonly SearchHitRecord[];
  total: number;
  merchants: readonly MerchantSummaryRecord[];
  products: readonly SearchProductRecord[];
  services: readonly ServiceCategoryRecord[];
  suggestions: readonly string[];
}>;

export type RecentSearchRecord = Readonly<{ term: string; lastSearchedAt: string }>;

export type SearchSuggestionRecord = Readonly<{
  type: "merchant" | "product" | "service";
  label: string;
  subtitle: string;
  categorySlug: string | null;
  targetId: string;
}>;

export type SearchSuggestionResultRecord = Readonly<{
  query: string;
  items: readonly SearchSuggestionRecord[];
  recent: readonly string[];
}>;

export type BrowseProductsInput = Readonly<{
  citySlug: string;
  query: string | null;
  categorySlug: string | null;
  businessKind: BusinessKind | null;
  limit: number;
  offset: number;
  sort: "recommended" | "price_asc" | "price_desc" | "distance" | "name";
  latitude: number | null;
  longitude: number | null;
}>;

export type BrowseProductsResult = Readonly<{
  items: readonly SearchProductRecord[];
  total: number;
}>;

export interface DiscoveryRepository {
  listActiveServiceCategories(): Promise<readonly ServiceCategoryRecord[]>;
  listCatalogCategories(businessKind?: BusinessKind | null): Promise<readonly ServiceCategoryRecord[]>;
  listMerchants(input: MerchantListInput): Promise<{ items: readonly MerchantSummaryRecord[]; total: number }>;
  getMerchantById(merchantId: string, citySlug: string, latitude: number | null, longitude: number | null): Promise<MerchantDetailRecord | null>;
  getMerchantByStorefrontSlug(storefrontSlug: string, latitude: number | null, longitude: number | null): Promise<MerchantDetailRecord | null>;
  getStorefrontById(merchantId: string, latitude: number | null, longitude: number | null): Promise<MerchantDetailRecord | null>;
  listProducts(input: Readonly<{ merchantId: string; query: string | null; categorySlug: string | null; limit: number; offset: number }>): Promise<MerchantCatalogRecord>;
  browseProducts(input: BrowseProductsInput): Promise<BrowseProductsResult>;
  search(input: SearchInput): Promise<SearchResultRecord>;
  searchSuggestions(input: Readonly<{ citySlug: string; query: string; limit: number; latitude: number | null; longitude: number | null }>): Promise<readonly SearchSuggestionRecord[]>;
  getHome(input: Readonly<{ citySlug: string; userId: string | null; latitude: number | null; longitude: number | null }>): Promise<DiscoveryHomeRecord>;
  listFavorites(userId: string, citySlug: string, latitude: number | null, longitude: number | null): Promise<readonly MerchantSummaryRecord[]>;
  addFavorite(userId: string, merchantId: string): Promise<boolean>;
  removeFavorite(userId: string, merchantId: string): Promise<boolean>;
  listFavoriteProducts(userId: string, citySlug: string, latitude: number | null, longitude: number | null): Promise<{ items: readonly FavoriteProductRecord[] }>;
  addProductFavorite(userId: string, productId: string): Promise<boolean>;
  removeProductFavorite(userId: string, productId: string): Promise<boolean>;
  listRecentSearches(userId: string, limit: number): Promise<readonly RecentSearchRecord[]>;
  recordRecentSearch(userId: string, term: string): Promise<void>;
  clearRecentSearches(userId: string): Promise<void>;
}
