"use client";
import { useEffect, useState } from "react";
import { api } from "../lib/api";

export function BookingsSection() {
  const [items, setItems] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const load = async () => {
    setLoading(true);
    try {
      const result = await api<{ items: any[] }>("/v1/bookings/admin?limit=50");
      setItems(result.items ?? []);
      setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not load bookings."); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);
  return <section className="panel">
    <h2>Bookings</h2>
    <p className="muted">Lodging businesses (hotels, guest houses, pensions) use bookings instead of delivery. Admin can monitor booking requests here.</p>
    {loading ? <p className="muted">Loading bookings…</p> : error ? <p className="muted">{error}</p> : items.length === 0 ? <p className="muted">No bookings yet.</p> : <div className="stack">
      {items.map((b) => <div key={b.id} className="row gap" style={{justifyContent:"space-between", alignItems:"center"}}>
        <div>
          <strong>{b.merchant?.displayName ?? "Business"}</strong>
          <p className="muted" style={{margin:0}}>{b.customerName ?? "Customer"} • Check-in: {b.checkInDate}{b.checkOutDate ? ` • Check-out: ${b.checkOutDate}` : ""} • Guests: {b.guestCount} • {b.status}</p>
          {b.specialRequests ? <p className="muted" style={{margin:0}}>{b.specialRequests}</p> : null}
        </div>
        <span className={`status-pill ${b.status}`}>{b.status}</span>
      </div>)}
    </div>}
  </section>;
}
