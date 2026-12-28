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

/// Turns raw class-validator strings into field-aware, user-readable messages
/// shared by the web portals and mobile apps.
export function friendlyValidationMessage(raw: string): string {
  const value = raw.trim();
  if (!value) return "Please check the highlighted fields.";
  const lower = value.toLowerCase();
  const field = value.split(/\s+/)[0]?.replace(/[^a-z0-9_]/gi, "").toLowerCase() ?? "";
  if (lower.includes("phonee164") && lower.includes("must match")) {
    return "Enter a valid phone number (e.g. +251911234567).";
  }
  if ((field === "code" || lower.includes("\\d{6}")) && lower.includes("must match")) {
    return "Enter the 6-digit verification code.";
  }
  if (field === "challengeid" || lower.includes("challengeid must")) {
    return "Request a new sign-in code and try again.";
  }
  if (field === "merchantid" || lower.includes("must be a uuid")) {
    return "This item is unavailable. Please go back and try again.";
  }
  if (lower.includes("should not exist") || lower.includes("whitelistvalidation")) {
    return "Some information could not be submitted. Please refresh and try again.";
  }
  if (lower.includes("should not be empty") || lower.includes("must not be empty")) {
    return "Please fill in all required fields.";
  }
  if (lower.includes("must be an email")) return "Please enter a valid email address.";
  if (lower.includes("must be a number") || lower.includes("must be an integer") || lower.includes("must be a positive")) {
    return "Please enter a valid number.";
  }
  if (
    lower.includes("longer than or equal to") ||
    lower.includes("shorter than or equal to") ||
    lower.includes("maxlength") ||
    lower.includes("minlength")
  ) {
    return "Please check the length of the information you entered.";
  }
  if (lower.includes("must be")) return "Please check the information you entered and try again.";
  return value;
}

export function apiErrorMessage(body: unknown, status: number): string {
  const render = (items: unknown[]): string =>
    Array.from(new Set(items.map((item) => friendlyValidationMessage(String(item))).filter(Boolean))).join(" ");
  if (body && typeof body === "object") {
    const envelope = body as ApiErrorEnvelope;
    const error = envelope.error;
    if (error && typeof error === "object") {
      const details = error.details;
      if (Array.isArray(details) && details.length > 0) return render(details);
      if (typeof details === "string" && details.trim()) return friendlyValidationMessage(details);
      if (Array.isArray(error.message) && error.message.length > 0) return render(error.message);
      if (typeof error.message === "string" && error.message.trim()) return friendlyValidationMessage(error.message);
    }
    if (Array.isArray(envelope.message) && envelope.message.length > 0) return render(envelope.message);
    if (typeof envelope.message === "string" && envelope.message.trim()) return friendlyValidationMessage(envelope.message);
  }
  return status >= 500 ? "Something went wrong. Please try again." : `Request failed (${status})`;
}

// ---------------------------------------------------------------------------
// Maps interface contract (Item 20 / Item 25)
// ---------------------------------------------------------------------------

export type MapProfile = "auto" | "motorcycle" | "pedestrian" | "bicycle";

export type RouteProvider = "valhalla" | "estimate";

export type RoutingMode = "disabled" | "estimate" | "valhalla";

export type MapPoint = Readonly<{
  latitude: number;
  longitude: number;
}>;

export type MapLineString = Readonly<{
  type: "LineString";
  coordinates: readonly (readonly [number, number])[];
}>;

export type RouteManeuver = Readonly<{
  instruction: string;
  spokenInstruction: string;
  type: number;
  streetNames: readonly string[];
  distanceMeters: number;
  durationSeconds: number;
  beginShapeIndex: number;
  endShapeIndex: number;
  roundaboutExit: number | null;
}>;

export type RouteLeg = Readonly<{
  distanceMeters: number;
  durationSeconds: number;
  maneuvers: readonly RouteManeuver[];
}>;

export type RouteAlternative = Readonly<{
  distanceMeters: number;
  durationSeconds: number;
  geometry: MapLineString;
}>;

