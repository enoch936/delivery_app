"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { api, apiBaseUrl, loadSession, money } from "../lib/api";
import { isAudioContentType, isImageContentType, isVideoContentType, uploadChatMedia } from "../lib/chat-upload";
import { subscribeRealtime } from "../lib/realtime";
import { OrderDeliveryMap } from "./order-delivery-map";
import { ProfileAvatar, apiAssetUrl } from "./profile-ui";
import type { AvailableCourier, ChatMessage, Conversation, CourierSelection, MerchantOrder, MerchantOrderDetail, OrderEventRecord, OrderReviewContext } from "./merchant-types";

const ORDER_BOARD_COLUMNS = [
  { id: "new", label: "New", statuses: ["PENDING_CONFIRMATION", "AWAITING_PAYMENT", "CONFIRMED"] },
  { id: "accepted", label: "Accepted", statuses: ["ACCEPTED_BY_MERCHANT"] },
  { id: "preparing", label: "Preparing", statuses: ["PREPARING"] },
  { id: "ready", label: "Ready", statuses: ["READY_FOR_PICKUP"] },
  { id: "picked_up", label: "Picked up", statuses: ["PICKED_UP"] },
  { id: "on_the_way", label: "On the way", statuses: ["COURIER_ASSIGNED", "COURIER_ARRIVING_PICKUP", "IN_TRANSIT"] },
  { id: "delivered", label: "Delivered", statuses: ["DELIVERED"] },
  { id: "cancelled", label: "Cancelled / failed", statuses: ["CANCELLED", "FAILED", "REFUNDED", "REFUND_PENDING"] },
] as const;

type OrderBoardColumnId = typeof ORDER_BOARD_COLUMNS[number]["id"];
const ACTIVE_COLUMNS: OrderBoardColumnId[] = ["new", "accepted", "preparing", "ready", "picked_up", "on_the_way", "delivered", "cancelled"];
const HISTORY_COLUMNS: OrderBoardColumnId[] = ["delivered", "cancelled"];

function orderColumnForStatus(status: string): OrderBoardColumnId | null {
  return ORDER_BOARD_COLUMNS.find((column) => column.statuses.includes(status as never))?.id ?? null;
}

function waitingMinutes(order: MerchantOrder, now: number): number {
  const createdAt = new Date(order.createdAt).getTime();
  return Number.isFinite(createdAt) ? Math.max(0, Math.floor((now - createdAt) / 60_000)) : 0;
}

function waitingLabel(minutes: number): string {
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m waiting`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m waiting`;
}

function waitingTone(order: MerchantOrder, minutes: number): string {
  const warnAt = order.status === "PREPARING" ? 20 : 10;
  return minutes >= warnAt * 2 ? "late" : minutes >= warnAt ? "warning" : "";
}

function fulfillmentLabel(order: MerchantOrder): string {
  if (order.orderType === "table") return `Table${order.tableReference ? ` · ${order.tableReference}` : ""}`;
  return order.orderType === "pickup" ? "Pickup" : "Delivery";
}

function statusLabel(status: string): string {
  return status.replaceAll("_", " ").toLowerCase().replace(/\b\w/g, (m) => m.toUpperCase());
}

function orderDateKey(value: string): string {
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return "Unknown date";
  return d.toLocaleDateString(undefined, { weekday: "long", year: "numeric", month: "long", day: "numeric" });
}


