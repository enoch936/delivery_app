import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import { Pool } from "pg";
import type { BusinessKind } from "@delivery-app/domain";
import { readRuntimeConfig } from "../../config/runtime-config.js";
import { haversineMeters } from "../../geo/distance.js";
import type {
  BrowseProductsInput,
  BrowseProductsResult,
  CategoryAttributeDefinitionRecord,
  DiscoveryBannerRecord,
  DiscoveryHomeRecord,
  DiscoveryOfferRecord,
  DiscoveryRepository,
  FavoriteProductRecord,
  MerchantCatalogProductRecord,
  MerchantCatalogRecord,
  MerchantDayHours,
  MerchantDetailRecord,
  MerchantListInput,
  MerchantSort,
  MerchantSummaryRecord,
  MerchantWeeklyHours,
  ProductCategoryRecord,
  ProductImageRecord,
  ProductOptionGroupRecord,
  ProductOptionRecord,
  ProductRecord,
  ProductStockState,
  RecentlyOrderedRecord,
  RecentSearchRecord,
  SearchInput,
  SearchProductRecord,
  SearchResultRecord,
  SearchSuggestionRecord,
  ServiceCategoryRecord
} from "./discovery.types.js";

function publicMerchantEligibility(alias: string): string {
  return `${alias}.status = 'active' AND ${alias}.storefront_enabled = true
    AND (${alias}.business_kind <> 'pharmacy' OR EXISTS (
      SELECT 1 FROM merchant_documents approved_permit
      WHERE approved_permit.merchant_id = ${alias}.id
        AND approved_permit.document_type = 'operating_permit'
        AND approved_permit.status = 'approved'
    ))`;
}

@Injectable()
export class PostgresDiscoveryRepository implements DiscoveryRepository {
  private pool: Pool | null = null;

  private getPool(): Pool {
    if (this.pool) return this.pool;
    const databaseUrl = readRuntimeConfig().databaseUrl;
    if (!databaseUrl) throw new ServiceUnavailableException("Catalog storage is not configured.");
    this.pool = new Pool({ connectionString: databaseUrl, application_name: "delivery_app_api" });
    return this.pool;
  }

  async listActiveServiceCategories(): Promise<readonly ServiceCategoryRecord[]> {
    const result = await this.getPool().query<CategoryRow>(
      `SELECT sc.id, sc.slug, sc.display_name, sc.description, sc.sort_order,
              (SELECT count(DISTINCT msc.merchant_id)
                 FROM merchant_service_categories msc
                 JOIN merchants m ON m.id = msc.merchant_id AND ${publicMerchantEligibility("m")}
                WHERE msc.service_category_id = sc.id)::int AS merchant_count
         FROM service_categories sc
        WHERE sc.is_active = true
        ORDER BY sc.sort_order ASC, sc.display_name ASC`
    );
    return result.rows.map(mapCategory);
  }

  async listCatalogCategories(businessKind?: BusinessKind | null): Promise<readonly ServiceCategoryRecord[]> {
    const params: unknown[] = [];
    const kindFilter = businessKind ? (params.push(businessKind), `AND ($1 = ANY(cc.business_kinds) OR cardinality(cc.business_kinds) = 0)`) : "";
    try {
      const result = await this.getPool().query<CategoryRow>(
        `SELECT cc.id, cc.slug, cc.display_name, cc.description, cc.sort_order,
                (SELECT count(DISTINCT p.merchant_id)
                   FROM product_categories pc
                   JOIN products p ON p.category_id = pc.id AND p.is_available = true AND p.archived_at IS NULL
                   JOIN merchants m ON m.id = p.merchant_id AND ${publicMerchantEligibility("m")}
                  WHERE pc.catalog_category_id = cc.id)::int AS merchant_count
           FROM catalog_categories cc
          WHERE cc.is_active = true ${kindFilter}
          ORDER BY cc.sort_order ASC, cc.display_name ASC`,
        params
      );
      return result.rows.map(mapCategory);
    } catch {
      return this.listActiveServiceCategories();
    }
  }

  async listMerchants(input: MerchantListInput): Promise<{ items: readonly MerchantSummaryRecord[]; total: number }> {
    const params: unknown[] = [input.citySlug];
    const filters = [
      publicMerchantEligibility("m"),
      `NOT EXISTS (
        SELECT 1 FROM merchant_closures mc
        WHERE mc.merchant_id = m.id AND now() >= mc.starts_at AND now() < mc.ends_at
          AND (mc.location_id IS NULL OR mc.location_id = ml.id)
      )`
    ];

    if (input.categorySlug) {
      params.push(input.categorySlug);
      filters.push(`EXISTS (
        SELECT 1 FROM merchant_service_categories msc
        JOIN service_categories sc ON sc.id = msc.service_category_id
        WHERE msc.merchant_id = m.id AND sc.slug = $${params.length} AND sc.is_active = true
      )`);
    }
    if (input.businessKind) {
      params.push(input.businessKind);
      filters.push(`m.business_kind = $${params.length}`);
    }
    let rankExpression: string | null = null;
    let affinityExpression: string | null = null;
    if (input.query) {
      params.push(`%${escapeLike(input.query)}%`);
      const index = params.length;
      filters.push(`(m.display_name ILIKE $${index} OR m.description ILIKE $${index}
        OR m.tags::text ILIKE $${index}
        OR EXISTS (SELECT 1 FROM products p WHERE p.merchant_id = m.id AND p.display_name ILIKE $${index}))`);
    }
    if (input.openNow) filters.push("discovery_is_open(ml.opening_hours) = true");
    if (input.featuredOnly) filters.push("m.is_featured = true");
    if (input.favoritesUserId) {
      params.push(input.favoritesUserId);
      filters.push(`EXISTS (
        SELECT 1 FROM favorites f
        WHERE f.user_id = $${params.length} AND f.merchant_id = m.id AND f.product_id IS NULL
      )`);
    }
    if (input.latitude !== null && input.longitude !== null) {
      params.push(input.longitude, input.latitude);
      filters.push(`discovery_location_available(ml.location, ml.service_zone_id, m.delivery_radius_km, $${params.length}, $${params.length - 1})`);
    }

    const from = `FROM merchants m
      JOIN LATERAL (
        SELECT ml.* FROM merchant_locations ml
        JOIN cities c ON c.id = ml.city_id
        WHERE ml.merchant_id = m.id AND ml.is_active = true AND c.slug = $1 AND c.is_active = true
        ORDER BY ${this.branchOrder(input.latitude, input.longitude)} LIMIT 1
      ) ml ON true
      WHERE ${filters.join(" AND ")}`;
    const count = await this.getPool().query<{ count: string }>(`SELECT count(*)::text AS count ${from}`, params);

    // Ranking and personalisation parameters are only referenced by the page
    // query, so they are bound after the count query has run.
    if (input.sort === "recommended" && input.query) {
      params.push(input.query);
      rankExpression = `GREATEST(similarity(m.display_name, $${params.length}), similarity(COALESCE(m.description, ''), $${params.length}) * 0.6)`;
    }
    if (input.sort === "recommended" && input.recommendationUserId) {
      params.push(input.recommendationUserId);
      affinityExpression = `(SELECT count(*) FROM orders o
        WHERE o.user_id = $${params.length} AND o.merchant_id = m.id
          AND o.status NOT IN ('CANCELLED', 'REFUNDED') AND o.created_at > now() - interval '180 days')`;
    }

    const distance = this.distanceExpression(params, input.latitude, input.longitude, "ml");
    const eta = `discovery_eta(${distance}, m.eta_min_minutes, m.eta_max_minutes)`;
    const boost = input.sort === "recommended"
      ? `${affinityExpression ? `(${affinityExpression}) DESC, ` : ""}${rankExpression ? `${rankExpression} DESC, ` : ""}`
      : "";
    const limitIndex = params.push(input.limit);
    const offsetIndex = params.push(input.offset);
    const result = await this.getPool().query<MerchantRow>(
      `SELECT m.id, m.slug, m.display_name, m.description, m.logo_url, m.cover_image_url, m.created_at,
              m.rating, m.rating_count, m.price_level, m.delivery_fee_minor, m.min_order_minor,
              m.delivery_radius_km, (${eta})[1] AS eta_min_minutes, (${eta})[2] AS eta_max_minutes,
              m.is_featured, m.tags, m.business_kind, m.storefront_enabled, m.storefront_slug,
              m.supports_pickup, m.allows_scheduling, m.accepting_orders,
              ml.name AS location_name, ml.address_line, ml.opening_hours,
              ST_Y(ml.location) AS latitude, ST_X(ml.location) AS longitude,
              discovery_is_open(ml.opening_hours) AS is_open,
              discovery_today_hours(ml.opening_hours) AS today_hours,
              CASE WHEN discovery_is_open(ml.opening_hours) THEN NULL ELSE discovery_next_open(ml.opening_hours) END AS next_open_at,
              true AS is_deliverable,
              ${distance} AS distance_km
       ${from}
       ORDER BY ${boost}${orderBy(input.sort)}
       LIMIT $${limitIndex} OFFSET $${offsetIndex}`,
      params
    );
    const items = await this.attachCategorySlugs(result.rows, input.latitude === null || input.longitude === null
      ? undefined
      : { latitude: input.latitude, longitude: input.longitude });
    return { items, total: Number(count.rows[0]?.count ?? "0") };
  }

