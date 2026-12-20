/**
 * ZeroVis Canonical Settings & Safety Centre Store.
 * Persists user-facing preferences locally (localStorage) with safe validation,
 * notification filtering helpers, and graceful fallback when storage is unavailable.
 */

export const SETTINGS_STORAGE_KEY = "zerovis.settings.v1";

export const VEHICLE_TYPES = [
  { id: "heavy_truck", label: "Heavy Truck / Tractor-Trailer" },
  { id: "bus", label: "Coach / Passenger Bus" },
  { id: "van", label: "Delivery Van / Light Commercial" },
  { id: "suv", label: "SUV / Utility Vehicle" },
  { id: "sedan", label: "Sedan / Hatchback" },
  { id: "other", label: "Other Vehicle" },
];

export const EMERGENCY_TRIGGERS = [
  { id: "pileup", label: "Pile-up or severe accident alert" },
  { id: "fog", label: "Dense black-fog or low-visibility warning" },
  { id: "stoppedVehicle", label: "Stopped vehicle hazard ahead" },
  { id: "roadBlockage", label: "Major road blockage or diversion" },
];

export const NOTIFICATION_CATEGORIES = Object.freeze([
  {
    id: "fog",
    key: "fogAlerts",
    label: "Fog & low-visibility alerts",
    description: "Warnings when patchy or dense fog reduces sightlines along your route.",
  },
  {
    id: "pileup",
    key: "pileupAlerts",
    label: "Accident & pile-up risk alerts",
    description: "High-priority alerts for sudden multi-vehicle braking or collision risk.",
  },
  {
    id: "stoppedVehicle",
    key: "stoppedVehicleAlerts",
    label: "Stopped vehicle warnings",
    description: "Advisories for confirmed stationary vehicles on expressway lanes.",
  },
  {
    id: "roadBlockage",
    key: "roadBlockageAlerts",
    label: "Road blockage alerts",
    description: "Notices about major lane closures, debris, or forced diversions.",
  },
  {
    id: "highwayHazard",
    key: "highwayHazardAlerts",
    label: "Highway hazard alerts",
    description: "General roadway safety advisories including weather or surface hazards.",
  },
  {
    id: "routeSafety",
    key: "routeSafetyAlerts",
    label: "Route-related safety alerts",
    description: "Safety updates about safe lay-bys, toll delays, and reroute suggestions.",
  },
]);

export const SEVERITY_LEVELS = Object.freeze([
  {
    id: "CRITICAL",
    label: "Critical only",
    description: "Only urgent collision and pile-up risk warnings.",
    rank: 3,
  },
  {
    id: "HIGH_AND_CRITICAL",
    label: "High and critical",
    description: "Severe low-visibility, road blockage, and critical collision alerts.",
    rank: 2,
  },
  {
    id: "ALL",
    label: "All alerts",
    description: "Includes patchy fog, stopped vehicles, highway hazards, and route advisories.",
    rank: 1,
  },
]);

export const DEFAULT_NOTIFICATION_SETTINGS = Object.freeze({
  masterEnabled: true,
  fogAlerts: true,
  pileupAlerts: true,
  stoppedVehicleAlerts: true,
  roadBlockageAlerts: true,
  highwayHazardAlerts: true,
  routeSafetyAlerts: true,
  soundEnabled: true,
  severityThreshold: "ALL",
  corridorId: "yamuna-expressway",
  quietModeEnabled: false,
  quietStart: "22:00",
  quietEnd: "06:00",
});

export const DEFAULT_SETTINGS = Object.freeze({
  notifications: DEFAULT_NOTIFICATION_SETTINGS,
  emergencyContacts: {
    primary: null,
    secondary: null,
    consentAccepted: false,
  },
  profile: {
    driverName: "",
    vehicleType: "heavy_truck",
    registration: "",
    lengthMeters: "",
    widthMeters: "",
    heightMeters: "",
  },
  assistance: {
    voiceGuidance: true,
    language: "EN",
    volume: 0.85,
    repeatCritical: true,
    announcementStyle: "concise",
  },
  privacy: {
    gpsSharingEnabled: true,
    locationAccessMode: "while_using",
  },
  app: {
    theme: "dark",
    distanceUnit: "km",
    temperatureUnit: "C",
    reducedMotion: "system",
  },
});

function cloneDefaults() {
  return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
}

function clampVolume(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return DEFAULT_SETTINGS.assistance.volume;
  return Math.max(0, Math.min(1, num));
}

function normalizeSeverityThreshold(value) {
  if (value === "CRITICAL" || value === "PILEUP_RISK") return "CRITICAL";
  if (value === "HIGH_AND_CRITICAL" || value === "HIGH") return "HIGH_AND_CRITICAL";
  if (value === "ALL" || value === "PATCHY_FOG") return "ALL";
  return DEFAULT_NOTIFICATION_SETTINGS.severityThreshold;
}

