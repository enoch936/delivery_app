"use client";

import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { FeatureCollection } from "geojson";
import { resolveMapStyleUrl, type MapConfigResponse } from "@delivery-app/api-contracts";
import { api, apiBaseUrl, ensureFreshSession, loadSession, type Session } from "../lib/api";

type Participant = {
  id: string;
  kind: "courier" | "merchant" | "customer" | "operator";
  role?: string | null;
  label: string;
  phone?: string | null;
  addressLine?: string | null;
  latitude: number | null;
  longitude: number | null;
  headingDegrees: number | null;
  speedMps: number | null;
  accuracyMeters: number | null;
  updatedAt: string | null;
  stale: boolean;
  orderId: string;
  orderNumber: string;
  status: string;
};

type ParticipantsResponse = {
  generatedAt: string;
  scope: string;
  participants: Participant[];
};

type GeocodeResult = {
  latitude: number;
  longitude: number;
  formattedAddress: string;
};

type OrderDetail = {
  id: string;
  orderNumber: string;
  status: string;
  merchant: { name: string; locationName: string | null; addressLine: string | null; latitude: number | null; longitude: number | null; phone: string | null };
  customer: { name: string; phone: string | null; type: string };
  courier: { userId: string; name: string; phone: string | null; type: string; assignmentStatus: string | null; deliveredAt: string | null } | null;
  deliveryAddress: Record<string, unknown> | null;
};

const EMPTY: FeatureCollection = { type: "FeatureCollection", features: [] };
const FILTERS = [
  { value: "all", label: "All" },
  { value: "merchant", label: "Merchants" },
  { value: "customer", label: "Customers" },
  { value: "courier", label: "Couriers" },
  { value: "operator", label: "Admins & platform controllers" }
] as const;
type FilterValue = (typeof FILTERS)[number]["value"];