  getMerchantById(merchantId: string, citySlug: string, latitude: number | null, longitude: number | null): Promise<MerchantDetailRecord | null> {
    return this.loadMerchantDetail({ identity: merchantId, citySlug, latitude, longitude, bySlug: false });
  }

  getMerchantByStorefrontSlug(storefrontSlug: string, latitude: number | null, longitude: number | null): Promise<MerchantDetailRecord | null> {
    return this.loadMerchantDetail({ identity: storefrontSlug, citySlug: null, latitude, longitude, bySlug: true });
  }

  getStorefrontById(merchantId: string, latitude: number | null, longitude: number | null): Promise<MerchantDetailRecord | null> {
    return this.loadMerchantDetail({ identity: merchantId, citySlug: null, latitude, longitude, bySlug: false });
  }

  private async loadMerchantDetail(input: Readonly<{ identity: string; citySlug: string | null; latitude: number | null; longitude: number | null; bySlug: boolean }>): Promise<MerchantDetailRecord | null> {
    const { identity, citySlug, latitude, longitude, bySlug } = input;
    const params: unknown[] = [identity, citySlug];
    const distance = this.distanceExpression(params, latitude, longitude, "ml");
    const deliverable = latitude !== null && longitude !== null
      ? "discovery_location_available(ml.location, ml.service_zone_id, m.delivery_radius_km, $3, $4)"
      : "true";
    const eta = `discovery_eta(${distance}, m.eta_min_minutes, m.eta_max_minutes)`;
    const result = await this.getPool().query<MerchantRow>(
      `SELECT m.id, m.slug, m.display_name, m.description, m.logo_url, m.cover_image_url,
              m.legal_name, m.business_phone, m.business_email, m.website_url, m.established_at,
              m.owner_display_name, m.status, m.gallery_urls,
              merchant_owner.display_name AS owner_name, merchant_owner.avatar_url AS owner_avatar_url,
              m.business_kind, m.storefront_enabled, m.storefront_slug,
              m.rating, m.rating_count, m.price_level, m.delivery_fee_minor, m.min_order_minor,
              m.delivery_radius_km, (${eta})[1] AS eta_min_minutes, (${eta})[2] AS eta_max_minutes,
              m.is_featured, m.tags, m.supports_pickup, m.allows_cash_at_pickup, m.allows_scheduling, m.accepting_orders,
              m.cancellation_policy, m.refund_policy, m.pickup_instructions,
              m.min_schedule_lead_minutes, m.max_schedule_days,
              ml.name AS location_name, ml.address_line, ml.opening_hours,
              ST_Y(ml.location) AS latitude, ST_X(ml.location) AS longitude,
              discovery_is_open(ml.opening_hours) AS is_open,
              discovery_today_hours(ml.opening_hours) AS today_hours,
              CASE WHEN discovery_is_open(ml.opening_hours) THEN NULL ELSE discovery_next_open(ml.opening_hours) END AS next_open_at,
              (SELECT count(*)::int FROM orders o WHERE o.merchant_id = m.id AND o.status = 'DELIVERED') AS completed_orders,
              EXISTS (SELECT 1 FROM merchant_documents d WHERE d.merchant_id = m.id AND d.status = 'approved') AS is_verified,
              ${deliverable} AS is_deliverable,
              ${distance} AS distance_km
       FROM merchants m
       JOIN LATERAL (
         SELECT ml.* FROM merchant_locations ml
         JOIN cities c ON c.id = ml.city_id
         WHERE ml.merchant_id = m.id AND ml.is_active = true AND ($2::text IS NULL OR c.slug = $2) AND c.is_active = true
          ORDER BY ${this.branchOrder(latitude, longitude)} LIMIT 1
       ) ml ON true
       LEFT JOIN LATERAL (
         SELECT u.display_name, COALESCE(u.avatar_url, cp.avatar_url) AS avatar_url
         FROM merchant_members mm
         JOIN users u ON u.id = mm.user_id
         LEFT JOIN courier_profiles cp ON cp.user_id = u.id
         WHERE mm.merchant_id = m.id AND mm.role = 'owner' AND mm.is_active = true
         ORDER BY mm.created_at LIMIT 1
       ) merchant_owner ON true
        WHERE ${bySlug ? "m.storefront_slug = $1" : "m.id = $1::uuid"}
          AND ${publicMerchantEligibility("m")}
       LIMIT 1`,
      params
    );
    const row = result.rows[0];
    if (!row) return null;
    const [summary] = await this.attachCategorySlugs([row], latitude === null || longitude === null ? undefined : { latitude, longitude });
    if (!summary) return null;
    const pickupLocations = await this.getPool().query<{ id: string; name: string; address_line: string | null; latitude: number | string | null; longitude: number | string | null }>(
      `SELECT ml.id, ml.name, ml.address_line, ST_Y(ml.location) AS latitude, ST_X(ml.location) AS longitude
       FROM merchant_locations ml
       WHERE ml.merchant_id = $1 AND ml.is_active = true AND ml.location IS NOT NULL
       ORDER BY ml.created_at ASC`,
      [row.id]
    );
    const ownerName = row.owner_name?.trim() || row.owner_display_name?.trim() || null;
    return {
      ...summary,
      openingHours: row.opening_hours ?? {},
      weeklyHours: weeklyHours(row.opening_hours ?? {}),
      addressLine: row.address_line ?? null,
      latitude: row.latitude === null ? null : Number(row.latitude),
      longitude: row.longitude === null ? null : Number(row.longitude),
      deliveryUnavailableReason: summary.isDeliverable ? null : "Your delivery address is outside this merchant's delivery area.",
      policy: {
        cancellationPolicy: row.cancellation_policy ?? null,
        refundPolicy: row.refund_policy ?? null
      },
      fulfillment: {
        supportsPickup: row.supports_pickup ?? false,
        allowsCashAtPickup: row.allows_cash_at_pickup ?? true,
        pickupInstructions: row.pickup_instructions ?? null,
        allowsScheduling: row.allows_scheduling ?? false,
        minScheduleLeadMinutes: row.min_schedule_lead_minutes ?? 60,
        maxScheduleDays: row.max_schedule_days ?? 3
      },
      pickupLocations: pickupLocations.rows.map((location) => ({
        id: location.id,
        name: location.name,
        addressLine: location.address_line,
        latitude: location.latitude === null ? null : Number(location.latitude),
        longitude: location.longitude === null ? null : Number(location.longitude)
      })),
      legalName: row.legal_name ?? null,
      businessPhone: row.business_phone ?? null,
      businessEmail: row.business_email ?? null,
      websiteUrl: row.website_url ?? null,
      establishedAt: row.established_at instanceof Date ? row.established_at.toISOString().slice(0, 10) : (row.established_at ?? null),
      ownerDisplayName: row.owner_display_name ?? null,
      owner: ownerName === null ? null : {
        name: ownerName,
        avatarUrl: row.owner_avatar_url ?? null
      },
      status: row.status ?? null,
      verificationStatus: row.is_verified === true ? "verified" : "unverified",
      isVerified: row.is_verified === true,
      completedOrders: row.completed_orders ?? 0,
      galleryUrls: Array.isArray(row.gallery_urls) ? row.gallery_urls.filter((value): value is string => typeof value === "string") : []
    };
  }

