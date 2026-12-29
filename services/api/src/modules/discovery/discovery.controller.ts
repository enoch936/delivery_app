import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import { IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, Length, Matches, Max, Min } from "class-validator";
import { requireUser } from "../../common/auth-context.js";
import { RateLimit, RateLimitGuard } from "../../common/rate-limit.guard.js";
import { BUSINESS_KINDS } from "@delivery-app/domain";
import { OptionalSessionGuard, SessionGuard, type AuthenticatedRequest } from "../auth/session.guard.js";
import { DiscoveryService } from "./discovery.service.js";

const SORTS = ["recommended", "distance", "rating", "eta", "name"] as const;
const SEARCH_TYPES = ["all", "merchant", "product", "service"] as const;

class LocationQuery {
  @IsOptional() @Type(() => Number) @IsNumber() @Min(-90) @Max(90)
  lat?: number;

  @IsOptional() @Type(() => Number) @IsNumber() @Min(-180) @Max(180)
  lng?: number;
}

class PaginationQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50)
  limit?: number;

  @IsOptional() @Type(() => Number) @IsInt() @Min(0)
  offset?: number;
}

class DiscoveryQuery extends PaginationQuery {
  @IsOptional() @IsString()
  category?: string;

  @IsOptional() @IsIn([...BUSINESS_KINDS])
  businessKind?: (typeof BUSINESS_KINDS)[number];

  @IsOptional() @IsString()
  q?: string;

  @IsOptional() @IsIn(SORTS)
  sort?: (typeof SORTS)[number];

  @IsOptional() @Transform(({ value }) => value === true || value === "true")
  @IsBoolean()
  openNow?: boolean;

  @IsOptional() @Transform(({ value }) => value === true || value === "true")
  @IsBoolean()
  favorites?: boolean;
}

class MerchantListQuery extends DiscoveryQuery implements LocationQuery {
  @IsOptional() @Type(() => Number) @IsNumber() @Min(-90) @Max(90)
  lat?: number;

  @IsOptional() @Type(() => Number) @IsNumber() @Min(-180) @Max(180)
  lng?: number;
}

class SearchQuery extends PaginationQuery implements LocationQuery {
  @IsString() @Length(1, 120)
  q!: string;

  @IsOptional() @IsIn(SEARCH_TYPES)
  type?: (typeof SEARCH_TYPES)[number];

  @IsOptional() @IsString()
  category?: string;

  @IsOptional() @IsIn([...BUSINESS_KINDS])
  businessKind?: (typeof BUSINESS_KINDS)[number];

  @IsOptional() @IsIn(SORTS)
  sort?: (typeof SORTS)[number];

  @IsOptional() @Transform(({ value }) => value === true || value === "true")
  @IsBoolean()
  openNow?: boolean;

  @IsOptional() @Transform(({ value }) => value === true || value === "true")
  @IsBoolean()
  favorites?: boolean;

  @IsOptional() @Type(() => Number) @IsNumber() @Min(-90) @Max(90)
  lat?: number;

  @IsOptional() @Type(() => Number) @IsNumber() @Min(-180) @Max(180)
  lng?: number;
}

class SearchSuggestionQuery {
  @IsOptional() @IsString() @Length(0, 120)
  q?: string;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(20)
  limit?: number;

  @IsOptional() @Type(() => Number) @IsNumber() @Min(-90) @Max(90)
  lat?: number;

  @IsOptional() @Type(() => Number) @IsNumber() @Min(-180) @Max(180)
  lng?: number;
}

class RecentSearchDto {
  @IsString() @Length(1, 120) @Matches(/\S/)
  term!: string;
}

class ProductListQuery extends MerchantListQuery {}

const PRODUCT_SORTS = ["recommended", "price_asc", "price_desc", "distance", "name"] as const;

class BrowseProductsQuery extends PaginationQuery implements LocationQuery {
  @IsOptional() @IsString()
  q?: string;

  @IsOptional() @IsString()
  category?: string;

  @IsOptional() @IsIn([...BUSINESS_KINDS])
  businessKind?: (typeof BUSINESS_KINDS)[number];

  @IsOptional() @IsIn(PRODUCT_SORTS)
  sort?: (typeof PRODUCT_SORTS)[number];

  @IsOptional() @Type(() => Number) @IsNumber() @Min(-90) @Max(90)
  lat?: number;

  @IsOptional() @Type(() => Number) @IsNumber() @Min(-180) @Max(180)
  lng?: number;
}

@ApiTags("discovery")
@UseGuards(RateLimitGuard)
@Controller("v1")
export class DiscoveryController {
  constructor(private readonly discoveryService: DiscoveryService) {}

  @Get("service-categories")
  @ApiOkResponse({ description: "Active service categories for the launch market." })
  async serviceCategories() {
    const items = await this.discoveryService.listServiceCategories();
    return { items };
  }

