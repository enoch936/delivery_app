import assert from "node:assert/strict";
import test from "node:test";
import type { CallHandler, ExecutionContext } from "@nestjs/common";
import { of } from "rxjs";
import type { RuntimeConfig } from "../src/config/runtime-config.js";
import { DiscoveryCacheInvalidationInterceptor } from "../src/common/discovery-cache-invalidation.interceptor.js";
import { DiscoveryService } from "../src/modules/discovery/discovery.service.js";
import type { DiscoveryCacheService } from "../src/redis/discovery-cache.service.js";
import type { RedisService } from "../src/redis/redis.service.js";
import type {
  DiscoveryHomeRecord,
  DiscoveryRepository,
  FavoriteProductRecord,
  MerchantDetailRecord,
  MerchantListInput,
  MerchantSummaryRecord,
  ProductRecord,
  RecentSearchRecord,
  SearchInput,
  SearchProductRecord,
  SearchResultRecord,
  SearchSuggestionRecord,
  ServiceCategoryRecord
} from "../src/modules/discovery/discovery.types.js";

const config: RuntimeConfig = {
  nodeEnv: "test",
  port: 3000,
  corsOrigins: [],
  launchCountryCode: "ET",
  launchCitySlug: "launch-city",
  defaultCurrency: "ETB",
  databaseUrl: undefined,
  authTokenSecret: undefined,
  otpProvider: "disabled",
  otpDevelopmentCode: undefined,
  emailProvider: "disabled",
  otpRequestLimit: 3,
  deliveryFeeMinor: 0n, serviceFeeMinor: 0n, quoteValiditySeconds: 300, accessTokenLifetimeSeconds: 900, refreshTokenLifetimeSeconds: 2592000,   paymentsProvider: "disabled", paymentWebhookSecret: undefined, chapaSecretKey: undefined, chapaWebhookSecret: undefined, chapaBaseUrl: "https://api.chapa.global", stripeSecretKey: undefined, stripeWebhookSecret: undefined, telebirrEnvironment: "test", telebirrBaseUrl: "https://example.test/api", telebirrWebBaseUrl: "https://example.test/pay?", telebirrFabricAppId: undefined, telebirrAppSecret: undefined, telebirrMerchantAppId: undefined, telebirrMerchantCode: undefined, telebirrPrivateKey: undefined, telebirrPublicKey: undefined, telebirrNotifyUrl: "http://localhost:3000/api/v1/payments/webhooks/telebirr", telebirrRedirectUrl: undefined, paymentReturnUrl: undefined, paymentCancelUrl: undefined, courierOfferTimeoutSeconds: 45, dispatchRadiusMeters: 8000, maxPendingOffersPerCourier: 3,
    dispatchHardAssignmentEnabled: true,
    dispatchHardAssignmentRoles: ["admin", "operations"], deliveryProofOtpRequired: true, taxRateBps: 0, mapsProvider: "disabled", pushProvider: "disabled", firebaseServiceAccountJson: undefined, publicApiBaseUrl: "http://localhost:3000", geocodingProvider: "none", mapDefaultStyle: "standard", mapTilesDatabaseUrl: undefined, mapTileServerUrl: "http://localhost:8080", mapTileSet: "ethiopia", mapGlyphsUrl: "http://localhost:8080/fonts/{fontstack}/{range}.pbf", mapSpriteUrl: undefined, mapAttribution: "© OpenStreetMap contributors · © Microsoft / Google building footprints", mapBuildingsSourceLayer: "building", valhallaUrl: undefined, nominatimUrl: "http://localhost:8081", nominatimUserAgent: "delivery-app/1.0 (geospatial)", titilerUrl: "http://localhost:8000", redisUrl: undefined, trackingActiveIntervalSeconds: 5, trackingIdleIntervalSeconds: 20, trackingLocationTtlSeconds: 120, trackingHistoryRetentionDays: 30, routeCacheTtlSeconds: 30, geocodeCacheTtlSeconds: 86400, routeDetourFactor: 1.3, routeAverageSpeedKph: { auto: 25, motorcycle: 30, pedestrian: 5, bicycle: 15 }
};

const category: ServiceCategoryRecord = { id: "cat-1", slug: "grocery", displayName: "Groceries", description: null, sortOrder: 1, merchantCount: 1 };

const merchant: MerchantSummaryRecord = {
  id: "11111111-1111-1111-1111-111111111111",
  slug: "harvest-grocery",
  displayName: "Harvest Grocery",
  description: "Fresh produce",
  logoUrl: null,
  coverImageUrl: null,
  serviceCategorySlugs: ["grocery"],
  primaryLocationName: "Main",
  rating: 4.6,
  ratingCount: 10,
  priceLevel: 1,
  deliveryFeeMinor: 3500,
  minOrderMinor: 5000,
  deliveryRadiusKm: 8,
  etaMinMinutes: 15,
  etaMaxMinutes: 25,
  isFeatured: true,
  tags: ["teff"],
  businessKind: "grocery",
  storefrontEnabled: true,
  storefrontSlug: null,
  isOpen: true,
  isDeliverable: true,
  distanceKm: 1.2,
  todayHours: { closed: false, open: "08:00", close: "21:00" },
  nextOpenAt: null
};

