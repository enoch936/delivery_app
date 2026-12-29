"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { apiBaseUrl, money } from "../../../lib/api";
import { flattenCategoryTree, getCategorySubtreeIds } from "../../../lib/category-tree";
import {
  loadStorefrontSession,
  requestStorefrontOtp,
  saveStorefrontSession,
  storefrontApi,
  storefrontIdempotencyKey,
  verifyStorefrontOtp,
  type StoreCart,
  type StorefrontSession
} from "../../../lib/storefront-api";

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
  fulfillment: { supportsPickup: boolean; allowsCashAtPickup: boolean; pickupInstructions: string | null };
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
  optionGroups?: Array<{
    id: string; displayName: string; selectionType: "single" | "multi"; isRequired: boolean;
    minSelections: number; maxSelections: number;
    options: Array<{ id: string; displayName: string; priceDeltaMinor: number; isDefault: boolean; isAvailable: boolean }>;
  }>;
};
type StoreCatalog = { items: StoreProduct[]; total: number; categories: StoreCategory[] };
type ProductGroup = { key: string; label: string; items: StoreProduct[] };
type StorePromotion = { id: string; code: string; displayName: string; kind: "PERCENT" | "FIXED"; value: number; currency: string; minimumOrderMinor: number; maximumDiscountMinor: number | null; endsAt: string | null };
type StoreReview = { rating: number; comment: string | null; createdAt: string };
type StoreReviews = { average: number; count: number; items: StoreReview[] };
type StoreSocialPost = {
  id: string; body: string | null; createdAt: string; authorName: string; authorAvatarUrl: string | null;
  likeCount: number; commentCount: number; shareCount: number;
  media: Array<{ id: string; contentType: string; url: string }>;
  product: { id: string; name: string; imageUrl: string | null; priceMinor: number; currency: string; merchantId: string; merchantName: string } | null;
  promotion: { id: string; name: string; code: string; imageUrl: string | null; merchantName: string } | null;
};
type MenuQrContext = { merchantId: string; code: string; locationId: string; fulfillmentMode: "pickup" | "table"; tableLabel: string | null; locationName: string };
type CheckoutQuote = {
  quoteId: string;
  breakdown: { itemsSubtotalMinor: number; deliveryFeeMinor: number; distanceFeeMinor: number; nightSurchargeMinor: number; serviceFeeMinor: number; discountMinor: number; taxMinor: number; tipMinor: number; totalMinor: number; currency: string };
};
type PaymentConfig = { payments?: { methods?: string[] } };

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
  const first = await fetchJson<StoreCatalog>(`${route}/products?limit=20&offset=0`, signal);
  if (first.items.length >= first.total) return first;
  const items = [...first.items];
  while (items.length < first.total) {
    const page = await fetchJson<StoreCatalog>(
      `${route}/products?limit=20&offset=${items.length}`,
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
    if (value.startsWith("//")) return null;
    const base = new URL(apiBaseUrl());
    const parsed = value.startsWith("/")
      ? new URL(`${base.pathname.replace(/\/$/, "")}${value}`, base.origin)
      : new URL(value);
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

function businessKindLabel(kind: string | null, language: "en" | "am" = "en"): string | null {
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
    hotel: "Hotel · Book a stay",
    guest_house: "Guest house · Book a stay",
    pension: "Pension · Book a stay",
    individual_seller: "Independent seller",
    other: "Business"
  };
  const amharic: Record<string, string> = {
    restaurant: "ምግብ ቤት", grocery: "ግሮሰሪ", retail: "ችርቻሮ", pharmacy: "ፋርማሲ",
    electronics: "ኤሌክትሮኒክስ", fashion: "ፋሽን", industrial: "የኢንዱስትሪ አቅራቢ",
    agriculture: "ግብርና", wholesale: "ጅምላ", services: "አገልግሎቶች",
    logistics: "ሎጂስቲክስ", hotel: "ሆቴል · ማስያዝ", guest_house: "የእንግዳ ማረፊያ · ማስያዝ", pension: "ፔንሽን · ማስያዝ", individual_seller: "ገለልተኛ ሻጭ", other: "ንግድ"
  };
  if (language === "am") return kind ? amharic[kind] ?? "ንግድ" : null;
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

function stockLabel(product: StoreProduct, language: "en" | "am"): string {
  if (!product.isAvailable || product.stockState === "out_of_stock") return language === "am" ? "የለም" : "Unavailable";
  if (product.stockState === "low_stock") return language === "am" ? "እየቀነሰ ነው" : "Low stock";
  return language === "am" ? "አለ" : "Available";
}

export default function StorePage() {
  const params = useParams<{ merchantId: string }>();
  const merchantId = params.merchantId;
  const [merchant, setMerchant] = useState<StoreMerchant | null>(null);
  const [catalog, setCatalog] = useState<StoreCatalog | null>(null);
  const [promotions, setPromotions] = useState<StorePromotion[]>([]);
  const [reviews, setReviews] = useState<StoreReviews | null>(null);
  const [socialPosts, setSocialPosts] = useState<StoreSocialPost[]>([]);
  const [menuQrContext, setMenuQrContext] = useState<MenuQrContext | null>(null);
  const [menuQrCode, setMenuQrCode] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);
  const [language, setLanguage] = useState<"en" | "am">("en");
  const [cart, setCart] = useState<StoreCart | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const [cartBusy, setCartBusy] = useState(false);
  const [cartError, setCartError] = useState<string | null>(null);
  const [customizingProduct, setCustomizingProduct] = useState<StoreProduct | null>(null);
  const [draftOptions, setDraftOptions] = useState<Record<string, string[]>>({});
  const [storeSession, setStoreSession] = useState<StorefrontSession | null>(null);
  const [paymentMethods, setPaymentMethods] = useState<string[]>([]);
  const [checkoutStage, setCheckoutStage] = useState<"cart" | "login" | "verify" | "payment" | "done">("cart");
  const [checkoutQuote, setCheckoutQuote] = useState<CheckoutQuote | null>(null);
  const [orderIdempotencyKey, setOrderIdempotencyKey] = useState("");
  const [paymentIdempotencyKey, setPaymentIdempotencyKey] = useState("");
  const [selectedPaymentMethod, setSelectedPaymentMethod] = useState("");
  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [otpChallengeId, setOtpChallengeId] = useState("");
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [checkoutMessage, setCheckoutMessage] = useState<string | null>(null);
  const [paymentReturn, setPaymentReturn] = useState<"success" | "cancelled" | null>(null);

  const tr = (english: string, amharic: string) => language === "am" ? amharic : english;

  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get("menuQr");
    setMenuQrCode(code && /^[A-Za-z0-9][A-Za-z0-9_-]{5,127}$/.test(code) ? code : null);
    const result = new URLSearchParams(window.location.search).get("paymentResult");
    if (result === "success" || result === "cancelled") setPaymentReturn(result);
    setStoreSession(loadStorefrontSession());
  }, []);

  useEffect(() => {
    if (!merchant?.id) return;
    let active = true;
    void (async () => {
      try {
        const config = await fetchJson<PaymentConfig>("/v1/config", new AbortController().signal).catch(() => null);
        if (active) setPaymentMethods(config?.payments?.methods ?? []);
        const session = loadStorefrontSession();
        if (session) {
          await storefrontApi("/v1/cart/merge", { method: "POST", body: JSON.stringify({ merchantId: merchant.id }) }).catch(() => undefined);
        }
        const next = await storefrontApi<StoreCart>(`/v1/cart?merchantId=${encodeURIComponent(merchant.id)}`);
        if (active) setCart(next);
      } catch {
        if (active) setCartError("Your cart is temporarily unavailable. You can keep browsing and try again.");
      }
    })();
    return () => { active = false; };
  }, [merchant?.id]);

  const availablePaymentMethods = paymentMethods.filter((method) =>
    method !== "cash" || merchant?.fulfillment.allowsCashAtPickup === true
  );

  async function reloadCart() {
    if (!merchant?.id) return;
    const next = await storefrontApi<StoreCart>(`/v1/cart?merchantId=${encodeURIComponent(merchant.id)}`);
    setCart(next);
  }

  async function addProduct(product: StoreProduct, optionIds: string[] = []): Promise<boolean> {
    if (!merchant || !product.isAvailable) return false;
    setCartBusy(true);
    setCartError(null);
    try {
      const next = await storefrontApi<StoreCart>("/v1/cart/items", {
        method: "POST",
        body: JSON.stringify({ productId: product.id, quantity: 1, optionIds })
      });
      setCart(next);
      setCartOpen(true);
      setCheckoutStage("cart");
      return true;
    } catch (cause) {
      setCartError(cause instanceof Error ? cause.message : "This item could not be added.");
      return false;
    } finally {
      setCartBusy(false);
    }
  }

  function customizeOrAdd(product: StoreProduct) {
    const groups = product.optionGroups ?? [];
    if (groups.length === 0) {
      void addProduct(product);
      return;
    }
    setDraftOptions(Object.fromEntries(groups.map((group) => [
      group.id, group.options.filter((option) => option.isDefault && option.isAvailable).map((option) => option.id)
    ])));
    setCustomizingProduct(product);
  }

  async function updateCartQuantity(itemId: string, quantity: number) {
    if (!merchant) return;
    setCartBusy(true);
    try {
      const next = await storefrontApi<StoreCart>(`/v1/cart/items/${encodeURIComponent(itemId)}`, {
        method: "PATCH", body: JSON.stringify({ quantity })
      });
      setCart(next);
    } catch (cause) {
      setCartError(cause instanceof Error ? cause.message : "The cart could not be updated.");
    } finally {
      setCartBusy(false);
    }
  }

  async function prepareCheckout() {
    if (!merchant || !cart?.itemCount) return;
    if (!loadStorefrontSession()) {
      setCheckoutStage("login");
      return;
    }
    setCheckoutBusy(true);
    setCheckoutError(null);
    try {
      await storefrontApi<StoreCart>("/v1/cart/merge", { method: "POST", body: JSON.stringify({ merchantId: merchant.id }) });
      const mergedCart = await storefrontApi<StoreCart>(`/v1/cart?merchantId=${encodeURIComponent(merchant.id)}`);
      setCart(mergedCart);
      const pickupLocationId = menuQrContext?.locationId ?? merchant.pickupLocations[0]?.id;
      if (!pickupLocationId) throw new Error("This store has not published a pickup location yet.");
      const channel = menuQrContext
        ? menuQrContext.fulfillmentMode === "table" ? "qr_table" : "qr_pickup"
        : "web_storefront";
      const quote = await storefrontApi<CheckoutQuote>("/v1/checkout/quote", {
        method: "POST",
        body: JSON.stringify({
          merchantId: merchant.id,
          fulfillmentType: "pickup",
          pickupLocationId,
          channel,
          ...(menuQrCode ? { menuQrCode } : {})
        })
      });
      setCheckoutQuote(quote);
      setOrderIdempotencyKey(storefrontIdempotencyKey());
      setPaymentIdempotencyKey(storefrontIdempotencyKey());
      let methods = availablePaymentMethods;
      if (methods.length === 0) {
        const config = await fetchJson<PaymentConfig>("/v1/config", new AbortController().signal);
        setPaymentMethods(config.payments?.methods ?? []);
        methods = (config.payments?.methods ?? []).filter((method) =>
          method !== "cash" || merchant.fulfillment.allowsCashAtPickup === true
        );
      }
      if (methods.length === 0) throw new Error("No payment method is available for this store right now.");
      setSelectedPaymentMethod((current) => methods.includes(current) ? current : methods[0] ?? "");
      setCheckoutStage("payment");
    } catch (cause) {
      setCheckoutError(cause instanceof Error ? cause.message : "Checkout could not be prepared.");
    } finally {
      setCheckoutBusy(false);
    }
  }

  async function sendOtp() {
    setCheckoutBusy(true);
    setCheckoutError(null);
    try {
      const normalized = phone.trim();
      const challenge = await requestStorefrontOtp(normalized);
      setPhone(normalized);
      setOtpChallengeId(challenge.challengeId);
      setCheckoutStage("verify");
    } catch (cause) {
      setCheckoutError(cause instanceof Error ? cause.message : "Could not send a verification code.");
    } finally {
      setCheckoutBusy(false);
    }
  }

  async function verifyAndContinue() {
    setCheckoutBusy(true);
    setCheckoutError(null);
    try {
      const session = await verifyStorefrontOtp(phone.trim(), otp.trim(), otpChallengeId);
      setStoreSession(session);
      setCheckoutStage("cart");
      await prepareCheckout();
    } catch (cause) {
      setCheckoutError(cause instanceof Error ? cause.message : "The code could not be verified.");
    } finally {
      setCheckoutBusy(false);
    }
  }

  async function placeOrder() {
    if (!merchant || !checkoutQuote || !selectedPaymentMethod) return;
    setCheckoutBusy(true);
    setCheckoutError(null);
    try {
      const order = await storefrontApi<{ id: string; orderNumber?: string }>("/v1/orders", {
        method: "POST",
        headers: { "Idempotency-Key": orderIdempotencyKey || storefrontIdempotencyKey() },
        body: JSON.stringify({ quoteId: checkoutQuote.quoteId })
      });
      const payment = await storefrontApi<{ checkoutUrl: string | null; status: string }>(
        `/v1/payments/orders/${encodeURIComponent(order.id)}/initiate`,
        {
          method: "POST",
          headers: { "Idempotency-Key": paymentIdempotencyKey || storefrontIdempotencyKey() },
          body: JSON.stringify({ method: selectedPaymentMethod })
        }
      );
      if (payment.checkoutUrl) {
        await storefrontApi(`/v1/cart?merchantId=${encodeURIComponent(merchant.id)}`, { method: "DELETE" });
        window.location.assign(payment.checkoutUrl);
        return;
      }
      await storefrontApi(`/v1/cart?merchantId=${encodeURIComponent(merchant.id)}`, { method: "DELETE" });
      setCart({ ...(cart as StoreCart), items: [], itemCount: 0, itemsSubtotalMinor: 0 });
      setCheckoutMessage(`Order ${order.orderNumber ?? order.id} was sent to ${merchant.displayName}. Pay in cash when you collect it${menuQrContext?.fulfillmentMode === "table" ? " at your table" : ""}.`);
      setCheckoutStage("done");
    } catch (cause) {
      setCheckoutError(cause instanceof Error ? cause.message : "The order could not be placed.");
    } finally {
      setCheckoutBusy(false);
    }
  }

  useEffect(() => {
    if (!merchantId) return;
    let active = true;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const detail = await fetchJson<StoreMerchant>(`${isUuid(merchantId) ? "/v1/storefronts/id" : "/v1/storefronts"}/${encodeURIComponent(merchantId)}`, controller.signal);
        const [products, campaignResult, reviewResult, socialResult] = await Promise.all([
          fetchCatalog(merchantId, controller.signal),
          fetchJson<{ items: StorePromotion[] }>(`/v1/promotions?merchantId=${encodeURIComponent(detail.id)}`, controller.signal).catch(() => ({ items: [] as StorePromotion[] })),
          fetchJson<StoreReviews>(`/v1/reviews/merchant/${encodeURIComponent(detail.id)}?limit=3&offset=0`, controller.signal).catch(() => null),
          fetchJson<{ items: StoreSocialPost[] }>(`/v1/social/public/merchants/${encodeURIComponent(detail.id)}/feed?limit=6`, controller.signal).catch(() => ({ items: [] as StoreSocialPost[] }))
        ]);
        const qrContext = menuQrCode
          ? await fetchJson<MenuQrContext>(`${apiBaseUrl()}/v1/menu/qr/${encodeURIComponent(menuQrCode)}`, controller.signal).catch(() => null)
          : null;
        if (!active) return;
        setMerchant(detail);
        setCatalog(products);
        setPromotions(campaignResult.items);
        setReviews(reviewResult);
        setSocialPosts(socialResult.items ?? []);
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

  useEffect(() => {
    if (socialPosts.length === 0) return;
    const postId = new URLSearchParams(window.location.search).get("post");
    if (!postId) return;
    const timer = window.setTimeout(() => document.getElementById(`store-post-${postId}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 60);
    return () => window.clearTimeout(timer);
  }, [socialPosts]);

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
            <p className="store-eyebrow">{tr("STOREFRONT", "መደብር")}</p>
            <h1>{tr("We could not load this store", "ይህን መደብር መክፈት አልተቻለም")}</h1>
            <p>{error ?? tr("The store you are looking for is not available right now.", "የፈለጉት መደብር በአሁኑ ጊዜ አይገኝም።")}</p>
          </div>
        </div>
      </main>
    );
  }

  const initial = merchant.displayName.trim().charAt(0).toUpperCase() || "S";
  const todayHours = merchant.todayHours;
  const hoursLabel = todayHours
    ? todayHours.closed
      ? tr("Closed today", "ዛሬ ዝግ ነው")
      : `${todayHours.open ?? ""} – ${todayHours.close ?? ""}`
    : tr("Hours unavailable", "የስራ ሰዓት መረጃ የለም");
  const coverUrl = safePublicUrl(merchant.coverImageUrl);
  const logoUrl = safePublicUrl(merchant.logoUrl);
  const websiteUrl = safePublicUrl(merchant.websiteUrl);

  return (
    <main className="storefront" lang={language}>
      <div className="store-shell">
        <div className="store-topbar">
          <div className="store-topbar-actions">
            <a className="store-back" href="/">
              <span aria-hidden="true">←</span> {tr("Back to menu", "ወደ ምናሌው ተመለስ")}
            </a>
            <button type="button" className="store-language" onClick={() => setLanguage(language === "en" ? "am" : "en")} aria-label="Change storefront language">
              {language === "en" ? "አማ" : "EN"}
            </button>
          </div>
        </div>
        {paymentReturn ? <div className={`store-payment-return ${paymentReturn}`} role="status">
          {paymentReturn === "success"
            ? tr("Your payment provider returned successfully. The order status is updating.", "ክፍያዎ ተመልሷል። የትዕዛዝ ሁኔታ በመዘመን ላይ ነው።")
            : tr("Payment was cancelled. Your cart is still available; choose another method to try again.", "ክፍያው ተሰርዟል። ጋሪዎ አለ፤ እንደገና ለመሞከር ሌላ ዘዴ ይምረጡ።")}
        </div> : null}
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
                {merchant.isOpen ? tr("Open now", "አሁን ክፍት") : tr("Closed", "ዝግ")} · {hoursLabel}
              </p>
              <h1>
                {merchant.displayName}
                {merchant.isVerified ? <span className="store-verified" title={tr("Business documents reviewed and approved", "የንግድ ሰነዶች ተገምግመው ጸድቀዋል")}>✓ {tr("Verified business", "የተረጋገጠ ንግድ")}</span> : null}
              </h1>
              {businessKindLabel(merchant.businessKind, language) ? <p className="store-kind">{businessKindLabel(merchant.businessKind, language)}</p> : null}
              <p className="store-stats">
                <span>★ {merchant.rating.toFixed(1)}</span>
                <span>{merchant.ratingCount} {tr("ratings", "ግምገማዎች")}</span>
                {merchant.completedOrders > 0 ? <span>{merchant.completedOrders.toLocaleString()} {tr("orders delivered", "ትዕዛዞች ደርሰዋል")}</span> : null}
                <span>{merchant.etaMinMinutes}–{merchant.etaMaxMinutes} {tr("min", "ደቂቃ")}</span>
                <span>{tr("Delivery", "ማድረስ")} {money(merchant.deliveryFeeMinor)}</span>
                <span>{tr("Min", "ዝቅተኛ")} {money(merchant.minOrderMinor)}</span>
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

        {socialPosts.length > 0 ? <section className="store-panel" aria-labelledby="store-social">
          <div className="store-section-head"><div><p className="store-eyebrow">{tr("FROM THE STORE", "ከመደብሩ")}</p><h2 id="store-social">{tr("Updates & new arrivals", "ዜናዎች እና አዳዲስ እቃዎች")}</h2></div></div>
          <div className="store-social-posts">
            {socialPosts.map((post) => <article className="store-social-post" id={`store-post-${post.id}`} key={post.id}>
              <div className="store-social-author">
                {safePublicUrl(post.authorAvatarUrl) ? <img src={safePublicUrl(post.authorAvatarUrl) ?? undefined} alt="" /> : <span>{merchant.displayName.trim().charAt(0).toUpperCase()}</span>}
                <div><strong>{post.authorName || merchant.displayName}</strong><small>{new Date(post.createdAt).toLocaleDateString(language === "am" ? "am-ET" : "en-ET")}</small></div>
              </div>
              {post.body ? <p className="store-social-body">{post.body}</p> : null}
              {post.media.length ? <div className="store-social-media">
                {post.media.slice(0, 4).map((media) => {
                  const src = safePublicUrl(media.url);
                  if (!src) return null;
                  return media.contentType.startsWith("video/")
                    ? <video key={media.id} src={src} controls playsInline preload="metadata" />
                    : <img key={media.id} src={src} alt={merchant.displayName} loading="lazy" />;
                })}
              </div> : null}
              {post.product ? <button type="button" className="store-social-product" onClick={() => { const product = products.find((item) => item.id === post.product?.id); if (product) customizeOrAdd(product); }}>
                {safePublicUrl(post.product.imageUrl) ? <img src={safePublicUrl(post.product.imageUrl) ?? undefined} alt="" loading="lazy" /> : <span className="store-social-product-fallback">▧</span>}
                <span><strong>{post.product.name}</strong><small>{money(post.product.priceMinor, post.product.currency)} · {tr("View options", "አማራጮችን ይመልከቱ")}</small></span><b>›</b>
              </button> : null}
              {post.promotion ? <div className="store-social-campaign">
                {safePublicUrl(post.promotion.imageUrl) ? <img src={safePublicUrl(post.promotion.imageUrl) ?? undefined} alt="" loading="lazy" /> : null}
                <span><strong>{post.promotion.name}</strong><small>{post.promotion.code ? `${tr("Offer code", "የቅናሽ ኮድ")}: ${post.promotion.code}` : tr("Current offer", "አሁን ያለ ቅናሽ")}</small></span>
              </div> : null}
              <div className="store-social-counts">{post.likeCount} {tr("likes", "ወዳጆች")} · {post.commentCount} {tr("comments", "አስተያየቶች")} · {post.shareCount} {tr("shares", "ሼሮች")}</div>
            </article>)}
          </div>
        </section> : null}

        {promotions.length > 0 ? (
          <section className="store-panel" aria-labelledby="store-offers">
            <div className="store-section-head">
              <div><p className="store-eyebrow">{tr("LIMITED OFFERS", "ልዩ ቅናሾች")}</p><h2 id="store-offers">{tr("Current campaigns", "አሁን ያሉ ዘመቻዎች")}</h2></div>
              <span className="store-count">{promotions.length} {tr("offers", "ቅናሾች")}</span>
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
              <p className="store-eyebrow">{tr("BROWSE", "ያስሱ")}</p>
              <h2 id="store-products">{tr("Products & services", "ምርቶች እና አገልግሎቶች")}</h2>
            </div>
            <span className="store-count">{visibleCount} {tr("items", "እቃዎች")}</span>
          </div>

          {menuQrContext ? (
            <div className="store-note" role="status">
              <strong>{menuQrContext.fulfillmentMode === "table" ? `Table ${menuQrContext.tableLabel ?? ""}` : "Pickup menu"}</strong>
              <span> · {menuQrContext.locationName ?? merchant.primaryLocationName ?? merchant.displayName}</span>
              <p>{tr("Live menu and availability. Add items here and check out on this page.", "የቀጥታ ምናሌ እና ተገኝነት። እቃዎችን እዚህ ይጨምሩና በዚህ ገጽ ይዘዙ።")}</p>
            </div>
          ) : null}

          <label className="store-search">
            <span aria-hidden="true">⌕</span>
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={tr("Search this store", "በዚህ መደብር ውስጥ ይፈልጉ")}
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
                  <span className="store-chip-label">{tr("All", "ሁሉም")}</span><span className="store-chip-count">{catalogTotal}</span>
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
              <h3>{products.length === 0 ? tr("No products yet", "እስካሁን ምርቶች የሉም") : tr("Nothing matches your search", "ከፍለጋዎ ጋር የሚዛመድ አልተገኘም")}</h3>
              <p>
                {products.length === 0
                  ? tr("This store has not published products and services yet.", "ይህ መደብር እስካሁን ምርቶችን እና አገልግሎቶችን አልለቀቀም።")
                  : tr("Try a different category or search term.", "ሌላ ምድብ ወይም የፍለጋ ቃል ይሞክሩ።")}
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
                            {stockLabel(product, language)}
                          </span>
                        </div>
                        <button type="button" className="store-add-button" disabled={!product.isAvailable || cartBusy || !merchant.fulfillment.supportsPickup} onClick={() => customizeOrAdd(product)}>
                          {product.optionGroups?.length ? tr("Customize & add", "ይምረጡና ይጨምሩ") : tr("Add to cart", "ወደ ጋሪ ጨምር")}
                        </button>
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
              <div><p className="store-eyebrow">{tr("CUSTOMER FEEDBACK", "የደንበኞች አስተያየት")}</p><h2 id="store-reviews">{tr("Ratings & reviews", "ደረጃ እና ግምገማ")}</h2></div>
              <span className="store-count">★ {reviews.average.toFixed(1)} · {reviews.count} {tr("ratings", "ግምገማዎች")}</span>
            </div>
            {reviews.items.some((review) => review.comment?.trim()) ? (
              <div className="store-reviews">
                {reviews.items.filter((review) => review.comment?.trim()).map((review, index) => (
                  <article className="store-review" key={`${review.createdAt}-${index}`}>
                    <div><strong>{tr("Customer", "ደንበኛ")}</strong><span aria-label={`${review.rating} out of 5 stars`}>{"★".repeat(Math.max(0, Math.min(5, review.rating)))}</span></div>
                    <p>{review.comment}</p><small>{new Date(review.createdAt).toLocaleDateString()}</small>
                  </article>
                ))}
              </div>
            ) : <p className="store-note">{tr("Customers have left", "ደንበኞች የሰጡት")} {reviews.count} {tr("ratings", "ግምገማዎች")}</p>}
          </section>
        ) : null}

        <section className="store-panel" aria-labelledby="store-hours">
          <div className="store-section-head">
            <div>
              <p className="store-eyebrow">{tr("VISIT", "ይጎብኙ")}</p>
              <h2 id="store-hours">{tr("Opening hours", "የስራ ሰዓት")}</h2>
            </div>
            <span className={`store-count ${merchant.isOpen ? "open" : "closed"}`}>
              {merchant.isOpen ? tr("Open now", "አሁን ክፍት") : tr("Closed", "ዝግ")}
            </span>
          </div>
          <ul className="store-hours">
            {merchant.weeklyHours.map((entry) => (
              <li key={entry.day} className={entry.closed ? "closed" : undefined}>
                <span>{entry.label}</span>
                <span>{entry.closed ? tr("Closed", "ዝግ") : `${entry.open ?? ""} – ${entry.close ?? ""}`}</span>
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
                <p className="store-eyebrow">{tr("BUSINESS", "ንግድ")}</p>
                <h2 id="store-business">{tr("Store details", "የመደብር ዝርዝሮች")}</h2>
              </div>
            </div>
            <dl className="detail-list">
              {merchant.legalName ? <div><dt>Legal name</dt><dd>{merchant.legalName}</dd></div> : null}
              {((merchant.owner?.name ?? merchant.ownerDisplayName) || merchant.owner?.avatarUrl) ? (
                <div>
                  <dt>Owner / representative</dt>
                  <dd>
                    {safePublicUrl(merchant.owner?.avatarUrl) ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={safePublicUrl(merchant.owner?.avatarUrl) ?? undefined}
                        alt={`${merchant.owner?.name ?? "Business owner"} profile`}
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
                <p className="store-eyebrow">{tr("LOCATIONS", "አድራሻዎች")}</p>
                <h2 id="store-branches">{tr("Branches", "ቅርንጫፎች")}</h2>
              </div>
              <span className="store-count">{merchant.pickupLocations.length} {tr("locations", "ቦታዎች")}</span>
            </div>
            <ul className="store-branches">
              {merchant.pickupLocations.map((location) => (
                <li key={location.id}>
                  <strong>{location.name}</strong>
                  <span>{location.addressLine ?? tr("Address not published", "አድራሻ አልታተመም")}</span>
                  {location.latitude !== null && location.longitude !== null ? (
                    <a href={`https://www.google.com/maps/search/?api=1&query=${location.latitude},${location.longitude}`} target="_blank" rel="noopener noreferrer">{tr("Open in maps", "በካርታ ላይ ክፈት")}</a>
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
                <p className="store-eyebrow">{tr("GALLERY", "ማዕከለ ስዕል")}</p>
                  <h2 id="store-gallery">{tr("Media gallery", "የሚዲያ ማዕከለ ስዕል")}</h2>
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
                <p className="store-eyebrow">{tr("ABOUT", "ስለ እኛ")}</p>
                <h2 id="store-story">{tr("Our Story", "የእኛ ታሪክ")}</h2>
              </div>
            </div>
            <p className="store-story">{merchant.description}</p>
          </section>
        ) : null}

        {merchant.policy.cancellationPolicy || merchant.policy.refundPolicy ? (
          <section className="store-panel" aria-labelledby="store-policies">
            <div className="store-section-head">
              <div>
                <p className="store-eyebrow">{tr("GOOD TO KNOW", "ማወቅ ያለብዎት")}</p>
                <h2 id="store-policies">{tr("Policies", "መመሪያዎች")}</h2>
              </div>
            </div>
            {merchant.policy.cancellationPolicy ? (
              <div className="store-policy">
                <strong>{tr("Cancellations", "ስረዛዎች")}</strong>
                <p>{merchant.policy.cancellationPolicy}</p>
              </div>
            ) : null}
            {merchant.policy.refundPolicy ? (
              <div className="store-policy">
                <strong>{tr("Refunds", "ተመላሽ ክፍያዎች")}</strong>
                <p>{merchant.policy.refundPolicy}</p>
              </div>
            ) : null}
          </section>
        ) : null}

        <footer className="store-footer">
          <span>{merchant.displayName}</span>
          <span>{tr("Powered by delivery_app", "በdelivery_app የቀረበ")}</span>
        </footer>
      </div>
      {cart?.itemCount ? <button type="button" className="store-cart-fab" onClick={() => { setCheckoutStage("cart"); setCartOpen(true); }}>
        <span aria-hidden="true">🛍</span> {tr("View cart", "ጋሪውን ይመልከቱ")} <b>{cart.itemCount}</b><strong>{money(cart.itemsSubtotalMinor, cart.currency)}</strong>
      </button> : null}

      {customizingProduct ? <div className="store-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setCustomizingProduct(null); }}>
        <section className="store-options-sheet" role="dialog" aria-modal="true" aria-labelledby="store-options-title">
          <div className="store-drawer-heading"><div><p className="store-eyebrow">{tr("CUSTOMIZE", "ያብጁ")}</p><h2 id="store-options-title">{customizingProduct.displayName}</h2></div><button type="button" className="store-close" onClick={() => setCustomizingProduct(null)} aria-label={tr("Close", "ዝጋ")}>×</button></div>
          {(customizingProduct.optionGroups ?? []).map((group) => <fieldset className="store-option-group" key={group.id}>
            <legend>{group.displayName}{group.isRequired ? <span> · {tr("Required", "አስፈላጊ")}</span> : null}</legend>
            {group.options.filter((option) => option.isAvailable).map((option) => {
              const checked = (draftOptions[group.id] ?? []).includes(option.id);
              return <label className="store-option-choice" key={option.id}>
                <input type={group.selectionType === "single" ? "radio" : "checkbox"} name={group.id} checked={checked} onChange={() => setDraftOptions((current) => {
                  const selected = current[group.id] ?? [];
                  if (group.selectionType === "single") return { ...current, [group.id]: checked ? [] : [option.id] };
                  if (checked) return { ...current, [group.id]: selected.filter((id) => id !== option.id) };
                  if (selected.length >= group.maxSelections) return current;
                  return { ...current, [group.id]: [...selected, option.id] };
                })} />
                <span>{option.displayName}</span><small>{option.priceDeltaMinor > 0 ? `+${money(option.priceDeltaMinor, customizingProduct.currency)}` : option.priceDeltaMinor < 0 ? money(option.priceDeltaMinor, customizingProduct.currency) : ""}</small>
              </label>;
            })}
          </fieldset>)}
          <button type="button" className="store-add-button" disabled={cartBusy} onClick={() => {
            const groups = customizingProduct.optionGroups ?? [];
            const missing = groups.find((group) => (draftOptions[group.id]?.length ?? 0) < Math.max(group.minSelections, group.isRequired ? 1 : 0));
            if (missing) { setCartError(`${missing.displayName} needs at least ${Math.max(missing.minSelections, missing.isRequired ? 1 : 0)} choice(s).`); return; }
            setCartError(null);
            void addProduct(customizingProduct, Object.values(draftOptions).flat()).then((added) => { if (added) setCustomizingProduct(null); });
          }}>{tr("Add to cart", "ወደ ጋሪ ጨምር")} · {money(customizingProduct.basePriceMinor, customizingProduct.currency)}</button>
        </section>
      </div> : null}

      {cartOpen ? <div className="store-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setCartOpen(false); }}>
        <section className="store-cart-sheet" role="dialog" aria-modal="true" aria-labelledby="store-cart-title">
          <div className="store-drawer-heading"><div><p className="store-eyebrow">{tr("YOUR ORDER", "ትዕዛዝዎ")}</p><h2 id="store-cart-title">{checkoutStage === "payment" ? tr("Checkout", "ክፍያ") : checkoutStage === "done" ? tr("Order sent", "ትዕዛዝ ተልኳል") : tr("Your cart", "ጋሪዎ")}</h2></div><button type="button" className="store-close" onClick={() => setCartOpen(false)} aria-label={tr("Close", "ዝጋ")}>×</button></div>
          {cartError ? <p className="store-error-inline" role="alert">{cartError}</p> : null}
          {checkoutError ? <p className="store-error-inline" role="alert">{checkoutError}</p> : null}
          {checkoutStage === "done" ? <div className="store-checkout-done"><div className="store-success-mark">✓</div><p>{checkoutMessage}</p><button type="button" className="store-add-button" onClick={() => { setCartOpen(false); setCheckoutMessage(null); }}>{tr("Continue browsing", "ማሰስ ይቀጥሉ")}</button></div> : null}
          {checkoutStage === "cart" ? <>
            <div className="store-cart-items">{cart?.items.length ? cart.items.map((item) => <article className="store-cart-item" key={item.id}>
              {item.imageUrl ? <img src={safePublicUrl(item.imageUrl) ?? undefined} alt="" /> : <span className="store-cart-placeholder">{item.displayName.slice(0, 1)}</span>}
              <div className="store-cart-item-main"><strong>{item.displayName}</strong>{item.optionsLabel ? <small>{item.optionsLabel}</small> : null}<span>{money(item.lineTotalMinor, item.currency)}</span></div>
              <div className="store-quantity"><button type="button" aria-label={tr("Remove one", "አንድ ቀንስ")} disabled={cartBusy} onClick={() => void updateCartQuantity(item.id, item.quantity - 1)}>−</button><b>{item.quantity}</b><button type="button" aria-label={tr("Add one", "አንድ ጨምር")} disabled={cartBusy || item.quantity >= item.maxQuantity} onClick={() => void updateCartQuantity(item.id, item.quantity + 1)}>+</button></div>
            </article>) : <div className="store-empty"><h3>{tr("Your cart is empty", "ጋሪዎ ባዶ ነው")}</h3><p>{tr("Add something from the menu to get started.", "ለመጀመር ከምናሌው እቃ ይጨምሩ።")}</p></div>}</div>
            {cart?.itemCount ? <><div className="store-cart-total"><span>{tr("Items subtotal", "የእቃዎች ድምር")}</span><strong>{money(cart.itemsSubtotalMinor, cart.currency)}</strong></div>
              {storeSession ? <p className="store-signed-in">{tr("Signed in as", "ገብተዋል")}: {storeSession.user.displayName || storeSession.user.phoneE164}</p> : null}
              <button type="button" className="store-add-button" disabled={checkoutBusy || !merchant?.fulfillment.supportsPickup} onClick={() => void prepareCheckout()}>{checkoutBusy ? tr("Preparing checkout…", "ክፍያ በማዘጋጀት ላይ…") : tr("Continue to checkout", "ወደ ክፍያ ይቀጥሉ")}</button>
              {!merchant?.fulfillment.supportsPickup ? <p className="store-note">{tr("This merchant is not accepting pickup orders right now.", "ይህ ነጋዴ በአሁኑ ጊዜ የመውሰጃ ትዕዛዞችን አይቀበልም።")}</p> : null}
            </> : null}
          </> : null}
          {checkoutStage === "login" ? <form className="store-checkout-form" onSubmit={(event) => { event.preventDefault(); void sendOtp(); }}>
            <p>{tr("Sign in with your phone so we can create your order.", "ትዕዛዝዎን ለመፍጠር በስልክ ይግቡ።")}</p>
            <label>{tr("Phone number", "ስልክ ቁጥር")}<input value={phone} onChange={(event) => setPhone(event.target.value)} type="tel" autoComplete="tel" placeholder="+251…" required /></label>
            <button type="submit" className="store-add-button" disabled={checkoutBusy}>{checkoutBusy ? tr("Sending code…", "ኮድ በመላክ ላይ…") : tr("Send verification code", "የማረጋገጫ ኮድ ላክ")}</button>
          </form> : null}
          {checkoutStage === "verify" ? <form className="store-checkout-form" onSubmit={(event) => { event.preventDefault(); void verifyAndContinue(); }}>
            <p>{tr("Enter the code sent to", "ወደ ዚህ የተላከውን ኮድ ያስገቡ")} {phone}.</p>
            <label>{tr("Verification code", "የማረጋገጫ ኮድ")}<input value={otp} onChange={(event) => setOtp(event.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={6} required /></label>
            <button type="submit" className="store-add-button" disabled={checkoutBusy}>{checkoutBusy ? tr("Checking…", "በማረጋገጥ ላይ…") : tr("Verify and continue", "አረጋግጥና ቀጥል")}</button>
          </form> : null}
          {checkoutStage === "payment" && checkoutQuote ? <div className="store-payment-step">
            <p className="store-note">{tr("Pickup at", "የሚወሰድበት")}: {menuQrContext?.locationName ?? merchant?.pickupLocations.find((location) => location.id === menuQrContext?.locationId)?.name ?? merchant?.pickupLocations[0]?.name ?? merchant?.displayName}{menuQrContext?.fulfillmentMode === "table" ? ` · ${tr("Table", "ጠረጴዛ")} ${menuQrContext.tableLabel ?? ""}` : ""}</p>
            <div className="store-quote-lines">
              <div><span>{tr("Items", "እቃዎች")}</span><span>{money(checkoutQuote.breakdown.itemsSubtotalMinor, checkoutQuote.breakdown.currency)}</span></div>
              {checkoutQuote.breakdown.deliveryFeeMinor > 0 ? <div><span>{tr("Pickup fee", "የመውሰጃ ክፍያ")}</span><span>{money(checkoutQuote.breakdown.deliveryFeeMinor, checkoutQuote.breakdown.currency)}</span></div> : null}
              {checkoutQuote.breakdown.distanceFeeMinor > 0 ? <div><span>{tr("Distance fee", "የርቀት ክፍያ")}</span><span>{money(checkoutQuote.breakdown.distanceFeeMinor, checkoutQuote.breakdown.currency)}</span></div> : null}
              {checkoutQuote.breakdown.nightSurchargeMinor > 0 ? <div><span>{tr("Night surcharge", "የሌሊት ተጨማሪ ክፍያ")}</span><span>{money(checkoutQuote.breakdown.nightSurchargeMinor, checkoutQuote.breakdown.currency)}</span></div> : null}
              <div><span>{tr("Service fee", "የአገልግሎት ክፍያ")}</span><span>{money(checkoutQuote.breakdown.serviceFeeMinor, checkoutQuote.breakdown.currency)}</span></div>
              {checkoutQuote.breakdown.discountMinor > 0 ? <div><span>{tr("Discount", "ቅናሽ")}</span><span>−{money(checkoutQuote.breakdown.discountMinor, checkoutQuote.breakdown.currency)}</span></div> : null}
              {checkoutQuote.breakdown.taxMinor > 0 ? <div><span>{tr("Tax", "ታክስ")}</span><span>{money(checkoutQuote.breakdown.taxMinor, checkoutQuote.breakdown.currency)}</span></div> : null}
              {checkoutQuote.breakdown.tipMinor > 0 ? <div><span>{tr("Tip", "ጉርሻ")}</span><span>{money(checkoutQuote.breakdown.tipMinor, checkoutQuote.breakdown.currency)}</span></div> : null}
              <div className="store-cart-total"><strong>{tr("Total", "ጠቅላላ")}</strong><strong>{money(checkoutQuote.breakdown.totalMinor, checkoutQuote.breakdown.currency)}</strong></div>
            </div>
            <fieldset className="store-payment-methods"><legend>{tr("Payment method", "የክፍያ ዘዴ")}</legend>
              {availablePaymentMethods.map((method) => <label className="store-option-choice" key={method}><input type="radio" name="payment-method" value={method} checked={selectedPaymentMethod === method} onChange={() => setSelectedPaymentMethod(method)} /><span>{method === "cash" ? tr(menuQrContext?.fulfillmentMode === "table" ? "Cash at the table" : "Cash on pickup", menuQrContext?.fulfillmentMode === "table" ? "በጠረጴዛ ላይ በጥሬ ገንዘብ" : "ሲወስዱ በጥሬ ገንዘብ") : method.toUpperCase()}</span></label>)}
            </fieldset>
            {!availablePaymentMethods.length ? <p className="store-error-inline">{tr("No supported payment method is enabled for this merchant.", "ለዚህ ነጋዴ የሚደገፍ የክፍያ ዘዴ አልነቃም።")}</p> : null}
            <button type="button" className="store-add-button" disabled={checkoutBusy || !selectedPaymentMethod || availablePaymentMethods.length === 0} onClick={() => void placeOrder()}>{checkoutBusy ? tr("Placing order…", "ትዕዛዝ በመፈጸም ላይ…") : `${tr("Place order", "ትዕዛዝ ይስጡ")} · ${money(checkoutQuote.breakdown.totalMinor, checkoutQuote.breakdown.currency)}`}</button>
            <button type="button" className="store-text-button" onClick={() => { setCheckoutStage("cart"); setCheckoutError(null); }}>{tr("Back to cart", "ወደ ጋሪ ተመለስ")}</button>
          </div> : null}
        </section>
      </div> : null}
    </main>
  );
}
