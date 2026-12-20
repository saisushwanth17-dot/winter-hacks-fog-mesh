import { useCallback, useEffect, useRef, useState } from "react";
import { CORRIDOR_CATALOG, haversineKm } from "../data/corridorRoutes";
import { sendTelemetry } from "../services/apiClient";
import { isSecureContextForSw } from "../services/serviceWorkerRegistration";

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

function isGeolocationAvailable() {
  return (
    typeof navigator !== "undefined" &&
    Boolean(navigator.geolocation) &&
    (typeof window === "undefined" || isSecureContextForSw(window))
  );
}

/**
 * Real-world browser Geolocation hook for truck/heavy-vehicle drivers.
 * Detects real permission state via Permissions API (without auto-prompting),
 * streams live speed & coordinates to POST /telemetry only when enabled
 * and gpsSharingEnabled is true.
 */
export function useDriverGps({
  corridorId,
  onTelemetryAccepted,
  gpsSharingEnabled = true,
  locationAccessMode = "while_using",
}) {
  const [gpsEnabled, setGpsEnabled] = useState(false);
  const [gpsStatus, setGpsStatus] = useState(() =>
    isGeolocationAvailable() ? "STANDBY" : "UNSUPPORTED"
  ); // STANDBY | ACQUIRING | LIVE | DENIED | UNAVAILABLE | UNSUPPORTED
  const [permissionState, setPermissionState] = useState(() =>
    isGeolocationAvailable() ? "prompt" : "unavailable"
  ); // granted | prompt | denied | unavailable
  const [position, setPosition] = useState(null);
  const [currentSpeedKmph, setCurrentSpeedKmph] = useState(null);
  const [kmMarker, setKmMarker] = useState(42.5);
  const [lastPingMs, setLastPingMs] = useState(null);
  const [locationError, setLocationError] = useState("");

  const vehicleIdRef = useRef(getOrCreateVehicleId());
  const prevPosRef = useRef(null);
  const prevSpeedRef = useRef(65);
  const lastSentAtRef = useRef(0);
  const onAcceptedRef = useRef(onTelemetryAccepted);
  const sharingEnabledRef = useRef(gpsSharingEnabled);
  const permissionStateRef = useRef(permissionState);

  useEffect(() => {
    onAcceptedRef.current = onTelemetryAccepted;
  }, [onTelemetryAccepted]);

  useEffect(() => {
    sharingEnabledRef.current = gpsSharingEnabled;
  }, [gpsSharingEnabled]);

  useEffect(() => {
    permissionStateRef.current = permissionState;
  }, [permissionState]);

  const stopGps = useCallback(() => {
    setGpsEnabled(false);
    setGpsStatus("STANDBY");
  }, []);

  const startGps = useCallback(() => {
    if (locationAccessMode === "off") {
      setGpsEnabled(false);
      setGpsStatus("STANDBY");
      return;
    }
    if (!isGeolocationAvailable()) {
      setGpsStatus("UNSUPPORTED");
      setPermissionState("unavailable");
      return;
    }
    setLocationError("");
    setGpsEnabled(true);
    setGpsStatus("ACQUIRING");
  }, [locationAccessMode]);

  /**
   * Explicit user-gesture location permission request.
   * Never fabricates coordinates and updates permissionState from browser response.
   */
  const requestLocationAccess = useCallback(() => {
    if (!isGeolocationAvailable()) {
      const insecure =
        typeof navigator !== "undefined" &&
        Boolean(navigator.geolocation) &&
        typeof window !== "undefined" &&
        !isSecureContextForSw(window);
      setPermissionState("unavailable");
      setGpsStatus("UNSUPPORTED");
      setLocationError(
        insecure
          ? "Open ZeroVis over a secure HTTPS connection to use location services."
          : "Location services are not supported in this browser."
      );
      return Promise.resolve({
        status: "unavailable",
        reason: insecure ? "insecure" : "unsupported",
      });
    }

    setLocationError("");
    setGpsStatus("ACQUIRING");

    return new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (geo) => {
          const nextPos = {
            lat: geo.coords.latitude,
            lon: geo.coords.longitude,
            accuracy: geo.coords.accuracy,
          };
          setPosition(nextPos);
          setPermissionState("granted");
          setGpsStatus("LIVE");
          setGpsEnabled(true);
          setLocationError("");
          resolve({ status: "granted", position: nextPos });
        },
        (err) => {
          if (err?.code === 1) {
            setPermissionState("denied");
            setGpsStatus("DENIED");
            setGpsEnabled(false);
            setLocationError(
              "Location access was denied. Enable it in your browser site settings and reload."
            );
            resolve({ status: "denied" });
            return;
          }
          setGpsStatus("UNAVAILABLE");
          const msg =
            err?.code === 3
              ? "Location request timed out. Try again with a clearer GPS signal."
              : "Location signal is currently unavailable.";
          setLocationError(msg);
          resolve({ status: "unavailable", reason: err?.code === 3 ? "timeout" : "signal" });
        },
        { enableHighAccuracy: true, timeout: 8000, maximumAge: 10000 }
      );
    });
  }, []);

  /**
   * Recheck real browser geolocation permission via the Permissions API
   * without triggering a repeated prompt when blocked.
   */
  const recheckPermission = useCallback(async () => {
    if (!isGeolocationAvailable()) {
      setPermissionState("unavailable");
      setGpsStatus("UNSUPPORTED");
      return { status: "unavailable" };
    }

    if (!navigator.permissions || typeof navigator.permissions.query !== "function") {
      return {
        status: permissionStateRef.current,
        unsupportedPermissionsApi: true,
      };
    }

    try {
      const status = await navigator.permissions.query({ name: "geolocation" });
      const state = status?.state;
      if (state === "granted") {
        setPermissionState("granted");
        setLocationError("");
        if (locationAccessMode !== "off") {
          setGpsEnabled(true);
          setGpsStatus((prev) => (prev === "LIVE" ? prev : "ACQUIRING"));
          navigator.geolocation.getCurrentPosition(
            (geo) => {
              setPosition({
                lat: geo.coords.latitude,
                lon: geo.coords.longitude,
                accuracy: geo.coords.accuracy,
              });
              setGpsStatus("LIVE");
              setLocationError("");
            },
            () => {
              setGpsStatus((prev) => (prev === "LIVE" ? prev : "UNAVAILABLE"));
            },
            { enableHighAccuracy: true, timeout: 8000, maximumAge: 10000 }
          );
        }
        return { status: "granted" };
      }

      if (state === "denied") {
        setPermissionState("denied");
        setGpsEnabled(false);
        setGpsStatus("DENIED");
        return { status: "denied" };
      }

      setPermissionState("prompt");
      setGpsStatus((prev) =>
        prev === "DENIED" || prev === "ACQUIRING" ? "STANDBY" : prev
      );
      return { status: "prompt" };
    } catch {
      return {
        status: permissionStateRef.current,
        unsupportedPermissionsApi: true,
      };
    }
  }, [locationAccessMode]);

  // Inspect real permission state via Permissions API without auto-prompting.
  // Only auto-start GPS when permission is already "granted" and mode is "while_using".
  useEffect(() => {
    if (!isGeolocationAvailable()) {
      return undefined;
    }
    if (!navigator.permissions || typeof navigator.permissions.query !== "function") {
      return undefined;
    }

    let active = true;
    let statusObj = null;

    const applyPermission = (state) => {
      if (!active) return;
      if (state === "granted") {
        setPermissionState("granted");
        setLocationError("");
        if (locationAccessMode === "while_using") {
          setGpsEnabled(true);
          setGpsStatus((prev) => (prev === "LIVE" ? prev : "ACQUIRING"));
        }
      } else if (state === "denied") {
        setPermissionState("denied");
        setGpsEnabled(false);
        setGpsStatus("DENIED");
      } else {
        setPermissionState("prompt");
        setGpsStatus((prev) => (prev === "LIVE" || prev === "ACQUIRING" ? "STANDBY" : prev));
      }
    };

    navigator.permissions
      .query({ name: "geolocation" })
      .then((status) => {
        if (!active) return;
        statusObj = status;
        applyPermission(status.state);
        status.onchange = () => {
          applyPermission(status.state);
        };
      })
      .catch(() => {
        // Keep current permission state gracefully if query is unsupported
      });

    return () => {
      active = false;
      if (statusObj) {
        statusObj.onchange = null;
      }
    };
  }, [locationAccessMode]);

  const toggleGps = useCallback(() => {
    if (gpsEnabled) {
      stopGps();
    } else {
      startGps();
    }
  }, [gpsEnabled, startGps, stopGps]);

  useEffect(() => {
    if (!gpsEnabled || locationAccessMode === "off") return undefined;
    if (!isGeolocationAvailable()) {
      return undefined;
    }

    const corridor =
      CORRIDOR_CATALOG[corridorId] || CORRIDOR_CATALOG["yamuna-expressway"];

    const watchId = navigator.geolocation.watchPosition(
      (geo) => {
        const nowMs = Date.now();
        const { latitude, longitude, speed, accuracy } = geo.coords;
        setPermissionState("granted");
        setGpsStatus("LIVE");
        setLocationError("");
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
        const estimatedKm =
          Math.round(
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
          sharingEnabledRef.current &&
          (suddenDrop || nowMs - lastSentAtRef.current >= TELEMETRY_INTERVAL_MS);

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
          setPermissionState("denied");
          setGpsStatus("DENIED");
          setGpsEnabled(false);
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
      navigator.geolocation?.clearWatch?.(watchId);
    };
  }, [gpsEnabled, corridorId, locationAccessMode]);

  const effectiveGpsEnabled = locationAccessMode !== "off" && gpsEnabled;
  const effectiveGpsStatus = locationAccessMode === "off" ? "STANDBY" : gpsStatus;

  return {
    gpsEnabled: effectiveGpsEnabled,
    gpsStatus: effectiveGpsStatus,
    permissionState,
    locationError,
    position,
    currentSpeedKmph,
    kmMarker,
    lastPingMs,
    vehicleId: vehicleIdRef.current,
    toggleGps,
    startGps,
    stopGps,
    requestLocationAccess,
    recheckPermission,
  };
}
