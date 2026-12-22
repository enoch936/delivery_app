"use client";

import { useEffect, useRef, useState } from "react";
import { api, money } from "../lib/api";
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
  const [incomingOrders, setIncomingOrders] = useState<IncomingOrder[]>([]);
  const [muted, setMuted] = useState(false);
  const [notificationPrompt, setNotificationPrompt] = useState(false);
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const newOrderRef = useRef(onNewOrder);
  const orderChangeRef = useRef(onOrderChange);
  const mutedRef = useRef(false);
  const incomingOrdersRef = useRef(incomingOrders);
  newOrderRef.current = onNewOrder;
  orderChangeRef.current = onOrderChange;
  incomingOrdersRef.current = incomingOrders;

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
    return subscribeRealtime((event) => {
      if (event.type === "snapshot") {
        const snapshot = event.data as unknown as RealtimeSnapshot;
        setPendingOrders(snapshot.pendingOrderCount ?? 0);
        const categories = snapshot.unreadNotificationsByCategory ?? {};
        setCommunityUnread(
          (snapshot.unreadMessages ?? 0) +
          (categories.social ?? 0) +
          (categories.community ?? 0),
        );
        return;
      }
      const notificationType = String(event.data.notificationType ?? "");
      const merchantOrder = event.type === "notification.created" && event.data.category === "order" && notificationType.startsWith("merchant.order.");
      if (merchantOrder && notificationType.endsWith(".created")) {
        alertForOrder(String(event.data.orderId ?? ""));
        newOrderRef.current();
      }
      if (merchantOrder || event.type === "order.created" || event.type === "order.status.changed") orderChangeRef.current();
    });
  }, []);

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
  return <>
    <FloatingNav items={liveItems} value={value} onChange={onChange} label={label} appearance="sidebar" />
    <div className="merchant-mobile-dock">
      <FloatingNav items={liveItems} value={value} onChange={onChange} label={label} />
    </div>
    <div className="merchant-order-alert-tools">
      <button type="button" className="ghost" aria-pressed={!muted} onClick={() => setSoundMuted(!muted)}>
        {muted ? "🔕 Order sound muted" : "🔔 Order sound on"}
      </button>
    </div>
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
