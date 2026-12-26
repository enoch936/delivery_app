"use client";

import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import { useEffect, useRef, useState, type FormEvent } from "react";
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

type GeocodeResult = {
  latitude: number;
  longitude: number;
  formattedAddress: string;
};

const EMPTY: FeatureCollection = { type: "FeatureCollection", features: [] };
const LAYERS: readonly { kind: Participant["kind"]; label: string }[] = [
  { kind: "courier", label: "Couriers" },
  { kind: "merchant", label: "Merchants" },
  { kind: "customer", label: "Delivery pins" },
  { kind: "operator", label: "Operators" }
];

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
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [connection, setConnection] = useState<"connecting" | "live" | "offline">("connecting");
  const [error, setError] = useState("");
  const [actionBusy, setActionBusy] = useState<"soft" | "hard" | null>(null);
  const [actionMessage, setActionMessage] = useState("");
  const [reason, setReason] = useState("");

  useEffect(() => {
    let cancelled = false;
    void api<MapConfig>("/v1/maps/config")
      .then((value) => {
        if (cancelled) return;
        setConfig(value);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : "Could not load map configuration.");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!config || !containerRef.current || mapRef.current) return;
    const styleUrl = absoluteStyleUrl(config.styleUrls.standard);
    if (!styleUrl) {
      setError("Map style is not configured.");
      return;
    }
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
        for (const participant of latestRef.current) {
          bounds.extend([participant.longitude, participant.latitude]);
        }
        map.fitBounds(bounds, { padding: 72, maxZoom: 14.5, duration: 700 });
      }
    };

    map.on("style.load", apply);
    map.on("load", apply);
    map.on("error", (event) => {
      if (event.error?.message) setError(event.error.message);
    });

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
          if ((message.type === "snapshot" || message.type === "participants") && message.data) {
            applySnapshot(message.data);
          }
        } catch {
          // Ignore malformed frames and keep the last good snapshot.
        }
      };
      socket.onclose = () => {
        if (disposed) return;
        setConnection("offline");
        retry = setTimeout(connect, 5_000);
      };
      socket.onerror = () => socket?.close();
    };

    void api<ParticipantsResponse>("/v1/tracking/participants")
      .then(applySnapshot)
      .catch(() => undefined);
    connect();

    return () => {
      disposed = true;
      if (retry) clearTimeout(retry);
      socket?.close();
      socket = null;
    };
  }, [session.accessToken]);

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

  const visibleParticipants = participants.filter((participant) => visibleLayers[participant.kind]);
  const selected = visibleParticipants.find((participant) => participant.id === selectedId) ?? visibleParticipants[0] ?? null;
  const roles = session.user.roles;
  const canAssign = roles.some((role) => role === "admin" || role === "operations");
  const canHardAssign = canAssign;

  const runAssignment = async (mode: "soft" | "hard") => {
    if (!selected || selected.kind !== "courier" || !selected.orderId) return;
    if (mode === "hard" && reason.trim().length < 3) {
      setActionMessage("A reason is required for hard reassignment.");
      return;
    }
    setActionBusy(mode);
    setActionMessage("");
    try {
      if (mode === "soft") {
        await api(`/v1/orders/${encodeURIComponent(selected.orderId)}/courier-requests`, {
          method: "POST",
          body: JSON.stringify({ courierId: selected.id })
        });
        setActionMessage("Soft assignment request sent. The courier must accept the offer.");
      } else {
        await api(`/v1/admin/dispatch/orders/${encodeURIComponent(selected.orderId)}/reassign`, {
          method: "POST",
          body: JSON.stringify({ courierId: selected.id, reason: reason.trim() })
        });
        setActionMessage("Hard reassignment applied and audited.");
        setReason("");
      }
    } catch (cause) {
      setActionMessage(cause instanceof Error ? cause.message : "Assignment action failed.");
    } finally {
      setActionBusy(null);
    }
  };

  return (
    <div className="live-map-shell">
      <div className="live-map-toolbar">
        {config?.capabilities.search ? <form className="map-search" onSubmit={runSearch}>
          <input
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder="Search address or landmark"
            aria-label="Search the map"
          />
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
        <span className="fine-print">{visibleParticipants.length} visible · {participants.length} total</span>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 320px", gap: 12, alignItems: "stretch" }}>
        <div>
          <div ref={containerRef} className="live-map-canvas" />
          {error && <p className="map-error">{error}</p>}
        </div>
        <aside style={{ border: "1px solid #e3e3de", borderRadius: 16, background: "#fff", padding: 12, minHeight: 320 }}>
          <p className="eyebrow" style={{ marginBottom: 8 }}>TYPE FILTER</p>
          <div style={{ display: "grid", gap: 8, marginBottom: 12 }}>
            {LAYERS.map(({ kind, label }) => (
              <label className="map-layer-toggle" key={kind}>
                <input
                  type="checkbox"
                  checked={visibleLayers[kind]}
                  onChange={(event) => setVisibleLayers((current) => ({ ...current, [kind]: event.target.checked }))}
                />
                <i className={`dot ${kind}`} /> {label}
              </label>
            ))}
          </div>
          <p className="eyebrow" style={{ marginBottom: 8 }}>COURIER / PARTICIPANT</p>
          <div style={{ maxHeight: 180, overflow: "auto", display: "grid", gap: 6, marginBottom: 12 }}>
            {visibleParticipants.slice(0, 30).map((participant) => (
              <button
                type="button"
                key={participant.id}
                onClick={() => {
                  setSelectedId(participant.id);
                  mapRef.current?.flyTo({ center: [participant.longitude, participant.latitude], zoom: 15, essential: true });
                }}
                style={{
                  textAlign: "left",
                  padding: "8px 10px",
                  borderRadius: 10,
                  border: participant.id === selected?.id ? "1px solid #e8613d" : "1px solid #e7e7e2",
                  background: participant.id === selected?.id ? "#fff6f2" : "#fafaf7"
                }}
              >
                <strong style={{ display: "block", fontSize: 13 }}>{participant.label}</strong>
                <span className="fine-print">{participant.kind} · {participant.status}</span>
              </button>
            ))}
            {!visibleParticipants.length && <p className="fine-print">No participants for the selected types.</p>}
          </div>
          {selected ? <div style={{ display: "grid", gap: 6 }}>
            <strong>{selected.label}</strong>
            <span className="fine-print">Type: {selected.kind}</span>
            <span className="fine-print">Status: {selected.status}</span>
            <span className="fine-print">Order: {selected.orderNumber || selected.orderId}</span>
            <span className="fine-print">Location: {selected.latitude.toFixed(5)}, {selected.longitude.toFixed(5)}</span>
            <span className="fine-print">Updated: {selected.updatedAt ? new Date(selected.updatedAt).toLocaleString() : "Unknown"}</span>
            <span className="fine-print">Speed: {selected.speedMps == null ? "—" : `${selected.speedMps.toFixed(1)} m/s`}</span>
            <span className="fine-print">Accuracy: {selected.accuracyMeters == null ? "—" : `${Math.round(selected.accuracyMeters)} m`}</span>
            <span className="fine-print">{selected.stale ? "Signal is stale." : "Signal is fresh."}</span>
            {selected.kind === "courier" && selected.orderId ? <div style={{ display: "grid", gap: 8, marginTop: 8 }}>
              <p className="eyebrow">ASSIGNMENT ACTIONS</p>
              <p className="fine-print">Soft = request/offer (courier accepts). Hard = force reassign (admin/operations, audited reason).</p>
              <button type="button" disabled={!canAssign || actionBusy !== null} onClick={() => void runAssignment("soft")}>
                {actionBusy === "soft" ? "Requesting…" : "Soft assign (request offer)"}
              </button>
              <label className="fine-print" style={{ display: "grid", gap: 4 }}>
                Hard reassignment reason
                <input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Reason required for hard reassignment" />
              </label>
              <button type="button" className="danger" disabled={!canHardAssign || actionBusy !== null} onClick={() => void runAssignment("hard")}>
                {actionBusy === "hard" ? "Reassigning…" : "Hard reassign (force)"}
              </button>
              {!canAssign && <span className="fine-print">You do not have assignment permission.</span>}
              {actionMessage && <span className="fine-print">{actionMessage}</span>}
            </div> : <span className="fine-print">Assignment actions are available for courier participants with an active order.</span>}
          </div> : <p className="fine-print">Select a participant to see details.</p>}
        </aside>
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
