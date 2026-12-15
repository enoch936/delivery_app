"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { apiBaseUrl, money } from "../../../lib/api";
import { flattenCategoryTree, getCategorySubtreeIds } from "../../../lib/category-tree";

type StoreDayHours = { closed: boolean; open: string | null; close: string | null };
type StoreWeeklyHours = { day: string; label: string; open: string | null; close: string | null; closed: boolean };
type StoreMerchant = {
  id: string;
  displayName: string;
  description: string | null;
  logoUrl: string | null;
  coverImageUrl: string | null;
  serviceCategorySlugs: string[];
  primaryLocationName: string | null;
  rating: number;
  ratingCount: number;
  deliveryFeeMinor: number;
  minOrderMinor: number;
  etaMinMinutes: number;
  etaMaxMinutes: number;
  tags: string[];
  businessKind: string | null;
  storefrontSlug: string | null;
  isOpen: boolean;
  todayHours: StoreDayHours | null;
  addressLine: string | null;
  weeklyHours: StoreWeeklyHours[];
  policy: { cancellationPolicy: string | null; refundPolicy: string | null };
  fulfillment: { supportsPickup: boolean; pickupInstructions: string | null };
  legalName: string | null;
  businessPhone: string | null;
  businessEmail: string | null;
  websiteUrl: string | null;
  establishedAt: string | null;
  galleryUrls: string[];
  ownerDisplayName?: string | null;
  owner?: { name?: string | null; avatarUrl?: string | null };
  status?: string | null;
  verificationStatus: string;
  isVerified: boolean;
  completedOrders: number;
  pickupLocations: Array<{ id: string; name: string; addressLine: string | null; latitude: number | null; longitude: number | null }>;
};
type StoreCategory = { id: string; parentId: string | null; slug: string; displayName: string; description: string | null; imageUrl: string | null; icon: string | null; sortOrder: number; isActive: boolean; productCount: number; children?: StoreCategory[] };
type StoreCategoryView = StoreCategory & { label: string; totalProductCount: number };
type StoreProductImage = { id: string; imageUrl: string; altText: string | null; sortOrder: number; isPrimary: boolean };
type StoreProduct = {
  id: string;
  categoryId: string | null;
  sku: string | null;
  displayName: string;
  description: string | null;
  imageUrl: string | null;
  images?: StoreProductImage[];
  basePriceMinor: number;
  compareAtPriceMinor?: number | null;
  currency: string;
  isAvailable: boolean;
  stockState: "in_stock" | "low_stock" | "out_of_stock";
  brand?: string | null;
  attributes?: Record<string, unknown>;
};
type StoreCatalog = { items: StoreProduct[]; total: number; categories: StoreCategory[] };
type ProductGroup = { key: string; label: string; items: StoreProduct[] };
type StorePromotion = { id: string; code: string; displayName: string; kind: "PERCENT" | "FIXED"; value: number; currency: string; minimumOrderMinor: number; maximumDiscountMinor: number | null; endsAt: string | null };
type StoreReview = { rating: number; comment: string | null; createdAt: string };
type StoreReviews = { average: number; count: number; items: StoreReview[] };
type MenuQrContext = { merchantId: string; code: string; fulfillmentMode: "pickup" | "table"; tableLabel: string | null; locationName: string | null };

async function fetchJson<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(`${apiBaseUrl()}${path}`, { signal, cache: "no-store" });
  const text = await response.text();
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    if (text) {
      try {
        const body = JSON.parse(text) as { message?: string | string[] };
        if (body.message) {
          message = Array.isArray(body.message) ? body.message.join(", ") : body.message;
        }
      } catch {
        // Keep the fallback message for non-JSON error bodies.
      }
    }
    throw new Error(message);
  }
  return (text ? JSON.parse(text) : null) as T;
}

async function fetchCatalog(merchantId: string, signal: AbortSignal): Promise<StoreCatalog> {
  const encoded = encodeURIComponent(merchantId);
  const route = isUuid(merchantId) ? `/v1/storefronts/id/${encoded}` : `/v1/storefronts/${encoded}`;
  const first = await fetchJson<StoreCatalog>(`${route}/products?limit=50&offset=0`, signal);
  if (first.items.length >= first.total) return first;
  const items = [...first.items];
  while (items.length < first.total) {
    const page = await fetchJson<StoreCatalog>(
      `${route}/products?limit=50&offset=${items.length}`,
      signal
    );
    if (page.items.length === 0) break;
    items.push(...page.items);
  }
  return { ...first, items };
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function safePublicUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null;
  } catch {
    return null;
  }
}

