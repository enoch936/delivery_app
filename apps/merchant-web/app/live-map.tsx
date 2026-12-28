"use client";

import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { FeatureCollection } from "geojson";
import { api, apiBaseUrl, type Session } from "../lib/api";

type MapConfig = {
  defaultStyle: "standard";
  styleUrls: Record<string, string>;
  capabilities: { search: boolean };
  tracking: { activeIntervalSeconds: number };
};

type Participant = {
  id: string;
  kind: "courier" | "merchant" | "customer" | "operator";
  label: string;
  addressLine?: string | null;
  latitude: number;
  longitude: number;
  headingDegrees: number | null;
  speedMps: number | null;
  accuracyMeters: number | null;
  updatedAt: string | null;
  stale: boolean;
  orderId: string;
  orderNumber: string;
  status: string;
};

type VisibleLayers = Record<Participant["kind"], boolean>;

type ParticipantsResponse = {
  generatedAt: string;
  scope: string;
  participants: Participant[];
};

type GeocodeResult = { latitude: number; longitude: number; formattedAddress: string };

const EMPTY: FeatureCollection = { type: "FeatureCollection", features: [] };
const LAYERS: readonly { kind: Participant["kind"]; label: string }[] = [
  { kind: "courier", label: "Couriers" },
  { kind: "merchant", label: "Merchants" },
  { kind: "customer", label: "Delivery pins" },
  { kind: "operator", label: "Operators" }
];

function haversineKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const toRad = (v: number) => (v * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const s1 = Math.sin(dLat / 2);
  const s2 = Math.sin(dLng / 2);
  const h = s1 * s1 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * s2 * s2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function formatDistance(km: number): string {
  if (!Number.isFinite(km)) return "—";
  if (km < 1) return `${Math.round(km * 1000)} m`;
  return `${km.toFixed(km < 10 ? 1 : 0)} km`;
}

function ageLabel(updatedAt: string | null): string {
  if (!updatedAt) return "location unknown";
  const ms = Date.now() - new Date(updatedAt).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "just now";
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  return `${Math.floor(min / 60)}h ago`;
}

function coordsLabel(lat: number, lng: number): string {
  return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
}

export function LiveMap({ session }: { session: Session }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const fittedRef = useRef(false);
  const latestRef = useRef<Participant[]>([]);
  const visibleLayersRef = useRef<VisibleLayers>({ courier: true, merchant: true, customer: true, operator: true });
  const markerRef = useRef<maplibregl.Marker | null>(null);
  const [config, setConfig] = useState<MapConfig | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<GeocodeResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [visibleLayers, setVisibleLayers] = useState<VisibleLayers>({ courier: true, merchant: true, customer: true, operator: true });
  const [connection, setConnection] = useState<"connecting" | "live" | "offline">("connecting");
  const [error, setError] = useState("");
  const [dockOpen, setDockOpen] = useState(true);
  const [selectedCourierId, setSelectedCourierId] = useState<string | null>(null);
  const [origin, setOrigin] = useState<{ latitude: number; longitude: number; label: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void api<MapConfig>("/v1/maps/config")
      .then((value) => { if (!cancelled) setConfig(value); })
      .catch((cause: unknown) => { if (!cancelled) setError(cause instanceof Error ? cause.message : "Could not load map configuration."); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!config || !containerRef.current || mapRef.current) return;
    const styleUrl = absoluteStyleUrl(config.styleUrls.standard);
    if (!styleUrl) { setError("Map style is not configured."); return; }
    maplibregl.setWorkerUrl("/maplibre-gl-worker.mjs");
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: styleUrl,
      center: [38.7578, 9.0192],
      zoom: 11,
      attributionControl: { compact: true }
    });
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-right");
    map.addControl(new maplibregl.ScaleControl({ maxWidth: 110, unit: "metric" }), "bottom-left");

    const apply = () => {
      const source = map.getSource("participants") as GeoJSONSource | undefined;
      source?.setData(toFeatureCollection(latestRef.current, visibleLayersRef.current));
      if (!fittedRef.current && latestRef.current.length > 0) {
        fittedRef.current = true;
        const bounds = new maplibregl.LngLatBounds();
        for (const participant of latestRef.current) bounds.extend([participant.longitude, participant.latitude]);
        map.fitBounds(bounds, { padding: 72, maxZoom: 14.5, duration: 700 });
      }
    };

    map.on("style.load", apply);
    map.on("load", apply);
    map.on("error", (event) => { if (event.error?.message) setError(event.error.message); });

    return () => {
      markerRef.current?.remove();
      markerRef.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, [config]);

  useEffect(() => {
    visibleLayersRef.current = visibleLayers;
    const source = mapRef.current?.getSource("participants") as GeoJSONSource | undefined;
    source?.setData(toFeatureCollection(participants, visibleLayers));
  }, [participants, visibleLayers]);

  useEffect(() => {
    let disposed = false;
    let socket: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;

    const applySnapshot = (payload: ParticipantsResponse) => {
      latestRef.current = payload.participants;
      setParticipants(payload.participants);
      setConnection("live");
      setError("");
      // Default distance origin: merchant pickup location (first merchant participant).
      const merchant = payload.participants.find((p) => p.kind === "merchant");
      if (merchant) setOrigin((current) => current ?? { latitude: merchant.latitude, longitude: merchant.longitude, label: merchant.label });
    };

    const connect = () => {
      if (disposed) return;
      setConnection("connecting");
      const base = apiBaseUrl().replace(/^http/, "ws");
      socket = new WebSocket(`${base}/v1/tracking/participants/ws?access_token=${encodeURIComponent(session.accessToken)}`);
      socket.onopen = () => setConnection("live");
      socket.onmessage = (event) => {
        try {
          const message = JSON.parse(String(event.data)) as { type?: string; data?: ParticipantsResponse };
          if ((message.type === "snapshot" || message.type === "participants") && message.data) applySnapshot(message.data);
        } catch { /* ignore malformed frame */ }
      };
      socket.onclose = () => { if (disposed) return; setConnection("offline"); retry = setTimeout(connect, 5_000); };
      socket.onerror = () => socket?.close();
    };

    void api<ParticipantsResponse>("/v1/tracking/participants").then(applySnapshot).catch(() => undefined);
    connect();

    return () => { disposed = true; if (retry) clearTimeout(retry); socket?.close(); socket = null; };
  }, [session.accessToken]);

  const couriers = useMemo(() => {
    const rows = participants.filter((p) => p.kind === "courier");
    return rows.map((p) => ({
      ...p,
      distanceKm: origin ? haversineKm(origin.latitude, origin.longitude, p.latitude, p.longitude) : null
    })).sort((a, b) => (a.distanceKm ?? Number.POSITIVE_INFINITY) - (b.distanceKm ?? Number.POSITIVE_INFINITY));
  }, [participants, origin]);

  const selectedCourier = useMemo(() => couriers.find((c) => c.id === selectedCourierId) ?? null, [couriers, selectedCourierId]);

  const focusParticipant = (p: Participant) => {
    const map = mapRef.current;
    if (!map) return;
    markerRef.current?.remove();
    const address = p.addressLine ?? coordsLabel(p.latitude, p.longitude);
    markerRef.current = new maplibregl.Marker({ color: p.kind === "courier" ? "#1f6a45" : "#e8613d" })
      .setLngLat([p.longitude, p.latitude])
      .setPopup(new maplibregl.Popup({ offset: 20 }).setText(`${p.label} · ${address}`))
      .addTo(map)
      .togglePopup();
    map.flyTo({ center: [p.longitude, p.latitude], zoom: 15, essential: true });
    if (p.kind === "courier") setSelectedCourierId(p.id);
  };

  const useAsOrigin = (p: Participant) => {
    setOrigin({ latitude: p.latitude, longitude: p.longitude, label: p.label });
  };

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
    } finally {
      setSearching(false);
    }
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

  return (
    <div className="live-map-shell merchant-live-map">
      <div className="live-map-toolbar">
        {config?.capabilities.search ? <form className="map-search" onSubmit={runSearch}>
          <input value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder="Search address or landmark" aria-label="Search the map" />
          <button type="submit" disabled={searching}>{searching ? "…" : "Search"}</button>
          {(searchResults.length > 0 || searchError) && (
            <div className="map-search-results">
              {searchError && <p className="fine-print">{searchError}</p>}
              {searchResults.map((result) => (
                <button type="button" key={`${result.latitude}:${result.longitude}:${result.formattedAddress}`} onClick={() => focusResult(result)}>
                  {result.formattedAddress}
                </button>
              ))}
            </div>
          )}
        </form> : <span className="fine-print">Place search is disabled</span>}
        <span className={`status-pill ${connection === "live" ? "active" : "pending"}`}>
          {connection === "live" ? "Live" : connection === "connecting" ? "Connecting" : "Reconnecting"}
        </span>
        <span className="fine-print">{couriers.length} couriers · {participants.length} participants</span>
        <button type="button" className="ghost" onClick={() => setDockOpen((v) => !v)} aria-expanded={dockOpen}>{dockOpen ? "Hide couriers" : "Show couriers"}</button>
      </div>

      <div className="merchant-live-layout">
        <div className="merchant-live-map-pane">
          <div ref={containerRef} className="live-map-canvas" />
          <div className="live-map-legend">
            {LAYERS.map(({ kind, label }) => (
              <label className="map-layer-toggle" key={kind}>
                <input type="checkbox" checked={visibleLayers[kind]} onChange={(event) => setVisibleLayers((current) => ({ ...current, [kind]: event.target.checked }))} />
                <i className={`dot ${kind}`} /> {label}
              </label>
            ))}
          </div>
          {error && <p className="map-error">{error}</p>}
        </div>

        {dockOpen ? <aside className="courier-dock" aria-label="Couriers near you">
          <div className="courier-dock-head">
            <div>
              <p className="eyebrow">COURIERS</p>
              <h3>Nearby couriers</h3>
              <p className="fine-print">{origin ? `Distance from: ${origin.label}` : "Distance shown when a pickup location is available."}</p>
            </div>
          </div>
          {couriers.length === 0 ? <div className="empty compact-empty"><strong>No live couriers</strong><p className="muted">Couriers appear here when they are online and sharing location for your active deliveries.</p></div> : (
            <div className="courier-dock-list">
              {couriers.map((courier) => {
                const address = courier.addressLine ?? coordsLabel(courier.latitude, courier.longitude);
                return <button type="button" key={courier.id} className={`courier-dock-card ${selectedCourierId === courier.id ? "selected" : ""}`} onClick={() => focusParticipant(courier)}>
                  <div className="courier-dock-row">
                    <span className="courier-avatar">{courier.label.trim().charAt(0).toUpperCase() || "C"}</span>
                    <div className="courier-dock-copy">
                      <strong>{courier.label}</strong>
                      <p>{address}</p>
                      <small>{courier.orderNumber ? `Order ${courier.orderNumber} · ${courier.status.replaceAll("_", " ").toLowerCase()}` : "Available"}</small>
                    </div>
                    <div className="courier-dock-meta">
                      <span className="distance-pill">{courier.distanceKm === null ? "—" : formatDistance(courier.distanceKm)}</span>
                      <small className={courier.stale ? "stale" : "live"}>{courier.stale ? "stale" : "live"} · {ageLabel(courier.updatedAt)}</small>
                    </div>
                  </div>
                  <div className="courier-dock-actions">
                    <span className="linkish" onClick={(e) => { e.stopPropagation(); useAsOrigin(courier); }}>Use as distance origin</span>
                  </div>
                </button>;
              })}
            </div>
          )}
          {selectedCourier ? <div className="courier-dock-detail">
            <p className="eyebrow">SELECTED COURIER</p>
            <strong>{selectedCourier.label}</strong>
            <p>{selectedCourier.addressLine ?? "Live map location (coordinates shown below)."}</p>
            <p className="fine-print">Coordinates: {coordsLabel(selectedCourier.latitude, selectedCourier.longitude)}</p>
            <p className="fine-print">Last update: {ageLabel(selectedCourier.updatedAt)}{selectedCourier.stale ? " (stale)" : ""}</p>
            {selectedCourier.distanceKm !== null ? <p className="fine-print">Distance from {origin?.label ?? "origin"}: {formatDistance(selectedCourier.distanceKm)}</p> : null}
          </div> : null}
        </aside> : null}
      </div>
    </div>
  );
}

function absoluteStyleUrl(value: string | undefined): string | null {
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return value;
  const origin = new URL(apiBaseUrl()).origin;
  return `${origin}${value.startsWith("/") ? "" : "/"}${value}`;
}

function toFeatureCollection(participants: readonly Participant[], visibleLayers: VisibleLayers): FeatureCollection {
  const visible = participants.filter((participant) => visibleLayers[participant.kind]);
  if (visible.length === 0) return EMPTY;
  return {
    type: "FeatureCollection",
    features: visible.map((participant) => ({
      type: "Feature",
      id: participant.id,
      geometry: { type: "Point", coordinates: [participant.longitude, participant.latitude] },
      properties: {
        id: participant.id,
        kind: participant.kind,
        label: participant.label,
        stale: participant.stale,
        orderId: participant.orderId,
        orderNumber: participant.orderNumber,
        status: participant.status
      }
    }))
  };
}