  @Get("catalog-categories")
  @ApiOkResponse({ description: "Global catalog categories for cross-business discovery." })
  async catalogCategories(@Query() query: DiscoveryQuery) {
    const items = await this.discoveryService.listCatalogCategories(query.businessKind);
    return { items };
  }

  @RateLimit({ points: 120, durationSeconds: 60 })
  @Get("discovery/home")
  @UseGuards(OptionalSessionGuard)
  @ApiOkResponse({ description: "Personalized home feed with banners, categories, featured merchants and recommendations." })
  home(@Req() request: AuthenticatedRequest, @Query() query: LocationQuery) {
    return this.discoveryService.home({
      userId: request.authSession?.user.id ?? null,
      latitude: query.lat,
      longitude: query.lng
    });
  }

  @RateLimit({ points: 120, durationSeconds: 60 })
  @Get("merchants")
  @UseGuards(OptionalSessionGuard)
  @ApiOkResponse({ description: "Merchants available in the configured launch city." })
  async merchants(@Req() request: AuthenticatedRequest, @Query() query: MerchantListQuery) {
    return this.discoveryService.listMerchants({
      categorySlug: query.category,
      businessKind: query.businessKind,
      q: query.q,
      limit: query.limit,
      offset: query.offset,
      sort: query.sort,
      openNow: query.openNow,
      favoritesOnly: query.favorites,
      latitude: query.lat,
      longitude: query.lng,
      userId: request.authSession?.user.id
    });
  }

  @RateLimit({ points: 90, durationSeconds: 60 })
  @Get("merchants/:merchantId")
  @ApiOkResponse({ description: "Merchant storefront details." })
  merchant(@Param("merchantId", ParseUUIDPipe) merchantId: string, @Query() query: LocationQuery) {
    return this.discoveryService.getMerchant(merchantId, query.lat, query.lng);
  }

  @RateLimit({ points: 60, durationSeconds: 60 })
  @Get("storefronts/:storefrontSlug")
  @ApiOkResponse({ description: "Published merchant storefront by its public URL slug." })
  storefront(@Param("storefrontSlug") storefrontSlug: string, @Query() query: LocationQuery) {
    return this.discoveryService.getStorefront(storefrontSlug, query.lat, query.lng);
  }

  @RateLimit({ points: 60, durationSeconds: 60 })
  @Get("storefronts/id/:merchantId")
  @ApiOkResponse({ description: "Published merchant storefront by its stable merchant ID." })
  storefrontById(@Param("merchantId", ParseUUIDPipe) merchantId: string, @Query() query: LocationQuery) {
    return this.discoveryService.getStorefrontById(merchantId, query.lat, query.lng);
  }

  @RateLimit({ points: 60, durationSeconds: 60 })
  @Get("storefronts/:storefrontSlug/products")
  @ApiOkResponse({ description: "Published products and services for a merchant storefront." })
  async storefrontProducts(@Param("storefrontSlug") storefrontSlug: string, @Query() query: ProductListQuery) {
    const merchant = await this.discoveryService.getStorefront(storefrontSlug, query.lat, query.lng);
    return this.discoveryService.listProducts(merchant.id, { q: query.q, category: query.category, limit: query.limit, offset: query.offset });
  }

  @RateLimit({ points: 60, durationSeconds: 60 })
  @Get("storefronts/id/:merchantId/products")
  @ApiOkResponse({ description: "Published catalog for a merchant storefront identified by its stable ID." })
  async storefrontProductsById(@Param("merchantId", ParseUUIDPipe) merchantId: string, @Query() query: ProductListQuery) {
    const merchant = await this.discoveryService.getStorefrontById(merchantId, query.lat, query.lng);
    return this.discoveryService.listProducts(merchant.id, { q: query.q, category: query.category, limit: query.limit, offset: query.offset });
  }

  @RateLimit({ points: 120, durationSeconds: 60 })
  @Get("discovery/products")
  @UseGuards(OptionalSessionGuard)
  @ApiOkResponse({ description: "Browse products across businesses in the launch city." })
  browseProducts(@Req() request: AuthenticatedRequest, @Query() query: BrowseProductsQuery) {
    void request;
    return this.discoveryService.browseProducts({
      q: query.q,
      category: query.category,
      businessKind: query.businessKind,
      limit: query.limit,
      offset: query.offset,
      sort: query.sort,
      latitude: query.lat,
      longitude: query.lng
    });
  }

  @RateLimit({ points: 90, durationSeconds: 60 })
  @Get("merchants/:merchantId/products")
  @ApiOkResponse({ description: "Products offered by a merchant." })
  async products(@Param("merchantId", ParseUUIDPipe) merchantId: string, @Query() query: ProductListQuery) {
    await this.discoveryService.getMerchant(merchantId, query.lat, query.lng);
    return this.discoveryService.listProducts(merchantId, { q: query.q, category: query.category, limit: query.limit, offset: query.offset });
  }