function OrderProductThumb({ imageUrl, name, size }: { imageUrl: string | null; name: string; size: number }) {
  const src = apiAssetUrl(imageUrl);
  return src ? <img src={src} alt={name} width={size} height={size} loading="lazy" className="order-product-thumb" />
    : <span className="order-product-thumb placeholder" style={{ width: size, height: size }} aria-label={`${name} photo unavailable`}><span aria-hidden="true">▧</span></span>;
}
function OrderBoardCard({
  order,
  now,
  busy,
  onOpen,
  onAdvance,
  onReject,
  onDragStart,
}: {
  order: MerchantOrder;
  now: number;
  busy: boolean;
  onOpen: () => void;
  onAdvance: () => void;
  onReject: () => void;
  onDragStart: (event: DragEvent<HTMLElement>) => void;
}) {
  const column = orderColumnForStatus(order.status);
  const minutes = waitingMinutes(order, now);
  const actionLabel = column === "new"
    ? "Accept"
    : column === "accepted"
      ? "Start preparing"
      : column === "preparing"
        ? "Mark ready"
        : column === "ready"
          ? order.fulfillmentType === "delivery" ? "Choose courier" : "Confirm pickup"
          : column === "picked_up"
            ? "View details"
            : column === "on_the_way"
              ? "Track / details"
              : "View details";
  const canReject = ["new", "accepted", "preparing", "ready"].includes(column ?? "");
  const showWaiting = !["delivered", "cancelled"].includes(column ?? "");

  return <article
    className="order-card order-board-card"
    draggable={column !== null && !["delivered", "cancelled", "on_the_way", "picked_up"].includes(column)}
    onDragStart={onDragStart}
    aria-label={`${order.orderNumber}, ${fulfillmentLabel(order)}, ${statusLabel(order.status)}`}
  >
    <div className="order-head">
      <div className="order-customer">
        <ProfileAvatar name={order.customerName ?? null} url={order.customerAvatarUrl ?? null} size={38} />
        <div className="order-customer-copy">
          <strong>{order.customerName?.trim() || order.customerPhone || "Customer name unavailable"}</strong>
          <p>{order.orderNumber} · {new Date(order.createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</p>
        </div>
      </div>
      <strong className="board-order-total">{money(order.totalMinor, order.currency)}</strong>
    </div>
    <div className="order-meta">
      <span className={`fulfillment-badge ${order.orderType}`}>{fulfillmentLabel(order)}</span>
      <span className="order-board-location">{order.fulfillmentType === "delivery" ? order.deliveryAddress ?? "Address unavailable" : order.pickupLocationName ?? "Store counter"}</span>
      <span className={`status-pill ${order.status === "DELIVERED" ? "active" : order.status === "CANCELLED" || order.status === "FAILED" ? "danger" : "pending"}`}>{statusLabel(order.status)}</span>
    </div>
    {showWaiting ? <div className={`order-wait ${waitingTone(order, minutes)}`}>
      <span aria-hidden="true">◷</span> {waitingLabel(minutes)}
    </div> : <div className="order-wait"><span aria-hidden="true">•</span> {new Date(order.createdAt).toLocaleString()}</div>}
    <div className="order-preview-items" aria-label={`${order.itemCount} ordered items`}>
      {order.previewItems.slice(0, 3).map((item, index) => {
        const extras = (item.options ?? []).filter((option) => option.displayName.trim());
        return <div className="order-preview-item" key={`${order.id}-${index}`}>
          <OrderProductThumb imageUrl={item.imageUrl} name={item.name} size={34} />
          <div className="order-preview-copy">
            <span>{item.quantity} × {item.name}</span>
            {extras.length ? <small>{extras.map((extra) => `${extra.displayName}${extra.priceDeltaMinor > 0 ? ` (+${money(extra.priceDeltaMinor, order.currency)})` : " · included"}`).join(" · ")}</small> : null}
          </div>
        </div>;
      })}
      {order.itemCount > order.previewItems.length ? <small>+{order.itemCount - order.previewItems.length} more</small> : null}
    </div>
    <div className="order-actions board-order-actions">
      <button disabled={busy} onClick={onAdvance}>{busy ? "Saving…" : actionLabel}</button>
      <button className="ghost" onClick={onOpen}>Details</button>
      {canReject ? <button className="ghost danger" disabled={busy} onClick={onReject}>Reject</button> : null}
    </div>
  </article>;
}

export function Orders({ notify, status }: { notify: (message: string) => void; status: string }) {
  const [orders, setOrders] = useState<MerchantOrder[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeColumn, setActiveColumn] = useState<OrderBoardColumnId>("new");
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<OrderBoardColumnId | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [fulfillmentFilter, setFulfillmentFilter] = useState<string>("all");

  const historyMode = status === "history";

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const query = status ? `?status=${encodeURIComponent(status)}` : "";
      const result = await api<{ items: MerchantOrder[]; total: number }>(`/v1/merchant/orders${query}`);
      setOrders(result.items); setTotal(result.total);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load orders.");
    } finally {
      setLoading(false);
    }
  }, [status]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => subscribeRealtime((event) => {
    const notificationType = String(event.data.notificationType ?? "");
    if ((event.type === "notification.created" && event.data.category === "order" && notificationType.startsWith("merchant.order.")) || event.type === "order.created" || event.type === "order.status.changed") void load();
  }), [load]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  async function transition(order: MerchantOrder, action: "accept" | "prepare" | "ready" | "reject" | "collected" | "picked_up") {
    let reason: string | undefined;
    let pickupCode: string | undefined;
    if (action === "reject") {
      reason = window.prompt("Why are you rejecting this order?")?.trim();
      if (!reason) return;
    }
    if (action === "collected") {
      pickupCode = window.prompt("Ask the customer for the 6-digit pickup code shown in their app.")?.trim();
      if (!pickupCode) return;
      if (!/^\d{6}$/.test(pickupCode)) { notify("Enter the customer's 6-digit pickup code."); return; }
    }
    setBusyId(order.id);
    try {
      await api(`/v1/merchant/orders/${order.id}/${action}`, {
        method: "POST",
        body: JSON.stringify({ ...(reason ? { reason } : {}), ...(pickupCode ? { pickupCode } : {}) })
      });
      notify(`Order ${order.orderNumber} updated.`);
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the order.");
    } finally {
      setBusyId(null);
    }
  }

  const term = search.trim().toLocaleLowerCase();
  const visibleOrders = orders.filter((order) => {
    if (term) {
      const hay = `${order.orderNumber} ${order.customerName ?? ""} ${order.customerPhone ?? ""} ${order.deliveryAddress ?? ""}`.toLocaleLowerCase();
      if (!hay.includes(term)) return false;
    }
    if (fulfillmentFilter !== "all" && order.fulfillmentType !== fulfillmentFilter) return false;
    if (statusFilter !== "all") {
      if (statusFilter === "active") return !["DELIVERED", "CANCELLED", "FAILED", "REFUNDED", "REFUND_PENDING"].includes(order.status);
      if (order.status !== statusFilter) return false;
    }
    return true;
  });

  async function advance(order: MerchantOrder) {
    const column = orderColumnForStatus(order.status);
    if (column === "new") return transition(order, "accept");
    if (column === "accepted") return transition(order, "prepare");
    if (column === "preparing") return transition(order, "ready");
    if (column === "ready" && order.fulfillmentType === "pickup") return transition(order, "collected");
    setSelectedId(order.id);
  }

  async function dropOn(order: MerchantOrder, target: OrderBoardColumnId) {
    const source = orderColumnForStatus(order.status);
    if (source === "new" && target === "accepted") return transition(order, "accept");
    if (source === "accepted" && target === "preparing") return transition(order, "prepare");
    if (source === "preparing" && target === "ready") return transition(order, "ready");
    if (source === "ready" && target === "picked_up") {
      if (order.fulfillmentType === "pickup") return transition(order, "collected");
      setSelectedId(order.id);
    }
  }

  function startDrag(order: MerchantOrder, event: DragEvent<HTMLElement>) {
    setDraggedId(order.id);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", order.id);
  }

  function handleDrop(target: OrderBoardColumnId, event: DragEvent<HTMLElement>) {
    event.preventDefault();
    const id = event.dataTransfer.getData("text/plain") || draggedId;
    const order = orders.find((candidate) => candidate.id === id);
    setDraggedId(null);
    setDropTarget(null);
    if (order) void dropOn(order, target);
  }

  const boardColumns = historyMode ? HISTORY_COLUMNS : ACTIVE_COLUMNS;
  const visibleBoardColumns = boardColumns.filter((id) => {
    if (statusFilter === "all" || statusFilter === "active") return true;
    const column = ORDER_BOARD_COLUMNS.find((c) => c.id === id);
    return Boolean(column?.statuses.some((st) => st === statusFilter) || orderColumnForStatus(statusFilter) === id);
  });

  const groupedHistory = useMemo(() => {
    const groups = new Map<string, MerchantOrder[]>();
    for (const order of visibleOrders) {
      const key = orderDateKey(order.createdAt);
      const list = groups.get(key) ?? [];
      list.push(order);
      groups.set(key, list);
    }
    return [...groups.entries()];
  }, [visibleOrders]);

  return (
    <>
      <section className="panel">
        <div className="panel-head">
          <div><p className="eyebrow">{historyMode ? "HISTORY" : "FULFILMENT"}</p><h2>{total} orders</h2></div>
          <div className="toolbar-inline">
            <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search order, customer, phone" />
            <select value={fulfillmentFilter} onChange={(event) => setFulfillmentFilter(event.target.value)} aria-label="Filter by fulfillment">
              <option value="all">All types</option>
              <option value="delivery">Delivery</option>
              <option value="pickup">Pickup</option>
            </select>
            <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} aria-label="Filter by status">
              <option value="all">All statuses</option>
              {!historyMode ? <option value="active">Active only</option> : null}
              {ORDER_BOARD_COLUMNS.flatMap((c) => c.statuses).map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
            </select>
            <button className="ghost" onClick={() => void load()}>Refresh</button>
          </div>
        </div>
        {loading ? <p className="muted">Loading orders…</p> : error ? <p className="form-error">{error}</p> : visibleOrders.length === 0 ? <div className="empty"><h3>{historyMode ? "No order history yet" : "No orders found"}</h3><p>{historyMode ? "Completed and cancelled orders will appear here." : "Try clearing filters or wait for new orders."}</p></div> : historyMode ? <div className="stack order-history-groups">
          {groupedHistory.map(([day, items]) => <section key={day} className="order-history-group">
            <div className="order-history-group-head"><h3>{day}</h3><span>{items.length} order{items.length === 1 ? "" : "s"}</span></div>
            <div className="order-list">
              {items.map((order) => <article key={order.id} className="order-card">
                <div className="order-head">
                  <div className="order-customer">
                    <ProfileAvatar name={order.customerName ?? null} url={order.customerAvatarUrl ?? null} size={34} />
                    <div className="order-customer-copy"><strong>{order.customerName?.trim() || order.customerPhone || "Customer name unavailable"}</strong><p>{order.orderNumber} · {new Date(order.createdAt).toLocaleString()}</p></div>
                  </div>
                  <div className="order-total"><strong>{money(order.totalMinor, order.currency)}</strong><span className={`status-text ${order.status.toLowerCase()}`}>{statusLabel(order.status)}</span></div>
                </div>
                <div className="order-meta">
                  <span className={`fulfillment-badge ${order.orderType}`}>{fulfillmentLabel(order)}</span>
                  <span>{order.orderType === "delivery" ? order.deliveryAddress ?? "Address unavailable" : order.pickupLocationName ?? "Store counter"}</span>
                  <span>{order.paymentStatus.replaceAll("_", " ")}</span>
                </div>
                <div className="order-preview-items" aria-label={`${order.itemCount} ordered items`}>
                  {order.previewItems.slice(0, 3).map((item, index) => (
                    <div className="order-preview-item" key={`${order.id}-${index}`}>
                      <OrderProductThumb imageUrl={item.imageUrl} name={item.name} size={34} />
                      <span>{item.quantity} × {item.name}</span>
                    </div>
                  ))}
                  {order.itemCount > order.previewItems.length ? <small>and {order.itemCount - order.previewItems.length} more</small> : null}
                </div>
                <div className="order-actions">
                  <button className="ghost" onClick={() => setSelectedId(order.id)}>View details</button>
                </div>
              </article>)}
            </div>
          </section>)}
        </div> : <div className="order-board-wrap">
          <div className="order-board-mobile-tabs" role="tablist" aria-label="Order board columns">
            {boardColumns.map((columnId) => {
              const column = ORDER_BOARD_COLUMNS.find((c) => c.id === columnId)!;
              const count = visibleOrders.filter((order) => orderColumnForStatus(order.status) === columnId).length;
              return <button key={column.id} type="button" role="tab" aria-selected={activeColumn === column.id} className={activeColumn === column.id ? "chip active" : "chip"} onClick={() => setActiveColumn(column.id)}>{column.label} <span>{count}</span></button>;
            })}
          </div>
          <div className="order-board">
            {boardColumns.map((columnId) => {
              const column = ORDER_BOARD_COLUMNS.find((c) => c.id === columnId)!;
              const columnOrders = visibleOrders
                .filter((order) => orderColumnForStatus(order.status) === column.id)
                .sort((left, right) => new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime());
              return <section
                key={column.id}
                className={`order-board-column${activeColumn === column.id ? " active" : ""}${dropTarget === column.id ? " drop-target" : ""}`}
                onDragOver={(event) => { event.preventDefault(); setDropTarget(column.id); }}
                onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget(null); }}
                onDrop={(event) => handleDrop(column.id, event)}
                aria-label={`${column.label}, ${columnOrders.length} orders`}
              >
                <header className="order-board-column-head"><h3>{column.label}</h3><span>{columnOrders.length}</span></header>
                <div className="order-board-list">
                  {columnOrders.length === 0 ? <p className="order-board-empty">No orders in this stage</p> : columnOrders.map((order) => <OrderBoardCard
                    key={order.id}
                    order={order}
                    now={now}
                    busy={busyId === order.id}
                    onOpen={() => setSelectedId(order.id)}
                    onAdvance={() => void advance(order)}
                    onReject={() => void transition(order, "reject")}
                    onDragStart={(event) => startDrag(order, event)}
                  />)}
                </div>
              </section>;
            })}
          </div>
        </div>}
      </section>
      {selectedId ? <div className="order-drawer-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedId(null); }}>
        <aside className="order-drawer" role="dialog" aria-modal="true" aria-label="Order details">
          <OrderDetail orderId={selectedId} onBack={() => setSelectedId(null)} notify={notify} />
        </aside>
      </div> : null}
    </>
  );
}