  async listProducts(input: Readonly<{ merchantId: string; query: string | null; categorySlug: string | null; limit: number; offset: number }>): Promise<MerchantCatalogRecord> {
    const params: unknown[] = [input.merchantId];
    const filters = [
      "p.merchant_id = $1",
      "p.archived_at IS NULL",
      `EXISTS (SELECT 1 FROM merchants public_merchant WHERE public_merchant.id = p.merchant_id AND ${publicMerchantEligibility("public_merchant")})`
    ];
    if (input.query) {
      params.push(`%${escapeLike(input.query)}%`);
      filters.push(`(p.display_name ILIKE $${params.length} OR p.description ILIKE $${params.length} OR p.sku ILIKE $${params.length})`);
    }
    if (input.categorySlug) {
      params.push(input.categorySlug);
      filters.push(`c.slug = $${params.length}`);
    }
    const where = filters.join(" AND ");
    const categoriesPromise = this.getPool().query<{ id: string; parent_id: string | null; slug: string; display_name: string; description: string | null; image_url: string | null; icon: string | null; sort_order: number; is_active: boolean; product_count: number }>(
      `SELECT c.id, c.parent_id, c.slug, c.display_name, c.description, c.image_url, c.icon, c.sort_order, COALESCE(c.is_active, true) AS is_active,
              count(p.id) FILTER (WHERE p.archived_at IS NULL)::int AS product_count
         FROM product_categories c
         LEFT JOIN products p ON p.category_id = c.id AND p.archived_at IS NULL
        WHERE c.merchant_id = $1 AND c.archived_at IS NULL
          AND EXISTS (SELECT 1 FROM merchants public_merchant WHERE public_merchant.id = c.merchant_id AND ${publicMerchantEligibility("public_merchant")})
        GROUP BY c.id, c.parent_id, c.slug, c.display_name, c.description, c.image_url, c.icon, c.sort_order, c.is_active
        ORDER BY c.sort_order, c.display_name`,
      [input.merchantId]
    );
    const count = await this.getPool().query<{ count: string }>(
      `SELECT count(*)::text AS count
         FROM products p
         LEFT JOIN product_categories c ON c.id = p.category_id
        WHERE ${where}`,
      params.slice()
    );
    const limitIndex = params.push(input.limit);
    const offsetIndex = params.push(input.offset);
    const result = await this.getPool().query<ProductRow & { category_id: string | null }>(
      `SELECT p.id, p.merchant_id, p.category_id, p.sku, p.display_name, p.description, p.image_url, p.base_price_minor, p.compare_at_price_minor, p.currency, p.is_available, p.brand, p.attributes, i.quantity_available,
              catalog_stock_state(p.is_available, i.quantity_available) AS stock_state
         FROM products p
         LEFT JOIN inventory i ON i.product_id = p.id
         LEFT JOIN product_categories c ON c.id = p.category_id
        WHERE ${where}
        ORDER BY p.is_available DESC, c.sort_order NULLS LAST, p.display_name
        LIMIT $${limitIndex} OFFSET $${offsetIndex}`,
      params
    );
    const categoryRows = await categoriesPromise;
    const [groups, imageRows, attrRows] = await Promise.all([
      this.loadProductOptionGroups(result.rows.map((row) => row.id)),
      this.getPool().query<{ id: string; product_id: string; image_url: string; alt_text: string | null; sort_order: number; is_primary: boolean }>(
        `SELECT id, product_id, image_url, alt_text, sort_order, is_primary FROM product_images WHERE product_id = ANY($1::uuid[]) ORDER BY is_primary DESC, sort_order, created_at`,
        [result.rows.map((row) => row.id)]
      ).catch(() => ({ rows: [] as never[] })),
      this.getPool().query<{ id: string; category_id: string; key: string; label: string; field_type: string; options: unknown; is_required: boolean; sort_order: number }>(
        `SELECT id, category_id, key, label, field_type, options, is_required, sort_order FROM category_attribute_definitions WHERE category_id = ANY($1::uuid[]) ORDER BY sort_order, label`,
        [categoryRows.rows.map((c) => c.id)]
      ).catch(() => ({ rows: [] as never[] }))
    ]);
    const imagesByProduct = new Map<string, ProductImageRecord[]>();
    for (const row of imageRows.rows) {
      const list = imagesByProduct.get(row.product_id) ?? [];
      list.push({ id: row.id, imageUrl: row.image_url, altText: row.alt_text ?? null, sortOrder: Number(row.sort_order ?? 0), isPrimary: Boolean(row.is_primary) });
      imagesByProduct.set(row.product_id, list);
    }
    const attrsByCategory = new Map<string, CategoryAttributeDefinitionRecord[]>();
    for (const row of attrRows.rows as Array<{ id: string; category_id: string; key: string; label: string; field_type: string; options: unknown; is_required: boolean; sort_order: number }>) {
      const list = attrsByCategory.get(row.category_id) ?? [];
      list.push({ id: row.id, key: row.key, label: row.label, fieldType: (row.field_type as CategoryAttributeDefinitionRecord["fieldType"]) ?? "text", options: Array.isArray(row.options) ? row.options.filter((v): v is string => typeof v === "string") : [], isRequired: Boolean(row.is_required), sortOrder: Number(row.sort_order ?? 0) });
      attrsByCategory.set(row.category_id, list);
    }
    const items: readonly MerchantCatalogProductRecord[] = result.rows.map((row) => ({
      ...mapProduct(row, groups.get(row.id) ?? [], imagesByProduct.get(row.id) ?? []),
      categoryId: row.category_id ?? null
    }));
    const flatCategories = categoryRows.rows.map((category): ProductCategoryRecord => ({
      id: category.id,
      parentId: category.parent_id ?? null,
      slug: category.slug,
      displayName: category.display_name,
      description: category.description ?? null,
      imageUrl: category.image_url ?? null,
      icon: category.icon ?? null,
      sortOrder: category.sort_order,
      isActive: category.is_active !== false,
      productCount: Number(category.product_count),
      children: [],
      attributeDefinitions: attrsByCategory.get(category.id) ?? []
    }));
    const byParent = new Map<string | null, ProductCategoryRecord[]>();
    for (const c of flatCategories) { const list = byParent.get(c.parentId) ?? []; list.push(c); byParent.set(c.parentId, list); }
    const nest = (parentId: string | null): ProductCategoryRecord[] => (byParent.get(parentId) ?? []).map((c) => ({ ...c, children: nest(c.id) }));
    return {
      items,
      total: Number(count.rows[0]?.count ?? "0"),
      categories: nest(null)
    };
  }

  async browseProducts(input: BrowseProductsInput): Promise<BrowseProductsResult> {
    const params: unknown[] = [input.citySlug];
    const filters = [
      publicMerchantEligibility("m"),
      "p.is_available = true",
      "p.archived_at IS NULL",
      "(i.quantity_available IS NULL OR i.quantity_available > 0)"
    ];

    if (input.query) {
      params.push(`%${escapeLike(input.query)}%`);
      const index = params.length;
      filters.push(`(p.display_name ILIKE $${index} OR p.description ILIKE $${index} OR p.sku ILIKE $${index} OR COALESCE(p.brand, '') ILIKE $${index} OR m.display_name ILIKE $${index})`);
    }
    if (input.categorySlug) {
      params.push(input.categorySlug);
      const index = params.length;
      filters.push(`(
        EXISTS (
          SELECT 1
            FROM product_categories pc
            JOIN catalog_categories cc ON cc.id = pc.catalog_category_id
           WHERE pc.id = p.category_id AND cc.slug = $${index} AND cc.is_active = true
        )
        OR EXISTS (
          SELECT 1
            FROM merchant_service_categories msc
            JOIN service_categories sc ON sc.id = msc.service_category_id
           WHERE msc.merchant_id = m.id AND sc.slug = $${index} AND sc.is_active = true
        )
      )`);
    }
    if (input.businessKind) {
      params.push(input.businessKind);
      filters.push(`m.business_kind = $${params.length}`);
    }
    if (input.latitude !== null && input.longitude !== null) {
      params.push(input.longitude, input.latitude);
      const lngIndex = params.length - 1;
      const latIndex = params.length;
      filters.push(`discovery_location_available(ml.location, ml.service_zone_id, m.delivery_radius_km, $${latIndex}, $${lngIndex})`);
    }
    filters.push(`NOT EXISTS (
      SELECT 1 FROM merchant_closures mc
      WHERE mc.merchant_id = m.id AND now() >= mc.starts_at AND now() < mc.ends_at
        AND (mc.location_id IS NULL OR mc.location_id = ml.id)
    )`);

    const from = `FROM products p
      JOIN merchants m ON m.id = p.merchant_id
      JOIN LATERAL (
        SELECT ml.* FROM merchant_locations ml
        JOIN cities c ON c.id = ml.city_id
        WHERE ml.merchant_id = m.id AND ml.is_active = true AND c.slug = $1 AND c.is_active = true
        ORDER BY ${this.branchOrder(input.latitude, input.longitude)} LIMIT 1
      ) ml ON true
      LEFT JOIN inventory i ON i.product_id = p.id
      WHERE ${filters.join(" AND ")}`;

    const count = await this.getPool().query<{ count: string }>(`SELECT count(*)::text AS count ${from}`, params);

    const orderBy = (() => {
      if (input.sort === "price_asc") return "p.base_price_minor ASC, p.display_name ASC";
      if (input.sort === "price_desc") return "p.base_price_minor DESC, p.display_name ASC";
      if (input.sort === "name") return "p.display_name ASC, m.display_name ASC";
      if (input.sort === "distance" && input.latitude !== null && input.longitude !== null) {
        return `ST_Distance(ml.location::geography, ST_SetSRID(ST_MakePoint(${input.longitude}, ${input.latitude}), 4326)::geography) ASC, p.display_name ASC`;
      }
      return "m.rating DESC NULLS LAST, p.display_name ASC";
    })();

    const limitIndex = params.push(input.limit);
    const offsetIndex = params.push(input.offset);
    const result = await this.getPool().query<SearchProductRow>(
      `SELECT p.id, p.merchant_id, p.sku, p.display_name, p.description, p.image_url, p.base_price_minor, p.currency, p.is_available, i.quantity_available,
              catalog_stock_state(p.is_available, i.quantity_available) AS stock_state,
              m.slug AS merchant_slug, m.display_name AS merchant_name, m.logo_url AS merchant_logo_url,
              m.cover_image_url AS merchant_cover_image_url, m.rating AS merchant_rating
       ${from}
       ORDER BY ${orderBy}
       LIMIT $${limitIndex} OFFSET $${offsetIndex}`,
      params
    );

    return {
      items: result.rows.map(mapSearchProduct),
      total: Number(count.rows[0]?.count ?? "0")
    };
  }

