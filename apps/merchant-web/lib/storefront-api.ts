import { apiBaseUrl } from "./api";

export type StorefrontSession = {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  refreshExpiresAt: string;
  user: { id: string; phoneE164: string | null; displayName: string | null; roles: string[] };
};

export type StoreCart = {
  id: string | null;
  merchantId: string | null;
  merchantName: string | null;
  currency: string;
  items: Array<{
    id: string;
    productId: string;
    displayName: string;
    imageUrl: string | null;
    quantity: number;
    basePriceMinor: number;
    unitPriceMinor: number;
    lineTotalMinor: number;
    currency: string;
    options: Array<{ optionId: string; displayName: string; priceDeltaMinor: number }>;
    optionsLabel: string;
    isAvailable: boolean;
    maxQuantity: number;
    stockState: string;
    stockIssue: string | null;
  }>;
  itemsSubtotalMinor: number;
  itemCount: number;
};

const SESSION_KEY = "delivery.storefront.customer.session";
const DEVICE_KEY = "delivery.storefront.device-id";

export function loadStorefrontSession(): StorefrontSession | null {
  if (typeof window === "undefined") return null;
  try {
    const value = JSON.parse(window.localStorage.getItem(SESSION_KEY) ?? "null") as StorefrontSession | null;
    return value?.accessToken ? value : null;
  } catch {
    return null;
  }
}

export function saveStorefrontSession(value: StorefrontSession | null): void {
  if (typeof window === "undefined") return;
  if (value) window.localStorage.setItem(SESSION_KEY, JSON.stringify(value));
  else window.localStorage.removeItem(SESSION_KEY);
}

function deviceId(): string {
  let value = window.localStorage.getItem(DEVICE_KEY);
  if (!value) {
    value = typeof window.crypto?.randomUUID === "function"
      ? window.crypto.randomUUID()
      : `web_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 14)}`;
    window.localStorage.setItem(DEVICE_KEY, value);
  }
  return value;
}

async function parse<T>(response: Response): Promise<T> {
  const raw = await response.text();
  const body = raw ? JSON.parse(raw) : null;
  if (!response.ok) {
    const message = body && typeof body === "object" && "message" in body
      ? Array.isArray(body.message) ? body.message.join(", ") : String(body.message)
      : `Request failed (${response.status})`;
    throw new Error(message);
  }
  return body as T;
}

async function refreshSession(session: StorefrontSession): Promise<StorefrontSession | null> {
  try {
    const response = await fetch(`${apiBaseUrl()}/v1/auth/refresh`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: session.refreshToken })
    });
    if (!response.ok) return null;
    const next = await parse<StorefrontSession>(response);
    saveStorefrontSession(next);
    return next;
  } catch {
    return null;
  }
}

export async function storefrontApi<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  const session = loadStorefrontSession();
  const headers = new Headers(init.headers);
  headers.set("x-device-id", deviceId());
  if (session) headers.set("authorization", `Bearer ${session.accessToken}`);
  if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  const response = await fetch(`${apiBaseUrl()}${path}`, { ...init, headers });
  if (response.status === 401 && retry && session) {
    const next = await refreshSession(session);
    if (next) return storefrontApi<T>(path, init, false);
    saveStorefrontSession(null);
  }
  return parse<T>(response);
}

export async function requestStorefrontOtp(phoneE164: string): Promise<{ challengeId: string; expiresAt: string }> {
  return parse(await fetch(`${apiBaseUrl()}/v1/auth/otp/request`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ phoneE164 })
  }));
}

export async function verifyStorefrontOtp(phoneE164: string, code: string, challengeId: string): Promise<StorefrontSession> {
  const session = await parse<StorefrontSession>(await fetch(`${apiBaseUrl()}/v1/auth/otp/verify`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ phoneE164, code, challengeId })
  }));
  saveStorefrontSession(session);
  return session;
}

export function storefrontIdempotencyKey(): string {
  return typeof window.crypto?.randomUUID === "function"
    ? window.crypto.randomUUID().replaceAll("-", "")
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 24)}`;
}
