import { api, apiBaseUrl, ensureFreshSession, loadSession } from "./api";

export type RealtimeEvent = { type: string; data: Record<string, unknown> };
export type RealtimeSnapshot = {
  pendingOrderCount: number;
  unreadMessages: number;
  unreadNotificationsByCategory: Record<string, number>;
  activeOrderStatuses: Record<string, string>;
  postStats: Record<string, unknown>;
};

type Listener = (event: RealtimeEvent) => void;
const listeners = new Set<Listener>();
let socket: WebSocket | null = null;
let retryTimer = 0;
let stopped = true;
let attempt = 0;
let expiredBound = false;
let notificationRevision = 0;

function emit(event: RealtimeEvent): void {
  for (const listener of listeners) listener(event);
}

function catchUp(): void {
  const requestedAtRevision = notificationRevision;
  void api<RealtimeSnapshot>("/v1/realtime/snapshot")
    .then((snapshot) => emit({
      type: "snapshot",
      data: { ...(snapshot as unknown as Record<string, unknown>), __notificationRevision: requestedAtRevision }
    }))
    .catch(() => undefined);
}

async function connect(): Promise<void> {
  if (stopped) return;
  const currentSession = await ensureFreshSession();
  if (stopped || !currentSession?.accessToken) return;
  const base = new URL(apiBaseUrl());
  base.protocol = base.protocol === "https:" ? "wss:" : "ws:";
  base.pathname = `${base.pathname.replace(/\/$/, "")}/v1/social/ws`;
  base.search = new URLSearchParams({ access_token: currentSession.accessToken }).toString();
  const current = new WebSocket(base);
  socket = current;
  current.onopen = () => {
    if (socket !== current || stopped) {
      current.close();
      return;
    }
    attempt = 0;
    emit({ type: "connection.open", data: {} });
    catchUp();
  };
  current.onmessage = (message) => {
    if (socket !== current || stopped) return;
    try {
      const parsed = JSON.parse(String(message.data)) as { type?: unknown; data?: unknown };
      if (typeof parsed.type !== "string" || parsed.type === "ready") return;
      const data = parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data)
        ? parsed.data as Record<string, unknown>
        : {};
      if (parsed.type === "notification.created" || parsed.type === "notification.read" || parsed.type === "notification.read-all" || parsed.type === "message.read") {
        notificationRevision += 1;
      }
      emit({ type: parsed.type, data });
      if (
        parsed.type === "order.created" ||
        parsed.type === "order.status.changed" ||
        parsed.type === "message.new" ||
        parsed.type === "message.read" ||
        parsed.type === "notification.created" && data.category === "offers" && data.offerId != null
      ) {
        catchUp();
      }
    } catch {
      // Ignore malformed frames and keep the authenticated socket open.
    }
  };
  current.onclose = () => {
    if (socket !== current) return;
    socket = null;
    if (stopped || !loadSession()) return;
    emit({ type: "connection.closed", data: {} });
    const delay = Math.min(30_000, 1_000 * 2 ** Math.min(attempt++, 5));
    retryTimer = window.setTimeout(() => void connect(), delay + Math.floor(Math.random() * 400));
  };
  current.onerror = () => current.close();
}

export function startRealtime(): () => void {
  stopRealtime();
  notificationRevision = 0;
  stopped = false;
  if (typeof window !== "undefined" && !expiredBound) {
    expiredBound = true;
    window.addEventListener("delivery:session-expired", stopRealtime);
  }
  void connect();
  return stopRealtime;
}

export function stopRealtime(): void {
  stopped = true;
  if (typeof window !== "undefined") window.clearTimeout(retryTimer);
  retryTimer = 0;
  const current = socket;
  socket = null;
  if (current && current.readyState < WebSocket.CLOSING) current.close();
}

export function subscribeRealtime(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