  async search(input: SearchInput): Promise<SearchResultRecord> {
    const includeMerchants = input.type === "all" || input.type === "merchant";
    const includeProducts = input.type === "all" || input.type === "product";
    const includeServices = input.type === "all" || input.type === "service";
    // Mixed search returns the top hits of every section; paging therefore only
    // applies to a single typed section, which keeps totals honest.
    const paged = input.type !== "all";

    const merchantResult = includeMerchants
      ? await this.listMerchants({
          citySlug: input.citySlug,
          categorySlug: input.categorySlug,
          businessKind: input.businessKind,
          query: input.query,
          limit: input.limit,
          offset: paged ? input.offset : 0,
          sort: input.sort,
          openNow: input.openNow,
          featuredOnly: false,
          favoritesUserId: input.favoritesUserId,
          recommendationUserId: null,
          latitude: input.latitude,
          longitude: input.longitude
        })
      : { items: [], total: 0 };
    const productResult = includeProducts
      ? await this.searchProducts({ ...input, offset: paged ? input.offset : 0 })
      : { items: [], total: 0 };
    const merchants = merchantResult.items;
    const products = productResult.items;
    const allCategories = includeServices ? await this.availableCategories(input.citySlug, input.latitude, input.longitude) : [];
    const matchedServices = allCategories.filter((category) => {
      if (category.merchantCount === 0) return false;
      if (input.categorySlug && category.slug !== input.categorySlug) return false;
      const haystack = `${category.displayName} ${category.description ?? ""} ${category.slug}`.toLowerCase();
      return haystack.includes(input.query.toLowerCase());
    });
    const services = paged ? matchedServices.slice(input.offset, input.offset + input.limit) : matchedServices.slice(0, input.limit);

    const items = [
      ...merchants.map((merchant) => ({ type: "merchant" as const, merchant })),
      ...products.map((product) => ({ type: "product" as const, product, merchant: product.merchant })),
      ...services.map((service) => ({ type: "service" as const, service }))
    ].slice(0, input.limit);
    const suggestions = [...new Set((await this.searchSuggestions({
      citySlug: input.citySlug,
      query: input.query,
      limit: 6,
      latitude: input.latitude,
      longitude: input.longitude
    })).map((suggestion) => suggestion.label))].slice(0, 6);

    return {
      query: input.query,
      items,
      total: merchantResult.total + productResult.total + matchedServices.length,
      merchants: items.flatMap((item) => item.type === "merchant" ? [item.merchant] : []),
      products: items.flatMap((item) => item.type === "product" ? [item.product] : []),
      services: items.flatMap((item) => item.type === "service" ? [item.service] : []),
      suggestions
    };
  }

  async searchSuggestions(input: Readonly<{ citySlug: string; query: string; limit: number; latitude: number | null; longitude: number | null }>): Promise<readonly SearchSuggestionRecord[]> {
    const result = await this.getPool().query<SuggestionRow>(
      `WITH matches AS (
         SELECT 'merchant'::text AS kind, m.display_name AS label,
                COALESCE((SELECT sc.display_name FROM merchant_service_categories msc
                          JOIN service_categories sc ON sc.id = msc.service_category_id
                          WHERE msc.merchant_id = m.id ORDER BY sc.sort_order LIMIT 1), 'Store') AS subtitle,
                (SELECT sc.slug FROM merchant_service_categories msc
                 JOIN service_categories sc ON sc.id = msc.service_category_id
                 WHERE msc.merchant_id = m.id ORDER BY sc.sort_order LIMIT 1) AS category_slug,
                m.id::text AS target_id, similarity(m.display_name, $2) AS score
         FROM merchants m
         WHERE ${publicMerchantEligibility("m")} AND (m.display_name ILIKE $3 OR m.tags::text ILIKE $3)
           AND EXISTS (SELECT 1 FROM merchant_locations ml JOIN cities c ON c.id = ml.city_id
                       WHERE ml.merchant_id = m.id AND ml.is_active = true AND c.slug = $1 AND c.is_active = true
                         AND discovery_location_available(ml.location, ml.service_zone_id, m.delivery_radius_km, $7, $6))
         UNION ALL
         SELECT 'product', p.display_name, m.display_name,
                (SELECT sc.slug FROM merchant_service_categories msc
                 JOIN service_categories sc ON sc.id = msc.service_category_id
                 WHERE msc.merchant_id = m.id ORDER BY sc.sort_order LIMIT 1),
                p.id::text, similarity(p.display_name, $2)
         FROM products p
         JOIN merchants m ON m.id = p.merchant_id AND ${publicMerchantEligibility("m")}
         WHERE p.is_available = true AND (p.display_name ILIKE $3 OR p.sku ILIKE $3)
           AND EXISTS (SELECT 1 FROM merchant_locations ml JOIN cities c ON c.id = ml.city_id
                       WHERE ml.merchant_id = m.id AND ml.is_active = true AND c.slug = $1 AND c.is_active = true
                         AND discovery_location_available(ml.location, ml.service_zone_id, m.delivery_radius_km, $7, $6))
         UNION ALL
         SELECT 'service', sc.display_name, COALESCE(sc.description, 'Service'), sc.slug, sc.id::text,
                similarity(sc.display_name, $2)
         FROM service_categories sc
         WHERE sc.is_active = true AND (sc.display_name ILIKE $3 OR sc.slug ILIKE $3)
           AND EXISTS (SELECT 1 FROM merchant_service_categories msc
                        JOIN merchants m ON m.id = msc.merchant_id AND ${publicMerchantEligibility("m")}
                        JOIN merchant_locations ml ON ml.merchant_id = m.id AND ml.is_active = true
                       JOIN cities c ON c.id = ml.city_id AND c.slug = $1 AND c.is_active = true
                       WHERE msc.service_category_id = sc.id
                         AND discovery_location_available(ml.location, ml.service_zone_id, m.delivery_radius_km, $7, $6))
       )
       SELECT kind, label, subtitle, category_slug, target_id
       FROM matches
       WHERE label IS NOT NULL
       ORDER BY (label ILIKE $4) DESC, score DESC, label ASC
       LIMIT $5`,
      [input.citySlug, input.query, `%${escapeLike(input.query)}%`, `${escapeLike(input.query)}%`, input.limit, input.longitude, input.latitude]
    );
    return result.rows.map((row) => ({
      type: row.kind,
      label: row.label,
      subtitle: row.subtitle ?? "",
      categorySlug: row.category_slug,
      targetId: row.target_id
    }));
  }