export type RouteResult = Readonly<{
  provider: RouteProvider;
  profile: MapProfile;
  distanceMeters: number;
  durationSeconds: number;
  geometry: MapLineString;
  legs: readonly RouteLeg[];
  alternatives: readonly RouteAlternative[];
  fallback?: boolean;
  fallbackReason?: string;
}>;

export type MapConfigResponse = Readonly<{
  defaultStyle: "standard";
  styles?: readonly Readonly<{ id: string; label: string }>[];
  styleUrls: Readonly<Record<string, string>>;
  tiles?: Readonly<{
    url?: string;
    format: string | null;
    tileset: string;
    template: string | null;
    attribution: string;
  }>;
  capabilities: Readonly<{
    tiles?: boolean;
    search: boolean;
    routing?: boolean;
    glyphs?: boolean;
  }>;
  routing?: Readonly<{
    provider: RouteProvider;
    mode?: RoutingMode;
    available: boolean;
    roadRouting?: boolean;
    profiles: readonly MapProfile[];
    detourFactor: number;
  }>;
  navigation?: Readonly<{
    inAppSupported: boolean;
    externalProvider: "google_maps";
  }>;
  geocoding?: Readonly<{ provider: string; countryCode: string }>;
  tracking: Readonly<{
    activeIntervalSeconds: number;
    idleIntervalSeconds?: number;
    locationTtlSeconds?: number;
    historyRetentionDays?: number;
  }>;
}>;

export type DeliveryStop = Readonly<{
  id: string | null;
  name: string | null;
  address: string | null;
  latitude: number;
  longitude: number;
}>;

export type DeliveryRouteResponse = Readonly<{
  orderId: string;
  status: string;
  available: boolean;
  reason: string | null;
  leg?: "pickup" | "dropoff" | "delivery";
  profile?: MapProfile;
  etaAt?: string | null;
  origin?: MapPoint | null;
  destination?: DeliveryStop | MapPoint | null;
  pickup: DeliveryStop | null;
  dropoff: DeliveryStop | null;
  route: RouteResult | null;
  alternatives: readonly RouteAlternative[];
}>;

/** Resolves an API-returned map style path (e.g. `/api/v1/maps/styles/standard/style.json`) against the API base URL. */
export function resolveMapStyleUrl(stylePath: string | null | undefined, apiBaseUrl: string): string | null {
  if (!stylePath) return null;
  if (/^https?:\/\//i.test(stylePath)) return stylePath;
  const match = /^(https?:\/\/[^/?#]+)/i.exec(apiBaseUrl.trim());
  if (!match) return null;
  return `${match[1]}${stylePath.startsWith("/") ? "" : "/"}${stylePath}`;
}

export function formatRouteDistance(meters: number | null | undefined): string {
  if (meters == null || !Number.isFinite(meters) || meters < 0) return "—";
  if (meters < 1000) return `${Math.round(meters)} m`;
  const km = meters / 1000;
  return `${km.toFixed(km < 10 ? 1 : 0)} km`;
}

export function formatRouteDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "—";
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  return rem === 0 ? `${hours} h` : `${hours} h ${rem} min`;
}

export function buildGoogleMapsNavigationUrl(
  destination: MapPoint,
  options?: Readonly<{ profile?: MapProfile; origin?: MapPoint | null }>
): string {
  const travelMode = options?.profile === "bicycle"
    ? "bicycling"
    : options?.profile === "pedestrian"
      ? "walking"
      : "driving";
  const parts = [
    "api=1",
    `destination=${encodeURIComponent(`${destination.latitude},${destination.longitude}`)}`,
    `travelmode=${encodeURIComponent(travelMode)}`,
    "dir_action=navigate"
  ];
  if (options?.origin) {
    parts.push(`origin=${encodeURIComponent(`${options.origin.latitude},${options.origin.longitude}`)}`);
  }
  return `https://www.google.com/maps/dir/?${parts.join("&")}`;
}