function isVideoMedia(value: string): boolean {
  try {
    return /\.(mp4|webm|ogg)$/i.test(new URL(value).pathname);
  } catch {
    return false;
  }
}

function businessKindLabel(kind: string | null): string | null {
  const labels: Record<string, string> = {
    restaurant: "Restaurant",
    grocery: "Grocery",
    retail: "Retail",
    pharmacy: "Pharmacy",
    electronics: "Electronics",
    fashion: "Fashion",
    industrial: "Industrial supplier",
    agriculture: "Agriculture",
    wholesale: "Wholesale",
    services: "Services",
    logistics: "Logistics",
    individual_seller: "Independent seller",
    other: "Business"
  };
  return kind ? labels[kind] ?? "Business" : null;
}

function flattenCategories(nodes: readonly StoreCategory[], parentLabels: readonly string[] = []): StoreCategoryView[] {
  return nodes.flatMap((node) => {
    const labels = [...parentLabels, node.displayName];
    const children = flattenCategories(node.children ?? [], labels);
    const totalProductCount = node.productCount + children.reduce((sum, child) => sum + (child.parentId === node.id ? child.totalProductCount : 0), 0);
    return [{ ...node, label: labels.join(" / "), totalProductCount }, ...children];
  });
}

function categorySelectionIds(nodes: readonly StoreCategory[], selectedId: string): Set<string> {
  return getCategorySubtreeIds(flattenCategoryTree(nodes), selectedId);
}

function stockLabel(product: StoreProduct): string {
  if (!product.isAvailable || product.stockState === "out_of_stock") return "Unavailable";
  if (product.stockState === "low_stock") return "Low stock";
  return "Available";
}

