"use client";

import * as maplibregl from "maplibre-gl";
import { Protocol } from "pmtiles";
import { useEffect, useRef, useState } from "react";
import type { FeatureCollection, LineString, Point } from "geojson";
import type { Map as MapLibreMap } from "maplibre-gl";
import { api, apiBaseUrl } from "../lib/api";

type Stop = Readonly<{ latitude: number; longitude: number; name: string | null }>;
type DeliveryRoute = Readonly<{
  available: boolean;
  reason: string | null;
  pickup: Stop | null;
  dropoff: Stop | null;
  route: Readonly<{
    provider: "valhalla" | "estimate";
    distanceMeters: number;
    durationSeconds: number;
    geometry: LineString;
  }> | null;
}>;
type MapConfig = Readonly<{ styleUrls: Readonly<{ standard: string }> }>;

const EMPTY_POINTS: FeatureCollection<Point> = { type: "FeatureCollection", features: [] };
let pmtilesProtocol: Protocol | null = null;

export function OrderDeliveryMap({ orderId }: { orderId: string }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const [route, setRoute] = useState<DeliveryRoute | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setRoute(null);
    setError("");
    void Promise.all([
      api<DeliveryRoute>(`/v1/deliveries/${encodeURIComponent(orderId)}/route`),
      api<MapConfig>("/v1/maps/config")
    ]).then(([deliveryRoute, config]) => {
      if (cancelled) return;
      setRoute(deliveryRoute);
      if (!deliveryRoute.available) setError("A route is not available because a pickup or delivery pin is missing.");

      const styleUrl = absoluteStyleUrl(config.styleUrls.standard);
      if (!styleUrl || !containerRef.current) return;
      if (!pmtilesProtocol) {
        pmtilesProtocol = new Protocol();
        maplibregl.addProtocol("pmtiles", pmtilesProtocol.tile);
      }
      const map = new maplibregl.Map({
        container: containerRef.current,
        style: styleUrl,
        center: [38.7578, 9.0192],
        zoom: 11,
        attributionControl: { compact: true }
      });
      mapRef.current = map;
      map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), "top-right");
      map.on("load", () => {
        if (deliveryRoute.route) {
          map.addSource("order-route", {
            type: "geojson",
            data: {
              type: "Feature",
              geometry: deliveryRoute.route.geometry,
              properties: {}
            }
          });
          map.addLayer({
            id: "order-route-line",
            type: "line",
            source: "order-route",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: { "line-color": "#0b6e99", "line-width": 5, "line-opacity": 0.85 }
          });
        }
        map.addSource("order-stops", { type: "geojson", data: stopFeatures(deliveryRoute) });
        map.addLayer({
          id: "order-stop-points",
          type: "circle",
          source: "order-stops",
          paint: {
            "circle-color": ["match", ["get", "kind"], "pickup", "#e8613d", "#2e7d5b"],
            "circle-radius": 8,
            "circle-stroke-color": "#ffffff",
            "circle-stroke-width": 2.5
          }
        });
        const bounds = new maplibregl.LngLatBounds();
        for (const coordinate of deliveryRoute.route?.geometry.coordinates ?? []) {
          const longitude = coordinate[0];
          const latitude = coordinate[1];
          if (typeof longitude === "number" && typeof latitude === "number") {
            bounds.extend([longitude, latitude]);
          }
        }
        for (const stop of [deliveryRoute.pickup, deliveryRoute.dropoff]) {
          if (stop) bounds.extend([stop.longitude, stop.latitude]);
        }
        if (!bounds.isEmpty()) map.fitBounds(bounds, { padding: 44, maxZoom: 14, duration: 0 });
      });
      map.on("error", (event) => {
        if (!cancelled && event.error?.message) setError(event.error.message);
      });
    }).catch((cause: unknown) => {
      if (!cancelled) setError(cause instanceof Error ? cause.message : "Could not load the delivery map.");
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
      mapRef.current?.remove();
      mapRef.current = null;
    };
  }, [orderId]);

  return (
    <section className="order-delivery-map-panel">
      <div className="order-delivery-map-heading">
        <div><p className="eyebrow">DELIVERY MAP</p><h2>Pickup and drop-off</h2></div>
        {route?.route && <span className="status-pill">{route.route.provider === "estimate" ? "Approximate route" : "Road route"}</span>}
      </div>
      <div ref={containerRef} className="order-delivery-map-canvas" />
      {loading && <p className="fine-print">Loading map…</p>}
      {route?.route?.provider === "estimate" && <p className="fine-print">Distance and time are estimates. Courier navigation uses a separate navigation app.</p>}
      {error && <p className="map-error">{error}</p>}
    </section>
  );
}

function absoluteStyleUrl(value: string | undefined): string | null {
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return value;
  const origin = new URL(apiBaseUrl()).origin;
  return `${origin}${value.startsWith("/") ? "" : "/"}${value}`;
}

function stopFeatures(route: DeliveryRoute): FeatureCollection<Point> {
  const features: FeatureCollection<Point>["features"] = [];
  if (route.pickup) {
    features.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: [route.pickup.longitude, route.pickup.latitude] },
      properties: { kind: "pickup", label: route.pickup.name ?? "Pickup" }
    });
  }
  if (route.dropoff) {
    features.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: [route.dropoff.longitude, route.dropoff.latitude] },
      properties: { kind: "dropoff", label: route.dropoff.name ?? "Delivery" }
    });
  }
  return { ...EMPTY_POINTS, features };
}