function OrderDetail({ orderId, onBack, notify }: { orderId: string; onBack: () => void; notify: (message: string) => void }) {
  const [detail, setDetail] = useState<MerchantOrderDetail | null>(null);
  const [couriers, setCouriers] = useState<CourierSelection | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [courierBusy, setCourierBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const readyForPickupCollection = detail?.status === "READY_FOR_PICKUP" && detail.fulfillmentType === "pickup";
  const readyForCourier = detail?.status === "READY_FOR_PICKUP" && detail.fulfillmentType === "delivery" && !detail.delivery?.courier;
  const canHandToCourier = detail?.status === "READY_FOR_PICKUP" && detail.fulfillmentType === "delivery";

  const loadCouriers = useCallback(async () => {
    try {
      setCouriers(await api<CourierSelection>(`/v1/orders/${orderId}/couriers`));
    } catch {
      setCouriers(null);
    }
  }, [orderId]);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const fetched = (await api(`/v1/merchant/orders/${orderId}`)) as MerchantOrderDetail;
      setDetail(fetched);
      setError(null);
      if (fetched.status === "READY_FOR_PICKUP" && fetched.fulfillmentType === "delivery" && !fetched.delivery?.courier) {
        await loadCouriers();
      } else {
        setCouriers(null);
      }
    } catch (cause) {
      if (!quiet) setError(cause instanceof Error ? cause.message : "Could not load the order.");
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [orderId, loadCouriers]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    return subscribeRealtime((event) => {
      const notificationType = String(event.data.notificationType ?? "");
      const eventOrderId = String(event.data.orderId ?? "");
      if (event.type === "connection.open" || eventOrderId === orderId && (
        event.type === "order.created" || event.type === "order.status.changed" ||
        event.type === "notification.created" && notificationType.startsWith("merchant.order.")
      )) void load(true);
    });
  }, [orderId, load]);

  useEffect(() => {
    if (!couriers?.pendingRequest) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [couriers?.pendingRequest]);

  async function requestCourier(courier: AvailableCourier) {
    setCourierBusy(true);
    try {
      await api(`/v1/orders/${orderId}/courier-requests`, {
        method: "POST",
        body: JSON.stringify({ courierId: courier.courierId })
      });
      notify(`Request sent to ${courier.displayName ?? "the courier"}. They can accept or decline.`);
      setNow(Date.now());
      await load(true);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not request the courier.");
    } finally {
      setCourierBusy(false);
    }
  }

  async function manualRefresh() {
    setRefreshing(true);
    await load(true);
    setRefreshing(false);
  }

  async function markCollected() {
    const pickupCode = window.prompt("Ask the customer for the 6-digit pickup code shown in their app.")?.trim();
    if (!pickupCode) return;
    if (!/^\d{6}$/.test(pickupCode)) {
      notify("Enter the customer's 6-digit pickup code.");
      return;
    }
    setCourierBusy(true);
    try {
      await api(`/v1/merchant/orders/${orderId}/collected`, {
        method: "POST",
        body: JSON.stringify({ pickupCode })
      });
      notify("Pickup order marked collected.");
      await load(true);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not complete this pickup.");
    } finally {
      setCourierBusy(false);
    }
  }

  async function markHandedToCourier() {
    if (!window.confirm("Confirm this order was handed to the courier?")) return;
    setCourierBusy(true);
    try {
      await api(`/v1/merchant/orders/${orderId}/picked_up`, {
        method: "POST",
        body: JSON.stringify({})
      });
      notify("Order marked as handed to courier.");
      await load(true);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update this handoff.");
    } finally {
      setCourierBusy(false);
    }
  }

  const pending = couriers?.pendingRequest ?? null;
  const pendingSeconds = pending ? Math.max(0, Math.ceil((new Date(pending.expiresAt).getTime() - now) / 1000)) : 0;

  if (loading) {
    return <section className="panel empty"><p className="muted">Loading order…</p></section>;
  }

  if (error || !detail) {
    return <section className="panel empty">
      <h2>Order unavailable</h2>
      <p>{error ?? "The order could not be loaded."}</p>
      <div className="detail-topbar">
        <button className="ghost" onClick={onBack}>← Back to orders</button>
        <button onClick={() => void load()}>Try again</button>
      </div>
    </section>;
  }

  return <section className="panel stack order-detail">
    <div className="detail-topbar">
      <button className="ghost" onClick={onBack}>← Back to orders</button>
      <button className="ghost" disabled={refreshing} onClick={() => void manualRefresh()}>{refreshing ? "Refreshing…" : "Refresh"}</button>
    </div>

    <div className="detail-heading">
      <div>
        <p className="eyebrow">ORDER {detail.orderNumber}</p>
        <h2>{readyForCourier ? "Choose a courier" : readyForPickupCollection ? "Ready for customer pickup" : "Order detail"}</h2>
        <p className="muted">{new Date(detail.createdAt).toLocaleString()} · {detail.fulfillmentType.replaceAll("_", " ")} · {detail.paymentStatus.replaceAll("_", " ")}</p>
      </div>
      <span className={`status-pill ${detail.status === "READY_FOR_PICKUP" ? "active" : ""}`}>{detail.status.replaceAll("_", " ")}</span>
    </div>

    {readyForPickupCollection ? <div className="flag-row">
      <div><strong>{detail.pickupLocation?.name ?? "Store pickup"}</strong><small className="block">Confirm collection only after handing the order to the customer.</small></div>
      <button disabled={courierBusy} onClick={() => void markCollected()}>{courierBusy ? "Saving…" : "Confirm pickup"}</button>
    </div> : null}

    {canHandToCourier ? <div className="flag-row">
      <div><strong>Handed to courier</strong><small className="block">Use this after the courier physically receives the package. This does not cancel the order.</small></div>
      <button disabled={courierBusy} onClick={() => void markHandedToCourier()}>{courierBusy ? "Saving…" : "Handed to courier"}</button>
    </div> : null}

    {readyForCourier ? <section className="courier-panel">
      <div className="panel-head">
        <div>
          <p className="eyebrow">DISPATCH</p>
          <h3>Nearby couriers</h3>
          <p className="muted">Live availability within your delivery radius. Refreshes automatically every 15 seconds.</p>
        </div>
      </div>
      {pending ? (
        <div className="pending-card">
          <span className="courier-avatar">{(pending.displayName ?? "C").trim().charAt(0).toUpperCase()}</span>
          <div>
            <strong>Waiting for {pending.displayName ?? "the courier"} to respond</strong>
            <p className="muted">{pendingSeconds > 0 ? `${pendingSeconds}s left. If they ignore it, the request expires and the order opens for another courier.` : "The request is expiring now. A fresh list will appear shortly."}</p>
          </div>
        </div>
      ) : couriers && couriers.items.length > 0 ? <div className="courier-grid">
        {couriers.items.map((courier) => {
          const name = courier.displayName ?? "Courier";
          const distanceKm = (courier.distanceToPickupMeters / 1000).toFixed(1);
          return <article className="courier-card" key={courier.courierId}>
            <div className="courier-identity">
              <span className="courier-avatar">{name.trim().charAt(0).toUpperCase()}</span>
              <div>
                <strong>{name}</strong>
                <small className="block">{courier.vehicleType?.replaceAll("_", " ") ?? "Courier"} · ★ {courier.rating.toFixed(1)} · {courier.completedDeliveries} deliveries</small>
              </div>
            </div>
            <div className="courier-metrics">
              <span><strong>{distanceKm} km</strong><small>away</small></span>
              <span><strong>~{courier.estimatedPickupMinutes} min</strong><small>to pickup</small></span>
            </div>
            <button disabled={courierBusy} onClick={() => void requestCourier(courier)}>{courierBusy ? "Sending…" : "Ask to deliver"}</button>
          </article>;
        })}
      </div> : <div className="empty compact">
        <h3>No courier is online nearby</h3>
        <p>Couriers show up here when they go online within 8 km of the store. Keep this page open — it checks again automatically.</p>
        <button className="ghost" onClick={() => void manualRefresh()}>Check again</button>
      </div>}
    </section> : null}

    <div className="order-meta">
      <span>Status</span><span>{detail.status.replaceAll("_", " ")}</span>
      <span>Payment</span><span>{detail.paymentStatus.replaceAll("_", " ")}</span>
      <span>Fulfillment</span><span>{detail.fulfillmentType}</span>
      <span>Order source</span><span>{(detail.checkoutChannel ?? "app").replaceAll("_", " ")}</span>
      {detail.tableReference ? <><span>Table</span><span>{detail.tableReference}</span></> : null}
      {detail.pickupLocation ? <><span>Pickup location</span><span>{detail.pickupLocation.name}{detail.pickupLocation.addressLine ? ` · ${detail.pickupLocation.addressLine}` : ""}</span></> : null}
      <span>{detail.fulfillmentType === "booking" ? "Booking timing" : "Delivery estimate"}</span><span>{detail.deliveryEstimateMinutes ? `~${detail.deliveryEstimateMinutes} min` : "—"}</span>
      <span>Scheduled</span><span>{detail.scheduledFor ? new Date(detail.scheduledFor).toLocaleString() : "—"}</span>
    </div>

    {detail.fulfillmentType === "delivery" && <OrderDeliveryMap orderId={detail.id} />}

    {detail.customer ? <section className="panel">
      <div className="panel-head"><div><p className="eyebrow">CUSTOMER</p><h2>{detail.fulfillmentType === "booking" ? "Customer & booking" : "Customer & delivery"}</h2></div></div>
      <div className="flag-row">
        <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
          <ProfileAvatar name={detail.customer.displayName} url={detail.customer.avatarUrl} size={44} />
          <div>
            <strong>{detail.customer.displayName?.trim() || "Customer"}</strong>
            <small className="block">
              {detail.customer.phoneE164 ? <a href={`tel:${detail.customer.phoneE164}`}>{detail.customer.phoneE164}</a> : "No phone on file"}
            </small>
            <small className="block">
              {detail.customer.ratingCount > 0 ? `★ ${detail.customer.ratingAverage.toFixed(1)} (${detail.customer.ratingCount} reviews)` : "No customer rating yet"}
            </small>
          </div>
        </div>
        <div style={{ textAlign: "right" }}>
          <strong>{detail.customer.orderHistory.totalOrders} orders here</strong>
          <small className="block">{detail.customer.orderHistory.completedOrders} delivered · {detail.customer.orderHistory.cancelledOrders} cancelled</small>
          <small className="block">{detail.customer.orderHistory.lastOrderAt ? `Last order ${new Date(detail.customer.orderHistory.lastOrderAt).toLocaleDateString()}` : "First order with you"}</small>
        </div>
      </div>
      <div className="order-meta">
        <span>Delivery address</span>
        <span>
          {[snapshotText(detail.deliveryAddress, "addressLine"), snapshotText(detail.deliveryAddress, "recipientName")].filter(Boolean).join(" · ") || "—"}
        </span>
        <span>Delivery pin</span>
        <span>
          {snapshotText(detail.deliveryAddress, "latitude") && snapshotText(detail.deliveryAddress, "longitude") ? (
            <a
              href={`https://www.google.com/maps?q=${snapshotText(detail.deliveryAddress, "latitude")},${snapshotText(detail.deliveryAddress, "longitude")}`}
              target="_blank"
              rel="noreferrer"
            >
              {`${snapshotText(detail.deliveryAddress, "latitude")}, ${snapshotText(detail.deliveryAddress, "longitude")} · Open in maps`}
            </a>
          ) : "—"}
        </span>
        <span>Delivery instructions</span>
        <span>{detail.deliveryInstructions || snapshotText(detail.deliveryAddress, "deliveryInstructions") || "—"}</span>
        <span>First order</span>
        <span>{detail.customer.orderHistory.firstOrderAt ? new Date(detail.customer.orderHistory.firstOrderAt).toLocaleDateString() : "—"}</span>
      </div>
      {detail.customer.recentOrders.length > 0 ? <div className="stack" style={{ marginTop: 12 }}>
        <p className="eyebrow">RECENT ORDERS AT THIS STORE</p>
        {detail.customer.recentOrders.map((recent) => (
          <div className="flag-row" key={recent.id}>
            <div><strong>{recent.orderNumber}</strong><small className="block">{new Date(recent.createdAt).toLocaleString()} · {recent.status.replaceAll("_", " ")}</small></div>
            <span>{money(recent.totalMinor, recent.currency)}</span>
          </div>
        ))}
      </div> : null}
    </section> : null}

    <div className="metric-grid">
      <article className="metric"><span>Items subtotal</span><strong>{money(detail.totals.itemsSubtotalMinor, detail.totals.currency)}</strong></article>
      <article className="metric"><span>Delivery fee</span><strong>{money(detail.totals.deliveryFeeMinor, detail.totals.currency)}</strong></article>
      <article className="metric"><span>Service fee</span><strong>{money(detail.totals.serviceFeeMinor, detail.totals.currency)}</strong></article>
      <article className="metric"><span>Discount</span><strong>{money(detail.totals.discountMinor, detail.totals.currency)}</strong></article>
      <article className="metric"><span>Tax</span><strong>{money(detail.totals.taxMinor, detail.totals.currency)}</strong></article>
      <article className="metric"><span>Tip</span><strong>{money(detail.totals.tipMinor, detail.totals.currency)}</strong></article>
      <article className="metric accent"><span>Total</span><strong>{money(detail.totals.totalMinor, detail.totals.currency)}</strong></article>
    </div>

    <section className="panel">
      <div className="panel-head"><div><p className="eyebrow">ITEMS</p><h2>Line items</h2></div></div>
      <div className="stack">
        {(detail.items ?? []).length === 0 ? <p className="muted">No line items recorded.</p> : (detail.items ?? []).map((item) => (
          <div className="flag-row" key={`${item.displayName}-${item.quantity}`}>
          <div className="order-detail-line">
            <OrderProductThumb imageUrl={item.imageUrl} name={item.displayName} size={52} />
            <div><strong>{item.displayName}</strong><small className="block">×{item.quantity} · {money(item.unitPriceMinor, detail.totals.currency)} each</small>
              {formatOrderOptions(item.options) ? <small className="block">{formatOrderOptions(item.options)}</small> : null}
            </div>
          </div>
            <span>{money(item.lineTotalMinor, detail.totals.currency)}</span>
          </div>
        ))}
      </div>
    </section>

    <section className="panel">
      <div className="panel-head"><div><p className="eyebrow">{detail.fulfillmentType === "pickup" ? "PICKUP" : "DELIVERY"}</p><h2>{detail.fulfillmentType === "pickup" ? "Store collection" : "Courier & handoff"}</h2></div></div>
      <div className="order-meta">
        <span>Assignment</span><span>{detail.delivery?.status ? detail.delivery.status.replaceAll("_", " ") : "—"}</span>
        <span>Courier</span><span>{detail.delivery?.courier ? [
          detail.delivery.courier.displayName ?? "Unknown",
          detail.delivery.courier.phoneE164,
          detail.delivery.courier.vehicleType?.replaceAll("_", " "),
          detail.delivery.courier.rating ? `★ ${detail.delivery.courier.rating.toFixed(1)}` : null
        ].filter(Boolean).join(" · ") : "—"}</span>
        <span>Picked up</span><span>{detail.delivery?.pickedUpAt ? new Date(detail.delivery.pickedUpAt).toLocaleString() : "—"}</span>
        <span>Delivered</span><span>{detail.delivery?.deliveredAt ? new Date(detail.delivery.deliveredAt).toLocaleString() : "—"}</span>
      </div>
    </section>

    <section className="panel">
      <div className="panel-head"><div><p className="eyebrow">HISTORY</p><h2>Order timeline</h2></div></div>
      <div className="stack">
        {(detail.timeline ?? []).length === 0 ? <p className="muted">No status events recorded yet.</p> : (detail.timeline ?? []).map((event) => (
          <div className="flag-row" key={event.id}>
            <div><strong>{event.toStatus.replaceAll("_", " ")}</strong><small className="block">{event.fromStatus ? `from ${event.fromStatus.replaceAll("_", " ")}` : "initial"}</small><small className="block">{new Date(event.createdAt).toLocaleString()}</small></div>
          </div>
        ))}
      </div>
    </section>

    <OrderChatPanel orderId={orderId} notify={notify} />

    {detail.status === "DELIVERED" ? <OrderReviewPanel orderId={orderId} notify={notify} /> : null}
  </section>;
}

