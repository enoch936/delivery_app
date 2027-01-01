"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Session } from "../lib/api";
import { startRealtime, subscribeRealtime, type RealtimeSnapshot } from "../lib/realtime";
import { groupBadge, type AttentionCounts, type Dashboard, type NavGroup, type NavGroupId, type Tab } from "./admin-types";
import { FloatingCategoryBar, FloatingNav, type FloatingItem } from "./floating-bar";

export type NavGroupEntry = { group: NavGroup; items: FloatingItem[] };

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

export function AdminRealtimeNav({
  session,
  groups,
  activeGroup,
  activeTab,
  onGroupChange,
  onTabChange,
  onNewOrder,
  onOrderChange
}: {
  session: Session;
  groups: NavGroupEntry[];
  activeGroup: NavGroupId;
  activeTab: string;
  onGroupChange: (group: NavGroupId) => void;
  onTabChange: (tab: Tab) => void;
  onNewOrder: () => void;
  onOrderChange: () => void;
}) {
  const [pendingOrders, setPendingOrders] = useState<number | null>(null);
  const [counts, setCounts] = useState<AttentionCounts | null>(null);
  const [notificationCount, setNotificationCount] = useState(0);
  const [notifications, setNotifications] = useState<PortalNotification[]>([]);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const newOrderRef = useRef(onNewOrder);
  const orderChangeRef = useRef(onOrderChange);
  const seenNotificationIds = useRef(new Set<string>());
  const seenReadIds = useRef(new Set<string>());
  const notificationRevision = useRef(0);
  newOrderRef.current = onNewOrder;
  orderChangeRef.current = onOrderChange;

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
      if (notificationRevision.current === revision) setNotificationCount(response.unreadCount);
    } catch {
      // The next connection snapshot retries notification catch-up.
    }
  }, []);

  const loadAttention = useCallback(async () => {
    try {
      const dashboard = await api<Dashboard>("/v1/admin/dashboard");
      let flaggedPosts = 0;
      if (session.user.roles.includes("admin")) {
        try {
          const reports = await api<{ items: unknown[] }>("/v1/social/admin/reports?status=open&limit=50");
          flaggedPosts = reports.items.length;
        } catch { /* flagged post reports require the admin role */ }
      }
      setCounts({
        approvals: dashboard.pendingMerchants + dashboard.pendingCouriers,
        openTickets: dashboard.openTickets,
        flaggedPosts,
        failedPayments: dashboard.failedPaymentsToday ?? 0,
        unassignedOrders: dashboard.unassignedOrders ?? 0
      });
    } catch { /* keep last known badges when a refresh fails */ }
  }, [session.user.roles]);

  useEffect(() => startRealtime(), [session.accessToken]);

  useEffect(() => {
    void refreshNotifications();
  }, [refreshNotifications, session.accessToken]);

  function receiveNotification(data: Record<string, unknown>) {
    const notificationId = String(data.id ?? "");
    if (!notificationId || seenNotificationIds.current.has(notificationId)) return;
    seenNotificationIds.current.add(notificationId);
    notificationRevision.current += 1;
    const category = String(data.category ?? "other");
    if (!(category === "offers" && data.offerId != null)) {
      setNotificationCount((current) => current + 1);
    }
    const item: PortalNotification = {
      id: category === "offers" && data.offerId ? String(data.offerId) : notificationId,
      type: String(data.notificationType ?? "notification"),
      category,
      title: String(data.title ?? "New notification"),
      body: String(data.body ?? ""),
      readAt: data.readAt ? String(data.readAt) : null,
      createdAt: String(data.createdAt ?? new Date().toISOString()),
    };
    setNotifications((current) => [item, ...current.filter((existing) => existing.id !== item.id)].slice(0, 20));
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      try { new Notification(item.title, { body: item.body, tag: `admin-notification-${notificationId}` }); } catch {}
    }
  }

  function receiveNotificationRead(data: Record<string, unknown>) {
    const id = String(data.notificationId ?? data.offerId ?? "");
    if (data.readAll === true) {
      notificationRevision.current += 1;
      setNotificationCount(0);
      setNotifications((current) => current.map((item) => ({ ...item, readAt: item.readAt ?? new Date().toISOString() })));
      return;
    }
    if (id && seenReadIds.current.has(id)) return;
    if (id) seenReadIds.current.add(id);
    notificationRevision.current += 1;
    setNotificationCount((current) => Math.max(0, current - 1));
    if (id) setNotifications((current) => current.map((item) => item.id === id ? { ...item, readAt: String(data.readAt ?? new Date().toISOString()) } : item));
  }

  async function markNotificationRead(item: PortalNotification) {
    if (item.readAt) return;
    try {
      const path = item.category === "offers"
        ? `/v1/notifications/offers/${encodeURIComponent(item.id)}/read`
        : `/v1/notifications/${encodeURIComponent(item.id)}/read`;
      await api(path, { method: "POST" });
      receiveNotificationRead({ notificationId: item.id, category: item.category, readAt: new Date().toISOString() });
    } catch { /* The next event or connection snapshot reconciles the badge. */ }
  }

  async function markAllNotificationsRead() {
    try {
      await api("/v1/notifications/read-all", { method: "POST" });
      receiveNotificationRead({ readAll: true });
    } catch { /* Leave the current count until the server accepts the update. */ }
  }

  useEffect(() => {
    return subscribeRealtime((event) => {
      if (event.type === "connection.open") {
        void refreshNotifications();
        return;
      }
      if (event.type === "snapshot") {
        const snapshot = event.data as unknown as RealtimeSnapshot;
        if (typeof snapshot.pendingOrderCount === "number") setPendingOrders(snapshot.pendingOrderCount);
        if (Number(event.data.__notificationRevision ?? 0) === notificationRevision.current) {
          setNotificationCount(Object.values(snapshot.unreadNotificationsByCategory ?? {}).reduce((sum, count) => sum + count, 0));
        }
        return;
      }
      if (event.type === "notification.created") receiveNotification(event.data);
      if (event.type === "notification.read") receiveNotificationRead(event.data);
      if (event.type === "notification.read-all") receiveNotificationRead({ ...event.data, readAll: true });
      if (event.type === "message.read") {
        notificationRevision.current += 1;
        const conversationId = String(event.data.conversationId ?? "");
        const readerUserId = event.data.userId == null ? "" : String(event.data.userId);
        if (conversationId && (!readerUserId || readerUserId === session.user.id)) setNotifications((current) => current.map((item) =>
          item.category === "message" && item.data?.conversationId === conversationId
            ? { ...item, readAt: String(event.data.readAt ?? new Date().toISOString()) }
            : item,
        ));
      }
      if (event.type === "order.created") newOrderRef.current();
      if (event.type === "order.created" || event.type === "order.status.changed") {
        orderChangeRef.current();
        void loadAttention();
      }
      if (event.type.startsWith("support.ticket.") || event.type === "support.message.new") {
        void loadAttention();
      }
      if (event.type === "social.event") {
        const eventType = event.data.type;
        if (eventType === "profile.avatar.updated") {
          if (event.data.userId === session.user.id) {
            window.dispatchEvent(new CustomEvent("delivery:self-avatar-updated", {
              detail: { avatarUrl: typeof event.data.avatarUrl === "string" ? event.data.avatarUrl : null }
            }));
          }
          orderChangeRef.current();
        } else if (eventType === "merchant.profile.updated") {
          orderChangeRef.current();
        }
      }
    });
  }, [loadAttention, refreshNotifications, session.user.id]);

  useEffect(() => {
    void loadAttention();
  }, [loadAttention, session.accessToken, activeTab]);

  const groupItems: FloatingItem[] = groups.map(({ group }) => ({
    value: group.id,
    label: group.label,
    icon: group.icon,
    badge: groupBadge(group.id, counts) || null
  }));
  const subItems = (groups.find((entry) => entry.group.id === activeGroup)?.items ?? []).map((item) =>
    item.value === "orders" && pendingOrders !== null ? { ...item, badge: pendingOrders || null } : item
  );

  return <>
    <div className="admin-notification-tools">
      <button type="button" className="ghost" aria-expanded={notificationsOpen} onClick={() => setNotificationsOpen((open) => !open)}>
        <span aria-hidden="true">🔔</span> Notifications{notificationCount > 0 ? ` (${notificationCount > 99 ? "99+" : notificationCount})` : ""}
      </button>
    </div>
    {notificationsOpen ? <section className="admin-notification-panel" aria-label="Notifications" aria-live="polite">
      <header><strong>Notifications</strong>{notificationCount > 0 ? <button type="button" className="link-button" onClick={() => void markAllNotificationsRead()}>Mark all read</button> : null}</header>
      {notifications.length === 0 ? <p className="muted">You’re all caught up.</p> : <ul>{notifications.map((item) => <li key={item.id} className={item.readAt ? "read" : "unread"}>
        <button type="button" onClick={() => void markNotificationRead(item)}><strong>{item.title}</strong>{item.body ? <span>{item.body}</span> : null}<small>{item.category} · {new Date(item.createdAt).toLocaleString()}</small></button>
      </li>)}</ul>}
    </section> : null}
    <FloatingNav items={groupItems} value={activeGroup} onChange={(value) => onGroupChange(value as NavGroupId)} label="Operations areas" />
    {subItems.length > 1 ? <FloatingCategoryBar items={subItems} value={activeTab} onChange={(value) => onTabChange(value as Tab)} label="Area sections" /> : null}
  </>;
}
