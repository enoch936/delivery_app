"use client";
import { useEffect, useState } from "react";
import { api } from "../lib/api";

export function BookingsSection() {
  const [items, setItems] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void (async () => {
      try {
        // Admin can view bookings through merchant-scoped endpoints when merchant context exists.
        // For now show guidance if no global endpoint.
        setItems([]);
      } catch (e) { setError(e instanceof Error ? e.message : "Could not load bookings."); }
    })();
  }, []);
  return <section className="panel">
    <h2>Bookings</h2>
    <p className="muted">Lodging businesses (hotels, guest houses, pensions) use bookings instead of delivery. Booking records are stored in <code>business_bookings</code> and managed by merchant staff via the merchant portal/API.</p>
    {error ? <p className="muted">{error}</p> : null}
  </section>;
}
