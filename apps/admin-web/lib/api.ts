import { apiErrorMessage } from "@delivery-app/api-contracts";

export type SessionUser = {
  id: string;
  phoneE164: string | null;
  displayName: string | null;
  roles: string[];
};

export type Session = {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  refreshExpiresAt: string;
  user: SessionUser;
};

function normalizeRoles(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((role): role is string => typeof role === "string");
  if (typeof value === "string") return value ? [value] : [];
  if (value && typeof value === "object") return Object.keys(value).filter((role) => Boolean((value as Record<string, unknown>)[role]));
  return [];
}

function normalizeSession(value: unknown): Session | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.accessToken !== "string" || !raw.user || typeof raw.user !== "object") return null;
  const rawUser = raw.user as Record<string, unknown>;
  return {
    accessToken: raw.accessToken,
    refreshToken: typeof raw.refreshToken === "string" ? raw.refreshToken : "",
    expiresAt: typeof raw.expiresAt === "string" ? raw.expiresAt : "",
    refreshExpiresAt: typeof raw.refreshExpiresAt === "string" ? raw.refreshExpiresAt : "",
    user: {
      id: typeof rawUser.id === "string" ? rawUser.id : "",
      phoneE164: typeof rawUser.phoneE164 === "string" ? rawUser.phoneE164 : null,
      displayName: typeof rawUser.displayName === "string" ? rawUser.displayName : null,
      roles: normalizeRoles(rawUser.roles)
    }
  };
}

const API_BASE = (process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:3000/api").replace(/\/$/, "");
const STORAGE_KEY = "delivery.admin.session";

export function apiBaseUrl(): string {
  return API_BASE;
}

export function loadSession(): Session | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const session = normalizeSession(JSON.parse(raw));
    if (!session) return null;
    saveSession(session);
    return session;
  } catch {
    return null;
  }
}

export function saveSession(session: Session | null): void {
  if (typeof window === "undefined") return;
  if (session) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  else window.localStorage.removeItem(STORAGE_KEY);
}

/** Stable identifier for per-user saved table views, falling back to "anonymous" before sign-in. */
export function currentUserId(): string {
  return loadSession()?.user.id || "anonymous";
}

async function parse<T>(response: Response): Promise<T> {
  const text = await response.text();
  const body = text ? JSON.parse(text) : null;
  if (!response.ok) {
    throw new Error(apiErrorMessage(body, response.status));
  }
  return body as T;
}

let refreshInFlight: { token: string; promise: Promise<Session | null> } | null = null;
const EXPIRY_SKEW_MS = 30_000;

export function isSessionExpired(session: Session, skewMs = EXPIRY_SKEW_MS): boolean {
  if (!session.expiresAt) return false;
  const expiresMs = Date.parse(session.expiresAt);
  if (!Number.isFinite(expiresMs)) return false;
  return Date.now() + skewMs >= expiresMs;
}

async function refresh(session: Session): Promise<Session | null> {
  if (!session.refreshToken) return null;
  if (refreshInFlight && refreshInFlight.token === session.refreshToken) {
    return refreshInFlight.promise;
  }
  const promise = (async () => {
    try {
      const response = await fetch(`${API_BASE}/v1/auth/refresh`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ refreshToken: session.refreshToken })
      });
      if (!response.ok) return null;
      const next = normalizeSession(await parse<Session>(response));
      if (!next) return null;
      saveSession(next);
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent<Session>("delivery:session-updated", { detail: next }));
      }
      return next;
    } catch {
      return null;
    } finally {
      if (refreshInFlight?.token === session.refreshToken) refreshInFlight = null;
    }
  })();
  refreshInFlight = { token: session.refreshToken, promise };
  return promise;
}

function expireSession(): void {
  if (loadSession()) {
    saveSession(null);
    if (typeof window !== "undefined") window.dispatchEvent(new Event("delivery:session-expired"));
  }
}

export async function ensureFreshSession(): Promise<Session | null> {
  const session = loadSession();
  if (!session) return null;
  if (!isSessionExpired(session)) return session;
  const next = await refresh(session);
  if (next) return next;
  const latest = loadSession();
  if (latest && latest.accessToken !== session.accessToken && !isSessionExpired(latest)) return latest;
  expireSession();
  return null;
}

export async function api<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  const session = retry ? await ensureFreshSession() : loadSession();
  if (!session) throw new Error("Your session expired. Please sign in again.");
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${session.accessToken}`);
  if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  const response = await fetch(`${API_BASE}${path}`, { ...init, headers });
  if (response.status === 401 && retry) {
    const latest = loadSession();
    if (latest && latest.accessToken !== session.accessToken) {
      return api<T>(path, init, false);
    }
    const next = await refresh(session);
    if (next) return api<T>(path, init, false);
    expireSession();
    throw new Error("Your session expired. Please sign in again.");
  }
  return parse<T>(response);
}

export async function requestOtp(phoneE164: string): Promise<{ challengeId: string; expiresAt: string }> {
  const response = await fetch(`${API_BASE}/v1/auth/otp/request`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ phoneE164 })
  });
  return parse(response);
}

export async function verifyOtp(phoneE164: string, code: string, challengeId: string): Promise<Session> {
  const response = await fetch(`${API_BASE}/v1/auth/otp/verify`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ phoneE164, code, challengeId })
  });
  const session = normalizeSession(await parse<Session>(response));
  if (!session) throw new Error("The sign-in response was invalid.");
  saveSession(session);
  return session;
}

export async function logout(): Promise<void> {
  const session = loadSession();
  if (!session) return;
  try {
    await api("/v1/auth/logout", { method: "POST", body: JSON.stringify({ refreshToken: session.refreshToken }) }, false);
  } catch {
    // Local session is cleared even when the server session already expired.
  } finally {
    saveSession(null);
  }
}

export async function downloadCsv(path: string, filename: string): Promise<void> {
  const session = loadSession();
  if (!session) throw new Error("Please sign in again.");
  const response = await fetch(`${API_BASE}${path}`, {
    headers: { authorization: `Bearer ${session.accessToken}` }
  });
  if (!response.ok) throw new Error(`Export failed (${response.status})`);
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function money(minor: number, currency = "ETB"): string {
  return new Intl.NumberFormat("en-ET", { style: "currency", currency, maximumFractionDigits: 2 }).format(minor / 100);
}

export function shortDate(value: string | null | undefined): string {
  return value ? new Date(value).toLocaleString() : "—";
}
