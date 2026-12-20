import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LngLatBounds, Map as MapLibreMap, Marker as MapLibreMarker } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { CORRIDOR_CATALOG, snapStopsToRoute } from "../data/corridorRoutes";

const HAVEN_FILTERS = [
  { id: "ALL", label: "All Stops", icon: "🛣️" },
  { id: "TOLL", label: "Toll Plaza", icon: "🚧" },
  { id: "LAYBY", label: "Truck Lay-by", icon: "🚛" },
  { id: "FUEL", label: "Fuel / Dhaba", icon: "⛽" },
  { id: "HOSPITAL", label: "Trauma Care", icon: "🏥" },
];

const STOP_ICONS = {
  TOLL: "🚧",
  LAYBY: "🚛",
  FUEL: "⛽",
  HOSPITAL: "🏥",
};

const DARK_RASTER_STYLE = {
  version: 8,
  sources: {
    "osm-tiles": {
      type: "raster",
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      attribution: "© OpenStreetMap contributors",
    },
  },
  layers: [
    {
      id: "osm-dark-layer",
      type: "raster",
      source: "osm-tiles",
      minzoom: 0,
      maxzoom: 19,
      paint: {
        "raster-saturation": -0.9,
        "raster-brightness-max": 0.34,
        "raster-brightness-min": 0.02,
        "raster-contrast": 0.25,
      },
    },
  ],
};

