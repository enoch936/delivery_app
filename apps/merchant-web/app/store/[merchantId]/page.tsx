"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { apiBaseUrl, money } from "../../../lib/api";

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
  ownerDisplayName: string | null;
  verificationStatus: string;
  verificationNote: string | null;
  galleryUrls: string[];
};
type StoreCategory = { id: string; parentId: string | null; slug: string; displayName: string; description: string | null; imageUrl: string | null; icon: string | null; sortOrder: number; isActive: boolean; productCount: number; children?: StoreCategory[] };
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
};
type StoreCatalog = { items: StoreProduct[]; total: number; categories: StoreCategory[] };
type ProductGroup = { key: string; label: string; items: StoreProduct[] };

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
  const first = await fetchJson<StoreCatalog>(`/v1/merchants/${encoded}/products?limit=50&offset=0`, signal);
  if (first.items.length >= first.total) return first;
  const items = [...first.items];
  while (items.length < first.total) {
    const page = await fetchJson<StoreCatalog>(
      `/v1/merchants/${encoded}/products?limit=50&offset=${items.length}`,
      signal
    );
    if (page.items.length === 0) break;
    items.push(...page.items);
  }
  return { ...first, items };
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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);

  useEffect(() => {
    if (!merchantId) return;
    let active = true;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const [detail, products] = await Promise.all([
          fetchJson<StoreMerchant>(`/v1/merchants/${encodeURIComponent(merchantId)}`, controller.signal),
          fetchCatalog(merchantId, controller.signal)
        ]);
        if (!active) return;
        setMerchant(detail);
        setCatalog(products);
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
  }, [merchantId]);

  const categories = (catalog?.categories ?? []).filter((category) => category.productCount > 0);
  const products = catalog?.items ?? [];
  const catalogTotal = catalog?.total ?? products.length;

  const groups = useMemo<ProductGroup[]>(() => {
    const query = search.trim().toLowerCase();
    const matches = products.filter((product) => {
      if (selectedCategoryId && product.categoryId !== selectedCategoryId) return false;
      if (!query) return true;
      const haystack = `${product.displayName} ${product.description ?? ""} ${product.sku ?? ""}`.toLowerCase();
      return haystack.includes(query);
    });
    if (categories.length === 0) {
      return matches.length > 0 ? [{ key: "__all", label: "Menu", items: matches }] : [];
    }
    if (selectedCategoryId) {
      const category = categories.find((entry) => entry.id === selectedCategoryId);
      return [{ key: selectedCategoryId, label: category?.displayName ?? "Products", items: matches }];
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
        result.push({ key: category.id, label: category.displayName, items });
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

  return (
    <main className="storefront">
      <div className="store-shell">
        <div className="store-topbar">
          <a className="store-back" href="/">
            <span aria-hidden="true">←</span> Back to menu
          </a>
        </div>
        <header className="store-hero">
          {merchant.coverImageUrl ? (
            <div
              className="store-cover"
              style={{ backgroundImage: `url(${merchant.coverImageUrl})` }}
              role="img"
              aria-label={`${merchant.displayName} cover image`}
            />
          ) : (
            <div className="store-cover store-cover-fallback" />
          )}
          <div className="store-identity">
            <div className="store-logo">
              {merchant.logoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={merchant.logoUrl} alt={`${merchant.displayName} logo`} />
              ) : (
                <span>{initial}</span>
              )}
            </div>
            <div className="store-title">
              <p className={`store-open ${merchant.isOpen ? "open" : "closed"}`}>
                {merchant.isOpen ? "Open now" : "Closed"} · {hoursLabel}
              </p>
              <h1>{merchant.displayName}</h1>
              <p className="store-stats">
                <span>★ {merchant.rating.toFixed(1)}</span>
                <span>{merchant.ratingCount} ratings</span>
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

        <section className="store-panel" aria-labelledby="store-products">
          <div className="store-section-head">
            <div>
              <p className="store-eyebrow">BROWSE</p>
              <h2 id="store-products">Products &amp; services</h2>
            </div>
            <span className="store-count">{visibleCount} items</span>
          </div>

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
              <div className="store-chips" role="tablist" aria-label="Categories">
                <button
                  type="button"
                  role="tab"
                  aria-selected={selectedCategoryId === null}
                  className={selectedCategoryId === null ? "store-chip active" : "store-chip"}
                  onClick={() => selectCategory(null)}
                >
                  All <span>{catalogTotal}</span>
                </button>
                {categories.map((category) => (
                  <button
                    key={category.id}
                    type="button"
                    role="tab"
                    aria-selected={selectedCategoryId === category.id}
                    className={selectedCategoryId === category.id ? "store-chip active" : "store-chip"}
                    onClick={() => selectCategory(category.id)}
                  >
                    {category.parentId ? `? ${category.displayName}` : category.displayName} <span>{category.productCount}</span>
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
                  {group.items.map((product) => (
                    <article className="store-product" key={product.id}>
                      {product.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={product.imageUrl} alt={product.displayName} loading="lazy" />
                      ) : (
                        <div className="store-product-art" aria-hidden="true">
                          {product.displayName.trim().charAt(0).toUpperCase() || "•"}
                        </div>
                      )}
                      <div className="store-product-body">
                        <strong>{product.displayName}</strong>
                        {product.description ? <p>{product.description}</p> : null}
                        <div className="store-product-foot">
                          <b>{money(product.basePriceMinor, product.currency || "ETB")}</b>
                          <span className={`store-stock ${!product.isAvailable || product.stockState === "out_of_stock" ? "out" : ""}`}>
                            {stockLabel(product)}
                          </span>
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              </div>
            ))
          )}
        </section>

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

        {(merchant.ownerDisplayName || merchant.legalName || merchant.businessPhone || merchant.businessEmail || merchant.websiteUrl || merchant.establishedAt || merchant.verificationStatus) ? (
          <section className="store-panel" aria-labelledby="store-business">
            <div className="store-section-head">
              <div>
                <p className="store-eyebrow">BUSINESS</p>
                <h2 id="store-business">Store details</h2>
              </div>
              <span className={`store-count ${merchant.verificationStatus === "active" ? "open" : "closed"}`}>{merchant.verificationStatus === "active" ? "Verified" : merchant.verificationStatus}</span>
            </div>
            <dl className="detail-list">
              {merchant.ownerDisplayName ? <div><dt>Owner / contact</dt><dd>{merchant.ownerDisplayName}</dd></div> : null}
              {merchant.legalName ? <div><dt>Legal name</dt><dd>{merchant.legalName}</dd></div> : null}
              {merchant.establishedAt ? <div><dt>Established</dt><dd>{merchant.establishedAt}</dd></div> : null}
              {merchant.businessPhone ? <div><dt>Phone</dt><dd>{merchant.businessPhone}</dd></div> : null}
              {merchant.businessEmail ? <div><dt>Email</dt><dd>{merchant.businessEmail}</dd></div> : null}
              {merchant.websiteUrl ? <div><dt>Website</dt><dd><a href={merchant.websiteUrl} target="_blank" rel="noreferrer">{merchant.websiteUrl}</a></dd></div> : null}
            </dl>
            {merchant.verificationNote ? <p className="store-note">{merchant.verificationNote}</p> : null}
          </section>
        ) : null}

        {merchant.galleryUrls?.length ? (
          <section className="store-panel" aria-labelledby="store-gallery">
            <div className="store-section-head">
              <div>
                <p className="store-eyebrow">GALLERY</p>
                <h2 id="store-gallery">Photos</h2>
              </div>
            </div>
            <div className="store-grid">
              {merchant.galleryUrls.map((url) => (
                <article className="store-product" key={url}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={url} alt={`${merchant.displayName} photo`} loading="lazy" />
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
