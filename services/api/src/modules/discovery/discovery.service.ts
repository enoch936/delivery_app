import { BadRequestException, Inject, Injectable, NotFoundException, Optional, UnauthorizedException } from "@nestjs/common";
import { isBusinessKind, type BusinessKind } from "@delivery-app/domain";
import type { RuntimeConfig } from "../../config/runtime-config.js";
import { DiscoveryCacheService } from "../../redis/discovery-cache.service.js";
import { RedisService } from "../../redis/redis.service.js";
import {
  DISCOVERY_REPOSITORY,
  RUNTIME_CONFIG,
  type BrowseProductsResult,
  type DiscoveryHomeRecord,
  type DiscoveryRepository,
  type MerchantDetailRecord,
  type MerchantListInput,
  type MerchantSort,
  type MerchantSummaryRecord,
  type SearchInput,
  type SearchSuggestionRecord
} from "./discovery.types.js";

const MAX_PAGE_SIZE = 50;
const SORTS: readonly MerchantSort[] = ["recommended", "distance", "rating", "eta", "name"];
const SEARCH_TYPES = ["all", "merchant", "product", "service"] as const;
const READ_CACHE_TTL_SECONDS = 20;

export type MerchantQueryInput = Readonly<{
  categorySlug?: string | undefined;
  businessKind?: string | undefined;
  q?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
  sort?: string | undefined;
  openNow?: boolean | undefined;
  favoritesOnly?: boolean | undefined;
  latitude?: number | undefined;
  longitude?: number | undefined;
  userId?: string | undefined;
}>;

export type SearchQueryInput = Readonly<{
  q: string;
  type?: string | undefined;
  categorySlug?: string | undefined;
  businessKind?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
  sort?: string | undefined;
  openNow?: boolean | undefined;
  favoritesOnly?: boolean | undefined;
  latitude?: number | undefined;
  longitude?: number | undefined;
  userId?: string | undefined;
}>;

@Injectable()
export class DiscoveryService {
  constructor(
    @Inject(DISCOVERY_REPOSITORY) private readonly repository: DiscoveryRepository,
    @Inject(RUNTIME_CONFIG) private readonly config: RuntimeConfig,
    @Optional() private readonly redis: RedisService | null = null,
    @Optional() private readonly cache: DiscoveryCacheService | null = null
  ) {}

  listServiceCategories() {
    return this.cached(
      "discovery:service-categories:v1",
      () => this.repository.listActiveServiceCategories()
    );
  }

  listCatalogCategories(businessKind?: string | undefined) {
    const kind = parseBusinessKind(businessKind);
    return this.cached(
      `discovery:catalog-categories:${kind ?? "all"}`,
      () => this.repository.listCatalogCategories(kind)
    );
  }

  async listMerchants(input: MerchantQueryInput) {
    validateLocation(input.latitude, input.longitude);
    if (input.favoritesOnly && !input.userId) throw new UnauthorizedException("Sign in to view favorites.");
    const params: MerchantListInput = {
      citySlug: this.config.launchCitySlug,
      categorySlug: normalizeSlug(input.categorySlug),
      businessKind: parseBusinessKind(input.businessKind),
      query: normalizeQuery(input.q),
      limit: clampLimit(input.limit),
      offset: clampOffset(input.offset),
      sort: parseSort(input.sort),
      openNow: input.openNow === true,
      featuredOnly: false,
      favoritesUserId: input.favoritesOnly === true ? input.userId ?? null : null,
      recommendationUserId: input.userId ?? null,
      latitude: parseCoordinate(input.latitude, 90),
      longitude: parseCoordinate(input.longitude, 180)
    };
    if (params.favoritesUserId || params.recommendationUserId) {
      return this.repository.listMerchants(params);
    }
    if (params.openNow || params.query || params.categorySlug) {
      return this.repository.listMerchants(params);
    }
    return this.cached(
      `discovery:merchants:${cacheKeyPart(params)}`,
      () => this.repository.listMerchants(params)
    );
  }

  async getMerchant(merchantId: string, latitude?: number | undefined, longitude?: number | undefined) {
    validateLocation(latitude, longitude);
    const params = {
      merchantId,
      citySlug: this.config.launchCitySlug,
      latitude: parseCoordinate(latitude, 90),
      longitude: parseCoordinate(longitude, 180)
    };
    const merchant = await this.cached(
      `discovery:merchant:${cacheKeyPart(params)}`,
      () => this.repository.getMerchantById(params.merchantId, params.citySlug, params.latitude, params.longitude)
    );
    if (!merchant) throw new NotFoundException("Merchant is not available in the current service area.");
    return merchant;
  }