function normalizeTimeHHMM(value, fallback) {
  const str = String(value || "").trim();
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(str) ? str : fallback;
}

function sanitizeContact(raw) {
  if (!raw || typeof raw !== "object") return null;
  const name = String(raw.name || "").trim().slice(0, 80);
  const phone = String(raw.phone || "").trim().slice(0, 28);
  if (!name && !phone) return null;
  const t = raw.triggers && typeof raw.triggers === "object" ? raw.triggers : {};
  return {
    name,
    phone,
    triggers: {
      pileup: t.pileup !== false,
      fog: Boolean(t.fog),
      stoppedVehicle: Boolean(t.stoppedVehicle),
      roadBlockage: t.roadBlockage !== false,
    },
  };
}

export function normalizeSettings(raw) {
  const base = cloneDefaults();
  if (!raw || typeof raw !== "object") return base;

  const n = raw.notifications && typeof raw.notifications === "object" ? raw.notifications : {};
  const ec =
    raw.emergencyContacts && typeof raw.emergencyContacts === "object"
      ? raw.emergencyContacts
      : {};
  const p = raw.profile && typeof raw.profile === "object" ? raw.profile : {};
  const a = raw.assistance && typeof raw.assistance === "object" ? raw.assistance : {};
  const pr = raw.privacy && typeof raw.privacy === "object" ? raw.privacy : {};
  const app = raw.app && typeof raw.app === "object" ? raw.app : {};

  return {
    notifications: {
      masterEnabled: n.masterEnabled !== false,
      fogAlerts: n.fogAlerts !== false,
      pileupAlerts: n.pileupAlerts !== false,
      stoppedVehicleAlerts: n.stoppedVehicleAlerts !== false,
      roadBlockageAlerts: n.roadBlockageAlerts !== false,
      highwayHazardAlerts: n.highwayHazardAlerts !== false,
      routeSafetyAlerts: n.routeSafetyAlerts !== false,
      soundEnabled: n.soundEnabled !== false,
      severityThreshold: normalizeSeverityThreshold(n.severityThreshold),
      corridorId:
        typeof n.corridorId === "string" && n.corridorId.trim()
          ? n.corridorId.trim()
          : base.notifications.corridorId,
      quietModeEnabled: Boolean(n.quietModeEnabled),
      quietStart: normalizeTimeHHMM(n.quietStart, base.notifications.quietStart),
      quietEnd: normalizeTimeHHMM(n.quietEnd, base.notifications.quietEnd),
    },
    emergencyContacts: {
      primary: sanitizeContact(ec.primary),
      secondary: sanitizeContact(ec.secondary),
      consentAccepted: Boolean(ec.consentAccepted),
    },
    profile: {
      driverName: String(p.driverName || "").slice(0, 80),
      vehicleType: VEHICLE_TYPES.some((v) => v.id === p.vehicleType)
        ? p.vehicleType
        : base.profile.vehicleType,
      registration: String(p.registration || "").slice(0, 24),
      lengthMeters: String(p.lengthMeters ?? "").slice(0, 8),
      widthMeters: String(p.widthMeters ?? "").slice(0, 8),
      heightMeters: String(p.heightMeters ?? "").slice(0, 8),
    },
    assistance: {
      voiceGuidance: a.voiceGuidance !== false,
      language: a.language === "HI" ? "HI" : "EN",
      volume: clampVolume(a.volume),
      repeatCritical: a.repeatCritical !== false,
      announcementStyle: a.announcementStyle === "detailed" ? "detailed" : "concise",
    },
    privacy: {
      gpsSharingEnabled: pr.gpsSharingEnabled !== false,
      locationAccessMode: ["while_using", "ask", "off"].includes(pr.locationAccessMode)
        ? pr.locationAccessMode
        : "while_using",
    },
    app: {
      theme: app.theme === "light" ? "light" : "dark",
      distanceUnit: app.distanceUnit === "mi" ? "mi" : "km",
      temperatureUnit: app.temperatureUnit === "F" ? "F" : "C",
      reducedMotion: ["system", "reduce", "normal"].includes(app.reducedMotion)
        ? app.reducedMotion
        : "system",
    },
  };
}

export function loadSettings(
  storage = typeof localStorage !== "undefined" ? localStorage : null
) {
  if (!storage) return cloneDefaults();
  try {
    const raw = storage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return cloneDefaults();
    return normalizeSettings(JSON.parse(raw));
  } catch {
    return cloneDefaults();
  }
}

export function saveSettings(
  settings,
  storage = typeof localStorage !== "undefined" ? localStorage : null
) {
  const normalized = normalizeSettings(settings);
  if (!storage) return normalized;
  try {
    storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore quota or private-mode security errors
  }
  return normalized;
}