export function LiveMap({ session }: { session: Session }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markerRef = useRef<maplibregl.Marker | null>(null);
  const fittedRef = useRef(false);
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [filter, setFilter] = useState<FilterValue>("all");
  const [panelOpen, setPanelOpen] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [config, setConfig] = useState<MapConfigResponse | null>(null);
  const [connection, setConnection] = useState<"connecting" | "live" | "offline">("connecting");
  const [error, setError] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<GeocodeResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [actionBusy, setActionBusy] = useState<"soft" | "hard" | null>(null);
  const [actionMessage, setActionMessage] = useState("");
  const [reason, setReason] = useState("");
  const [orderDetail, setOrderDetail] = useState<OrderDetail | null>(null);
  const [addressDraft, setAddressDraft] = useState("");
  const [latDraft, setLatDraft] = useState("");
  const [lngDraft, setLngDraft] = useState("");
  const [savingAddress, setSavingAddress] = useState(false);

  const participantsRef = useRef<Participant[]>([]);
  const filterRef = useRef<FilterValue>("all");
  const selectedIdRef = useRef<string | null>(null);
  participantsRef.current = participants;
  filterRef.current = filter;
  selectedIdRef.current = selectedId;

  useEffect(() => {
    let cancelled = false;
    void api<MapConfigResponse>("/v1/maps/config")
      .then((next) => { if (!cancelled) setConfig(next); })
      .catch((cause) => {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : "Map config unavailable.");
          setConfig({
            defaultStyle: "standard",
            styleUrls: { standard: "/api/v1/maps/styles/standard/style.json" },
            capabilities: { search: false },
            tracking: { activeIntervalSeconds: 30 }
          });
        }
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!config || !containerRef.current || mapRef.current) return;
    const styleUrl = resolveMapStyleUrl(config.styleUrls[config.defaultStyle] ?? config.styleUrls.standard, apiBaseUrl());
    if (!styleUrl) { setError("Map style is not configured."); return; }

    maplibregl.setWorkerUrl("/maplibre-gl-worker.mjs");
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: styleUrl,
      center: [38.7578, 8.9806],
      zoom: 11,
      attributionControl: { compact: true }
    });
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");

    const applyFeatures = () => {
      const source = map.getSource("participants") as GeoJSONSource | undefined;
      if (source) source.setData(toFeatureCollection(participantsRef.current, filterRef.current, selectedIdRef.current));
    };
    const ensureLayer = () => {
      if (!map.getSource("participants")) {
        map.addSource("participants", { type: "geojson", data: toFeatureCollection(participantsRef.current, filterRef.current, selectedIdRef.current) });
      }
      if (!map.getLayer("participants-circles")) {
        map.addLayer({
          id: "participants-circles",
          type: "circle",
          source: "participants",
          paint: {
            "circle-radius": ["case", ["==", ["get", "selected"], true], 10, 7],
            "circle-color": [
              "match", ["get", "kind"],
              "courier", "#1f7a54",
              "merchant", "#d97706",
              "customer", "#2563eb",
              "operator", "#7c3aed",
              "#334155"
            ],
            "circle-stroke-width": 2,
            "circle-stroke-color": "#ffffff",
            "circle-opacity": ["case", ["==", ["get", "stale"], true], 0.55, 0.95]
          }
        });
      }
      if (!map.getLayer("participants-labels")) {
        map.addLayer({
          id: "participants-labels",
          type: "symbol",
          source: "participants",
          layout: {
            "text-field": ["get", "label"],
            "text-font": ["Noto Sans Ethiopic Regular"],
            "text-size": 11,
            "text-offset": [0, 1.2],
            "text-anchor": "top",
            "text-optional": true
          },
          paint: { "text-color": "#334155", "text-halo-color": "#ffffff", "text-halo-width": 1 }
        });
      }
      applyFeatures();
    };

    map.on("load", ensureLayer);
    map.on("style.load", ensureLayer);
    map.on("click", "participants-circles", (event) => {
      const feature = event.features?.[0];
      const id = typeof feature?.properties?.id === "string" ? feature.properties.id : null;
      if (id) setSelectedId(id);
    });
    map.on("mouseenter", "participants-circles", () => { map.getCanvas().style.cursor = "pointer"; });
    map.on("mouseleave", "participants-circles", () => { map.getCanvas().style.cursor = ""; });
    return () => { map.remove(); mapRef.current = null; fittedRef.current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const source = map.getSource("participants") as GeoJSONSource | undefined;
    if (source) source.setData(toFeatureCollection(participants, filter, selectedId));
    if (!fittedRef.current) {
      const points = participants.filter((p) => p.latitude !== null && p.longitude !== null && (filter === "all" || p.kind === filter));
      if (points.length > 0) {
        const bounds = new maplibregl.LngLatBounds();
        for (const point of points) bounds.extend([point.longitude as number, point.latitude as number]);
        map.fitBounds(bounds, { padding: 50, maxZoom: 14, duration: 0 });
        fittedRef.current = true;
      }
    }
  }, [participants, filter, selectedId]);

  useEffect(() => {
    let socket: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    const applySnapshot = (snapshot: ParticipantsResponse) => {
      if (disposed) return;
      setParticipants(snapshot.participants ?? []);
      setConnection("live");
      setError("");
    };

    const connect = async () => {
      const current = await ensureFreshSession();
      if (disposed || !current) return;
      setConnection("connecting");
      const base = apiBaseUrl().replace(/^http/, "ws");
      socket = new WebSocket(`${base}/v1/tracking/participants/ws?access_token=${encodeURIComponent(current.accessToken)}`);
      socket.onopen = () => setConnection("live");
      socket.onmessage = (event) => {
        try {
          const message = JSON.parse(String(event.data)) as { type?: string; data?: ParticipantsResponse };
          if ((message.type === "snapshot" || message.type === "participants") && message.data) applySnapshot(message.data);
        } catch { /* ignore malformed frame */ }
      };
      socket.onclose = () => { if (disposed || !loadSession()) return; setConnection("offline"); retry = setTimeout(() => void connect(), 5000); };
      socket.onerror = () => socket?.close();
    };

    const onExpired = () => {
      disposed = true;
      if (retry) clearTimeout(retry);
      socket?.close();
    };
    window.addEventListener("delivery:session-expired", onExpired);

    void api<ParticipantsResponse>("/v1/tracking/participants").then(applySnapshot).catch(() => undefined);
    void connect();
    return () => { disposed = true; window.removeEventListener("delivery:session-expired", onExpired); if (retry) clearTimeout(retry); socket?.close(); };
  }, [session.accessToken]);

  const visible = useMemo(() => participants.filter((p) => filter === "all" || p.kind === filter), [participants, filter]);
  const selected = visible.find((p) => p.id === selectedId) ?? null;

  useEffect(() => {
    setAddressDraft(selected?.addressLine ?? "");
    setLatDraft(selected?.latitude != null ? String(selected.latitude) : "");
    setLngDraft(selected?.longitude != null ? String(selected.longitude) : "");
  }, [selected?.id, selected?.addressLine, selected?.latitude, selected?.longitude]);

  useEffect(() => {
    if (!selected?.orderId) { setOrderDetail(null); return; }
    let cancelled = false;
    void api<OrderDetail>(`/v1/admin/orders/${encodeURIComponent(selected.orderId)}`)
      .then((detail) => { if (!cancelled) setOrderDetail(detail); })
      .catch(() => { if (!cancelled) setOrderDetail(null); });
    return () => { cancelled = true; };
  }, [selected?.orderId]);

  const runSearch = async (event: FormEvent) => {
    event.preventDefault();
    const query = searchQuery.trim();
    if (query.length < 3) return;
    setSearching(true);
    setSearchError("");
    try {
      const result = await api<{ results: GeocodeResult[] }>(`/v1/maps/search?q=${encodeURIComponent(query)}&limit=6`);
      setSearchResults(result.results);
    } catch (cause) {
      setSearchResults([]);
      setSearchError(cause instanceof Error ? cause.message : "Search is unavailable.");
    } finally { setSearching(false); }
  };

  const focusResult = (result: GeocodeResult) => {
    const map = mapRef.current;
    if (!map) return;
    markerRef.current?.remove();
    markerRef.current = new maplibregl.Marker({ color: "#e8613d" })
      .setLngLat([result.longitude, result.latitude])
      .setPopup(new maplibregl.Popup({ offset: 20 }).setText(result.formattedAddress))
      .addTo(map)
      .togglePopup();
    map.flyTo({ center: [result.longitude, result.latitude], zoom: 16, essential: true });
    setSearchResults([]);
    setSearchQuery(result.formattedAddress);
  };

  const focusParticipant = (participant: Participant) => {
    setSelectedId(participant.id);
    if (participant.latitude === null || participant.longitude === null) return;
    mapRef.current?.flyTo({ center: [participant.longitude, participant.latitude], zoom: 15, essential: true });
  };

  const roles = session.user.roles;
  const canAssign = roles.some((role) => role === "admin" || role === "operations");
  const canHardAssign = canAssign;

  const runAssignment = async (mode: "soft" | "hard") => {
    if (!selected || selected.kind !== "courier" || !selected.orderId) return;
    const courierId = selected.id.startsWith("courier:") ? selected.id.slice("courier:".length) : selected.id;
    if (mode === "hard" && reason.trim().length < 3) { setActionMessage("A reason is required for hard reassignment."); return; }
    setActionBusy(mode);
    setActionMessage("");
    try {
      if (mode === "soft") {
        await api(`/v1/orders/${encodeURIComponent(selected.orderId)}/courier-requests`, { method: "POST", body: JSON.stringify({ courierId }) });
        setActionMessage("Soft assignment request sent. The courier must accept the offer.");
      } else {
        await api(`/v1/admin/dispatch/orders/${encodeURIComponent(selected.orderId)}/reassign`, { method: "POST", body: JSON.stringify({ courierId, reason: reason.trim() }) });
        setActionMessage("Hard reassignment applied and audited.");
        setReason("");
      }
    } catch (cause) {
      setActionMessage(cause instanceof Error ? cause.message : "Assignment action failed.");
    } finally { setActionBusy(null); }
  };

  return (
    <div className="live-map-shell">
      <div className="live-map-toolbar">
        {config?.capabilities.search ? <form className="map-search" onSubmit={runSearch}>
          <input value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder="Search address or landmark" aria-label="Search the map" />
          <button type="submit" disabled={searching}>{searching ? "…" : "Search"}</button>
          {(searchResults.length > 0 || searchError) && (
            <div className="map-search-results">
              {searchError && <p className="fine-print">{searchError}</p>}
              {searchResults.map((result) => (
                <button type="button" key={`${result.latitude}:${result.longitude}:${result.formattedAddress}`} onClick={() => focusResult(result)}>{result.formattedAddress}</button>
              ))}
            </div>
          )}
        </form> : <span className="fine-print">Place search is disabled</span>}
        <span className={`status-pill ${connection === "live" ? "active" : "pending"}`}>{connection === "live" ? "Live" : connection === "connecting" ? "Connecting" : "Reconnecting"}</span>
        <span className="fine-print">{visible.length} visible · {participants.length} total</span>
        <button type="button" className="ghost" onClick={() => setPanelOpen((v) => !v)}>{panelOpen ? "Hide panel" : "Show panel"}</button>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: panelOpen ? "minmax(0, 1fr) 360px" : "minmax(0, 1fr)", gap: 12, alignItems: "stretch" }}>
        <div>
          <div ref={containerRef} className="live-map-canvas" />
          {error && <p className="map-error">{error}</p>}
        </div>
        {panelOpen && <aside style={{ border: "1px solid #e3e3de", borderRadius: 16, background: "#fff", padding: 12, minHeight: 320, maxHeight: "70vh", overflow: "auto" }}>
          <p className="eyebrow" style={{ marginBottom: 8 }}>MAP FILTER</p>
          <label className="fine-print" style={{ display: "grid", gap: 4, marginBottom: 10 }}>
            Show on map
            <select value={filter} onChange={(event) => setFilter(event.target.value as FilterValue)} aria-label="Map participant type filter">
              {FILTERS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
            {FILTERS.map((option) => (
              <button key={option.value} type="button" className={filter === option.value ? "status-pill active" : "status-pill"} onClick={() => setFilter(option.value)}>{option.label}</button>
            ))}
          </div>

          <p className="eyebrow" style={{ marginBottom: 8 }}>PEOPLE & PLACES</p>
          <div style={{ display: "grid", gap: 6, marginBottom: 12 }}>
            {visible.slice(0, 60).map((participant) => (
              <button
                type="button"
                key={participant.id}
                onClick={() => focusParticipant(participant)}
                style={{ textAlign: "left", padding: "8px 10px", borderRadius: 10, border: participant.id === selected?.id ? "1px solid #e8613d" : "1px solid #e7e7e2", background: participant.id === selected?.id ? "#fff6f2" : "#fafaf7" }}
              >
                <strong style={{ display: "block", fontSize: 13 }}>{participant.label}</strong>
                <span className="fine-print">{participant.kind === "operator" ? (participant.role ?? "platform controller") : participant.kind} · {participant.status}{participant.orderNumber ? ` · ${participant.orderNumber}` : ""}</span>
                {participant.addressLine ? <span className="fine-print" style={{ display: "block" }}>{participant.addressLine}</span> : null}
              </button>
            ))}
            {!visible.length && <p className="fine-print">No participants for this filter.</p>}
          </div>

          {selected ? <div style={{ display: "grid", gap: 6, borderTop: "1px solid #ececea", paddingTop: 10 }}>
            <p className="eyebrow">FULL DETAILS</p>
            <strong>{selected.label}</strong>
            <span className="fine-print"><strong>Role/type:</strong> {selected.kind === "operator" ? `Platform controller (${selected.role ?? "operator"})` : selected.kind}</span>
            <span className="fine-print"><strong>Status:</strong> {selected.status}</span>
            {selected.phone ? <span className="fine-print"><strong>Phone:</strong> {selected.phone}</span> : null}
            <span className="fine-print"><strong>Address:</strong> {selected.addressLine ?? "No address on record"}</span>
            <span className="fine-print"><strong>Location:</strong> {selected.latitude !== null && selected.longitude !== null ? `${selected.latitude.toFixed(5)}, ${selected.longitude.toFixed(5)}` : "No live coordinates"}</span>
            <span className="fine-print"><strong>Updated:</strong> {selected.updatedAt ? new Date(selected.updatedAt).toLocaleString() : "Unknown"}</span>
            {selected.kind === "courier" ? <span className="fine-print"><strong>Motion:</strong> {selected.speedMps == null ? "—" : `${selected.speedMps.toFixed(1)} m/s`} · accuracy {selected.accuracyMeters == null ? "—" : `${Math.round(selected.accuracyMeters)} m`} · {selected.stale ? "stale" : "fresh"}</span> : null}
            {selected.orderId ? <span className="fine-print"><strong>Active order:</strong> {selected.orderNumber || selected.orderId}</span> : null}
            {selected.latitude !== null && selected.longitude !== null ? <a className="fine-print" href={`https://www.openstreetmap.org/?mlat=${selected.latitude}&mlon=${selected.longitude}#map=16/${selected.latitude}/${selected.longitude}`} target="_blank" rel="noreferrer">Open location in map</a> : null}
            {(selected.kind === "merchant" || selected.kind === "customer" || selected.kind === "courier") ? <div style={{ display: "grid", gap: 6, marginTop: 8, padding: 10, background: "#fafaf7", borderRadius: 10 }}>
              <p className="eyebrow">ADDRESS / LOCATION CONTROL</p>
              <label className="fine-print" style={{ display: "grid", gap: 4 }}>Address
                <input value={addressDraft} onChange={(e) => setAddressDraft(e.target.value)} placeholder="Full address / place name" />
              </label>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                <label className="fine-print" style={{ display: "grid", gap: 4 }}>Latitude<input value={latDraft} onChange={(e) => setLatDraft(e.target.value)} /></label>
                <label className="fine-print" style={{ display: "grid", gap: 4 }}>Longitude<input value={lngDraft} onChange={(e) => setLngDraft(e.target.value)} /></label>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button type="button" className="ghost" onClick={() => { void navigator.clipboard?.writeText(`${addressDraft}${latDraft && lngDraft ? ` (${latDraft}, ${lngDraft})` : ""}`.trim()); }}>Copy</button>
                {selected.kind === "merchant" && selected.id.startsWith("merchant:") ? <button type="button" disabled={savingAddress} onClick={async () => {
                  const locationId = selected.id.slice("merchant:".length);
                  const lat = latDraft.trim() ? Number(latDraft) : undefined;
                  const lng = lngDraft.trim() ? Number(lngDraft) : undefined;
                  setSavingAddress(true); setActionMessage("");
                  try {
                    await api(`/v1/admin/merchant-locations/${encodeURIComponent(locationId)}`, { method: "PATCH", body: JSON.stringify({ addressLine: addressDraft, latitude: Number.isFinite(lat) ? lat : undefined, longitude: Number.isFinite(lng) ? lng : undefined }) });
                    setActionMessage("Merchant address/location updated.");
                  } catch (cause) { setActionMessage(cause instanceof Error ? cause.message : "Could not update address."); }
                  finally { setSavingAddress(false); }
                }}>{savingAddress ? "Saving…" : "Save merchant location"}</button> : <span className="fine-print">Customer/courier live addresses are managed by the source record; coordinates shown for operator control.</span>}
              </div>
            </div> : null}

            {orderDetail ? <div style={{ display: "grid", gap: 4, marginTop: 8, padding: 10, background: "#fafaf7", borderRadius: 10 }}>
              <p className="eyebrow">ORDER / PLACE CONTEXT</p>
              <span className="fine-print"><strong>Order:</strong> {orderDetail.orderNumber} · {orderDetail.status}</span>
              <span className="fine-print"><strong>Merchant:</strong> {orderDetail.merchant.name}{orderDetail.merchant.locationName ? ` (${orderDetail.merchant.locationName})` : ""}</span>
              <span className="fine-print"><strong>Merchant address:</strong> {orderDetail.merchant.addressLine ?? "—"}</span>
              <span className="fine-print"><strong>Merchant location:</strong> {orderDetail.merchant.latitude != null && orderDetail.merchant.longitude != null ? `${orderDetail.merchant.latitude.toFixed(5)}, ${orderDetail.merchant.longitude.toFixed(5)}` : "—"}</span>
              <span className="fine-print"><strong>Customer:</strong> {orderDetail.customer.name} ({orderDetail.customer.type}) {orderDetail.customer.phone ?? ""}</span>
              <span className="fine-print"><strong>Courier:</strong> {orderDetail.courier ? `${orderDetail.courier.name} (${orderDetail.courier.type}) ${orderDetail.courier.phone ?? ""} · ${orderDetail.courier.assignmentStatus ?? "assigned"}` : "Unassigned"}</span>
            </div> : null}

            {selected.kind === "courier" && selected.orderId ? <div style={{ display: "grid", gap: 8, marginTop: 8 }}>
              <p className="eyebrow">ASSIGNMENT ACTIONS</p>
              <p className="fine-print">Soft = request/offer (courier can accept). Hard = force reassign (admin/operations, audited reason, permission-controlled).</p>
              <button type="button" disabled={!canAssign || actionBusy !== null} onClick={() => void runAssignment("soft")}>{actionBusy === "soft" ? "Requesting…" : "Soft assign (request offer)"}</button>
              <label className="fine-print" style={{ display: "grid", gap: 4 }}>
                Hard reassignment reason
                <input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Reason required for hard reassignment" />
              </label>
              <button type="button" className="danger" disabled={!canHardAssign || actionBusy !== null} onClick={() => void runAssignment("hard")}>{actionBusy === "hard" ? "Reassigning…" : "Hard reassign (force)"}</button>
              {!canAssign && <span className="fine-print">You do not have assignment permission.</span>}
              {actionMessage && <span className="fine-print">{actionMessage}</span>}
            </div> : <span className="fine-print" style={{ marginTop: 8 }}>Assignment actions appear for courier participants with an active order.</span>}
          </div> : <p className="fine-print">Select a person or place to see full details.</p>}
        </aside>}
      </div>
    </div>
  );
}

function toFeatureCollection(participants: readonly Participant[], filter: FilterValue, selectedId?: string | null): FeatureCollection {
  const visible = participants.filter((participant) => (filter === "all" || participant.kind === filter) && participant.latitude !== null && participant.longitude !== null);
  if (visible.length === 0) return EMPTY;
  return {
    type: "FeatureCollection",
    features: visible.map((participant) => ({
      type: "Feature",
      id: participant.id,
      geometry: { type: "Point", coordinates: [participant.longitude as number, participant.latitude as number] },
      properties: {
        id: participant.id,
        kind: participant.kind,
        label: participant.label,
        stale: participant.stale,
        orderId: participant.orderId,
        orderNumber: participant.orderNumber,
        status: participant.status,
        selected: participant.id === selectedId
      }
    }))
  };
}