const detail: MerchantDetailRecord = {
  ...merchant,
  openingHours: { default: { open: "08:00", close: "21:00" } },
  weeklyHours: [{ day: "mon", label: "Monday", open: "08:00", close: "21:00", closed: false }],
  addressLine: "Demo address",
  latitude: 9.02,
  longitude: 38.78,
  deliveryUnavailableReason: null,
  policy: { cancellationPolicy: null, refundPolicy: null },
  fulfillment: { supportsPickup: true, pickupInstructions: null, allowsScheduling: true, minScheduleLeadMinutes: 60, maxScheduleDays: 3 },
  pickupLocations: [],
  legalName: "Demo Merchant PLC",
  businessPhone: "+251900000000",
  businessEmail: "demo@example.com",
  websiteUrl: "https://example.com",
  establishedAt: "2024-01-01",
  ownerDisplayName: "Owner",
  owner: { name: "Owner", avatarUrl: null },
  status: "active",
  verificationStatus: "verified",
  isVerified: true,
  completedOrders: 128,
  galleryUrls: []
};

const product: ProductRecord = {
  id: "22222222-2222-2222-2222-222222222222",
  merchantId: merchant.id,
  sku: "TEFF-1KG",
  displayName: "Teff flour 1 kg",
  description: null,
  imageUrl: null,
  images: [],
  basePriceMinor: 42000,
  compareAtPriceMinor: null,
  currency: "ETB",
  isAvailable: true,
  quantityAvailable: 10,
  stockState: "in_stock",
  brand: null,
  attributes: {},
  optionGroups: []
};

const searchProduct: SearchProductRecord = { ...product, merchant: { id: merchant.id, slug: merchant.slug, displayName: merchant.displayName, logoUrl: null, coverImageUrl: null, rating: 4.6 } };

class MemoryDiscoveryRepository implements DiscoveryRepository {
  recent: RecentSearchRecord[] = [];
  favorites = new Set<string>();
  lastBusinessKind: string | null = null;

