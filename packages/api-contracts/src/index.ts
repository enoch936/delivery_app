/** Public API values safe for unauthenticated clients. */
export interface PlatformConfigurationResponse {
  countryCode: string;
  launchCitySlug: string;
  defaultCurrency: string;
  enabledServiceCategories: readonly string[];
}

export interface HealthResponse {
  status: "ok";
  timestamp: string;
}

export interface ServiceCategory {
  id: string;
  slug: string;
  displayName: string;
  description: string | null;
  sortOrder: number;
}

export interface MerchantSummary {
  id: string;
  slug: string;
  displayName: string;
  description: string | null;
  logoUrl: string | null;
  serviceCategorySlugs: readonly string[];
  primaryLocationName: string | null;
}

export interface ProductSummary {
  id: string;
  merchantId: string;
  sku: string | null;
  displayName: string;
  description: string | null;
  imageUrl: string | null;
  basePriceMinor: number;
  currency: string;
  isAvailable: boolean;
  quantityAvailable: number | null;
}

export type ApiErrorEnvelope = {
  success?: false;
  error?: { code?: string; message?: string | string[]; details?: unknown };
  message?: string | string[];
};

export function resolveApiMediaUrl(
  url: string | null | undefined,
  apiBaseUrl: string
): string | null {
  const raw = url?.trim();
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw)) return raw;
  const base = apiBaseUrl.replace(/\/$/, "");
  return `${base}${raw.startsWith("/") ? raw : `/${raw}`}`;
}

export function apiErrorMessage(body: unknown, status: number): string {
  if (body && typeof body === "object") {
    const envelope = body as ApiErrorEnvelope;
    const error = envelope.error;
    if (error && typeof error === "object") {
      const details = error.details;
      if (Array.isArray(details) && details.length > 0) {
        return details.map((item) => String(item)).join(", ");
      }
      if (typeof details === "string" && details.trim()) return details;
      if (Array.isArray(error.message) && error.message.length > 0) {
        return error.message.map((item) => String(item)).join(", ");
      }
      if (typeof error.message === "string" && error.message.trim()) return error.message;
    }
    if (Array.isArray(envelope.message) && envelope.message.length > 0) {
      return envelope.message.map((item) => String(item)).join(", ");
    }
    if (typeof envelope.message === "string" && envelope.message.trim()) return envelope.message;
  }
  return `Request failed (${status})`;
}
