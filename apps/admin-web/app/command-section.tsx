"use client";

import { useCallback, useEffect, useState } from "react";
import { api, type Session } from "../lib/api";
import type { LiveSnapshot } from "./admin-types";
import { LiveMap } from "./live-map";
import { Metric } from "./overview";
import { ReasonDialog } from "./reason-dialog";

export function LiveOperationsPanel({
  session,
  refreshKey,
  notify,
  onError
}: {
  session: Session;
  refreshKey: number;
  notify: (message: string) => void;
  onError: (message: string) => void;
}) {
  const [live, setLive] = useState<LiveSnapshot | null>(null);
  const [cancelOrderId, setCancelOrderId] = useState<string | null>(null);

  const load = useCallback(async () => {
    onError("");
    try {
      setLive(await api<LiveSnapshot>("/v1/operator/live"));
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : "Could not load live operations.");
    }
  }, [onError]);

  useEffect(() => { void load(); }, [load, refreshKey]);

  async function assignLiveOrder(orderId: string, courierUserId: string, reassign = false) {
    try {
      const path = reassign ? `/v1/operator/orders/${orderId}/reassign` : `/v1/operator/orders/${orderId}/assign`;
      await api(path, { method: "POST", body: JSON.stringify({ courierUserId, ...(reassign ? { reason: "Operator reassignment" } : {}) }) });
      notify(reassign ? "Delivery reassigned." : "Delivery assigned.");
      void load();
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not assign delivery."); }
  }

  async function requestLiveCourier(orderId: string, courierUserId: string) {
    try {
      await api(`/v1/orders/${orderId}/courier-requests`, { method: "POST", body: JSON.stringify({ courierId: courierUserId }) });
      notify("Courier request sent. They can accept or decline.");
      void load();
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not request the courier."); }
  }

  async function confirmCancelLiveOrder(reason: string) {
    if (!cancelOrderId) return;
    try {
      await api(`/v1/operator/orders/${cancelOrderId}/cancel`, { method: "POST", body: JSON.stringify({ reason }) });
      notify("Order cancelled and audit logged.");
      setCancelOrderId(null);
      void load();
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : "Could not cancel order.");
      throw cause;
    }
  }

  return <section className="stack">
    <div className="metric-grid">
      <Metric label="Active deliveries" value={String(live?.activeOrders.length ?? 0)} note="In progress" accent />
      <Metric label="Unassigned" value={String(live?.unassignedOrders.length ?? 0)} note="Dispatch queue" />
      <Metric label="Online couriers" value={String(live?.couriers.length ?? 0)} note={`${live?.couriers.filter((courier) => courier.acceptingOffers).length ?? 0} accepting offers`} />
      <Metric label="Exceptions" value={String(live?.exceptions.length ?? 0)} note="Over delivery estimate" />
    </div>
    <div className="panel live-map">
      <div className="panel-head"><div><p className="eyebrow">LOCATION ACCESS</p><h2>Live delivery map</h2></div><span className="fine-print">Operational view · role-scoped participants</span></div>
      <LiveMap session={session} />
    </div>
    <div className="two-column">
      <div className="panel table-wrap">
        <div className="panel-head"><div><p className="eyebrow">DISPATCH</p><h2>Unassigned orders</h2></div></div>
        <table><thead><tr><th>Order</th><th>Merchant</th><th>Age</th><th>Courier</th></tr></thead><tbody>
          {live?.unassignedOrders.map((order) => <tr key={order.id}>
            <td><strong>{order.orderNumber}</strong><small className="block">{order.status}</small></td>
            <td>{order.merchantName}</td><td>{order.ageMinutes} min</td>
            <td><div className="inline-form">
              <select defaultValue="" aria-label={`Courier for ${order.orderNumber}`}>
                <option value="" disabled>Select</option>
                {live.couriers.filter((courier) => courier.acceptingOffers && !courier.hasActiveOrder).map((courier) => <option value={courier.userId} key={courier.userId}>{courier.fullName ?? courier.phoneE164}</option>)}
              </select>
              <button className="ghost" onClick={(event) => { const select = event.currentTarget.previousElementSibling as HTMLSelectElement; if (select.value) void assignLiveOrder(order.id, select.value); }}>Assign</button>
              <button className="ghost" onClick={(event) => { const select = event.currentTarget.parentElement?.querySelector("select") as HTMLSelectElement | null; if (select?.value) void requestLiveCourier(order.id, select.value); }}>Request</button>
            </div></td>
          </tr>)}
        </tbody></table>
        {!live?.unassignedOrders.length && <p className="empty">No unassigned orders.</p>}
      </div>
      <div className="panel table-wrap">
        <div className="panel-head"><div><p className="eyebrow">EXCEPTIONS</p><h2>Delayed deliveries</h2></div></div>
        <table><thead><tr><th>Order</th><th>Courier</th><th>Age</th><th /></tr></thead><tbody>
          {live?.exceptions.map((exception) => <tr key={exception.id}>
            <td><strong>{exception.orderNumber}</strong><small className="block">{exception.merchantName}</small></td>
            <td>{exception.courierName ?? "Unassigned"}</td><td>{exception.ageMinutes} min</td>
            <td><button className="ghost danger" onClick={() => setCancelOrderId(exception.id)}>Cancel</button></td>
          </tr>)}
        </tbody></table>
        {!live?.exceptions.length && <p className="empty">No delayed deliveries.</p>}
      </div>
    </div>
    <ReasonDialog
      open={cancelOrderId != null}
      title="Cancel this order?"
      description="This cancels the live order and records an audit entry. The reason is required."
      confirmLabel="Cancel order"
      tone="danger"
      reasonLabel="Cancellation reason"
      reasonPlaceholder="Why is this order being cancelled?"
      reasonRequired
      presets={["Customer requested cancellation", "Courier unavailable", "Address unreachable", "Duplicate order"]}
      onConfirm={confirmCancelLiveOrder}
      onCancel={() => setCancelOrderId(null)}
    />
  </section>;
}