  async getStorefront(storefrontSlug: string, latitude?: number | undefined, longitude?: number | undefined) {
    validateLocation(latitude, longitude);
    const slug = normalizeStorefrontSlug(storefrontSlug);
    const params = {
      slug,
      latitude: parseCoordinate(latitude, 90),
      longitude: parseCoordinate(longitude, 180)
    };
    const merchant = await this.cached(
      `discovery:storefront:${cacheKeyPart(params)}`,
      () => this.repository.getMerchantByStorefrontSlug(params.slug, params.latitude, params.longitude)
    );
    if (!merchant) throw new NotFoundException("Storefront is not available.");
    return merchant;
  }

  async getStorefrontById(merchantId: string, latitude?: number | undefined, longitude?: number | undefined) {
    validateLocation(latitude, longitude);
    const params = {
      merchantId,
      latitude: parseCoordinate(latitude, 90),
      longitude: parseCoordinate(longitude, 180)
    };
    const merchant = await this.cached(
      `discovery:storefront-id:${cacheKeyPart(params)}`,
      () => this.repository.getStorefrontById(params.merchantId, params.latitude, params.longitude)
    );
    if (!merchant) throw new NotFoundException("Storefront is not available.");
    return merchant;
  }

  listProducts(merchantId: string, input: Readonly<{ q?: string | undefined; category?: string | undefined; limit?: number | undefined; offset?: number | undefined }>) {
    const params = {
      merchantId,
      query: normalizeQuery(input.q),
      categorySlug: normalizeSlug(input.category),
      limit: clampLimit(input.limit),
      offset: clampOffset(input.offset)
    };
    return this.cached(
      `discovery:products:${cacheKeyPart(params)}`,
      () => this.repository.listProducts(params)
    );
  }

  async browseProducts(input: Readonly<{
    q?: string | undefined;
    category?: string | undefined;
    businessKind?: string | undefined;
    limit?: number | undefined;
    offset?: number | undefined;
    sort?: string | undefined;
    latitude?: number | undefined;
    longitude?: number | undefined;
  }>): Promise<BrowseProductsResult> {
    validateLocation(input.latitude, input.longitude);
    const sort = parseProductSort(input.sort);
    const params = {
      citySlug: this.config.launchCitySlug,
      query: normalizeQuery(input.q),
      categorySlug: normalizeSlug(input.category),
      businessKind: parseBusinessKind(input.businessKind),
      limit: clampLimit(input.limit),
      offset: clampOffset(input.offset),
      sort,
      latitude: parseCoordinate(input.latitude, 90),
      longitude: parseCoordinate(input.longitude, 180)
    } as const;
    return this.cached(
      `discovery:browse-products:${cacheKeyPart(params)}`,
      () => this.repository.browseProducts(params)
    );
  }

  async search(input: SearchQueryInput) {
    validateLocation(input.latitude, input.longitude);
    const query = normalizeQuery(input.q);
    if (!query) {
      return {
        query: "",
        items: [],
        total: 0,
        merchants: [],
        products: [],
        services: [],
        suggestions: []
      };
    }
    const type = SEARCH_TYPES.includes(input.type as (typeof SEARCH_TYPES)[number])
      ? (input.type as SearchInput["type"])
      : "all";
    if (input.favoritesOnly && !input.userId) throw new UnauthorizedException("Sign in to search your favorites.");
    return this.repository.search({
      citySlug: this.config.launchCitySlug,
      query,
      type,
      categorySlug: normalizeSlug(input.categorySlug),
      businessKind: parseBusinessKind(input.businessKind),
      limit: clampLimit(input.limit),
      offset: clampOffset(input.offset),
      sort: parseSort(input.sort),
      openNow: input.openNow === true,
      favoritesUserId: input.favoritesOnly === true ? input.userId ?? null : null,
      latitude: parseCoordinate(input.latitude, 90),
      longitude: parseCoordinate(input.longitude, 180)
    });
  }

  async suggestions(input: SearchQueryInput & Readonly<{ userId?: string | undefined }>) {
    validateLocation(input.latitude, input.longitude);
    const query = normalizeQuery(input.q);
    const userId = input.userId ?? null;
    const recent = userId ? await this.repository.listRecentSearches(userId, 8) : [];
    if (!query || query.length < 2) {
      return {
        query: query ?? "",
        items: [],
        recent: recent.map((item) => item.term).slice(0, 5)
      };
    }
    const suggestionParams = {
      citySlug: this.config.launchCitySlug,
      query,
      limit: clampLimit(input.limit ?? 8),
      latitude: parseCoordinate(input.latitude, 90),
      longitude: parseCoordinate(input.longitude, 180)
    };
    const items = await this.cached<readonly SearchSuggestionRecord[]>(
      `discovery:suggestions:${cacheKeyPart(suggestionParams)}`,
      () => this.repository.searchSuggestions(suggestionParams)
    );
    const matchingRecent = recent
      .map((item) => item.term)
      .filter((term) => term.toLowerCase().includes(query.toLowerCase()));
    return { query, items, recent: [...new Set([...matchingRecent, ...recent.map((item) => item.term)])].slice(0, 5) };
  }

