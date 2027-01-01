"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, loadSession, money } from "../lib/api";
import { playNewOrderAlert, subscribeRealtime, type RealtimeSnapshot } from "../lib/realtime";
import { FloatingNav, type FloatingItem } from "./floating-bar";
import type { MerchantOrderDetail } from "./merchant-types";

type IncomingOrder = {
  id: string;
  orderNumber: string;
  customerName: string;
  totalMinor: number | null;
  currency: string;
  status: string;
};

type PortalNotification = {
  id: string;
  type?: string;
  category: string;
  title: string;
  body: string;
  readAt: string | null;
  createdAt: string;
  data?: Record<string, unknown>;
};

const ORDER_ALERT_SOUND_KEY = "merchant-order-alert-muted-v1";
const ORDER_ALERT_NOTIFICATION_KEY = "merchant-order-notification-choice-v1";
const ACTIONABLE_ORDER_STATUSES = new Set(["PENDING_CONFIRMATION", "AWAITING_PAYMENT", "CONFIRMED"]);

function orderFromDetail(detail: MerchantOrderDetail): IncomingOrder {
  return {
    id: detail.id,
    orderNumber: detail.orderNumber,
    customerName: detail.customer?.displayName?.trim() || detail.customer?.phoneE164 || "Customer name unavailable",
    totalMinor: detail.totals.totalMinor,
    currency: detail.totals.currency || detail.currency,
    status: detail.status,
  };
}