  async listActiveServiceCategories(): Promise<readonly ServiceCategoryRecord[]> { return [category]; }
  async listCatalogCategories(): Promise<readonly ServiceCategoryRecord[]> { return [category]; }
  async listMerchants(input: MerchantListInput): Promise<{ items: readonly MerchantSummaryRecord[]; total: number }> {
    this.lastBusinessKind = input.businessKind;
    if (input.favoritesUserId && this.favorites.size === 0) return { items: [], total: 0 };
    if (input.businessKind && input.businessKind !== merchant.businessKind) return { items: [], total: 0 };
    return { items: [merchant], total: 1 };
  }
  async getMerchantById(merchantId: string): Promise<MerchantDetailRecord | null> { return merchantId === merchant.id ? detail : null; }
  async getMerchantByStorefrontSlug(storefrontSlug: string): Promise<MerchantDetailRecord | null> { return storefrontSlug === "harvest-grocery" ? detail : null; }
  async getStorefrontById(merchantId: string): Promise<MerchantDetailRecord | null> { return merchantId === merchant.id ? detail : null; }
  async listProducts(input: Readonly<{ merchantId: string }>): Promise<{ items: readonly (ProductRecord & { categoryId: string | null })[]; total: number; categories: readonly { id: string; parentId: string | null; slug: string; displayName: string; description: string | null; imageUrl: string | null; icon: string | null; sortOrder: number; isActive: boolean; productCount: number; children: readonly []; attributeDefinitions: readonly [] }[] }> {
    return input.merchantId === merchant.id
      ? { items: [{ ...product, categoryId: null }], total: 1, categories: [{ id: "pc-1", parentId: null, slug: "staples", displayName: "Staples", description: null, imageUrl: null, icon: null, sortOrder: 1, isActive: true, productCount: 1, children: [], attributeDefinitions: [] }] }
      : { items: [], total: 0, categories: [] };
  }
  async searchSuggestions(input: Readonly<{ query: string }>): Promise<readonly SearchSuggestionRecord[]> {
    if (!input.query.toLowerCase().includes("teff")) return [];
    return [{ type: "product", label: "Teff flour 1 kg", subtitle: "Harvest Grocery", categorySlug: "grocery", targetId: product.id }];
  }
  async browseProducts(input: Readonly<{ query: string | null; categorySlug: string | null; sort: string; limit: number; offset: number }>): Promise<{ items: readonly SearchProductRecord[]; total: number }> {
    let items: SearchProductRecord[] = [searchProduct];
    if (input.query && !searchProduct.displayName.toLowerCase().includes(input.query.toLowerCase())) items = [];
    if (input.categorySlug && input.categorySlug !== "grocery") items = [];
    if (input.sort === "price_desc") items = [...items].sort((a, b) => b.basePriceMinor - a.basePriceMinor);
    if (input.sort === "price_asc") items = [...items].sort((a, b) => a.basePriceMinor - b.basePriceMinor);
    const total = items.length;
    return { items: items.slice(input.offset, input.offset + input.limit), total };
  }
  async search(input: SearchInput): Promise<SearchResultRecord> {
    if (!input.query.toLowerCase().includes("teff")) {
      return { query: input.query, items: [], total: 0, merchants: [], products: [], services: [], suggestions: [] };
    }
    return {
      query: input.query,
      items: [{ type: "product", product: searchProduct, merchant: searchProduct.merchant }],
      total: 1,
      merchants: [],
      products: [searchProduct],
      services: [],
      suggestions: ["Teff flour 1 kg"]
    };
  }
  async getHome(): Promise<DiscoveryHomeRecord> {
    return {
      banners: [], offers: [], categories: [category], featured: [merchant], recommendations: [], popularProducts: [searchProduct],
      recentlyOrdered: [], recentlyOrderedProducts: [], stats: { merchantCount: 1, openNowCount: 1 }
    };
  }
  async listFavorites(): Promise<readonly MerchantSummaryRecord[]> { return this.favorites.has(merchant.id) ? [merchant] : []; }
  async addFavorite(_userId: string, merchantId: string): Promise<boolean> { this.favorites.add(merchantId); return true; }
  async removeFavorite(_userId: string, merchantId: string): Promise<boolean> { return this.favorites.delete(merchantId); }
  async listFavoriteProducts(): Promise<{ items: readonly FavoriteProductRecord[] }> { return { items: [] }; }
  async addProductFavorite(_userId: string, productId: string): Promise<boolean> { return true; }
  async removeProductFavorite(_userId: string, productId: string): Promise<boolean> { return true; }
  async listRecentSearches(): Promise<readonly RecentSearchRecord[]> { return this.recent; }
  async recordRecentSearch(_userId: string, term: string): Promise<void> { this.recent = [{ term, lastSearchedAt: new Date().toISOString() }]; }
  async clearRecentSearches(): Promise<void> { this.recent = []; }
}

test("scopes merchant discovery to the configured launch city slug", async () => {
  const repository = new MemoryDiscoveryRepository();
  const service = new DiscoveryService(repository, config);
  const merchants = await service.listMerchants({});
  assert.equal(merchants.total, 1);
  assert.equal(merchants.items[0]?.slug, "harvest-grocery");
});

test("filters marketplace merchants by the validated business kind", async () => {
  const repository = new MemoryDiscoveryRepository();
  const service = new DiscoveryService(repository, config);
  const result = await service.listMerchants({ businessKind: " grocery " });
  assert.equal(result.items[0]?.businessKind, "grocery");
  assert.equal(repository.lastBusinessKind, "grocery");
  await assert.rejects(() => service.listMerchants({ businessKind: "unknown" }), /Unsupported business type/);
});

test("loads a published storefront by a validated public slug", async () => {
  const service = new DiscoveryService(new MemoryDiscoveryRepository(), config);
  const storefront = await service.getStorefront("harvest-grocery");
  assert.equal(storefront.id, merchant.id);
  // Customers must be able to identify the business representative and trust status.
  assert.equal(storefront.ownerDisplayName, "Owner");
  assert.equal(storefront.owner?.name, "Owner");
  assert.equal(storefront.owner?.avatarUrl, null);
  assert.equal(storefront.status, "active");
  assert.equal(storefront.isVerified, true);
  assert.equal(storefront.completedOrders, 128);
  // Verification paperwork stays private; only the badge is public.
  assert.equal("taxId" in storefront, false);
  assert.equal("registrationNumber" in storefront, false);
  await assert.rejects(() => service.getStorefront("not a slug"), /Invalid storefront URL/);
  await assert.rejects(() => service.getStorefront(merchant.id), /Invalid storefront URL/);
});

test("loads a published storefront by stable ID without launch-city scoping", async () => {
  const service = new DiscoveryService(new MemoryDiscoveryRepository(), config);
  const storefront = await service.getStorefrontById(merchant.id);
  assert.equal(storefront.slug, "harvest-grocery");
  assert.equal(storefront.ownerDisplayName, "Owner");
  assert.equal(storefront.isVerified, true);
});