function StarPicker({ value, onChange }: { value: number; onChange?: (value: number) => void }) {
  return <div style={{ display: "flex", gap: 2 }}>
    {[1, 2, 3, 4, 5].map((star) => (
      <button
        key={star}
        type="button"
        aria-label={`${star} star${star === 1 ? "" : "s"}`}
        disabled={!onChange}
        onClick={() => onChange?.(star)}
        style={{
          background: "transparent",
          border: 0,
          padding: 0,
          lineHeight: 1,
          fontSize: "1.5rem",
          cursor: onChange ? "pointer" : "default",
          color: value >= star ? "#E8613D" : "#c9cfc8"
        }}
      >★</button>
    ))}
  </div>;
}

function roleLabel(role: string | null | undefined): string {
  switch (role) {
    case "customer": return "Customer";
    case "courier": return "Courier";
    case "merchant": return "Merchant";
    default: return (role ?? "Participant").replaceAll("_", " ");
  }
}

function snapshotText(snapshot: Record<string, unknown>, key: string): string | null {
  const value = snapshot[key];
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text.length > 0 ? text : null;
}


function formatOrderOptions(value: unknown): string {
  let options: unknown = value;
  if (typeof options === "string") {
    try { options = JSON.parse(options) as unknown; } catch { return ""; }
  }
  if (!Array.isArray(options)) return "";
  return options.map((entry) => {
    if (!entry || typeof entry !== "object") return "";
    const option = entry as Record<string, unknown>;
    const name = typeof option.displayName === "string" ? option.displayName : typeof option.name === "string" ? option.name : "";
    const delta = Number(option.priceDeltaMinor ?? option.price_delta_minor ?? 0);
    return name ? `${name}${delta > 0 ? ` (+${money(delta)})` : ""}` : "";
  }).filter(Boolean).join(" · ");
}