export default function StorePage() {
  const params = useParams<{ merchantId: string }>();
  const merchantId = params.merchantId;
  const [merchant, setMerchant] = useState<StoreMerchant | null>(null);
  const [catalog, setCatalog] = useState<StoreCatalog | null>(null);
  const [promotions, setPromotions] = useState<StorePromotion[]>([]);
  const [reviews, setReviews] = useState<StoreReviews | null>(null);
  const [menuQrContext, setMenuQrContext] = useState<MenuQrContext | null>(null);
  const [menuQrCode, setMenuQrCode] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);

  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get("menuQr");
    setMenuQrCode(code && /^[A-Za-z0-9][A-Za-z0-9_-]{5,127}$/.test(code) ? code : null);
  }, []);

  useEffect(() => {
    if (!merchantId) return;
    let active = true;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const detail = await fetchJson<StoreMerchant>(`${isUuid(merchantId) ? "/v1/storefronts/id" : "/v1/storefronts"}/${encodeURIComponent(merchantId)}`, controller.signal);
        const [products, campaignResult, reviewResult] = await Promise.all([
          fetchCatalog(merchantId, controller.signal),
          fetchJson<{ items: StorePromotion[] }>(`${apiBaseUrl()}/v1/promotions?merchantId=${encodeURIComponent(detail.id)}`, controller.signal).catch(() => ({ items: [] as StorePromotion[] })),
          fetchJson<StoreReviews>(`${apiBaseUrl()}/v1/reviews/merchant/${encodeURIComponent(detail.id)}?limit=3&offset=0`, controller.signal).catch(() => null)
        ]);
        const qrContext = menuQrCode
          ? await fetchJson<MenuQrContext>(`${apiBaseUrl()}/v1/menu/qr/${encodeURIComponent(menuQrCode)}`, controller.signal).catch(() => null)
          : null;
        if (!active) return;
        setMerchant(detail);
        setCatalog(products);
        setPromotions(campaignResult.items);
        setReviews(reviewResult);
        setMenuQrContext(qrContext?.merchantId === detail.id ? qrContext : null);
      } catch (cause) {
        if (!active || controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : "The storefront could not be loaded.");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
      controller.abort();
    };
  }, [merchantId, menuQrCode]);

  const categoryTree = catalog?.categories ?? [];
  const categories = flattenCategories(categoryTree).filter((category) => category.totalProductCount > 0);
  const products = catalog?.items ?? [];
  const catalogTotal = catalog?.total ?? products.length;

  const groups = useMemo<ProductGroup[]>(() => {
    const query = search.trim().toLowerCase();
    const selectedCategoryIds = selectedCategoryId
      ? categorySelectionIds(categoryTree, selectedCategoryId)
      : null;
    const matches = products.filter((product) => {
      if (selectedCategoryIds && (!product.categoryId || !selectedCategoryIds.has(product.categoryId))) return false;
      if (!query) return true;
      const haystack = `${product.displayName} ${product.description ?? ""} ${product.sku ?? ""}`.toLowerCase();
      return haystack.includes(query);
    });
    if (categories.length === 0) {
      return matches.length > 0 ? [{ key: "__all", label: "Menu", items: matches }] : [];
    }
    if (selectedCategoryId) {
      const category = categories.find((entry) => entry.id === selectedCategoryId);
      return [{ key: selectedCategoryId, label: category?.label ?? "Products", items: matches }];
    }
    const knownIds = new Set(categories.map((category) => category.id));
    const byCategory = new Map<string, StoreProduct[]>();
    const uncategorised: StoreProduct[] = [];
    for (const product of matches) {
      if (product.categoryId && knownIds.has(product.categoryId)) {
        const bucket = byCategory.get(product.categoryId);
        if (bucket) bucket.push(product);
        else byCategory.set(product.categoryId, [product]);
      } else {
        uncategorised.push(product);
      }
    }
    const result: ProductGroup[] = [];
    for (const category of categories) {
      const items = byCategory.get(category.id);
      if (items && items.length > 0) {
        result.push({ key: category.id, label: category.label, items });
      }
    }
    if (uncategorised.length > 0) {
      result.push({ key: "__other", label: "Other items", items: uncategorised });
    }
    return result;
  }, [products, categories, search, selectedCategoryId]);

  const visibleCount = groups.reduce((total, group) => total + group.items.length, 0);

  const selectCategory = useCallback((categoryId: string | null) => {
    setSelectedCategoryId(categoryId);
  }, []);

  if (loading) {
    return (
      <main className="storefront">
        <div className="store-shell">
          <div className="store-loading">
            <div className="store-spinner" />
            <p>Opening the storefront…</p>
          </div>
        </div>
      </main>
    );
  }

  if (error || !merchant) {
    return (
      <main className="storefront">
        <div className="store-shell">
          <div className="store-error">
            <p className="store-eyebrow">STOREFRONT</p>
            <h1>We could not load this store</h1>
            <p>{error ?? "The store you are looking for is not available right now."}</p>
          </div>
        </div>
      </main>
    );
  }

  const initial = merchant.displayName.trim().charAt(0).toUpperCase() || "S";
  const todayHours = merchant.todayHours;
  const hoursLabel = todayHours
    ? todayHours.closed
      ? "Closed today"
      : `${todayHours.open ?? ""} – ${todayHours.close ?? ""}`
    : "Hours unavailable";
  const coverUrl = safePublicUrl(merchant.coverImageUrl);
  const logoUrl = safePublicUrl(merchant.logoUrl);
  const websiteUrl = safePublicUrl(merchant.websiteUrl);

  return (
    <main className="storefront">
      <div className="store-shell">
        <div className="store-topbar">
          <a className="store-back" href="/">
            <span aria-hidden="true">←</span> Back to menu
          </a>
        </div>
        <header className="store-hero">
          {coverUrl ? (
            <div
              className="store-cover"
              style={{ backgroundImage: `url("${coverUrl}")` }}
              role="img"
              aria-label={`${merchant.displayName} cover image`}
            />
          ) : (
            <div className="store-cover store-cover-fallback" />
          )}
          <div className="store-identity">
            <div className="store-logo">
              {logoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={logoUrl} alt={`${merchant.displayName} logo`} />
              ) : (
                <span>{initial}</span>
              )}
            </div>
            <div className="store-title">
              <p className={`store-open ${merchant.isOpen ? "open" : "closed"}`}>
                {merchant.isOpen ? "Open now" : "Closed"} · {hoursLabel}
              </p>
              <h1>
                {merchant.displayName}
                {merchant.isVerified ? <span className="store-verified" title="Business documents reviewed and approved">✓ Verified business</span> : null}
              </h1>
              {businessKindLabel(merchant.businessKind) ? <p className="store-kind">{businessKindLabel(merchant.businessKind)}</p> : null}
              <p className="store-stats">
                <span>★ {merchant.rating.toFixed(1)}</span>
                <span>{merchant.ratingCount} ratings</span>
                {merchant.completedOrders > 0 ? <span>{merchant.completedOrders.toLocaleString()} orders delivered</span> : null}
                <span>{merchant.etaMinMinutes}–{merchant.etaMaxMinutes} min</span>
                <span>Delivery {money(merchant.deliveryFeeMinor)}</span>
                <span>Min {money(merchant.minOrderMinor)}</span>
              </p>
              {merchant.addressLine ? (
                <p className="store-address">
                  {merchant.primaryLocationName ? `${merchant.primaryLocationName} · ` : ""}
                  {merchant.addressLine}
                </p>
              ) : null}
              {merchant.tags.length > 0 ? (
                <div className="store-tags">
                  {merchant.tags.map((tag) => (
                    <span key={tag}>{tag}</span>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </header>

        {promotions.length > 0 ? (
          <section className="store-panel" aria-labelledby="store-offers">
            <div className="store-section-head">
              <div><p className="store-eyebrow">LIMITED OFFERS</p><h2 id="store-offers">Current campaigns</h2></div>
              <span className="store-count">{promotions.length} offers</span>
            </div>
            <div className="store-offers">
              {promotions.map((promotion) => (
                <article className="store-offer" key={promotion.id}>
                  <div><strong>{promotion.displayName}</strong><p>{promotion.kind === "PERCENT" ? `${promotion.value}% off` : `${money(promotion.value, promotion.currency)} off`}{promotion.maximumDiscountMinor !== null ? ` · up to ${money(promotion.maximumDiscountMinor, promotion.currency)}` : ""}</p></div>
                  <div className="store-offer-code"><small>USE CODE</small><strong>{promotion.code}</strong></div>
                  {promotion.minimumOrderMinor > 0 ? <small>From {money(promotion.minimumOrderMinor, promotion.currency)}</small> : null}
                  {promotion.endsAt ? <small>Ends {new Date(promotion.endsAt).toLocaleDateString()}</small> : null}
                </article>
              ))}
            </div>
          </section>
        ) : null}

        <section className="store-panel" aria-labelledby="store-products">
          <div className="store-section-head">
            <div>
              <p className="store-eyebrow">BROWSE</p>
              <h2 id="store-products">Products &amp; services</h2>
            </div>
            <span className="store-count">{visibleCount} items</span>
          </div>

          {menuQrContext ? (
            <div className="store-note" role="status">
              <strong>{menuQrContext.fulfillmentMode === "table" ? `Table ${menuQrContext.tableLabel ?? ""}` : "Pickup menu"}</strong>
              <span> · {menuQrContext.locationName ?? merchant.primaryLocationName ?? merchant.displayName}</span>
              <p>Live catalog and availability. Scan this code in the delivery_app customer app to customize items and submit the order.</p>
            </div>
          ) : null}

          <label className="store-search">
            <span aria-hidden="true">⌕</span>
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search this store"
              aria-label="Search products and services"
            />
          </label>

          {categories.length > 0 ? (
            <div className="store-categories">
              <div className="store-chips" role="group" aria-label="Filter products by category">
                <button
                  type="button"
                  aria-pressed={selectedCategoryId === null}
                  className={selectedCategoryId === null ? "store-chip active" : "store-chip"}
                  onClick={() => selectCategory(null)}
                >
                  <span className="store-chip-label">All</span><span className="store-chip-count">{catalogTotal}</span>
                </button>
                {categories.map((category) => (
                  <button
                    key={category.id}
                    type="button"
                    aria-pressed={selectedCategoryId === category.id}
                    className={selectedCategoryId === category.id ? "store-chip active" : "store-chip"}
                    onClick={() => selectCategory(category.id)}
                  >
                    {safePublicUrl(category.imageUrl) ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img className="store-chip-image" src={safePublicUrl(category.imageUrl) ?? undefined} alt="" loading="lazy" />
                    ) : category.icon ? <span className="store-chip-icon" aria-hidden="true">{category.icon}</span> : null}
                    <span className="store-chip-label">{category.label}</span>
                    <span className="store-chip-count">{category.totalProductCount}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {groups.length === 0 ? (
            <div className="store-empty">
              <h3>{products.length === 0 ? "No products yet" : "Nothing matches your search"}</h3>
              <p>
                {products.length === 0
                  ? "This store has not published products and services yet."
                  : "Try a different category or search term."}
              </p>
            </div>
          ) : (
            groups.map((group) => (
              <div className="store-group" key={group.key}>
                <h3 className="store-group-title">
                  <span aria-hidden="true" />
                  {group.label}
                  <small>{group.items.length}</small>
                </h3>
                <div className="store-grid">
                  {group.items.map((product) => {
                    const imageUrl = safePublicUrl(product.images?.[0]?.imageUrl) ?? safePublicUrl(product.imageUrl);
                    const specs = Object.entries(product.attributes ?? {})
                      .filter(([, value]) => ["string", "number", "boolean"].includes(typeof value))
                      .slice(0, 3);
                    return <article className="store-product" key={product.id}>
                      {imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={imageUrl} alt={product.images?.[0]?.altText ?? product.displayName} loading="lazy" />
                      ) : (
                        <div className="store-product-art" aria-hidden="true">
                          {product.displayName.trim().charAt(0).toUpperCase() || "•"}
                        </div>
                      )}
                      <div className="store-product-body">
                        <strong>{product.displayName}</strong>
                        {product.brand ? <small className="store-product-brand">{product.brand}</small> : null}
                        {product.description ? <p>{product.description}</p> : null}
                        {specs.length > 0 ? <p className="store-product-specs">{specs.map(([key, value]) => `${key}: ${String(value)}`).join(" · ")}</p> : null}
                        {(product.images?.length ?? 0) > 1 ? <small className="store-product-brand">{product.images?.length} photos</small> : null}
                        <div className="store-product-foot">
                          <span><b>{money(product.basePriceMinor, product.currency || "ETB")}</b>{product.compareAtPriceMinor && product.compareAtPriceMinor > product.basePriceMinor ? <del>{money(product.compareAtPriceMinor, product.currency || "ETB")}</del> : null}</span>
                          <span className={`store-stock ${!product.isAvailable || product.stockState === "out_of_stock" ? "out" : ""}`}>
                            {stockLabel(product)}
                          </span>
                        </div>
                      </div>
                    </article>;
                  })}
                </div>
              </div>
            ))
          )}
        </section>

        {reviews && reviews.count > 0 ? (
          <section className="store-panel" aria-labelledby="store-reviews">
            <div className="store-section-head">
              <div><p className="store-eyebrow">CUSTOMER FEEDBACK</p><h2 id="store-reviews">Ratings &amp; reviews</h2></div>
              <span className="store-count">★ {reviews.average.toFixed(1)} · {reviews.count} ratings</span>
            </div>
            {reviews.items.some((review) => review.comment?.trim()) ? (
              <div className="store-reviews">
                {reviews.items.filter((review) => review.comment?.trim()).map((review, index) => (
                  <article className="store-review" key={`${review.createdAt}-${index}`}>
                    <div><strong>Customer</strong><span aria-label={`${review.rating} out of 5 stars`}>{"★".repeat(Math.max(0, Math.min(5, review.rating)))}</span></div>
                    <p>{review.comment}</p><small>{new Date(review.createdAt).toLocaleDateString()}</small>
                  </article>
                ))}
              </div>
            ) : <p className="store-note">Customers have left {reviews.count} ratings.</p>}
          </section>
        ) : null}

        <section className="store-panel" aria-labelledby="store-hours">
          <div className="store-section-head">
            <div>
              <p className="store-eyebrow">VISIT</p>
              <h2 id="store-hours">Opening hours</h2>
            </div>
            <span className={`store-count ${merchant.isOpen ? "open" : "closed"}`}>
              {merchant.isOpen ? "Open now" : "Closed"}
            </span>
          </div>
          <ul className="store-hours">
            {merchant.weeklyHours.map((entry) => (
              <li key={entry.day} className={entry.closed ? "closed" : undefined}>
                <span>{entry.label}</span>
                <span>{entry.closed ? "Closed" : `${entry.open ?? ""} – ${entry.close ?? ""}`}</span>
              </li>
            ))}
          </ul>
          {merchant.fulfillment.supportsPickup && merchant.fulfillment.pickupInstructions ? (
            <p className="store-note">{merchant.fulfillment.pickupInstructions}</p>
          ) : null}
        </section>

        {(merchant.legalName || merchant.businessPhone || merchant.businessEmail || merchant.websiteUrl || merchant.establishedAt || merchant.ownerDisplayName || merchant.owner?.name) ? (
          <section className="store-panel" aria-labelledby="store-business">
            <div className="store-section-head">
              <div>
                <p className="store-eyebrow">BUSINESS</p>
                <h2 id="store-business">Store details</h2>
              </div>
            </div>
            <dl className="detail-list">
              {merchant.legalName ? <div><dt>Legal name</dt><dd>{merchant.legalName}</dd></div> : null}
              {((merchant.owner?.name ?? merchant.ownerDisplayName) || merchant.owner?.avatarUrl) ? (
                <div>
                  <dt>Owner / representative</dt>
                  <dd>
                    {merchant.owner?.avatarUrl ? (
                      <img
                        src={merchant.owner.avatarUrl}
                        alt={`${merchant.owner.name ?? "Business owner"} profile`}
                        className="store-thumb"
                        loading="lazy"
                      />
                    ) : null}
                    {merchant.owner?.name ?? merchant.ownerDisplayName}
                  </dd>
                </div>
              ) : null}
              {merchant.establishedAt ? <div><dt>Established</dt><dd>{merchant.establishedAt}</dd></div> : null}
              {merchant.completedOrders > 0 ? <div><dt>Completed orders</dt><dd>{merchant.completedOrders.toLocaleString()}</dd></div> : null}
              <div><dt>Verification</dt><dd>{merchant.isVerified ? "Verified business" : "Documents under review"}</dd></div>
              {merchant.businessPhone ? <div><dt>Phone</dt><dd>{merchant.businessPhone}</dd></div> : null}
              {merchant.businessEmail ? <div><dt>Email</dt><dd>{merchant.businessEmail}</dd></div> : null}
              {websiteUrl ? <div><dt>Website</dt><dd><a href={websiteUrl} target="_blank" rel="noopener noreferrer">{websiteUrl}</a></dd></div> : null}
            </dl>
          </section>
        ) : null}

        {merchant.pickupLocations?.length ? (
          <section className="store-panel" aria-labelledby="store-branches">
            <div className="store-section-head">
              <div>
                <p className="store-eyebrow">LOCATIONS</p>
                <h2 id="store-branches">Branches</h2>
              </div>
              <span className="store-count">{merchant.pickupLocations.length} {merchant.pickupLocations.length === 1 ? "location" : "locations"}</span>
            </div>
            <ul className="store-branches">
              {merchant.pickupLocations.map((location) => (
                <li key={location.id}>
                  <strong>{location.name}</strong>
                  <span>{location.addressLine ?? "Address not published"}</span>
                  {location.latitude !== null && location.longitude !== null ? (
                    <a href={`https://www.google.com/maps/search/?api=1&query=${location.latitude},${location.longitude}`} target="_blank" rel="noopener noreferrer">Open in maps</a>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {merchant.galleryUrls?.length ? (
          <section className="store-panel" aria-labelledby="store-gallery">
              <div className="store-section-head">
              <div>
                <p className="store-eyebrow">GALLERY</p>
                  <h2 id="store-gallery">Media gallery</h2>
              </div>
            </div>
            <div className="store-grid">
              {merchant.galleryUrls.map((url) => (
                <article className="store-product" key={url}>
                    {safePublicUrl(url) ? isVideoMedia(url)
                      ? <video controls preload="metadata" aria-label={`${merchant.displayName} video`} src={safePublicUrl(url) ?? undefined}>Video playback is not supported by this browser.</video>
                      : <img src={safePublicUrl(url) ?? undefined} alt={`${merchant.displayName} photo`} loading="lazy" />
                      : <span>Media unavailable</span>}
                </article>
              ))}
            </div>
          </section>
        ) : null}

        {merchant.description ? (
          <section className="store-panel" aria-labelledby="store-story">
            <div className="store-section-head">
              <div>
                <p className="store-eyebrow">ABOUT</p>
                <h2 id="store-story">Our Story</h2>
              </div>
            </div>
            <p className="store-story">{merchant.description}</p>
          </section>
        ) : null}

        {merchant.policy.cancellationPolicy || merchant.policy.refundPolicy ? (
          <section className="store-panel" aria-labelledby="store-policies">
            <div className="store-section-head">
              <div>
                <p className="store-eyebrow">GOOD TO KNOW</p>
                <h2 id="store-policies">Policies</h2>
              </div>
            </div>
            {merchant.policy.cancellationPolicy ? (
              <div className="store-policy">
                <strong>Cancellations</strong>
                <p>{merchant.policy.cancellationPolicy}</p>
              </div>
            ) : null}
            {merchant.policy.refundPolicy ? (
              <div className="store-policy">
                <strong>Refunds</strong>
                <p>{merchant.policy.refundPolicy}</p>
              </div>
            ) : null}
          </section>
        ) : null}

        <footer className="store-footer">
          <span>{merchant.displayName}</span>
          <span>Powered by delivery_app</span>
        </footer>
      </div>
    </main>
  );
}
