import { useCallback, useEffect, useRef, useState } from "react";
import { CORRIDOR_CATALOG, haversineKm } from "../data/corridorRoutes";
import { sendTelemetry } from "../services/apiClient";

const TELEMETRY_INTERVAL_MS = 4500;

function getOrCreateVehicleId() {
  try {
    const existing = window.localStorage.getItem("zerovis_driver_vehicle_id");
    if (existing) return existing;
    const created = `TRK-DL-${Math.floor(1000 + Math.random() * 9000)}`;
    window.localStorage.setItem("zerovis_driver_vehicle_id", created);
    return created;
  } catch {
    return "TRK-DL-4201";
  }
}

/**
 * Real-world browser Geolocation hook for truck/heavy-vehicle drivers.
 * Streams live speed & coordinates to POST /telemetry when enabled.
 */
export function useDriverGps({ corridorId, onTelemetryAccepted }) {
  const [gpsEnabled, setGpsEnabled] = useState(false);
  const [gpsStatus, setGpsStatus] = useState("STANDBY"); // STANDBY | ACQUIRING | LIVE | DENIED | UNSUPPORTED
  const [position, setPosition] = useState(null);
  const [currentSpeedKmph, setCurrentSpeedKmph] = useState(null);
  const [kmMarker, setKmMarker] = useState(42.5);
  const [lastPingMs, setLastPingMs] = useState(null);

  const vehicleIdRef = useRef(getOrCreateVehicleId());
  const prevPosRef = useRef(null);
  const prevSpeedRef = useRef(65);
  const lastSentAtRef = useRef(0);
  const onAcceptedRef = useRef(onTelemetryAccepted);

  useEffect(() => {
    onAcceptedRef.current = onTelemetryAccepted;
  }, [onTelemetryAccepted]);

  const stopGps = useCallback(() => {
    setGpsEnabled(false);
    setGpsStatus("STANDBY");
  }, []);

  const startGps = useCallback(() => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGpsStatus("UNSUPPORTED");
      return;
    }
    setGpsEnabled(true);
    setGpsStatus("ACQUIRING");
  }, []);

  // Automatically lock onto current GPS if permission is already granted
  useEffect(() => {
    if (typeof navigator === "undefined" || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (geo) => {
        setPosition({
          lat: geo.coords.latitude,
          lon: geo.coords.longitude,
          accuracy: geo.coords.accuracy,
        });
        setGpsStatus("LIVE");
        setGpsEnabled(true);
      },
      () => {
        // User hasn't granted permission yet; keep STANDBY until they tap Start GPS
      },
      { enableHighAccuracy: true, timeout: 6000, maximumAge: 15000 }
    );
  }, []);

  const toggleGps = useCallback(() => {
    if (gpsEnabled) {
      stopGps();
    } else {
      startGps();
    }
  }, [gpsEnabled, startGps, stopGps]);

  useEffect(() => {
    if (!gpsEnabled) return undefined;
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGpsStatus("UNSUPPORTED");
      return undefined;
    }

    const corridor =
      CORRIDOR_CATALOG[corridorId] || CORRIDOR_CATALOG["yamuna-expressway"];

    const watchId = navigator.geolocation.watchPosition(
      (geo) => {
        const nowMs = Date.now();
        const { latitude, longitude, speed, accuracy } = geo.coords;
        setGpsStatus("LIVE");
        setPosition({ lat: latitude, lon: longitude, accuracy });

        let speedKmph =
          typeof speed === "number" && !Number.isNaN(speed) && speed >= 0
            ? Math.round(speed * 3.6)
            : null;

        if (speedKmph === null && prevPosRef.current) {
          const dtHours = (nowMs - prevPosRef.current.ts) / 3600000;
          if (dtHours > 0.0001) {
            const distKm = haversineKm(
              prevPosRef.current.lat,
              prevPosRef.current.lon,
              latitude,
              longitude
            );
            speedKmph = Math.min(130, Math.round(distKm / dtHours));
          } else {
            speedKmph = 0;
          }
        }
        if (speedKmph === null) speedKmph = 0;

        setCurrentSpeedKmph(speedKmph);
        const estimatedKm = Math.round(
          haversineKm(
            corridor.origin.lat,
            corridor.origin.lon,
            latitude,
            longitude
          ) * 10
        ) / 10;
        setKmMarker(estimatedKm);

        const prevSpeed = prevSpeedRef.current;
        const suddenDrop = prevSpeed - speedKmph >= 20;
        const shouldSend =
          suddenDrop || nowMs - lastSentAtRef.current >= TELEMETRY_INTERVAL_MS;

        if (shouldSend) {
          lastSentAtRef.current = nowMs;
          // Infer conservative visibility proxy from speed if no camera sensor
          const inferredVisibility =
            speedKmph < 20 && suddenDrop ? 0.15 : speedKmph < 35 ? 0.45 : 0.92;

          void sendTelemetry({
            vehicleId: vehicleIdRef.current,
            corridorId,
            lat: latitude,
            lon: longitude,
            speedKmph,
            prevSpeedKmph: prevSpeed,
            visibilityScore: inferredVisibility,
            timestampMs: nowMs,
          })
            .then((resp) => {
              setLastPingMs(nowMs);
              onAcceptedRef.current?.(resp);
            })
            .catch(() => {
              // Offline or API unreachable: keep local GPS UI responsive
            });
        }

        prevPosRef.current = { lat: latitude, lon: longitude, ts: nowMs };
        prevSpeedRef.current = speedKmph;
      },
      (err) => {
        if (err?.code === 1) {
          setGpsStatus("DENIED");
        } else {
          setGpsStatus("UNAVAILABLE");
        }
      },
      {
        enableHighAccuracy: true,
        maximumAge: 3000,
        timeout: 10000,
      }
    );

    return () => {
      navigator.geolocation.clearWatch(watchId);
    };
  }, [gpsEnabled, corridorId]);

  return {
    gpsEnabled,
    gpsStatus,
    position,
    currentSpeedKmph,
    kmMarker,
    lastPingMs,
    vehicleId: vehicleIdRef.current,
    toggleGps,
    startGps,
    stopGps,
  };
}