export function resetSettingsStorage(
  storage = typeof localStorage !== "undefined" ? localStorage : null
) {
  const defaults = cloneDefaults();
  if (storage) {
    try {
      storage.removeItem(SETTINGS_STORAGE_KEY);
    } catch {
      // Ignore storage access errors
    }
  }
  return defaults;
}

export function getSeverityRank(severity) {
  const normalized = String(severity || "").toUpperCase();
  if (normalized === "PILEUP_RISK" || normalized === "CRITICAL") return 3;
  if (
    normalized === "HIGH" ||
    normalized === "HIGH_AND_CRITICAL" ||
    normalized === "DENSE_FOG" ||
    normalized === "ROAD_BLOCKAGE"
  ) {
    return 2;
  }
  return 1;
}

export function getThresholdRank(threshold) {
  const normalized = normalizeSeverityThreshold(threshold);
  const found = SEVERITY_LEVELS.find((lvl) => lvl.id === normalized);
  return found ? found.rank : 1;
}

export function isInQuietHours(nowDate = new Date(), startHHMM = "22:00", endHHMM = "06:00") {
  const parseMinutes = (hhmm) => {
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm || ""));
    if (!match) return null;
    return Number(match[1]) * 60 + Number(match[2]);
  };
  const start = parseMinutes(startHHMM);
  const end = parseMinutes(endHHMM);
  if (start === null || end === null || start === end) return false;

  const current = nowDate.getHours() * 60 + nowDate.getMinutes();
  if (start < end) {
    return current >= start && current < end;
  }
  // Overnight quiet window (e.g., 22:00 -> 06:00)
  return current >= start || current < end;
}

/**
 * Single decision helper enforcing master toggle, category toggles,
 * severity threshold, and quiet mode for optional browser notifications.
 * Never used to suppress in-app safety warnings or HUD speed guidance.
 */
export function shouldDeliverNotification({
  notifications,
  category = "fog",
  severity = "PATCHY_FOG",
  nowDate = new Date(),
}) {
  const prefs = notifications || DEFAULT_NOTIFICATION_SETTINGS;
  if (!prefs.masterEnabled) {
    return { allowed: false, reason: "MASTER_DISABLED" };
  }

  const catDef = NOTIFICATION_CATEGORIES.find((c) => c.id === category);
  if (catDef && prefs[catDef.key] === false) {
    return { allowed: false, reason: "CATEGORY_DISABLED" };
  }

  const sevRank = getSeverityRank(severity);
  const minRank = getThresholdRank(prefs.severityThreshold);
  if (sevRank < minRank) {
    return { allowed: false, reason: "BELOW_THRESHOLD" };
  }

  // Critical alerts always bypass quiet mode
  if (
    prefs.quietModeEnabled &&
    sevRank < 3 &&
    isInQuietHours(nowDate, prefs.quietStart, prefs.quietEnd)
  ) {
    return { allowed: false, reason: "QUIET_MODE" };
  }

  return { allowed: true, reason: null };
}

export function getCategoryLabel(categoryId) {
  const match = NOTIFICATION_CATEGORIES.find((c) => c.id === categoryId);
  return match ? match.label : "Highway safety alert";
}

export function getSeverityBadgeLabel(severity) {
  const rank = getSeverityRank(severity);
  if (rank >= 3) return "CRITICAL";
  if (rank === 2) return "HIGH";
  return "ADVISORY";
}

export function validatePhoneNumber(raw) {
  const cleaned = String(raw || "").trim();
  if (!cleaned) {
    return { valid: false, normalized: "", error: "Enter a phone number." };
  }
  if (!/^\+?[\d\s\-()]+$/.test(cleaned)) {
    return {
      valid: false,
      normalized: cleaned,
      error: "Phone number can only include digits, spaces, +, -, and parentheses.",
    };
  }
  const digitsOnly = cleaned.replace(/\D/g, "");
  if (digitsOnly.length < 10 || digitsOnly.length > 15) {
    return {
      valid: false,
      normalized: cleaned,
      error: "Enter a valid 10 to 15 digit phone number.",
    };
  }
  return { valid: true, normalized: cleaned, error: "" };
}

export function formatDistance(km, unit = "km") {
  const val = Number(km);
  if (!Number.isFinite(val)) return `-- ${unit}`;
  if (unit === "mi") return `${(val * 0.621371).toFixed(1)} mi`;
  return `${Math.round(val * 10) / 10} km`;
}

export function formatTemperature(celsius, unit = "C") {
  const val = Number(celsius);
  if (!Number.isFinite(val)) return `-- °${unit}`;
  if (unit === "F") return `${Math.round((val * 9) / 5 + 32)} °F`;
  return `${Math.round(val * 10) / 10} °C`;
}

export function getVehicleDimensionHint(vehicleType) {
  return ["heavy_truck", "bus", "van"].includes(vehicleType);
}
