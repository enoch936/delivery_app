"use client";

import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

const apiBase = process.env.NEXT_PUBLIC_API_BASE_URL?.trim() ?? "http://127.0.0.1:3000/api";

type Resolved = {
  code: string;
  merchantId: string;
  merchantSlug: string;
  merchantName: string;
  locationId: string;
  locationName: string;
  fulfillmentMode: "pickup" | "table";
  tableLabel: string | null;
};

export default function MenuQrPage() {
  const params = useParams<{ code: string }>();
  const router = useRouter();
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

  useEffect(() => {
    if (!data) return;
    const menuUrl = `/store/${encodeURIComponent(data.merchantId)}?menuQr=${encodeURIComponent(data.code)}`;
    router.replace(menuUrl);
  }, [data, router]);

  return (
    <div className="wrap" style={{ padding: 24, maxWidth: 640, margin: "0 auto" }}>
      <p className="eyebrow">DIGITAL MENU</p>
      <h1 style={{ marginTop: 0 }}>Opening the live menu</h1>
      {loading || data ? <p className="muted">Loading the merchant catalog, options, and current availability…</p> : null}
      {error ? <p className="form-error">{error}</p> : null}
      {data && !loading ? (
        <div className="panel stack">
          <h2 style={{ margin: 0 }}>{data.merchantName}</h2>
          {data.locationName ? <p className="muted">{data.locationName}</p> : null}
          <p className="muted">Merchant: {data.merchantSlug}</p>
          {data.fulfillmentMode === "table" && data.tableLabel ? <p className="tag">Table {data.tableLabel}</p> : null}
          <p>The live storefront is opening with this location and {data.fulfillmentMode === "table" ? `table ${data.tableLabel ?? ""}` : "pickup"} context. You can customize items, add them to your cart, and place the order on the web page.</p>
          <a className="ghost" href={`/store/${data.merchantId}?menuQr=${encodeURIComponent(data.code)}`} style={{ display: "inline-block", textAlign: "center" }}>
            Open digital menu
          </a>
        </div>
      ) : null}
    </div>
  );
}
