"use client";

import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

const apiBase = process.env.NEXT_PUBLIC_API_BASE_URL?.trim() ?? "http://127.0.0.1:3000/api";

type Resolved = {
  code: string;
  merchantId: string;
  merchantSlug: string;
  merchantName: string;
  locationId: string | null;
  locationName: string | null;
};

export default function MenuQrPage() {
  const params = useParams<{ code: string }>();
  const code = typeof params?.code === "string" ? params.code : "";
  const [data, setData] = useState<Resolved | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!code) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${apiBase}/v1/menu/qr/${encodeURIComponent(code)}`, { cache: "no-store" });
      if (!res.ok) throw new Error(res.status === 404 ? "QR code not found or inactive." : "Could not load menu.");
      const json = (await res.json()) as Resolved;
      setData(json);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load menu.");
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [code]);

  useEffect(() => { void load(); }, [load]);

  return (
    <div className="wrap" style={{ padding: 24, maxWidth: 640, margin: "0 auto" }}>
      <p className="eyebrow">PICKUP MENU</p>
      <h1 style={{ marginTop: 0 }}>Order for collection</h1>
      {loading ? <p className="muted">Loading…</p> : null}
      {error ? <p className="form-error">{error}</p> : null}
      {data && !loading ? (
        <div className="panel stack">
          <h2 style={{ margin: 0 }}>{data.merchantName}</h2>
          {data.locationName ? <p className="muted">{data.locationName}</p> : null}
          <p className="muted">Merchant: {data.merchantSlug}</p>
          <p>Open this QR code in the customer app to add items and place a pickup order. You can browse the storefront here.</p>
          <a className="ghost" href={`/store/${data.merchantId}`} style={{ display: "inline-block", textAlign: "center" }}>
            Browse storefront
          </a>
        </div>
      ) : null}
    </div>
  );
}
