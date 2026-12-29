"use client";

import { useCallback, useEffect, useState } from "react";
import { api, money, shortDate } from "../lib/api";
import { StatusBadge } from "./status-badge";

type AdminParcelRow = {
  id: string;
  status: string;
  requestMode: "send_package" | "driver_request";
  requiresDeliveryCode: boolean;
  paymentStatus: string;
  deliveryTypeLabel: string | null;
  packageSize: string;
  packageDescription: string | null;
  pickupAddressLine: string | null;
  dropoffAddressLine: string | null;
  recipientName: string | null;
  recipientPhoneE164: string | null;
  estimatedPriceMinor: number | null;
  currency: string;
  courierName: string | null;
  notes: string | null;
  createdAt: string;
};

export function ParcelsSection({ refreshKey = 0 }: { refreshKey?: number }) {
  const [mode, setMode] = useState<"" | "send_package" | "driver_request">("");
  const [items, setItems] = useState<AdminParcelRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = mode ? `&requestMode=${mode}` : "";
      const result = await api<{ items: AdminParcelRow[] }>(`/v1/parcel-requests/admin?limit=50${qs}`);
      setItems(result.items ?? []);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load parcel and driver requests.");
    } finally {
      setLoading(false);
    }
  }, [mode]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  return (
    <section className="panel" style={{ marginBottom: 12 }}>
      <div className="panel-head">
        <div>
          <p className="eyebrow">PARCELS &amp; DRIVERS</p>
          <h2>Parcel &amp; driver requests</h2>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button className={mode === "" ? "primary" : "secondary"} type="button" onClick={() => setMode("")}>All</button>
          <button className={mode === "send_package" ? "primary" : "secondary"} type="button" onClick={() => setMode("send_package")}>Send package</button>
          <button className={mode === "driver_request" ? "primary" : "secondary"} type="button" onClick={() => setMode("driver_request")}>Driver requests</button>
        </div>
      </div>
      {loading ? (
        <p className="muted">Loading parcel and driver requests…</p>
      ) : error ? (
        <p className="muted">{error}</p>
      ) : items.length === 0 ? (
        <p className="muted">No parcel or driver requests yet.</p>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Request</th>
                <th>Route</th>
                <th>Contact</th>
                <th>Handoff</th>
                <th>Status</th>
                <th>Fee</th>
                <th>Created</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const isDriver = item.requestMode === "driver_request";
                return (
                  <tr key={item.id}>
                    <td>
                      <strong>{isDriver ? "Driver request" : (item.deliveryTypeLabel ?? "Package")}</strong>
                      <small className="block">{isDriver ? "No package details" : `${item.packageSize}${item.packageDescription ? ` · ${item.packageDescription}` : ""}`}</small>
                    </td>
                    <td>
                      <strong>{item.pickupAddressLine ?? "Pickup"}</strong>
                      <small className="block">→ {item.dropoffAddressLine ?? "Drop-off"}</small>
                    </td>
                    <td>
                      <strong>{item.recipientName ?? (isDriver ? "Customer trip" : "—")}</strong>
                      <small className="block">{item.recipientPhoneE164 ?? (isDriver ? "Optional" : "—")}</small>
                    </td>
                    <td>
                      <span>{item.requiresDeliveryCode ? "6-digit code" : "No code needed"}</span>
                      <small className="block">{item.paymentStatus}</small>
                    </td>
                    <td>
                      <StatusBadge status={item.status} />
                    </td>
                    <td>
                      {item.estimatedPriceMinor !== null ? money(item.estimatedPriceMinor, item.currency) : "—"}
                    </td>
                    <td>{shortDate(item.createdAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