  private async searchProducts(input: SearchInput): Promise<{ items: readonly SearchProductRecord[]; total: number }> {
    const params: unknown[] = [input.citySlug, `%${escapeLike(input.query)}%`];
    const filters = [publicMerchantEligibility("m"), "p.is_available = true", "(p.display_name ILIKE $2 OR p.description ILIKE $2 OR p.sku ILIKE $2 OR m.display_name ILIKE $2 OR m.tags::text ILIKE $2)"];
    if (input.categorySlug) {
      params.push(input.categorySlug);
      filters.push(`EXISTS (
        SELECT 1 FROM merchant_service_categories msc
        JOIN service_categories sc ON sc.id = msc.service_category_id
        WHERE msc.merchant_id = m.id AND sc.slug = $${params.length}
      )`);
    }
    if (input.businessKind) {
      params.push(input.businessKind);
      filters.push(`m.business_kind = $${params.length}`);
    }
    if (input.openNow) filters.push("discovery_is_open(ml.opening_hours) = true");
    filters.push(`NOT EXISTS (
      SELECT 1 FROM merchant_closures mc
      WHERE mc.merchant_id = m.id AND now() >= mc.starts_at AND now() < mc.ends_at
        AND (mc.location_id IS NULL OR mc.location_id = ml.id)
    )`);
    if (input.latitude !== null && input.longitude !== null) {
      params.push(input.longitude, input.latitude);
      filters.push(`discovery_location_available(ml.location, ml.service_zone_id, m.delivery_radius_km, $${params.length}, $${params.length - 1})`);
    }
    const from = `FROM products p
      JOIN merchants m ON m.id = p.merchant_id
      JOIN LATERAL (
        SELECT ml.* FROM merchant_locations ml
        JOIN cities c ON c.id = ml.city_id
        WHERE ml.merchant_id = m.id AND ml.is_active = true AND c.slug = $1 AND c.is_active = true
        ORDER BY ${this.branchOrder(input.latitude, input.longitude)} LIMIT 1
      ) ml ON true
      LEFT JOIN inventory i ON i.product_id = p.id
      WHERE ${filters.join(" AND ")} AND (i.quantity_available IS NULL OR i.quantity_available > 0)`;
    const count = await this.getPool().query<{ count: string }>(`SELECT count(*)::text AS count ${from}`, params);
    params.push(input.query);
    const rawIndex = params.length;
    params.push(`${escapeLike(input.query)}%`);
    const prefixIndex = params.length;
    const limitIndex = params.push(input.limit);
    const offsetIndex = params.push(input.offset);
    const result = await this.getPool().query<SearchProductRow>(
      `SELECT p.id, p.merchant_id, p.sku, p.display_name, p.description, p.image_url, p.base_price_minor, p.currency, p.is_available, i.quantity_available,
              catalog_stock_state(p.is_available, i.quantity_available) AS stock_state,
              m.slug AS merchant_slug, m.display_name AS merchant_name, m.logo_url AS merchant_logo_url,
              m.cover_image_url AS merchant_cover_image_url, m.rating AS merchant_rating
       ${from}
       ORDER BY ${
         input.sort === "eta" ? "m.eta_max_minutes ASC, "
           : input.sort === "name" ? "p.display_name ASC, "
             : input.sort === "distance" && input.latitude !== null && input.longitude !== null
               ? `ST_Distance(ml.location::geography, ST_SetSRID(ST_MakePoint(${input.longitude}, ${input.latitude}), 4326)::geography) ASC, `
               : ""
       }GREATEST(similarity(p.display_name, $${rawIndex}), similarity(COALESCE(p.description, ''), $${rawIndex}) * 0.7, similarity(m.display_name, $${rawIndex}) * 0.5) DESC,
       (p.display_name ILIKE $${prefixIndex}) DESC, m.rating DESC, p.id ASC
       LIMIT $${limitIndex} OFFSET $${offsetIndex}`,
      params
    );
    return { items: result.rows.map(mapSearchProduct), total: Number(count.rows[0]?.count ?? "0") };
  }

  async getHome(input: Readonly<{ citySlug: string; userId: string | null; latitude: number | null; longitude: number | null }>): Promise<DiscoveryHomeRecord> {
    const [categoryRows, banners, offers, featuredResult, recommendationResult, popularProducts, recentlyOrdered, recentlyOrderedProducts, stats] = await Promise.all([
      this.availableCategories(input.citySlug, input.latitude, input.longitude),
      this.listBanners(),
      this.listOffers(input),
      this.listMerchants({
        citySlug: input.citySlug,
        categorySlug: null,
        businessKind: null,
        query: null,
        limit: 6,
        offset: 0,
        sort: "recommended",
        openNow: false,
        featuredOnly: true,
        favoritesUserId: null,
        recommendationUserId: null,
        latitude: input.latitude,
        longitude: input.longitude
      }),
      this.listMerchants({
        citySlug: input.citySlug,
        categorySlug: null,
        businessKind: null,
        query: null,
        limit: 12,
        offset: 0,
        sort: "recommended",
        openNow: false,
        featuredOnly: false,
        favoritesUserId: null,
        recommendationUserId: input.userId,
        latitude: input.latitude,
        longitude: input.longitude
      }),
      this.listPopularProducts(input.citySlug, input.latitude, input.longitude),
      input.userId ? this.listRecentlyOrdered(input.userId, input.citySlug, input.latitude, input.longitude) : Promise.resolve([]),
      input.userId ? this.listRecentlyOrderedProducts(input.userId, input.citySlug, input.latitude, input.longitude) : Promise.resolve([]),
      this.homeStats(input.citySlug, input.latitude, input.longitude)
    ]);
    const categories = categoryRows.filter((category) => category.merchantCount > 0);
    const featuredIds = new Set(featuredResult.items.map((merchant) => merchant.id));
    const recommendations = recommendationResult.items.filter((merchant) => !featuredIds.has(merchant.id)).slice(0, 8);
    return {
      banners,
      offers,
      categories,
      featured: featuredResult.items,
      recommendations,
      popularProducts,
      recentlyOrdered,
      recentlyOrderedProducts,
      stats
    };
  }

  private async listBanners(): Promise<readonly DiscoveryBannerRecord[]> {
    const result = await this.getPool().query<BannerRow>(
      `SELECT id, title, subtitle, code, cta_label, image_url, accent_color, target_category_slug, target_merchant_id
       FROM discovery_banners
       WHERE is_active = true AND starts_at <= now() AND (ends_at IS NULL OR ends_at > now())
       ORDER BY sort_order ASC, created_at ASC`
    );
    return result.rows.map((row) => ({
      id: row.id,
      title: row.title,
      subtitle: row.subtitle,
      code: row.code,
      ctaLabel: row.cta_label,
      imageUrl: row.image_url,
      accentColor: row.accent_color,
      targetCategorySlug: row.target_category_slug,
      targetMerchantId: row.target_merchant_id
    }));
  }

  private async listRecentlyOrderedProducts(userId: string, citySlug: string, latitude: number | null, longitude: number | null): Promise<readonly SearchProductRecord[]> {
    const result = await this.getPool().query<SearchProductRow>(
      `SELECT p.id, p.merchant_id, p.sku, p.display_name, p.description, p.image_url, p.base_price_minor, p.currency, p.is_available, i.quantity_available,
              catalog_stock_state(p.is_available, i.quantity_available) AS stock_state,
              m.slug AS merchant_slug, m.display_name AS merchant_name, m.logo_url AS merchant_logo_url,
              m.cover_image_url AS merchant_cover_image_url, m.rating AS merchant_rating
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id AND o.user_id = $1 AND o.status NOT IN ('CANCELLED', 'REFUNDED')
       JOIN products p ON p.id = oi.product_id AND p.is_available = true
       JOIN merchants m ON m.id = p.merchant_id AND ${publicMerchantEligibility("m")}
       JOIN LATERAL (
         SELECT ml.* FROM merchant_locations ml JOIN cities c ON c.id = ml.city_id
         WHERE ml.merchant_id = m.id AND ml.is_active = true AND c.slug = $2 AND c.is_active = true
         ORDER BY ${this.branchOrder(latitude, longitude)} LIMIT 1
       ) ml ON true
       LEFT JOIN inventory i ON i.product_id = p.id
       WHERE (i.quantity_available IS NULL OR i.quantity_available > 0)
         AND discovery_location_available(ml.location, ml.service_zone_id, m.delivery_radius_km, $4, $3)
       GROUP BY p.id, p.merchant_id, p.sku, p.display_name, p.description, p.image_url, p.base_price_minor, p.currency, p.is_available,
                i.quantity_available, m.slug, m.display_name, m.logo_url, m.cover_image_url, m.rating
       ORDER BY max(o.created_at) DESC
       LIMIT 8`,
      [userId, citySlug, longitude, latitude]
    );
    return result.rows.map(mapSearchProduct);
  }

  private async listOffers(input: Readonly<{ citySlug: string; userId: string | null; latitude: number | null; longitude: number | null }>): Promise<readonly DiscoveryOfferRecord[]> {
    const result = await this.getPool().query<OfferRow>(
      `SELECT id, code, display_name, kind, value, currency, minimum_order_minor, maximum_discount_minor, merchant_id
       FROM promotions promotion
       WHERE is_active = true AND starts_at <= now() AND (ends_at IS NULL OR ends_at > now())
         AND (usage_limit IS NULL OR (SELECT count(*) FROM promotion_redemptions r WHERE r.promotion_id = promotion.id) < usage_limit)
         AND ($2::uuid IS NULL OR (SELECT count(*) FROM promotion_redemptions r WHERE r.promotion_id = promotion.id AND r.user_id = $2) < per_user_limit)
         AND (merchant_id IS NULL OR EXISTS (
           SELECT 1 FROM merchants m JOIN merchant_locations ml ON ml.merchant_id = m.id
           JOIN cities c ON c.id = ml.city_id
           WHERE m.id = promotion.merchant_id AND ${publicMerchantEligibility("m")} AND ml.is_active = true
             AND c.slug = $1 AND c.is_active = true
             AND discovery_location_available(ml.location, ml.service_zone_id, m.delivery_radius_km, $3, $4)
         ))
       ORDER BY created_at DESC
       LIMIT 6`,
      [input.citySlug, input.userId, input.latitude, input.longitude]
    );
    return result.rows.map((row) => ({
      id: row.id,
      code: row.code,
      displayName: row.display_name,
      kind: row.kind,
      value: Number(row.value),
      currency: row.currency,
      minimumOrderMinor: Number(row.minimum_order_minor),
      maximumDiscountMinor: row.maximum_discount_minor === null ? null : Number(row.maximum_discount_minor),
      merchantId: row.merchant_id
    }));
  }