test("browses products across businesses with optional category and sort", async () => {
  const service = new DiscoveryService(new MemoryDiscoveryRepository(), config);
  const page = await service.browseProducts({ category: "grocery", sort: "price_asc", limit: 20, offset: 0 });
  assert.equal(page.total, 1);
  assert.equal(page.items[0]?.displayName, "Teff flour 1 kg");
  assert.equal(page.items[0]?.merchant.displayName, "Harvest Grocery");

  const empty = await service.browseProducts({ category: "pharmacy", limit: 20, offset: 0 });
  assert.equal(empty.total, 0);
});

test("returns empty search results for blank queries", async () => {
  const service = new DiscoveryService(new MemoryDiscoveryRepository(), config);
  const result = await service.search({ q: "   " });
  assert.deepEqual(result, { query: "", items: [], total: 0, merchants: [], products: [], services: [], suggestions: [] });
});

test("returns typed search sections and suggestions", async () => {
  const service = new DiscoveryService(new MemoryDiscoveryRepository(), config);
  const result = await service.search({ q: "teff", type: "product" });
  assert.equal(result.total, 1);
  assert.equal(result.items[0]?.type, "product");
  assert.equal(result.suggestions[0], "Teff flour 1 kg");
});

test("builds a home feed with categories, featured merchants and popular products", async () => {
  const service = new DiscoveryService(new MemoryDiscoveryRepository(), config);
  const home = await service.home({ userId: null, latitude: 9.02, longitude: 38.78 });
  assert.equal(home.featured[0]?.slug, "harvest-grocery");
  assert.equal(home.popularProducts[0]?.displayName, "Teff flour 1 kg");
  assert.equal(home.stats.openNowCount, 1);
});

test("suggests merchants, products and services for a partial query", async () => {
  const service = new DiscoveryService(new MemoryDiscoveryRepository(), config);
  const suggestions = await service.suggestions({ q: "teff" });
  assert.equal(suggestions.items[0]?.label, "Teff flour 1 kg");
  assert.equal(suggestions.items[0]?.type, "product");
});

test("returns recent terms instead of catalog matches for very short queries", async () => {
  const repository = new MemoryDiscoveryRepository();
  repository.recent = [{ term: "teff", lastSearchedAt: new Date().toISOString() }];
  const service = new DiscoveryService(repository, config);
  const suggestions = await service.suggestions({ q: "t", userId: "user-1" });
  assert.equal(suggestions.items.length, 0);
  assert.deepEqual(suggestions.recent, ["teff"]);
});

test("tracks favorites and recent searches for the signed-in customer", async () => {
  const service = new DiscoveryService(new MemoryDiscoveryRepository(), config);
  await service.addFavorite("user-1", merchant.id);
  assert.equal((await service.listFavorites("user-1")).length, 1);
  await service.recordRecentSearch("user-1", "  teff  ");
  assert.equal((await service.listRecentSearches("user-1"))[0]?.term, "teff");
  await service.clearRecentSearches("user-1");
  assert.equal((await service.listRecentSearches("user-1")).length, 0);
});

test("discovery reads reuse versioned cache entries", async () => {
  const repository = new MemoryDiscoveryRepository();
  let loads = 0;
  const original = repository.listActiveServiceCategories.bind(repository);
  repository.listActiveServiceCategories = async () => {
    loads += 1;
    return original();
  };
  const store = new Map<string, unknown>();
  const redis = {
    getJson: async (key: string) => store.get(key) ?? null,
    setJson: async (key: string, value: unknown) => { store.set(key, value); return true; }
  } as unknown as RedisService;
  const cache = { version: async () => 42 } as unknown as DiscoveryCacheService;
  const service = new DiscoveryService(repository, config, redis, cache);

  await service.listServiceCategories();
  await service.listServiceCategories();

  assert.equal(loads, 1);
  assert.ok([...store.keys()].some((key) => key.startsWith("discovery:v42:")));
});

test("successful merchant and admin writes invalidate discovery reads", async () => {
  let invalidations = 0;
  const cache = { invalidate: async () => { invalidations += 1; } } as unknown as DiscoveryCacheService;
  const interceptor = new DiscoveryCacheInvalidationInterceptor(cache);
  const run = async (method: string, url: string) => {
    const context = {
      switchToHttp: () => ({ getRequest: () => ({ method, originalUrl: url }) })
    } as unknown as ExecutionContext;
    const next = { handle: () => of({ ok: true }) } as CallHandler;
    await new Promise<void>((resolve, reject) => {
      interceptor.intercept(context, next).subscribe({ complete: resolve, error: reject });
    });
  };
  await run("PATCH", "/api/v1/merchant/products/product-1");
  await run("POST", "/api/v1/admin/catalog-categories");
  await run("GET", "/api/v1/discovery/home");
  await run("PATCH", "/api/v1/merchant/orders/order-1/accept");

  assert.equal(invalidations, 3);
});