export function MerchantRealtimeNav({
  items, value, onChange, label, onNewOrder, onOrderChange
}: {
  items: FloatingItem[];
  value: string;
  onChange: (value: string) => void;
  label: string;
  onNewOrder: () => void;
  onOrderChange: () => void;
}) {
  const [pendingOrders, setPendingOrders] = useState<number | null>(null);
  const [communityUnread, setCommunityUnread] = useState<number | null>(null);
  const [notificationCounts, setNotificationCounts] = useState<Record<string, number>>({});
  const [notifications, setNotifications] = useState<PortalNotification[]>([]);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [incomingOrders, setIncomingOrders] = useState<IncomingOrder[]>([]);
  const [muted, setMuted] = useState(false);
  const [notificationPrompt, setNotificationPrompt] = useState(false);
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const newOrderRef = useRef(onNewOrder);
  const orderChangeRef = useRef(onOrderChange);
  const mutedRef = useRef(false);
  const incomingOrdersRef = useRef(incomingOrders);
  const seenNotificationIds = useRef(new Set<string>());
  const seenReadIds = useRef(new Set<string>());
  const notificationRevision = useRef(0);
  newOrderRef.current = onNewOrder;
  orderChangeRef.current = onOrderChange;
  incomingOrdersRef.current = incomingOrders;

  const refreshNotifications = useCallback(async () => {
    const revision = notificationRevision.current;
    try {
      const response = await api<{ items: PortalNotification[]; unreadCount: number }>("/v1/notifications?limit=20&offset=0");
      setNotifications((current) => {
        const merged = new Map(response.items.map((item) => [item.id, item]));
        if (notificationRevision.current !== revision) {
          for (const item of current) merged.set(item.id, item);
        }
        return [...merged.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 20);
      });
      if (notificationRevision.current === revision) {
        setNotificationCounts({ all: response.unreadCount });
      }
    } catch {
      // The WebSocket snapshot and next reconnect retry list catch-up.
    }
  }, []);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(ORDER_ALERT_SOUND_KEY);
      const isMuted = saved === "true";
      setMuted(isMuted);
      mutedRef.current = isMuted;
    } catch {
      // The sound control remains usable if storage is unavailable.
    }
  }, []);

  function alertForOrder(orderId: string) {
    if (!orderId) return;
    setIncomingOrders((current) => current.some((order) => order.id === orderId)
      ? current
      : [...current, { id: orderId, orderNumber: orderId.slice(0, 8).toUpperCase(), customerName: "Loading order details…", totalMinor: null, currency: "ETB", status: "PENDING_CONFIRMATION" }]);
    if (!mutedRef.current) playNewOrderAlert();
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      void api<MerchantOrderDetail>(`/v1/merchant/orders/${orderId}`)
        .then((detail) => new Notification(`New order ${detail.orderNumber}`, {
          body: `${detail.customer?.displayName?.trim() || "A customer"} · ${money(detail.totals.totalMinor, detail.totals.currency || detail.currency)}`,
          tag: `merchant-order-${orderId}`,
        }))
        .catch(() => undefined);
    } else if (typeof Notification !== "undefined" && Notification.permission === "default") {
      try {
        if (!window.localStorage.getItem(ORDER_ALERT_NOTIFICATION_KEY)) setNotificationPrompt(true);
      } catch {
        // Do not block the in-app order alert when storage is unavailable.
      }
    }
    void api<MerchantOrderDetail>(`/v1/merchant/orders/${orderId}`)
      .then((detail) => {
        const order = orderFromDetail(detail);
        if (!ACTIONABLE_ORDER_STATUSES.has(order.status)) {
          setIncomingOrders((current) => current.filter((item) => item.id !== orderId));
          return;
        }
        setIncomingOrders((current) => current.map((item) => item.id === orderId ? order : item));
      })
      .catch(() => undefined);
  }

  useEffect(() => {
    void refreshNotifications();
  }, [refreshNotifications]);

  function receiveNotification(data: Record<string, unknown>) {
    const notificationId = String(data.id ?? "");
    if (!notificationId || seenNotificationIds.current.has(notificationId)) return;
    seenNotificationIds.current.add(notificationId);
    if (seenNotificationIds.current.size > 2048) {
      const oldest = seenNotificationIds.current.values().next().value;
      if (oldest) seenNotificationIds.current.delete(oldest);
    }
    notificationRevision.current += 1;
    const category = String(data.category ?? "other");
    if (!(category === "offers" && data.offerId != null)) {
      setNotificationCounts((current) => ({
        ...current,
        all: Math.max(0, current.all ?? 0) + 1,
        [category]: Math.max(0, current[category] ?? 0) + 1,
      }));
    }
    const item: PortalNotification = {
      id: category === "offers" && data.offerId ? String(data.offerId) : notificationId,
      type: String(data.notificationType ?? "notification"),
      category,
      title: String(data.title ?? "New notification"),
      body: String(data.body ?? ""),
      readAt: data.readAt ? String(data.readAt) : null,
      createdAt: String(data.createdAt ?? new Date().toISOString()),
      data: data.data && typeof data.data === "object" ? data.data as Record<string, unknown> : {},
    };
    setNotifications((current) => [item, ...current.filter((existing) => existing.id !== item.id)].slice(0, 20));
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      try { new Notification(item.title, { body: item.body, tag: `merchant-notification-${notificationId}` }); } catch {}
    }
  }

  function receiveNotificationRead(data: Record<string, unknown>) {
    const id = String(data.notificationId ?? data.offerId ?? "");
    if (data.readAll === true) {
      notificationRevision.current += 1;
      setNotificationCounts({ all: 0 });
      setNotifications((current) => current.map((item) => ({ ...item, readAt: item.readAt ?? new Date().toISOString() })));
      return;
    }
    if (id && seenReadIds.current.has(id)) return;
    if (id) seenReadIds.current.add(id);
    notificationRevision.current += 1;
    const category = String(data.category ?? "other");
    setNotificationCounts((current) => ({
      ...current,
      all: Math.max(0, (current.all ?? 0) - 1),
      [category]: Math.max(0, (current[category] ?? 0) - 1),
    }));
    if (id) setNotifications((current) => current.map((item) => item.id === id ? { ...item, readAt: String(data.readAt ?? new Date().toISOString()) } : item));
  }

  async function markNotificationRead(item: PortalNotification) {
    if (item.readAt) return;
    try {
      if (item.category === "offers") {
        await api(`/v1/notifications/offers/${encodeURIComponent(item.id)}/read`, { method: "POST" });
      } else {
        await api(`/v1/notifications/${encodeURIComponent(item.id)}/read`, { method: "POST" });
      }
      receiveNotificationRead({ notificationId: item.id, category: item.category, readAt: new Date().toISOString() });
    } catch {
      // The live event or the next connection snapshot will reconcile the count.
    }
  }

  async function markAllNotificationsRead() {
    try {
      await api("/v1/notifications/read-all", { method: "POST" });
      receiveNotificationRead({ readAll: true });
    } catch {
      // Keep the badge unchanged when the server rejects the request.
    }
  }

  useEffect(() => {
    return subscribeRealtime((event) => {
      if (event.type === "connection.open") {
        void refreshNotifications();
        return;
      }
      if (event.type === "snapshot") {
        const snapshot = event.data as unknown as RealtimeSnapshot;
        setPendingOrders(snapshot.pendingOrderCount ?? 0);
        const categories = snapshot.unreadNotificationsByCategory ?? {};
        if (Number(event.data.__notificationRevision ?? 0) === notificationRevision.current) {
          setNotificationCounts({ ...categories, all: Object.values(categories).reduce((sum, count) => sum + count, 0) });
        }
        setCommunityUnread(
          (snapshot.unreadMessages ?? 0) +
          (categories.social ?? 0) +
          (categories.community ?? 0),
        );
        return;
      }
      if (event.type === "notification.created") receiveNotification(event.data);
      if (event.type === "notification.read") receiveNotificationRead(event.data);
      if (event.type === "notification.read-all") receiveNotificationRead({ ...event.data, readAll: true });
      if (event.type === "message.read") {
        notificationRevision.current += 1;
        const conversationId = String(event.data.conversationId ?? "");
        const readerUserId = event.data.userId == null ? "" : String(event.data.userId);
        const viewerUserId = loadSession()?.user.id;
        if (conversationId && (!readerUserId || readerUserId === viewerUserId)) setNotifications((current) => current.map((item) =>
          item.category === "message" && item.data?.conversationId === conversationId
            ? { ...item, readAt: String(event.data.readAt ?? new Date().toISOString()) }
            : item,
        ));
      }
      const notificationType = String(event.data.notificationType ?? "");
      const merchantOrder = event.type === "notification.created" && event.data.category === "order" && notificationType.startsWith("merchant.order.");
      if (merchantOrder && notificationType.endsWith(".created")) {
        alertForOrder(String(event.data.orderId ?? ""));
        newOrderRef.current();
      }
      if (merchantOrder || event.type === "order.created" || event.type === "order.status.changed") orderChangeRef.current();
    });
  }, [refreshNotifications]);

  useEffect(() => {
    if (incomingOrders.length === 0) return;
    const originalTitle = document.title;
    let highlighted = false;
    const timer = window.setInterval(() => {
      highlighted = !highlighted;
      document.title = highlighted ? `(${incomingOrders.length}) New order` : originalTitle;
    }, 850);
    return () => {
      window.clearInterval(timer);
      document.title = originalTitle;
    };
  }, [incomingOrders.length]);

  useEffect(() => {
    if (incomingOrders.length === 0) return;
    const timer = window.setInterval(() => {
      for (const order of incomingOrdersRef.current) {
        void api<MerchantOrderDetail>(`/v1/merchant/orders/${order.id}`)
          .then((detail) => {
            const fresh = orderFromDetail(detail);
            if (!ACTIONABLE_ORDER_STATUSES.has(fresh.status)) {
              setIncomingOrders((current) => current.filter((item) => item.id !== order.id));
              orderChangeRef.current();
              return;
            }
            setIncomingOrders((current) => current.map((item) => item.id === order.id ? fresh : item));
            if (!mutedRef.current) playNewOrderAlert();
            if (typeof Notification !== "undefined" && Notification.permission === "granted") {
              new Notification(`Order ${fresh.orderNumber} is waiting`, {
                body: `${fresh.customerName} · ${fresh.totalMinor === null ? "New order" : money(fresh.totalMinor, fresh.currency)}`,
                tag: `merchant-order-${fresh.id}`,
              });
            }
          })
          .catch(() => {
            if (!mutedRef.current) playNewOrderAlert();
          });
      }
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [incomingOrders.length]);

  async function acceptIncomingOrder(order: IncomingOrder) {
    setBusyOrderId(order.id);
    setActionError(null);
    try {
      await api(`/v1/merchant/orders/${order.id}/accept`, { method: "POST", body: JSON.stringify({}) });
      setIncomingOrders((current) => current.filter((item) => item.id !== order.id));
      orderChangeRef.current();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "Could not accept this order.");
    } finally {
      setBusyOrderId(null);
    }
  }

  function setSoundMuted(nextMuted: boolean) {
    setMuted(nextMuted);
    mutedRef.current = nextMuted;
    try { window.localStorage.setItem(ORDER_ALERT_SOUND_KEY, String(nextMuted)); } catch {}
    if (!nextMuted) playNewOrderAlert();
  }

  async function enableBrowserNotifications() {
    try { window.localStorage.setItem(ORDER_ALERT_NOTIFICATION_KEY, "decided"); } catch {}
    setNotificationPrompt(false);
    if (typeof Notification !== "undefined" && Notification.permission === "default") {
      try { await Notification.requestPermission(); } catch { /* Browser prompt may be unavailable. */ }
    }
  }

  function dismissNotificationPrompt() {
    try { window.localStorage.setItem(ORDER_ALERT_NOTIFICATION_KEY, "decided"); } catch {}
    setNotificationPrompt(false);
  }

  const liveItems = items.map((item) => {
    if (item.value === "orders" && pendingOrders !== null) {
      return { ...item, badge: pendingOrders || null };
    }
    if (item.value === "community" && communityUnread !== null) {
      return { ...item, badge: communityUnread || null };
    }
    return item;
  });
  const unreadNotificationCount = notificationCounts.all ?? 0;
  return <>
    <FloatingNav items={liveItems} value={value} onChange={onChange} label={label} appearance="sidebar" />
    <div className="merchant-mobile-dock">
      <FloatingNav items={liveItems} value={value} onChange={onChange} label={label} />
    </div>
    <div className="merchant-order-alert-tools">
      <button type="button" className="ghost" aria-pressed={!muted} onClick={() => setSoundMuted(!muted)}>
        {muted ? "🔕 Order sound muted" : "🔔 Order sound on"}
      </button>
      <button type="button" className="ghost merchant-notifications-trigger" aria-expanded={notificationsOpen} onClick={() => setNotificationsOpen((open) => !open)}>
        <span aria-hidden="true">🔔</span> Notifications{unreadNotificationCount > 0 ? ` (${unreadNotificationCount > 99 ? "99+" : unreadNotificationCount})` : ""}
      </button>
    </div>
    {notificationsOpen ? <section className="merchant-notification-panel" aria-label="Notifications" aria-live="polite">
      <header><strong>Notifications</strong>{unreadNotificationCount > 0 ? <button type="button" className="link-button" onClick={() => void markAllNotificationsRead()}>Mark all read</button> : null}</header>
      {notifications.length === 0 ? <p className="muted">You’re all caught up.</p> : <ul>{notifications.map((item) => <li key={item.id} className={item.readAt ? "read" : "unread"}>
        <button type="button" onClick={() => void markNotificationRead(item)}>
          <strong>{item.title}</strong>{item.body ? <span>{item.body}</span> : null}
          <small>{item.category} · {new Date(item.createdAt).toLocaleString()}</small>
        </button>
      </li>)}</ul>}
    </section> : null}
    {incomingOrders.length ? <section className="merchant-order-alerts" aria-label="New order alerts" aria-live="polite">
      {incomingOrders.map((order) => <article className="merchant-order-alert" key={order.id}>
        <div className="merchant-order-alert-copy">
          <p className="eyebrow">NEW ORDER · {order.orderNumber}</p>
          <strong>{order.customerName}</strong>
          <span>{order.totalMinor === null ? "Loading total…" : money(order.totalMinor, order.currency)}</span>
        </div>
        <button type="button" disabled={busyOrderId === order.id} onClick={() => void acceptIncomingOrder(order)}>
          {busyOrderId === order.id ? "Accepting…" : "Accept order"}
        </button>
      </article>)}
      {actionError ? <p className="form-error merchant-order-alert-error">{actionError}</p> : null}
      {notificationPrompt ? <div className="merchant-browser-notification-prompt">
        <span>Would you like browser alerts when new orders arrive?</span>
        <button type="button" className="ghost" onClick={() => void enableBrowserNotifications()}>Enable alerts</button>
        <button type="button" className="link-button" onClick={dismissNotificationPrompt}>Not now</button>
      </div> : null}
    </section> : null}
  </>;
}