  private async listPopularProducts(citySlug: string, latitude: number | null, longitude: number | null): Promise<readonly SearchProductRecord[]> {
    const params: unknown[] = [citySlug];
    let availability = "";
    if (latitude !== null && longitude !== null) {
      params.push(longitude, latitude);
      availability = `AND discovery_location_available(ml.location, ml.service_zone_id, m.delivery_radius_km, $${params.length}, $${params.length - 1})`;
    }
    const result = await this.getPool().query<SearchProductRow>(
      `SELECT p.id, p.merchant_id, p.sku, p.display_name, p.description, p.image_url, p.base_price_minor, p.currency, p.is_available, i.quantity_available,
              catalog_stock_state(p.is_available, i.quantity_available) AS stock_state,
              m.slug AS merchant_slug, m.display_name AS merchant_name, m.logo_url AS merchant_logo_url,
              m.cover_image_url AS merchant_cover_image_url, m.rating AS merchant_rating
       FROM products p
       JOIN merchants m ON m.id = p.merchant_id AND ${publicMerchantEligibility("m")}
       JOIN LATERAL (
         SELECT ml.* FROM merchant_locations ml JOIN cities c ON c.id = ml.city_id
         WHERE ml.merchant_id = m.id AND ml.is_active = true AND c.slug = $1 AND c.is_active = true
         ORDER BY ${this.branchOrder(latitude, longitude)} LIMIT 1
       ) ml ON true
       LEFT JOIN inventory i ON i.product_id = p.id
       LEFT JOIN (
         SELECT oi.product_id, sum(oi.quantity)::int AS ordered
         FROM order_items oi JOIN orders o ON o.id = oi.order_id
         WHERE o.created_at > now() - interval '30 days' AND o.status NOT IN ('CANCELLED', 'REFUNDED')
         GROUP BY oi.product_id
       ) sales ON sales.product_id = p.id
       WHERE p.is_available = true AND (i.quantity_available IS NULL OR i.quantity_available > 0) ${availability}
         AND NOT EXISTS (
           SELECT 1 FROM merchant_closures mc
           WHERE mc.merchant_id = m.id AND now() >= mc.starts_at AND now() < mc.ends_at
             AND (mc.location_id IS NULL OR mc.location_id = ml.id)
         )
       ORDER BY COALESCE(sales.ordered, 0) DESC, m.rating DESC, p.display_name ASC
       LIMIT 8`,
      params
    );
    const unique = new Map<string, SearchProductRow>();
    for (const row of result.rows) if (!unique.has(row.id)) unique.set(row.id, row);
    return [...unique.values()].map(mapSearchProduct);
  }

  private async listRecentlyOrdered(userId: string, citySlug: string, latitude: number | null, longitude: number | null): Promise<readonly RecentlyOrderedRecord[]> {
    const result = await this.getPool().query<RecentOrderRow>(
      `SELECT o.id, o.order_number, o.status, o.created_at,
              m.id AS merchant_id, m.slug AS merchant_slug, m.display_name AS merchant_name,
              m.logo_url AS merchant_logo_url, m.cover_image_url AS merchant_cover_image_url,
              json_agg(json_build_object('displayName', oi.display_name, 'quantity', oi.quantity) ORDER BY oi.display_name) AS items
       FROM orders o
       JOIN merchants m ON m.id = o.merchant_id AND ${publicMerchantEligibility("m")}
       JOIN LATERAL (
         SELECT ml.* FROM merchant_locations ml JOIN cities c ON c.id = ml.city_id
         WHERE ml.merchant_id = m.id AND ml.is_active = true AND c.slug = $2 AND c.is_active = true
         ORDER BY ${this.branchOrder(latitude, longitude)} LIMIT 1
       ) ml ON true
       JOIN order_items oi ON oi.order_id = o.id
       WHERE o.user_id = $1 AND o.status NOT IN ('CANCELLED', 'REFUNDED')
         AND discovery_location_available(ml.location, ml.service_zone_id, m.delivery_radius_km, $4, $3)
       GROUP BY o.id, o.order_number, o.status, o.created_at, m.id, m.slug, m.display_name, m.logo_url, m.cover_image_url
       ORDER BY o.created_at DESC
       LIMIT 5`,
      [userId, citySlug, longitude, latitude]
    );
    return result.rows.map((row) => ({
      orderId: row.id,
      orderNumber: row.order_number,
      status: row.status,
      orderedAt: row.created_at.toISOString(),
      merchant: {
        id: row.merchant_id,
        slug: row.merchant_slug,
        displayName: row.merchant_name,
        logoUrl: row.merchant_logo_url,
        coverImageUrl: row.merchant_cover_image_url
      },
      items: Array.isArray(row.items) ? row.items : []
    }));
  }

  private async homeStats(citySlug: string, latitude: number | null, longitude: number | null): Promise<{ merchantCount: number; openNowCount: number }> {
    const params: unknown[] = [citySlug];
    let availability = "";
    if (latitude !== null && longitude !== null) {
      params.push(longitude, latitude);
      availability = `AND discovery_location_available(ml.location, ml.service_zone_id, m.delivery_radius_km, $${params.length}, $${params.length - 1})`;
    }
    const result = await this.getPool().query<{ merchant_count: string; open_now_count: string }>(
      `SELECT count(DISTINCT m.id)::text AS merchant_count,
              count(DISTINCT m.id) FILTER (WHERE discovery_is_open(ml.opening_hours))::text AS open_now_count
       FROM merchants m
       JOIN merchant_locations ml ON ml.merchant_id = m.id AND ml.is_active = true
       JOIN cities c ON c.id = ml.city_id AND c.slug = $1 AND c.is_active = true
       WHERE ${publicMerchantEligibility("m")} AND m.accepting_orders = true ${availability}
         AND NOT EXISTS (
           SELECT 1 FROM merchant_closures mc
           WHERE mc.merchant_id = m.id AND now() >= mc.starts_at AND now() < mc.ends_at
             AND (mc.location_id IS NULL OR mc.location_id = ml.id)
         )`,
      params
    );
    return {
      merchantCount: Number(result.rows[0]?.merchant_count ?? "0"),
      openNowCount: Number(result.rows[0]?.open_now_count ?? "0")
    };
  }

  async listFavorites(userId: string, citySlug: string, latitude: number | null, longitude: number | null): Promise<readonly MerchantSummaryRecord[]> {
    const result = await this.listMerchants({
      citySlug,
      categorySlug: null,
      businessKind: null,
      query: null,
      limit: 50,
      offset: 0,
      sort: "name",
      openNow: false,
      featuredOnly: false,
      favoritesUserId: userId,
      recommendationUserId: null,
      latitude,
      longitude
    });
    return result.items;
  }

  async addFavorite(userId: string, merchantId: string): Promise<boolean> {
    const result = await this.getPool().query(
      `INSERT INTO favorites (user_id, merchant_id, product_id)
       SELECT $1, m.id, NULL FROM merchants m WHERE m.id = $2 AND ${publicMerchantEligibility("m")}
       ON CONFLICT DO NOTHING`,
      [userId, merchantId]
    );
    return (result.rowCount ?? 0) > 0;
  }

  async removeFavorite(userId: string, merchantId: string): Promise<boolean> {
    const result = await this.getPool().query(
      `DELETE FROM favorites WHERE user_id = $1 AND merchant_id = $2 AND product_id IS NULL`,
      [userId, merchantId]
    );
    return (result.rowCount ?? 0) > 0;
  }

  async listFavoriteProducts(userId: string, citySlug: string, latitude: number | null, longitude: number | null): Promise<{ items: readonly FavoriteProductRecord[] }> {
    const result = await this.getPool().query<FavoriteProductRow>(
      `SELECT p.id, p.merchant_id, p.display_name, p.image_url, p.base_price_minor, p.currency, p.is_available, i.quantity_available,
              catalog_stock_state(p.is_available, i.quantity_available) AS stock_state, m.display_name AS merchant_display_name
         FROM favorites f
         JOIN products p ON p.id = f.product_id AND p.merchant_id = f.merchant_id
         JOIN merchants m ON m.id = p.merchant_id AND ${publicMerchantEligibility("m")}
         LEFT JOIN inventory i ON i.product_id = p.id
        WHERE f.user_id = $1 AND f.product_id IS NOT NULL
        ORDER BY m.display_name ASC, p.display_name ASC
        LIMIT 50`,
      [userId]
    );
    const items = result.rows.map((row) => ({
      id: row.id as string,
      merchantId: row.merchant_id as string,
      merchantName: row.merchant_display_name as string,
      displayName: row.display_name as string,
      imageUrl: row.image_url as string | null,
      basePriceMinor: Number(row.base_price_minor),
      currency: row.currency as string,
      isAvailable: row.is_available as boolean,
      quantityAvailable: row.quantity_available === null ? null : Number(row.quantity_available),
      stockState: row.stock_state as FavoriteProductRecord["stockState"]
    }));
    return { items };
  }