  @RateLimit({ points: 90, durationSeconds: 60 })
  @Get("search")
  @UseGuards(OptionalSessionGuard)
  @ApiOkResponse({ description: "Search merchants, products and services in the launch city." })
  search(@Req() request: AuthenticatedRequest, @Query() query: SearchQuery) {
    return this.discoveryService.search({
      q: query.q,
      type: query.type,
      categorySlug: query.category,
      businessKind: query.businessKind,
      limit: query.limit,
      offset: query.offset,
      sort: query.sort,
      openNow: query.openNow,
      favoritesOnly: query.favorites,
      latitude: query.lat,
      longitude: query.lng,
      userId: request.authSession?.user.id
    });
  }

  @RateLimit({ points: 180, durationSeconds: 60 })
  @Get("search/suggestions")
  @UseGuards(OptionalSessionGuard)
  @ApiOkResponse({ description: "Typeahead suggestions across merchants, products and services, plus recent terms." })
  suggestions(@Req() request: AuthenticatedRequest, @Query() query: SearchSuggestionQuery) {
    return this.discoveryService.suggestions({
      q: query.q ?? "",
      limit: query.limit,
      latitude: query.lat,
      longitude: query.lng,
      userId: request.authSession?.user.id
    });
  }

  @Get("search/recent")
  @ApiBearerAuth()
  @UseGuards(SessionGuard)
  async recentSearches(@Req() request: AuthenticatedRequest) {
    return { items: await this.discoveryService.listRecentSearches(requireUser(request).id) };
  }

  @Post("search/recent")
  @ApiBearerAuth()
  @UseGuards(SessionGuard)
  @HttpCode(HttpStatus.OK)
  async recordRecentSearch(@Req() request: AuthenticatedRequest, @Body() body: RecentSearchDto) {
    await this.discoveryService.recordRecentSearch(requireUser(request).id, body.term);
    return { recorded: true };
  }

  @Delete("search/recent")
  @ApiBearerAuth()
  @UseGuards(SessionGuard)
  async clearRecentSearches(@Req() request: AuthenticatedRequest) {
    await this.discoveryService.clearRecentSearches(requireUser(request).id);
    return { cleared: true };
  }

  @Get("favorites")
  @ApiBearerAuth()
  @UseGuards(SessionGuard)
  async favorites(@Req() request: AuthenticatedRequest, @Query() query: LocationQuery) {
    return { items: await this.discoveryService.listFavorites(requireUser(request).id, query.lat, query.lng) };
  }

  @Post("favorites/:merchantId")
  @ApiBearerAuth()
  @UseGuards(SessionGuard)
  @HttpCode(HttpStatus.OK)
  async addFavorite(@Req() request: AuthenticatedRequest, @Param("merchantId", ParseUUIDPipe) merchantId: string) {
    await this.discoveryService.getMerchant(merchantId);
    await this.discoveryService.addFavorite(requireUser(request).id, merchantId);
    return { favorite: true };
  }

  @Delete("favorites/:merchantId")
  @ApiBearerAuth()
  @UseGuards(SessionGuard)
  async removeFavorite(@Req() request: AuthenticatedRequest, @Param("merchantId", ParseUUIDPipe) merchantId: string) {
    const favorite = await this.discoveryService.removeFavorite(requireUser(request).id, merchantId);
    return { favorite, removed: favorite };
  }

  @Get("favorites/products")
  @ApiBearerAuth()
  @UseGuards(SessionGuard)
  @ApiOkResponse({ description: "Products the customer marked as favorites." })
  async favoriteProducts(@Req() request: AuthenticatedRequest, @Query() query: LocationQuery) {
    const items = await this.discoveryService.listFavoriteProducts(requireUser(request).id, query.lat, query.lng);
    return { items };
  }

  @Post("favorites/products/:productId")
  @ApiBearerAuth()
  @UseGuards(SessionGuard)
  @HttpCode(HttpStatus.OK)
  async addProductFavorite(@Req() request: AuthenticatedRequest, @Param("productId", ParseUUIDPipe) productId: string) {
    const favorite = await this.discoveryService.addProductFavorite(requireUser(request).id, productId);
    return { favorite, added: favorite };
  }

  @Delete("favorites/products/:productId")
  @ApiBearerAuth()
  @UseGuards(SessionGuard)
  async removeProductFavorite(@Req() request: AuthenticatedRequest, @Param("productId", ParseUUIDPipe) productId: string) {
    const favorite = await this.discoveryService.removeProductFavorite(requireUser(request).id, productId);
    return { favorite, removed: favorite };
  }
}