function drawProjectedPolyline(ctx, map, coords, color, width, alpha = 1, dashed = false) {
  if (!coords || coords.length < 2) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (dashed) ctx.setLineDash([10, 8]);
  ctx.beginPath();
  coords.forEach((pt, idx) => {
    const p = map.project([pt[0], pt[1]]);
    if (idx === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  });
  ctx.stroke();
  ctx.restore();
}

function drawNavArrowOnCanvas(ctx, map, lonLat, headingDeg, isDriving) {
  if (!map || !lonLat) return;
  const p = map.project(lonLat);
  ctx.save();
  ctx.translate(p.x, p.y);

  if (isDriving) {
    ctx.rotate((headingDeg * Math.PI) / 180);
    // Outer white halo + blue circle
    ctx.beginPath();
    ctx.arc(0, 0, 16, 0, Math.PI * 2);
    ctx.fillStyle = "#2563eb";
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();

    // Crisp white directional triangle pointing UP (0 deg)
    ctx.beginPath();
    ctx.moveTo(0, -8);
    ctx.lineTo(6.5, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(-6.5, 6);
    ctx.closePath();
    ctx.fillStyle = "#ffffff";
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.arc(0, 0, 10, 0, Math.PI * 2);
    ctx.fillStyle = "#f8fafc";
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#1e293b";
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Interactive MapLibre GL dark map with synchronous 60fps Canvas route, fog-patch, and arrow overlay:
 * - Blue route (#3b82f6) with deep-blue casing (#1d4ed8)
 * - Yellow PATCHY_FOG (#facc15) & Severe Red PILEUP_RISK (#ef4444) patches directly on route
 * - Free user pan/zoom + Re-center button + Labeled Stop pins
 */
export default function CorridorMapView({
  corridorId,
  destination,
  routeData,
  rerouteCoords,
  safeStops,
  driverPosition,
  headingDeg = 0,
  isDriving = false,
  simProgress = 0,
  navBannerText = "",
  risk,
  routePatchRisk,
  routeWeatherZones = [],
  visibilityMeters,
  kmMarker,
  gpsStatus,
  activeVehicleCount,
  onSelectCorridorTab,
}) {
  const mapContainerRef = useRef(null);
  const overlayCanvasRef = useRef(null);
  const mapRef = useRef(null);
  const youMarkerRef = useRef(null);
  const destMarkerRef = useRef(null);
  const stopMarkersRef = useRef([]);
  const lastFittedKeyRef = useRef("");

  const [havenFilter, setHavenFilter] = useState("ALL");
  const [followCam, setFollowCam] = useState(false);

  const corridor =
    CORRIDOR_CATALOG[corridorId] || CORRIDOR_CATALOG["yamuna-expressway"];

  const centerCoords = useMemo(() => {
    if (driverPosition?.lat && driverPosition?.lon) {
      return [driverPosition.lon, driverPosition.lat];
    }
    if (corridor.defaultCenter) {
      return [corridor.defaultCenter.lon, corridor.defaultCenter.lat];
    }
    return [80.2101, 13.085];
  }, [corridor.defaultCenter, driverPosition]);

  const routeCoords = useMemo(() => {
    let coords = routeData?.coordinates;
    if (!coords || coords.length < 2) {
      if (destination?.lat && destination?.lon) {
        coords = [centerCoords, [destination.lon, destination.lat]];
      } else {
        return [];
      }
    }
    if (coords.length < 10) {
      const first = coords[0];
      const last = coords[coords.length - 1];
      return Array.from({ length: 21 }, (_, idx) => {
        const t = idx / 20;
        return [first[0] + (last[0] - first[0]) * t, first[1] + (last[1] - first[1]) * t];
      });
    }
    return coords;
  }, [routeData?.coordinates, destination, centerCoords]);

  const resolvedStops = useMemo(() => {
    const baseStops =
      safeStops && safeStops.length > 0 ? safeStops : corridor.safeHavens || [];
    return snapStopsToRoute(baseStops, routeCoords);
  }, [safeStops, corridor.safeHavens, routeCoords]);

  const filteredStops = useMemo(() => {
    if (havenFilter === "ALL") return resolvedStops;
    const matches = resolvedStops.filter((s) => s.type === havenFilter);
    return matches.length > 0 ? matches : resolvedStops;
  }, [havenFilter, resolvedStops]);

  const highlightedHaven = useMemo(() => {
    if (filteredStops.length === 0) return null;
    if (!isDriving) return filteredStops[0];
    return (
      filteredStops.find((s) => s.routeFraction > simProgress + 0.01) ||
      filteredStops[filteredStops.length - 1]
    );
  }, [filteredStops, isDriving, simProgress]);

  // Draw route & fog patches synchronously on canvas (0 React state delay)
  const drawOverlay = useCallback(() => {
    const map = mapRef.current;
    const canvas = overlayCanvasRef.current;
    if (!map || !canvas) return;

    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    if (routeCoords.length >= 2) {
      // 1. Blue Planned Route
      drawProjectedPolyline(ctx, map, routeCoords, "#1d4ed8", 11, 0.92);
      drawProjectedPolyline(ctx, map, routeCoords, "#3b82f6", 6.5, 1);

      // 2. Green Dashed Severe Reroute (if triggered)
      if (rerouteCoords && rerouteCoords.length >= 2) {
        drawProjectedPolyline(ctx, map, rerouteCoords, "#10b981", 6, 0.95, true);
      }

      // 3. Yellow Patchy Fog & Severe Red Pileup Patch Overlays
      // In Live Mode with routeWeatherZones, draw patches ONLY on the actual geographic segments where fog/haze was observed!
      const hasLiveZones = Array.isArray(routeWeatherZones) && routeWeatherZones.length > 0;
      if (hasLiveZones) {
        routeWeatherZones.forEach((zone) => {
          if (zone.risk !== "PATCHY_FOG" && zone.risk !== "PILEUP_RISK") return;
          const zStart = Math.floor(routeCoords.length * zone.startFrac);
          const zEnd = Math.min(
            routeCoords.length,
            Math.max(zStart + 2, Math.floor(routeCoords.length * zone.endFrac))
          );
          const seg = routeCoords.slice(zStart, zEnd);
          if (zone.risk === "PILEUP_RISK") {
            drawProjectedPolyline(ctx, map, seg, "#dc2626", 20, 0.48);
            drawProjectedPolyline(ctx, map, seg, "#ef4444", 9.5, 1);
          } else {
            drawProjectedPolyline(ctx, map, seg, "#eab308", 16, 0.38);
            drawProjectedPolyline(ctx, map, seg, "#facc15", 7.5, 1);
          }
        });
      } else {
        const mapPatchRisk = routePatchRisk || risk;
        if (mapPatchRisk === "PATCHY_FOG" || mapPatchRisk === "PILEUP_RISK") {
          const p1Start = Math.floor(routeCoords.length * 0.32);
          const p1End = Math.max(p1Start + 2, Math.floor(routeCoords.length * 0.58));
          const yellowSeg = routeCoords.slice(p1Start, p1End);
          drawProjectedPolyline(ctx, map, yellowSeg, "#eab308", 16, 0.38);
          drawProjectedPolyline(ctx, map, yellowSeg, "#facc15", 7.5, 1);

          if (mapPatchRisk === "PILEUP_RISK") {
            const p2Start = p1End - 1;
            const p2End = Math.max(p2Start + 2, Math.floor(routeCoords.length * 0.84));
            const redSeg = routeCoords.slice(p2Start, p2End);
            drawProjectedPolyline(ctx, map, redSeg, "#dc2626", 20, 0.48);
            drawProjectedPolyline(ctx, map, redSeg, "#ef4444", 9.5, 1);
          }
        }
      }
    }

    // 4. Draw "You" / Navigation Arrow on the EXACT SAME canvas using map.project()
    drawNavArrowOnCanvas(ctx, map, centerCoords, headingDeg, isDriving);

    ctx.restore();
  }, [routeCoords, rerouteCoords, risk, routePatchRisk, routeWeatherZones, centerCoords, headingDeg, isDriving]);

  // Initialize MapLibre GL once
  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container || mapRef.current) return undefined;

    let mapInstance = null;
    try {
      mapInstance = new MapLibreMap({
        container,
        style: DARK_RASTER_STYLE,
        center: centerCoords,
        zoom: 11,
        attributionControl: false,
      });

      const stopFollowing = () => setFollowCam(false);
      mapInstance.on("dragstart", stopFollowing);
      mapInstance.on("wheel", stopFollowing);
      mapInstance.on("touchstart", stopFollowing);

      mapRef.current = mapInstance;
    } catch {
      // Headless jsdom fallback
    }

    return () => {
      stopMarkersRef.current.forEach((m) => m.remove());
      stopMarkersRef.current = [];
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
        youMarkerRef.current = null;
        destMarkerRef.current = null;
      }
    };
  }, []);

  // Re-draw canvas overlay synchronously on every map render/move/zoom/resize
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return undefined;

    map.on("render", drawOverlay);
    map.on("move", drawOverlay);
    map.on("zoom", drawOverlay);
    map.on("resize", drawOverlay);
    drawOverlay();

    return () => {
      map.off("render", drawOverlay);
      map.off("move", drawOverlay);
      map.off("zoom", drawOverlay);
      map.off("resize", drawOverlay);
    };
  }, [drawOverlay]);

  // Fit bounds ONLY ONCE when a new route loads (never snaps back during zoom/pan)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || routeCoords.length < 2) return;
    const routeKey = `${destination?.id || ""}:${routeCoords.length}:${routeCoords[0][0].toFixed(3)}`;
    if (lastFittedKeyRef.current === routeKey) return;
    lastFittedKeyRef.current = routeKey;

    const bounds = routeCoords.reduce(
      (b, pt) => b.extend(pt),
      new LngLatBounds(routeCoords[0], routeCoords[0])
    );
    map.fitBounds(bounds, {
      padding: { top: 96, bottom: 76, left: 32, right: 32 },
      maxZoom: 13,
      duration: 350,
    });
    drawOverlay();
  }, [routeCoords, destination?.id, drawOverlay]);

  // Update stop pins & destination pin
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    stopMarkersRef.current.forEach((m) => m.remove());
    stopMarkersRef.current = [];
    filteredStops.slice(0, 5).forEach((stop) => {
      if (typeof stop.lat !== "number" || typeof stop.lon !== "number") return;
      const pinEl = document.createElement("div");
      pinEl.className = "maplibre-stop-marker";
      const icon = STOP_ICONS[stop.type] || "📍";
      const shortName = String(stop.name || "Stop").split(" ").slice(0, 2).join(" ");
      pinEl.innerHTML = `<span class="stop-pin-badge">${icon} ${shortName}</span>`;
      const marker = new MapLibreMarker({ element: pinEl })
        .setLngLat([stop.lon, stop.lat])
        .addTo(map);
      stopMarkersRef.current.push(marker);
    });

    if (destination?.lat && destination?.lon) {
      const destLngLat = [destination.lon, destination.lat];
      const destName = String(destination.name || "Destination").split("(")[0].trim();
      if (!destMarkerRef.current) {
        const destEl = document.createElement("div");
        destEl.className = "maplibre-dest-marker";
        destEl.innerHTML = `<span class="dest-pill">🏁 ${destName}</span>`;
        destMarkerRef.current = new MapLibreMarker({ element: destEl })
          .setLngLat(destLngLat)
          .addTo(map);
      } else {
        destMarkerRef.current.setLngLat(destLngLat);
        const el = destMarkerRef.current.getElement();
        if (el) el.innerHTML = `<span class="dest-pill">🏁 ${destName}</span>`;
      }
    }
  }, [filteredStops, destination]);

  // Optional follow-cam + re-draw canvas overlay
  useEffect(() => {
    const map = mapRef.current;
    if (map && isDriving && followCam) {
      map.setCenter(centerCoords);
    }
    drawOverlay();
  }, [centerCoords, isDriving, followCam, drawOverlay]);

  const handleRecenter = () => {
    const map = mapRef.current;
    if (!map) return;

    if (isDriving) {
      setFollowCam(true);
      map.easeTo({ center: centerCoords, zoom: 13.5, duration: 350 });
    } else if (routeCoords.length >= 2) {
      const bounds = routeCoords.reduce(
        (b, pt) => b.extend(pt),
        new LngLatBounds(routeCoords[0], routeCoords[0])
      );
      map.fitBounds(bounds, {
        padding: { top: 96, bottom: 76, left: 32, right: 32 },
        maxZoom: 13,
        duration: 350,
      });
    } else {
      map.easeTo({ center: centerCoords, zoom: 12 });
    }
  };

  const densityLabel =
    risk === "PILEUP_RISK"
      ? `Vehicle Fog (${visibilityMeters}m) · ${Math.max(3, activeVehicleCount)} Trucks Braking`
      : risk === "PATCHY_FOG"
        ? `Patchy Vehicle Fog (${visibilityMeters}m) · ${Math.max(2, activeVehicleCount)} Slow Vehicles`
        : `Clear Route (${visibilityMeters}m) · Live Mesh Monitoring`;

  const densityTone =
    risk === "PILEUP_RISK" ? "danger" : risk === "PATCHY_FOG" ? "warn" : "clear";

  return (
    <div className="map-hero-container">
      <div
        ref={mapContainerRef}
        className="map-hero-canvas"
        aria-label="Live expressway fog map"
      />

      {/* Synchronous 60fps Canvas Route & Vehicle-Fog Overlay */}
      <canvas ref={overlayCanvasRef} className="route-svg-overlay" aria-hidden="true" />

      <div className="map-overlay-top">
        {isDriving && navBannerText ? (
          <div className={`nav-turn-banner tone-${densityTone}`}>
            <span className="nav-turn-icon" aria-hidden="true">
              {risk === "PILEUP_RISK" ? "⚠" : risk === "PATCHY_FOG" ? "🌫" : "⬆"}
            </span>
            <div className="nav-turn-copy">
              <strong>{navBannerText}</strong>
              <span>
                {destination ? `To ${destination.name}` : "Live Route"}
              </span>
            </div>
          </div>
        ) : (
          <>
            <button
              type="button"
              className="map-search-pill"
              onClick={onSelectCorridorTab}
              title="Change destination or view full route fog report"
            >
              <span className="map-search-icon" aria-hidden="true">
                ⌕
              </span>
              <span className="map-search-text">
                {destination ? `To: ${destination.name}` : "Search destination or corridor"}
              </span>
              <span className={`map-gps-pill gps-${gpsStatus.toLowerCase()}`}>
                {gpsStatus === "LIVE" ? "● LIVE GPS" : "CORRIDOR"}
              </span>
            </button>

            <div className="haven-chip-row" role="tablist" aria-label="Filter highway stops">
              {HAVEN_FILTERS.map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  className={`haven-chip ${havenFilter === chip.id ? "active" : ""}`}
                  onClick={() => setHavenFilter(chip.id)}
                >
                  <span aria-hidden="true">{chip.icon}</span>
                  <span>{chip.label}</span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      <button
        type="button"
        className={`map-recenter-btn ${followCam ? "following" : ""}`}
        onClick={handleRecenter}
        title="Re-center map"
        aria-label="Re-center map"
      >
        ⌖
      </button>

      <div className="map-floating-callout">
        <div className="callout-row">
          <span className="callout-road-icon" aria-hidden="true">
            🛣
          </span>
          <div>
            <strong className="callout-title">
              {gpsStatus === "LIVE"
                ? "Your GPS Route"
                : destination
                  ? destination.name
                  : "Live Route"}{" "}
              · KM {kmMarker}
              {routeData?.distanceKm ? ` · ${routeData.distanceKm} km` : ""}
            </strong>
            <span className={`callout-metric tone-${densityTone}`}>
              {densityLabel}
            </span>
          </div>
        </div>
        {highlightedHaven && (
          <div className="callout-haven-note">
            <span>Next Safe Stop:</span> {highlightedHaven.name}
            {highlightedHaven.km ? ` (KM ${highlightedHaven.km})` : ""}
          </div>
        )}
      </div>
    </div>
  );
}
