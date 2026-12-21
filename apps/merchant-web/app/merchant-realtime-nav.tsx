"use client";

import { useEffect, useRef, useState } from "react";
import { playNewOrderAlert, subscribeRealtime, type RealtimeSnapshot } from "../lib/realtime";
import { FloatingNav, type FloatingItem } from "./floating-bar";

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
  const newOrderRef = useRef(onNewOrder);
  const orderChangeRef = useRef(onOrderChange);
  newOrderRef.current = onNewOrder;
  orderChangeRef.current = onOrderChange;

  useEffect(() => {
    return subscribeRealtime((event) => {
      if (event.type === "snapshot") {
        const snapshot = event.data as unknown as RealtimeSnapshot;
        setPendingOrders(snapshot.pendingOrderCount ?? 0);
        return;
      }
      const notificationType = String(event.data.notificationType ?? "");
      const merchantOrder = event.type === "notification.created" && event.data.category === "order" && notificationType.startsWith("merchant.order.");
      if (merchantOrder && notificationType.endsWith(".created")) {
        playNewOrderAlert();
        newOrderRef.current();
      }
      if (merchantOrder || event.type === "order.created" || event.type === "order.status.changed") orderChangeRef.current();
    });
  }, []);

  const liveItems = items.map((item) => item.value === "orders" && pendingOrders !== null
    ? { ...item, badge: pendingOrders || null }
    : item);
  return <FloatingNav items={liveItems} value={value} onChange={onChange} label={label} />;
}
