"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Session } from "../lib/api";
import { startRealtime, subscribeRealtime, type RealtimeSnapshot } from "../lib/realtime";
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
    return subscribeRealtime((event) => {
      if (event.type === "snapshot") {
        const snapshot = event.data as unknown as RealtimeSnapshot;
        if (typeof snapshot.pendingOrderCount === "number") setPendingOrders(snapshot.pendingOrderCount);
        return;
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
  }, [loadAttention, session.user.id]);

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
    <FloatingNav items={groupItems} value={activeGroup} onChange={(value) => onGroupChange(value as NavGroupId)} label="Operations areas" />
    {subItems.length > 1 ? <FloatingCategoryBar items={subItems} value={activeTab} onChange={(value) => onTabChange(value as Tab)} label="Area sections" /> : null}
  </>;
}
