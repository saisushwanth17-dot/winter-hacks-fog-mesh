import { useEffect, useMemo, useState } from "react";
import { CORRIDOR_CATALOG, getRegionalDestinations } from "../data/corridorRoutes";
import { useScrollReveal } from "../hooks/useScrollReveal";
import { FREIGHT_DESTINATIONS, searchPlaces } from "../services/routingAndMapService";

const TYPE_ICONS = {
  TOLL: "🚧",
  LAYBY: "🚛",
  FUEL: "⛽",
  HOSPITAL: "🏥",
};

/**
 * Tab 2: Live Route, Real Traffic/Satellite Summary & Route Stops (OSM Nominatim + OSRM).
 */
export default function RoutePlannerView({
  corridorId,
  onSelectCorridor,
  selectedDestination,
  onSelectDestination,
  routeData,
  safeStops,
  satelliteWeather,
  nearbyDestinations,
  gpsPosition,
  segments,
  risk,
  onSwitchToCopilot,
}) {
  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState([]);
  const [corridorsRef, corridorsVisible] = useScrollReveal();
  const [stopsRef, stopsVisible] = useScrollReveal();

  const activeCorridor =
    CORRIDOR_CATALOG[corridorId] || CORRIDOR_CATALOG["yamuna-expressway"];

  const defaultPlaces = useMemo(() => {
    if (nearbyDestinations && nearbyDestinations.length > 0) {
      return nearbyDestinations;
    }
    if (gpsPosition) {
      return getRegionalDestinations(gpsPosition.lat, gpsPosition.lon) || FREIGHT_DESTINATIONS;
    }
    return FREIGHT_DESTINATIONS;
  }, [nearbyDestinations, gpsPosition]);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setSearchResults(defaultPlaces);
      return undefined;
    }
    const timer = window.setTimeout(() => {
      void searchPlaces(q).then(setSearchResults);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [query, defaultPlaces]);

  const displayedStops = useMemo(() => {
    if (safeStops && safeStops.length > 0) return safeStops;
    return activeCorridor.safeHavens || [];
  }, [safeStops, activeCorridor.safeHavens]);

  const avgTrafficSpeedKmph = useMemo(() => {
    if (routeData?.distanceKm && routeData?.durationMin > 0) {
      return Math.round(routeData.distanceKm / (routeData.durationMin / 60));
    }
    return null;
  }, [routeData]);

  const trafficLabel =
    avgTrafficSpeedKmph === null
      ? "Select a route to load live OSRM traffic"
      : avgTrafficSpeedKmph >= 50
        ? `Free-Flow (~${avgTrafficSpeedKmph} km/h avg)`
        : avgTrafficSpeedKmph >= 30
          ? `Moderate Traffic (~${avgTrafficSpeedKmph} km/h avg)`
          : `Heavy Congestion (~${avgTrafficSpeedKmph} km/h avg)`;

  return (
    <div className="route-view view-enter">
      <div className="route-search-box">
        <span aria-hidden="true">⌕</span>
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search any city or highway destination..."
          aria-label="Search expressway corridor"
        />
      </div>

      {/* Live Route, Satellite Fog & Traffic Summary Card */}
      <section className="on-the-way-card">
        <div className="on-the-way-top">
          <h2>On The Way...</h2>
          <button type="button" className="text-link-btn" onClick={onSwitchToCopilot}>
            Open Map ›
          </button>
        </div>

        <div className="on-the-way-inner">
          <div className="road-report-track">
            <span className="track-origin-dot" />
            <div className="track-segments">
              {(segments && segments.length > 0
                ? segments
                : [{ risk: "CLEAR" }, { risk }, { risk }, { risk: "CLEAR" }]
              ).map((seg, idx) => {
                const segRisk = seg.state || seg.risk || "CLEAR";
                return (
                  <span
                    key={seg.id || seg.geohash || idx}
                    className={`track-seg seg-${segRisk.toLowerCase()}`}
                  />
                );
              })}
            </div>
            <span className="track-dest-pin" aria-hidden="true">
              🏁
            </span>
          </div>

          <div className="on-the-way-meta">
            <span>
              {selectedDestination ? selectedDestination.name : "No destination selected"}
            </span>
            <strong>
              {routeData?.distanceKm ? `${routeData.distanceKm} km` : "-- km"}
              {routeData?.durationMin ? ` · ${routeData.durationMin} min` : ""}
            </strong>
          </div>
          <div className="on-the-way-footer">
            <span>🚗 {trafficLabel}</span>
            <span>
              🛰{" "}
              {satelliteWeather?.available
                ? `${satelliteWeather.satelliteFogRisk} (${(satelliteWeather.visibilityMeters / 1000).toFixed(1)} km)`
                : "Weather Standby"}
            </span>
          </div>
        </div>
      </section>

      {/* Dynamic Nearby / Searched Highway Destinations */}
      <section
        ref={corridorsRef}
        data-reveal={corridorsVisible ? "visible" : "hidden"}
        className="route-section"
      >
        <div className="route-section-head">
          <h3>{query.trim().length >= 2 ? "Search Results" : "Select Fog Corridor"}</h3>
          <span>{searchResults.length} routes</span>
        </div>
        <div className="corridor-list">
          {searchResults.map((dest) => {
            const isSelected = selectedDestination?.id === dest.id;
            return (
              <button
                key={dest.id}
                type="button"
                className={`corridor-item-card ${isSelected ? "selected" : ""}`}
                onClick={() => {
                  if (dest.corridorId && onSelectCorridor) {
                    onSelectCorridor(dest.corridorId);
                  }
                  void onSelectDestination?.(dest);
                  onSwitchToCopilot();
                }}
              >
                <div>
                  <strong>{dest.name}</strong>
                  <span>{dest.subtitle}</span>
                </div>
                <span className="corridor-km-badge">
                  {dest.distKm ? `${dest.distKm} KM` : "ROUTE →"}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Live Safe Stops Along Active Route */}
      <section
        ref={stopsRef}
        data-reveal={stopsVisible ? "visible" : "hidden"}
        className="route-section"
      >
        <div className="route-section-head">
          <h3>Safe Truck Lay-bys &amp; Toll Plazas</h3>
          <span>
            {safeStops && safeStops.length > 0
              ? "Live OpenStreetMap POIs"
              : activeCorridor.name}
          </span>
        </div>
        <div className="haven-cards-list">
          {displayedStops.map((haven, idx) => (
            <div key={haven.id || idx} className="haven-detail-card">
              <span className="haven-emoji" aria-hidden="true">
                {TYPE_ICONS[haven.type] || "🛣"}
              </span>
              <div className="haven-info">
                <strong>{haven.name}</strong>
                <span>{haven.detail}</span>
              </div>
              <span className="haven-km-tag">
                {haven.km ? `KM ${haven.km}` : haven.type}
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