  async addProductFavorite(userId: string, productId: string): Promise<boolean> {
    const result = await this.getPool().query(
      `INSERT INTO favorites (user_id, merchant_id, product_id)
       SELECT $1, p.merchant_id, p.id FROM products p
       JOIN merchants m ON m.id = p.merchant_id AND ${publicMerchantEligibility("m")}
       WHERE p.id = $2
       ON CONFLICT DO NOTHING`,
      [userId, productId]
    );
    return (result.rowCount ?? 0) > 0;
  }

  async removeProductFavorite(userId: string, productId: string): Promise<boolean> {
    const result = await this.getPool().query("DELETE FROM favorites WHERE user_id = $1 AND product_id = $2", [userId, productId]);
    return (result.rowCount ?? 0) > 0;
  }

  async listRecentSearches(userId: string, limit: number): Promise<readonly RecentSearchRecord[]> {
    const result = await this.getPool().query<{ term: string; last_searched_at: Date }>(
      `SELECT term, last_searched_at FROM user_recent_searches
       WHERE user_id = $1 ORDER BY last_searched_at DESC LIMIT $2`,
      [userId, limit]
    );
    return result.rows.map((row) => ({ term: row.term, lastSearchedAt: row.last_searched_at.toISOString() }));
  }

  async recordRecentSearch(userId: string, term: string): Promise<void> {
    await this.getPool().query(
      `INSERT INTO user_recent_searches (user_id, term)
       VALUES ($1, $2)
       ON CONFLICT (user_id, term) DO UPDATE
       SET hit_count = user_recent_searches.hit_count + 1, last_searched_at = now()`,
      [userId, term]
    );
    await this.getPool().query(
      `DELETE FROM user_recent_searches
       WHERE user_id = $1 AND term NOT IN (
         SELECT term FROM user_recent_searches WHERE user_id = $1 ORDER BY last_searched_at DESC LIMIT 10
       )`,
      [userId]
    );
  }

  async clearRecentSearches(userId: string): Promise<void> {
    await this.getPool().query("DELETE FROM user_recent_searches WHERE user_id = $1", [userId]);
  }

  private branchOrder(latitude: number | null, longitude: number | null): string {
    if (latitude === null || longitude === null) return "ml.name ASC, ml.id ASC";
    // Coordinates are validated by the service; only finite numbers enter SQL.
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) throw new Error("Invalid coordinates");
    return `discovery_location_available(ml.location, ml.service_zone_id, m.delivery_radius_km, ${latitude}, ${longitude}) DESC NULLS LAST,
      ST_Distance(ml.location::geography, ST_SetSRID(ST_MakePoint(${longitude}, ${latitude}), 4326)::geography) ASC NULLS LAST, ml.id ASC`;
  }

  private async availableCategories(citySlug: string, latitude: number | null, longitude: number | null): Promise<readonly ServiceCategoryRecord[]> {
    const result = await this.getPool().query<CategoryRow>(
      `SELECT sc.id, sc.slug, sc.display_name, sc.description, sc.sort_order,
        (SELECT count(DISTINCT m.id)::int FROM merchant_service_categories msc
         JOIN merchants m ON m.id = msc.merchant_id AND ${publicMerchantEligibility("m")}
         JOIN merchant_locations ml ON ml.merchant_id = m.id AND ml.is_active = true
         JOIN cities c ON c.id = ml.city_id AND c.slug = $1 AND c.is_active = true
         WHERE msc.service_category_id = sc.id
           AND discovery_location_available(ml.location, ml.service_zone_id, m.delivery_radius_km, $2, $3)) AS merchant_count
       FROM service_categories sc WHERE sc.is_active = true ORDER BY sc.sort_order, sc.id`,
      [citySlug, latitude, longitude]
    );
    return result.rows.map(mapCategory);
  }

  private async loadProductOptionGroups(productIds: readonly string[]): Promise<Map<string, ProductOptionGroupRecord[]>> {
    const byProduct = new Map<string, ProductOptionGroupRecord[]>();
    if (productIds.length === 0) return byProduct;
    const result = await this.getPool().query<{
      product_id: string;
      group_id: string;
      group_slug: string;
      group_name: string;
      group_description: string | null;
      selection_type: "single" | "multi";
      is_required: boolean;
      min_selections: number;
      max_selections: number;
      option_id: string | null;
      option_sku: string | null;
      option_name: string | null;
      option_description: string | null;
      is_paid_extra: boolean | null;
      price_delta_minor: string | null;
      is_default: boolean | null;
      is_option_available: boolean | null;
    }>(
      `SELECT g.product_id, g.id AS group_id, g.slug AS group_slug, g.display_name AS group_name,
              g.description AS group_description, g.selection_type, g.is_required, g.min_selections, g.max_selections,
              o.id AS option_id, o.sku AS option_sku, o.display_name AS option_name, o.description AS option_description,
              o.price_delta_minor, o.is_paid_extra, o.is_default, o.is_available AS is_option_available
       FROM product_option_groups g
       LEFT JOIN product_options o ON o.group_id = g.id
       WHERE g.product_id = ANY($1::uuid[])
       ORDER BY g.sort_order ASC, g.display_name ASC, o.sort_order ASC, o.display_name ASC`,
      [productIds]
    );
    const groups = new Map<string, Map<string, { record: Omit<ProductOptionGroupRecord, "options">; options: ProductOptionRecord[] }>>();
    for (const row of result.rows) {
      const productGroups = groups.get(row.product_id) ?? new Map();
      groups.set(row.product_id, productGroups);
      let group = productGroups.get(row.group_id);
      if (!group) {
        group = {
          record: {
            id: row.group_id,
            slug: row.group_slug,
            displayName: row.group_name,
            description: row.group_description,
            selectionType: row.selection_type,
            isRequired: row.is_required,
            minSelections: row.min_selections,
            maxSelections: row.max_selections
          },
          options: []
        };
        productGroups.set(row.group_id, group);
      }
      if (row.option_id) {
        group.options.push({
          id: row.option_id,
          sku: row.option_sku,
          displayName: row.option_name ?? "",
          description: row.option_description,
          isPaidExtra: row.is_paid_extra ?? Number(row.price_delta_minor ?? 0) > 0,
          priceDeltaMinor: Number(row.price_delta_minor ?? 0),
          isDefault: row.is_default ?? false,
          isAvailable: row.is_option_available ?? true
        });
      }
    }
    for (const [productId, productGroups] of groups) {
      byProduct.set(productId, [...productGroups.values()].map((entry) => ({ ...entry.record, options: entry.options })));
    }
    return byProduct;
  }

  private distanceExpression(params: unknown[], latitude: number | null, longitude: number | null, alias: string): string {
    if (latitude === null || longitude === null) return "NULL::double precision";
    const latIndex = params.push(latitude);
    const lngIndex = params.push(longitude);
    return `(6371.0 * 2 * asin(sqrt(
      power(sin(radians(ST_Y(${alias}.location) - $${latIndex}) / 2), 2) +
      cos(radians($${latIndex})) * cos(radians(ST_Y(${alias}.location))) *
      power(sin(radians(ST_X(${alias}.location) - $${lngIndex}) / 2), 2)
    )))`;
  }

  private async attachCategorySlugs(
    rows: readonly MerchantRow[],
    origin?: Readonly<{ latitude: number; longitude: number }>
  ): Promise<MerchantSummaryRecord[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const categories = await this.getPool().query<{ merchant_id: string; slug: string }>(
      `SELECT msc.merchant_id, sc.slug
       FROM merchant_service_categories msc
       JOIN service_categories sc ON sc.id = msc.service_category_id
       WHERE msc.merchant_id = ANY($1::uuid[]) AND sc.is_active = true
       ORDER BY sc.sort_order ASC`,
      [ids]
    );
    const byMerchant = new Map<string, string[]>();
    for (const row of categories.rows) {
      const list = byMerchant.get(row.merchant_id) ?? [];
      list.push(row.slug);
      byMerchant.set(row.merchant_id, list);
    }
    return rows.map((row) => mapMerchant(row, byMerchant.get(row.id) ?? [], origin));
  }
}

type CategoryRow = {
  id: string;
  slug: string;
  display_name: string;
  description: string | null;
  sort_order: number;
  merchant_count: number;
};

