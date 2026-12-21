"use client";

import { useEffect, useRef, useState } from "react";
import { api, apiBaseUrl, loadSession, type Session } from "../lib/api";
import { FloatingNav, type FloatingItem } from "./floating-bar";

export function AdminRealtimeNav({
  session, items, value, onChange, label, onNewOrder, onOrderChange
}: {
  session: Session;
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
    let stopped = false;
    let socket: WebSocket | null = null;
    let timer = 0;
    let retry = 0;
    const catchUp = () => {
      void api<{ pendingOrderCount: number }>("/v1/realtime/snapshot")
        .then((snapshot) => setPendingOrders(snapshot.pendingOrderCount))
        .catch(() => undefined);
    };
    const connect = () => {
      const current = loadSession();
      if (stopped || !current) return;
      const base = new URL(apiBaseUrl());
      base.protocol = base.protocol === "https:" ? "wss:" : "ws:";
      base.pathname = `${base.pathname.replace(/\/$/, "")}/v1/social/ws`;
      base.search = new URLSearchParams({ access_token: current.accessToken }).toString();
      socket = new WebSocket(base);
      socket.onopen = () => { retry = 0; catchUp(); };
      socket.onmessage = (event) => {
        try {
          const message = JSON.parse(String(event.data)) as { type?: string };
          if (message.type === "order.created") newOrderRef.current();
          if (message.type === "order.created" || message.type === "order.status.changed") {
            catchUp();
            orderChangeRef.current();
          }
        } catch { /* ignore malformed events */ }
      };
      socket.onclose = () => { if (!stopped) timer = window.setTimeout(connect, Math.min(30_000, 1000 * 2 ** Math.min(retry++, 5))); };
      socket.onerror = () => socket?.close();
    };
    connect();
    return () => { stopped = true; window.clearTimeout(timer); socket?.close(); };
  }, [session.accessToken]);

  const liveItems = items.map((item) => item.value === "orders" && pendingOrders !== null
    ? { ...item, badge: pendingOrders || null }
    : item);
  return <FloatingNav items={liveItems} value={value} onChange={onChange} label={label} />;
}
