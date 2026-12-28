"use client";

import * as maplibregl from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import type { FeatureCollection, Point } from "geojson";
import type { Map as MapLibreMap } from "maplibre-gl";
import {
  formatRouteDistance,
  formatRouteDuration,
  resolveMapStyleUrl,
  type DeliveryRouteResponse,
  type MapConfigResponse
} from "@delivery-app/api-contracts";
import { api, apiBaseUrl } from "../lib/api";

const EMPTY_POINTS: FeatureCollection<Point> = { type: "FeatureCollection", features: [] };

export function OrderDeliveryMap({ orderId }: { orderId: string }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const [route, setRoute] = useState<DeliveryRouteResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setRoute(null);
    setError("");
    void Promise.all([
      api<DeliveryRouteResponse>(`/v1/deliveries/${encodeURIComponent(orderId)}/route`),
      api<MapConfigResponse>("/v1/maps/config")
    ]).then(([deliveryRoute, config]) => {
      if (cancelled) return;
      setRoute(deliveryRoute);
      if (!deliveryRoute.available) setError("A route is not available because a pickup or delivery pin is missing.");

      const styleUrl = resolveMapStyleUrl(config.styleUrls[config.defaultStyle] ?? config.styleUrls.standard, apiBaseUrl());
      if (!styleUrl || !containerRef.current) return;
      maplibregl.setWorkerUrl("/maplibre-gl-worker.mjs");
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
              geometry: {
                type: "LineString",
                coordinates: deliveryRoute.route.geometry.coordinates.map(([lng, lat]) => [lng, lat])
              },
              properties: {}
            }
          });
          map.addLayer({
            id: "order-route-casing",
            type: "line",
            source: "order-route",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: { "line-color": "#143a24", "line-width": 8, "line-opacity": 0.45 }
          });
          map.addLayer({
            id: "order-route-line",
            type: "line",
            source: "order-route",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: { "line-color": "#1f6a45", "line-width": 5, "line-opacity": 0.92 }
          });
        }
        map.addSource("order-stops", { type: "geojson", data: stopFeatures(deliveryRoute) });
        map.addLayer({
          id: "order-stop-points",
          type: "circle",
          source: "order-stops",
          paint: {
            "circle-color": ["match", ["get", "kind"], "pickup", "#2f6b4f", "#e8613d"],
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

  const activeRoute = route?.route ?? null;
  const isEstimate = activeRoute?.provider === "estimate";

  return (
    <section className="order-delivery-map-panel">
      <div className="order-delivery-map-heading">
        <div>
          <p className="eyebrow">DELIVERY MAP</p>
          <h2>Pickup and drop-off</h2>
          {activeRoute && (
            <p className="fine-print">
              {isEstimate ? "~" : ""}{formatRouteDistance(activeRoute.distanceMeters)} · ETA {isEstimate ? "~" : ""}{formatRouteDuration(activeRoute.durationSeconds)}
            </p>
          )}
        </div>
        {activeRoute && <span className="status-pill">{isEstimate ? "Estimated route" : "Road route"}</span>}
      </div>
      <div ref={containerRef} className="order-delivery-map-canvas" />
      {loading && <p className="fine-print">Loading map…</p>}
      {activeRoute && (
        <p className="fine-print">
          {isEstimate
            ? "Distance and travel time are estimates. Couriers can navigate in-app or launch Google Maps as an option."
            : "Calculated on the road network. Couriers can navigate in-app or launch Google Maps as an option."}
        </p>
      )}
      {error && <p className="map-error">{error}</p>}
    </section>
  );
}

function stopFeatures(route: DeliveryRouteResponse): FeatureCollection<Point> {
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