/** Product photos are re-encoded on the server; this only trims upload bandwidth. */
async function prepareProductImageUpload(file: File) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error("Choose a JPEG, PNG, or WebP image.");
  }
  if (file.size > 8 * 1024 * 1024) throw new Error("Choose a photo smaller than 8 MB.");
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width < 64 || bitmap.height < 64) throw new Error("Choose an image at least 64×64 pixels.");
    const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser cannot process images.");
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
    if (!blob) throw new Error("Could not prepare that photo.");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let index = 0; index < bytes.length; index += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    }
    return { fileName: "product-photo.jpg", contentType: "image/jpeg", dataBase64: btoa(binary) };
  } finally {
    bitmap.close();
  }
}


function OrderReviewPanel({ orderId, notify }: { orderId: string; notify: (message: string) => void }) {
  const [context, setContext] = useState<OrderReviewContext | null>(null);
  const [ratings, setRatings] = useState<Record<string, number>>({});
  const [comments, setComments] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setContext(await api<OrderReviewContext>(`/v1/reviews/order/${orderId}`));
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load reviews.");
    }
  }, [orderId]);

  useEffect(() => { void load(); }, [load]);

  const pendingTargets = (context?.targets ?? []).filter((target) => target.canReview);

  async function submit() {
    const selected = pendingTargets.filter((target) => (ratings[target.subjectType] ?? 0) > 0);
    if (selected.length === 0) {
      setError("Select a star rating before submitting.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      for (const target of selected) {
        await api("/v1/reviews", {
          method: "POST",
          body: JSON.stringify({
            orderId,
            subjectType: target.subjectType,
            rating: ratings[target.subjectType],
            comment: comments[target.subjectType]?.trim() || null
          })
        });
      }
      notify("Thanks! Your review was submitted.");
      setRatings({});
      setComments({});
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not submit the review.");
    } finally {
      setBusy(false);
    }
  }

  if (!context) {
    return error ? <section className="panel"><p className="form-error">{error}</p></section> : null;
  }

  return <section className="panel">
    <div className="panel-head">
      <div>
        <p className="eyebrow">REVIEWS</p>
        <h2>Rate the customer & courier</h2>
        <p className="muted">Your feedback is visible to the delivery network.</p>
      </div>
    </div>
    {pendingTargets.length === 0 ? <p className="muted">You have reviewed everyone on this order.</p> : <div className="stack">
      {context.targets.map((target) => (
        <div className="flag-row" key={target.subjectType}>
          <div style={{ flex: 1 }}>
            <div style={{ display: "flex", alignItems: "center", gap: ".6rem" }}>
              <ProfileAvatar name={target.name} url={target.avatarUrl} size={36} />
              <div>
                <strong>{target.name ?? roleLabel(target.subjectType)}</strong>
                <small className="block">{roleLabel(target.subjectType)}{target.ratingCount > 0 ? ` · ★ ${target.ratingAverage.toFixed(1)} (${target.ratingCount})` : ""}</small>
              </div>
            </div>
            {target.canReview ? <div className="stack" style={{ marginTop: ".5rem" }}>
              <StarPicker value={ratings[target.subjectType] ?? 0} onChange={(value) => setRatings((prev) => ({ ...prev, [target.subjectType]: value }))} />
              <textarea
                rows={2}
                placeholder="Comment (optional)"
                value={comments[target.subjectType] ?? ""}
                onChange={(event) => setComments((prev) => ({ ...prev, [target.subjectType]: event.target.value }))}
              />
            </div> : target.reviewId ? <small className="block" style={{ marginTop: ".35rem" }}>Reviewed ★ {target.rating}{target.comment ? ` · "${target.comment}"` : ""}</small> : null}
          </div>
        </div>
      ))}
      <div className="toolbar-inline">
        <button disabled={busy} onClick={() => void submit()}>{busy ? "Submitting…" : "Submit review"}</button>
      </div>
      {error ? <p className="form-error">{error}</p> : null}
    </div>}
  </section>;
}