type MerchantRow = {
  id: string;
  created_at?: Date | string;
  slug: string;
  display_name: string;
  description: string | null;
  logo_url: string | null;
  cover_image_url: string | null;
  legal_name?: string | null;
  business_phone?: string | null;
  business_email?: string | null;
  website_url?: string | null;
  established_at?: Date | string | null;
  owner_display_name?: string | null;
  status?: string;
  owner_name?: string | null;
  owner_avatar_url?: string | null;
  gallery_urls?: unknown;
  business_kind?: string | null;
  storefront_enabled?: boolean;
  storefront_slug?: string | null;
  rating: string;
  rating_count: number;
  price_level: number;
  delivery_fee_minor: string;
  min_order_minor: string;
  delivery_radius_km: string;
  eta_min_minutes: number;
  eta_max_minutes: number;
  is_featured: boolean;
  tags: string[] | null;
  supports_pickup: boolean;
  allows_cash_at_pickup?: boolean;
  allows_scheduling: boolean;
  accepting_orders: boolean;
  cancellation_policy?: string | null;
  refund_policy?: string | null;
  pickup_instructions?: string | null;
  min_schedule_lead_minutes?: number;
  max_schedule_days?: number;
  location_name: string | null;
  address_line: string | null;
  opening_hours: Record<string, unknown> | null;
  latitude: number | string | null;
  longitude: number | string | null;
  is_open: boolean;
  is_deliverable: boolean;
  distance_km: number | string | null;
  today_hours: Record<string, { open?: string; close?: string; closed?: boolean }> | null;
  next_open_at: string | null;
  completed_orders?: number;
  is_verified?: boolean;
};

type ProductRow = {
  id: string;
  merchant_id: string;
  sku: string | null;
  display_name: string;
  description: string | null;
  image_url: string | null;
  base_price_minor: string;
  compare_at_price_minor?: string | number | null;
  currency: string;
  is_available: boolean;
  quantity_available: number | null;
  stock_state: ProductStockState;
  brand?: string | null;
  attributes?: Record<string, unknown> | null;
};

type FavoriteProductRow = ProductRow & {
  merchant_display_name: string;
};

type SearchProductRow = ProductRow & {
  merchant_slug: string;
  merchant_name: string;
  merchant_logo_url: string | null;
  merchant_cover_image_url: string | null;
  merchant_rating: string;
};

type OfferRow = {
  id: string;
  code: string;
  display_name: string;
  kind: string;
  value: string;
  currency: string;
  minimum_order_minor: string;
  maximum_discount_minor: string | null;
  merchant_id: string | null;
};

type BannerRow = {
  id: string;
  title: string;
  subtitle: string;
  code: string | null;
  cta_label: string;
  image_url: string | null;
  accent_color: string;
  target_category_slug: string | null;
  target_merchant_id: string | null;
};

type SuggestionRow = {
  kind: "merchant" | "product" | "service";
  label: string;
  subtitle: string | null;
  category_slug: string | null;
  target_id: string;
};

type RecentOrderRow = {
  id: string;
  order_number: string;
  status: string;
  created_at: Date;
  merchant_id: string;
  merchant_slug: string;
  merchant_name: string;
  merchant_logo_url: string | null;
  merchant_cover_image_url: string | null;
  items: Readonly<{ displayName: string; quantity: number }>[] | null;
};

function mapCategory(row: CategoryRow): ServiceCategoryRecord {
  return {
    id: row.id,
    slug: row.slug,
    displayName: row.display_name,
    description: row.description,
    sortOrder: row.sort_order,
    merchantCount: row.merchant_count
  };
}

function mapMerchant(
  row: MerchantRow,
  serviceCategorySlugs: readonly string[],
  origin?: Readonly<{ latitude: number; longitude: number }>
): MerchantSummaryRecord {
  return {
    id: row.id,
    ...(row.created_at ? { createdAt: new Date(row.created_at).toISOString() } : {}),
    slug: row.slug,
    displayName: row.display_name,
    description: row.description,
    logoUrl: row.logo_url,
    coverImageUrl: row.cover_image_url,
    serviceCategorySlugs,
    primaryLocationName: row.location_name,
    rating: Number(row.rating),
    ratingCount: row.rating_count,
    priceLevel: row.price_level,
    deliveryFeeMinor: Number(row.delivery_fee_minor),
    minOrderMinor: Number(row.min_order_minor),
    deliveryRadiusKm: Number(row.delivery_radius_km),
    etaMinMinutes: row.eta_min_minutes,
    etaMaxMinutes: row.eta_max_minutes,
    isFeatured: row.is_featured,
    tags: row.tags ?? [],
    businessKind: row.business_kind ?? null,
    storefrontEnabled: row.storefront_enabled ?? true,
    storefrontSlug: row.storefront_slug ?? null,
    isOpen: row.is_open && row.accepting_orders,
    isDeliverable: row.is_deliverable !== false,
    distanceKm: origin && row.latitude !== null && row.longitude !== null
      ? Math.round(haversineMeters(origin, { latitude: Number(row.latitude), longitude: Number(row.longitude) }) / 100) / 10
      : row.distance_km === null ? null : Math.round(Number(row.distance_km) * 10) / 10,
    todayHours: mapTodayHours(row.today_hours),
    nextOpenAt: row.next_open_at === null || row.next_open_at === undefined
      ? null
      : new Date(row.next_open_at as string | Date).toLocaleString("en-US", { weekday: "short", hour: "2-digit", minute: "2-digit" })
  };
}

function mapTodayHours(value: Record<string, unknown> | null): MerchantDayHours | null {
  if (!value || typeof value !== "object") return null;
  if (value.closed === true) return { closed: true, open: null, close: null };
  if (typeof value.open !== "string" || typeof value.close !== "string") return null;
  return { closed: false, open: value.open, close: value.close };
}

const WEEK_DAYS: readonly (readonly [string, string])[] = [
  ["mon", "Monday"],
  ["tue", "Tuesday"],
  ["wed", "Wednesday"],
  ["thu", "Thursday"],
  ["fri", "Friday"],
  ["sat", "Saturday"],
  ["sun", "Sunday"]
];

function weeklyHours(hours: Record<string, unknown>): readonly MerchantWeeklyHours[] {
  return WEEK_DAYS.map(([day, label]) => {
    const raw = (hours[day] ?? hours.default) as Record<string, unknown> | undefined;
    if (!raw || typeof raw !== "object") return { day, label, open: null, close: null, closed: false };
    if (raw.closed === true) return { day, label, open: null, close: null, closed: true };
    if (typeof raw.open !== "string" || typeof raw.close !== "string") {
      return { day, label, open: null, close: null, closed: false };
    }
    return { day, label, open: raw.open.slice(0, 5), close: raw.close.slice(0, 5), closed: false };
  });
}

function mapProduct(row: ProductRow, optionGroups: readonly ProductOptionGroupRecord[] = [], images: readonly { id: string; imageUrl: string; altText: string | null; sortOrder: number; isPrimary: boolean }[] = []): ProductRecord {
  const primaryImage = row.image_url ?? images.find((image) => image.isPrimary)?.imageUrl ?? images[0]?.imageUrl ?? null;
  return {
    id: row.id,
    merchantId: row.merchant_id,
    sku: row.sku,
    displayName: row.display_name,
    description: row.description,
    imageUrl: primaryImage,
    images,
    basePriceMinor: Number(row.base_price_minor),
    compareAtPriceMinor: row.compare_at_price_minor === null || row.compare_at_price_minor === undefined ? null : Number(row.compare_at_price_minor),
    currency: row.currency,
    isAvailable: row.is_available && (row.quantity_available === null || row.quantity_available > 0),
    quantityAvailable: row.quantity_available,
    stockState: row.stock_state ?? (row.is_available ? "in_stock" : "out_of_stock"),
    brand: row.brand ?? null,
    attributes: row.attributes ?? {},
    optionGroups
  };
}

function mapSearchProduct(row: SearchProductRow): SearchProductRecord {
  return {
    ...mapProduct(row),
    merchant: {
      id: row.merchant_id,
      slug: row.merchant_slug,
      displayName: row.merchant_name,
      logoUrl: row.merchant_logo_url,
      coverImageUrl: row.merchant_cover_image_url,
      rating: Number(row.merchant_rating)
    }
  };
}

function orderBy(sort: MerchantSort): string {
  switch (sort) {
    case "distance":
      return "distance_km ASC NULLS LAST, m.rating DESC";
    case "rating":
      return "m.rating DESC, m.rating_count DESC, distance_km ASC NULLS LAST";
    case "eta":
      return "eta_max_minutes ASC, eta_min_minutes ASC, distance_km ASC NULLS LAST";
    case "name":
      return "m.display_name ASC";
    default:
      return "m.is_featured DESC, m.rating DESC, m.rating_count DESC, distance_km ASC NULLS LAST";
  }
}

function escapeLike(value: string): string {
  return value.replace(/[%_\\]/g, "\\$&");
}