  async home(input: Readonly<{ userId: string | null; latitude?: number | undefined; longitude?: number | undefined }>) {
    validateLocation(input.latitude, input.longitude);
    const params = {
      citySlug: this.config.launchCitySlug,
      userId: input.userId,
      latitude: parseCoordinate(input.latitude, 90),
      longitude: parseCoordinate(input.longitude, 180)
    };
    return this.cached<DiscoveryHomeRecord>(
      `discovery:home:${cacheKeyPart(params)}`,
      () => this.repository.getHome(params)
    );
  }

  listFavorites(userId: string, latitude?: number | undefined, longitude?: number | undefined) {
    validateLocation(latitude, longitude);
    return this.repository.listFavorites(
      userId,
      this.config.launchCitySlug,
      parseCoordinate(latitude, 90),
      parseCoordinate(longitude, 180)
    );
  }

  addFavorite(userId: string, merchantId: string) {
    return this.repository.addFavorite(userId, merchantId);
  }

  removeFavorite(userId: string, merchantId: string) {
    return this.repository.removeFavorite(userId, merchantId);
  }

  listFavoriteProducts(userId: string, latitude?: number | undefined, longitude?: number | undefined) {
    return this.repository.listFavoriteProducts(userId, this.config.launchCitySlug, latitude ?? null, longitude ?? null);
  }

  addProductFavorite(userId: string, productId: string) {
    return this.repository.addProductFavorite(userId, productId);
  }

  removeProductFavorite(userId: string, productId: string) {
    return this.repository.removeProductFavorite(userId, productId);
  }

  listRecentSearches(userId: string) {
    return this.repository.listRecentSearches(userId, 10);
  }

  recordRecentSearch(userId: string, term: string) {
    const normalized = normalizeQuery(term);
    return normalized ? this.repository.recordRecentSearch(userId, normalized) : Promise.resolve();
  }

  clearRecentSearches(userId: string) {
    return this.repository.clearRecentSearches(userId);
  }

  async enabledCategorySlugs(): Promise<readonly string[]> {
    const categories = await this.repository.listActiveServiceCategories();
    return categories.map((category) => category.slug);
  }

  private async cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    if (!this.redis) return load();
    const version = this.cache ? await this.cache.version() : 0;
    const versionedKey = `discovery:v${version}:${key}`;
    const hit = await this.redis.getJson<T>(versionedKey);
    if (hit !== null) return hit;
    const value = await load();
    void this.redis.setJson(versionedKey, value, READ_CACHE_TTL_SECONDS);
    return value;
  }
}

function cacheKeyPart(value: unknown): string {
  return encodeURIComponent(JSON.stringify(value ?? null));
}

function clampLimit(value: number | undefined): number {
  if (!value || !Number.isFinite(value) || value < 1) return 20;
  return Math.min(Math.floor(value), MAX_PAGE_SIZE);
}

function clampOffset(value: number | undefined): number {
  if (!value || !Number.isFinite(value) || value < 0) return 0;
  return Math.floor(value);
}

function normalizeQuery(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, 120) : null;
}

function normalizeSlug(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(trimmed) ? trimmed : null;
}

function parseBusinessKind(value: string | undefined): BusinessKind | null {
  if (value === undefined || value.trim() === "") return null;
  const normalized = value.trim().toLowerCase();
  if (!isBusinessKind(normalized)) throw new BadRequestException("Unsupported business type.");
  return normalized;
}

function normalizeStorefrontSlug(value: string): string {
  const normalized = value.trim().toLowerCase();
  const isReservedId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(normalized);
  if (normalized.length > 120 || isReservedId || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(normalized)) {
    throw new BadRequestException("Invalid storefront URL.");
  }
  return normalized;
}

function parseSort(value: string | undefined): MerchantSort {
  return SORTS.includes(value as MerchantSort) ? (value as MerchantSort) : "recommended";
}

const PRODUCT_SORTS = ["recommended", "price_asc", "price_desc", "distance", "name"] as const;

function parseProductSort(value: string | undefined): (typeof PRODUCT_SORTS)[number] {
  return PRODUCT_SORTS.includes(value as (typeof PRODUCT_SORTS)[number])
    ? (value as (typeof PRODUCT_SORTS)[number])
    : "recommended";
}

function parseCoordinate(value: number | undefined, limit: number): number | null {
  if (value === undefined || !Number.isFinite(value) || Math.abs(value) > limit) return null;
  return value;
}

function validateLocation(latitude: number | undefined, longitude: number | undefined): void {
  if ((latitude === undefined) !== (longitude === undefined)
    || (latitude !== undefined && parseCoordinate(latitude, 90) === null)
    || (longitude !== undefined && parseCoordinate(longitude, 180) === null)) {
    throw new BadRequestException("Provide both lat and lng as valid coordinates.");
  }
}