function chatMediaUrl(storageKey: string) {
  return `${apiBaseUrl()}/v1/conversations/media/${encodeURIComponent(storageKey)}`;
}

function useAuthedObjectUrl(storageKey: string | null | undefined, contentTypeHint?: string | null) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!storageKey) { setUrl(null); setError(null); return; }
    let active = true;
    let objectUrl: string | null = null;
    const token = loadSession()?.accessToken;
    fetch(chatMediaUrl(storageKey), { headers: token ? { authorization: `Bearer ${token}` } : {} })
      .then(async (response) => {
        if (!response.ok) throw new Error(await response.text().catch(() => "") || `Could not load attachment (${response.status}).`);
        const blob = await response.blob();
        const typed = contentTypeHint && (!blob.type || blob.type === "application/octet-stream") ? new Blob([blob], { type: contentTypeHint }) : blob;
        objectUrl = URL.createObjectURL(typed);
        if (active) { setUrl(objectUrl); setError(null); } else { URL.revokeObjectURL(objectUrl); }
      })
      .catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : "Could not load attachment."); });
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [storageKey, contentTypeHint]);
  return { url, error };
}

type ChatAttachmentLike = { id?: string; storageKey: string; contentType: string; sizeBytes?: number; fileName?: string | null };
function ChatAttachmentView({ attachment }: { attachment: ChatAttachmentLike }) {
  const key = attachment.storageKey;
  const { url, error } = useAuthedObjectUrl(key, attachment.contentType);
  const name = attachment.fileName || "Attachment";
  if (error) return <div style={{ fontSize: 12, color: "#b91c1c" }}>{name}: {error}</div>;
  if (!url) return <div style={{ fontSize: 12, opacity: 0.75 }}>Loading {name}…</div>;
  if (isImageContentType(attachment.contentType)) {
    return <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={name} style={{ maxWidth: 240, maxHeight: 240, borderRadius: 10, display: "block" }} /></a>;
  }
  if (isAudioContentType(attachment.contentType)) {
    return <div style={{ display: "grid", gap: 4 }}><div style={{ fontSize: 12, fontWeight: 600 }}>{name}</div><audio controls preload="metadata" src={url} style={{ width: 240, maxWidth: "100%" }} /></div>;
  }
  if (isVideoContentType(attachment.contentType)) {
    return <div style={{ display: "grid", gap: 4 }}><div style={{ fontSize: 12, fontWeight: 600 }}>{name}</div><video controls preload="metadata" src={url} style={{ width: 260, maxWidth: "100%", borderRadius: 10 }} /></div>;
  }
  return <a href={url} download={name} style={{ fontSize: 13, color: "#1d4ed8", textDecoration: "underline" }}>Download {name}</a>;
}

