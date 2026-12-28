"use client";

import { useEffect, useRef, useState } from "react";
import { api, apiBaseUrl, ensureFreshSession, loadSession, type Session } from "../lib/api";
import { groupBadge, type AttentionCounts, type Dashboard, type NavGroup, type NavGroupId, type Tab } from "./admin-types";
import { FloatingCategoryBar, FloatingNav, type FloatingItem } from "./floating-bar";

export type NavGroupEntry = { group: NavGroup; items: FloatingItem[] };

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
  const newOrderRef = useRef(onNewOrder);
  const orderChangeRef = useRef(onOrderChange);
  newOrderRef.current = onNewOrder;
  orderChangeRef.current = onOrderChange;

  useEffect(() => {
    let stopped = false;
    let socket: WebSocket | null = null;
    let timer = 0;
    let retry = 0;
    const catchUp = () => {
      void api<{ pendingOrderCount: number }>("/v1/realtime/snapshot")
        .then((snapshot) => setPendingOrders(snapshot.pendingOrderCount))
        .catch(() => undefined);
    };
    const connect = async () => {
      const current = await ensureFreshSession();
      if (stopped || !current) return;
      const base = new URL(apiBaseUrl());
      base.protocol = base.protocol === "https:" ? "wss:" : "ws:";
      base.pathname = `${base.pathname.replace(/\/$/, "")}/v1/social/ws`;
      base.search = new URLSearchParams({ access_token: current.accessToken }).toString();
      socket = new WebSocket(base);
      socket.onopen = () => { retry = 0; catchUp(); };
      socket.onmessage = (event) => {
        try {
          const message = JSON.parse(String(event.data)) as { type?: string; data?: Record<string, unknown> };
          if (message.type === "order.created") newOrderRef.current();
          if (message.type === "order.created" || message.type === "order.status.changed") {
            catchUp();
            orderChangeRef.current();
          }
          if (message.type === "social.event" && message.data) {
            const eventType = message.data.type;
            if (eventType === "profile.avatar.updated") {
              if (message.data.userId === session.user.id) {
                window.dispatchEvent(new CustomEvent("delivery:self-avatar-updated", {
                  detail: { avatarUrl: typeof message.data.avatarUrl === "string" ? message.data.avatarUrl : null }
                }));
              }
              orderChangeRef.current();
            } else if (eventType === "merchant.profile.updated") {
              orderChangeRef.current();
            }
          }
        } catch { /* ignore malformed events */ }
      };
      socket.onclose = () => { if (!stopped && loadSession()) timer = window.setTimeout(() => void connect(), Math.min(30_000, 1000 * 2 ** Math.min(retry++, 5))); };
      socket.onerror = () => socket?.close();
    };
    const onExpired = () => {
      stopped = true;
      window.clearTimeout(timer);
      socket?.close();
    };
    window.addEventListener("delivery:session-expired", onExpired);
    void connect();
    return () => { stopped = true; window.removeEventListener("delivery:session-expired", onExpired); window.clearTimeout(timer); socket?.close(); };
  }, [session.accessToken]);

  useEffect(() => {
    let stopped = false;
    const loadAttention = async () => {
      try {
        const dashboard = await api<Dashboard>("/v1/admin/dashboard");
        let flaggedPosts = 0;
        if (session.user.roles.includes("admin")) {
          try {
            const reports = await api<{ items: unknown[] }>("/v1/social/admin/reports?status=open&limit=50");
            flaggedPosts = reports.items.length;
          } catch { /* flagged post reports require the admin role */ }
        }
        if (stopped) return;
        setCounts({
          approvals: dashboard.pendingMerchants + dashboard.pendingCouriers,
          openTickets: dashboard.openTickets,
          flaggedPosts,
          failedPayments: dashboard.failedPaymentsToday ?? 0,
          unassignedOrders: dashboard.unassignedOrders ?? 0
        });
      } catch { /* keep last known badges when a refresh fails */ }
    };
    void loadAttention();
    return () => { stopped = true; };
  }, [session.accessToken, activeTab, session.user.roles]);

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
    <FloatingNav items={groupItems} value={activeGroup} onChange={(value) => onGroupChange(value as NavGroupId)} label="Operations areas" />
    {subItems.length > 1 ? <FloatingCategoryBar items={subItems} value={activeTab} onChange={(value) => onTabChange(value as Tab)} label="Area sections" /> : null}
  </>;
}