function OrderChatPanel({ orderId, notify }: { orderId: string; notify: (message: string) => void }) {
  const [open, setOpen] = useState(false);
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [pendingAttachments, setPendingAttachments] = useState<{ storageKey: string; contentType: string; sizeBytes: number; fileName: string }[]>([]);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordChunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<number | null>(null);
  const currentUserId = useMemo(() => loadSession()?.user.id ?? null, []);

  const loadMessages = useCallback(async (silent = false) => {
    const id = conversation?.id;
    if (!id) return;
    try {
      const result = await api<{ items: ChatMessage[] }>(`/v1/conversations/${id}/messages?limit=100`);
      setMessages(result.items);
      setError(null);
      void api(`/v1/conversations/${id}/delivered`, { method: "POST" }).catch(() => undefined);
      void api(`/v1/conversations/${id}/read`, { method: "POST" }).catch(() => undefined);
    } catch (cause) {
      if (!silent) setError(cause instanceof Error ? cause.message : "Could not load messages.");
    }
  }, [conversation?.id]);

  const openChat = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await api<Conversation>(`/v1/conversations/orders/${orderId}?channel=merchant`, { method: "POST" });
      setConversation(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not open the conversation.");
    } finally {
      setBusy(false);
    }
  }, [orderId]);

  useEffect(() => {
    if (open && !conversation && !busy) void openChat();
  }, [open, conversation, busy, openChat]);

  useEffect(() => {
    if (!conversation) return;
    void loadMessages();
    return subscribeRealtime((event) => {
      if (event.type === "connection.open") {
        void loadMessages(true);
        return;
      }
      if (event.data?.conversationId !== conversation.id) return;
      if (event.type === "message.new") {
        const incoming = event.data.message as ChatMessage | undefined;
        if (incoming?.id) {
          setMessages((current) => current.some((item) => item.id === incoming.id) ? current : [...current, incoming]);
          if (incoming.senderUserId !== currentUserId) {
            void api(`/v1/conversations/${conversation.id}/delivered`, { method: "POST" }).catch(() => undefined);
            void api(`/v1/conversations/${conversation.id}/read`, { method: "POST" }).catch(() => undefined);
          }
        } else {
          void loadMessages(true);
        }
      } else if (event.type === "message.read" || event.type === "message.delivered") {
        if (event.data.conversationId === conversation.id) {
          const isRead = event.type === "message.read";
          const actor = String(event.data.userId ?? "");
          setMessages((current) => current.map((message) => {
            if (actor && message.senderUserId === actor) return message;
            if (isRead) return { ...message, status: "read" };
            if (message.status === "read") return message;
            return { ...message, status: "delivered" };
          }));
        }
      }
    });
  }, [conversation?.id, currentUserId, loadMessages]);

  async function handlePickFiles(files: FileList | File[] | null) {
    const list = Array.from(files ?? []);
    if (list.length === 0) return;
    setError(null);
    setUploading(true);
    setUploadProgress(0);
    try {
      const uploaded: { storageKey: string; contentType: string; sizeBytes: number; fileName: string }[] = [];
      for (let i = 0; i < list.length; i += 1) {
        const file = list[i]!;
        const result = await uploadChatMedia(file, (percent) => {
          const overall = ((i + percent / 100) / list.length) * 100;
          setUploadProgress(overall);
        });
        uploaded.push({ storageKey: result.storageKey, contentType: result.contentType, sizeBytes: result.sizeBytes, fileName: result.fileName });
      }
      setPendingAttachments((current) => [...current, ...uploaded]);
      setUploadProgress(100);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not upload the file.");
    } finally {
      setUploading(false);
      window.setTimeout(() => setUploadProgress(0), 800);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function startRecording() {
    if (recording || uploading || busy) return;
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : (MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : (MediaRecorder.isTypeSupported("audio/mp4") ? "audio/mp4" : ""));
      const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      recordChunksRef.current = [];
      recorder.ondataavailable = (event) => { if (event.data.size > 0) recordChunksRef.current.push(event.data); };
      recorder.onstop = async () => {
        recorder.stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(recordChunksRef.current, { type: recorder.mimeType || "audio/webm" });
        recordChunksRef.current = [];
        if (blob.size > 0) {
          const ext = (recorder.mimeType || "").includes("mp4") ? "m4a" : "webm";
          const file = new File([blob], `voice-${Date.now()}.${ext}`, { type: recorder.mimeType || "audio/webm" });
          await handlePickFiles([file]);
        }
      };
      recorderRef.current = recorder;
      recorder.start();
      setRecordSeconds(0);
      setRecording(true);
      recordTimerRef.current = window.setInterval(() => setRecordSeconds((s) => s + 1), 1000);
    } catch (cause) {
      const msg = cause instanceof Error && cause.name === "NotAllowedError" ? "Microphone permission is required to record voice." : (cause instanceof Error ? cause.message : "Could not start recording.");
      setError(msg);
      notify(msg);
    }
  }
  function stopRecording(cancel = false) {
    if (recordTimerRef.current) { window.clearInterval(recordTimerRef.current); recordTimerRef.current = null; }
    const recorder = recorderRef.current;
    recorderRef.current = null;
    setRecording(false);
    setRecordSeconds(0);
    if (!recorder) return;
    if (cancel) {
      recorder.ondataavailable = null;
      recorder.onstop = () => recorder.stream.getTracks().forEach((t) => t.stop());
      recorder.stop();
      recordChunksRef.current = [];
      return;
    }
    recorder.stop();
  }

  async function send() {
    const id = conversation?.id;
    const body = draft.trim();
    const attachments = pendingAttachments;
    if (!id || busy || uploading) return;
    if (!body && attachments.length === 0) return;
    setBusy(true);
    const tempId = `local-${Date.now()}`;
    const optimistic: ChatMessage = { id: tempId, senderUserId: currentUserId ?? "", body: body || "Attachment", attachments, status: "sending", createdAt: new Date().toISOString() };
    setMessages((current) => [...current, optimistic]);
    setDraft("");
    setPendingAttachments([]);
    setError(null);
    try {
      const sent = await api<{ id?: string; createdAt?: string; status?: "sent" | "delivered" | "read"; attachments?: ChatMessage["attachments"]; body?: string }>(`/v1/conversations/${id}/messages`, { method: "POST", body: JSON.stringify({ body, attachments }) });
      const next: ChatMessage = { id: sent.id ?? tempId, senderUserId: currentUserId ?? "", body: body || sent.body || "Attachment", attachments: sent.attachments?.length ? sent.attachments : attachments, status: sent.status ?? "sent", createdAt: sent.createdAt ?? new Date().toISOString() };
      setMessages((current) => { const base = current.filter((m) => m.id !== tempId); return base.some((m) => m.id === next.id) ? base : [...base, next]; });
      if (!sent.id) await loadMessages(true);
    } catch (cause) {
      setMessages((current) => current.filter((m) => m.id !== tempId));
      setDraft((prev) => prev || body);
      setPendingAttachments((prev) => (prev.length === 0 ? attachments : prev));
      const msg = (cause instanceof Error ? cause.message : "Could not send the message.");
      setError(msg);
      notify(msg);
    } finally {
      setBusy(false);
    }
  }

  const customer = conversation?.context?.customer ?? null;
  const customerMember = conversation?.members.find((member) => member.role === "customer") ?? null;
  const memberName = (userId: string) => conversation?.members.find((member) => member.userId === userId)?.displayName ?? null;
  const memberAvatar = (userId: string) => conversation?.members.find((member) => member.userId === userId)?.avatarUrl ?? null;

  function statusLabel(status?: ChatMessage["status"]) {
    if (status === "read") return "✓✓ Read";
    if (status === "delivered") return "✓✓ Delivered";
    if (status === "sent") return "✓ Sent";
    if (status === "sending") return "… Sending";
    return "";
  }

  return <section className="panel">
    <div className="panel-head">
      <div>
        <p className="eyebrow">MESSAGES</p>
        <h2>Order conversation</h2>
        <p className="muted">Chat with customer and courier about this delivery. Messages update live.</p>
      </div>
      <div style={{ display: "flex", gap: 8 }}>
        <button className="ghost" onClick={() => void loadMessages()} disabled={!conversation || busy}>Refresh</button>
        <button className="ghost" onClick={() => setOpen((value) => !value)}>{open ? "Close chat" : "Open chat"}</button>
      </div>
    </div>
    {open ? <div className="stack">
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      {customer || customerMember ? <div className="pending-card">
        <ProfileAvatar name={customer?.name ?? customerMember?.displayName ?? null} url={customer?.avatarUrl ?? customerMember?.avatarUrl ?? null} />
        <div>
          <strong>{customer?.name ?? customerMember?.displayName ?? "Customer"}</strong>
          <small className="block">
            Customer
            {(customer?.ratingCount ?? customerMember?.ratingCount ?? 0) > 0 ? ` · ★ ${(customer?.ratingAverage ?? customerMember?.ratingAverage ?? 0).toFixed(1)} (${customer?.ratingCount ?? customerMember?.ratingCount})` : ""}
            {customerMember?.phoneE164 ? ` · ${customerMember.phoneE164}` : ""}
          </small>
        </div>
      </div> : null}
      {!conversation ? <p className="muted">{busy ? "Connecting…" : "Chat is unavailable right now."}</p> : <>
        <div className="stack" style={{ maxHeight: 360, overflowY: "auto", paddingRight: 4 }}>
          {messages.length === 0 ? <p className="muted">No messages yet. Start the conversation.</p> : messages.map((message) => {
            const mine = message.senderUserId === currentUserId;
            const attachments = message.attachments ?? [];
            return <div key={message.id} style={{ display: "flex", gap: ".5rem", alignItems: "flex-start", justifyContent: mine ? "flex-end" : "flex-start" }}>
              {!mine ? <ProfileAvatar name={memberName(message.senderUserId)} url={memberAvatar(message.senderUserId)} size={30} /> : null}
              <div style={{ maxWidth: "72%" }}>
                {!mine ? <small className="block" style={{ marginBottom: 2 }}>{memberName(message.senderUserId) ?? "Participant"}</small> : null}
                <div style={{ background: mine ? "#2F6B4F" : "#eef1ea", color: mine ? "#fff" : "#20261F", padding: ".55rem .8rem", borderRadius: 12, whiteSpace: "pre-wrap" }}>
                  {attachments.length > 0 ? <div className="stack" style={{ marginBottom: message.body && message.body !== "Attachment" && !String(message.body || "").startsWith("Sent ") ? 6 : 0 }}>
                    {attachments.map((att) => <div key={att.id}><ChatAttachmentView attachment={att} /></div>)}
                  </div> : null}
                  {(() => {
                    const body = message.body ?? "";
                    const hide = attachments.length > 0 && (body === "Attachment" || body.startsWith("Sent "));
                    if (!hide && body) return <div>{body}</div>;
                    if (!body && attachments.length === 0) return <div>Attachment</div>;
                    return null;
                  })()}
                </div>
                <small className="block" style={{ marginTop: 2, textAlign: mine ? "right" : "left", opacity: 0.8 }}>
                  {new Date(message.createdAt).toLocaleTimeString()} {mine && statusLabel(message.status) ? `· ${statusLabel(message.status)}` : ""}
                </small>
              </div>
              {mine ? <ProfileAvatar name={memberName(message.senderUserId)} url={memberAvatar(message.senderUserId)} size={30} /> : null}
            </div>;
          })}
          <div ref={bottomRef} />
        </div>
        {pendingAttachments.length > 0 ? <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {pendingAttachments.map((a, i) => <span key={`${a.storageKey}-${i}`} className="badge">{a.fileName || "Attachment"} <button className="ghost" style={{ marginLeft: 6, padding: "0 4px" }} onClick={() => setPendingAttachments((cur) => cur.filter((_, idx) => idx !== i))}>x</button></span>)}
        </div> : null}
        {uploading ? <p className="muted">Uploading… {Math.round(uploadProgress * 100)}%</p> : null}
        {recording ? <div style={{ display: "flex", gap: 8, alignItems: "center" }}><span style={{ color: "#b91c1c" }}>● Recording {recordSeconds}s</span><button className="ghost" onClick={() => stopRecording(false)}>Stop & send</button><button className="ghost" onClick={() => stopRecording(true)}>Cancel</button></div> : null}
        <div style={{ display: "flex", gap: ".5rem", alignItems: "flex-end" }}>
          <input ref={fileRef} type="file" accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip" style={{ display: "none" }} onChange={(e) => void handlePickFiles(e.target.files)} />
          <button className="ghost" disabled={busy || uploading || recording} onClick={() => fileRef.current?.click()} title="Attach photo/file">Attach</button>
          <button className="ghost" disabled={busy || uploading} onClick={() => recording ? stopRecording(true) : void startRecording()} title={recording ? "Cancel recording" : "Record voice"}>{recording ? "Stop" : "Voice"}</button>
          <textarea
            rows={2}
            placeholder="Write a message…"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void send();
              }
            }}
            style={{ flex: 1 }}
          />
          <button disabled={busy || uploading || recording || (draft.trim().length === 0 && pendingAttachments.length === 0)} onClick={() => void send()}>{busy ? "Sending…" : "Send"}</button>
        </div>
      </>}
    </div> : null}
  </section>;
}

