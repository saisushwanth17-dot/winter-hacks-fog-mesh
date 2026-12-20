/**
 * Real-world North Indian Expressway Corridor metadata, waypoints, and heavy-vehicle safe havens.
 */

export const CORRIDOR_CATALOG = {
  "yamuna-expressway": {
    id: "yamuna-expressway",
    name: "Yamuna Expressway",
    subtitle: "Greater Noida -> Agra",
    totalKm: 165,
    origin: { lat: 28.4744, lon: 77.504 },
    defaultCenter: { lat: 28.2145, lon: 77.5621 },
    waypoints: [
      { km: 0, label: "Zero Point, Greater Noida", lat: 28.4744, lon: 77.504 },
      { km: 38, label: "Jewar Toll Plaza", lat: 28.1456, lon: 77.5582 },
      { km: 42.5, label: "Sector B · Fog Pocket KM 42", lat: 28.2145, lon: 77.5621 },
      { km: 96, label: "Mathura Truck Lay-by", lat: 27.5812, lon: 77.6941 },
      { km: 165, label: "Agra Ring Road", lat: 27.1767, lon: 78.0081 },
    ],
    safeHavens: [
      { id: "ye-toll-1", type: "TOLL", name: "Jewar Toll Plaza Lay-by", km: 38.0, detail: "Wide 8-lane bay · Floodlights & Patrol" },
      { id: "ye-fuel-1", type: "FUEL", name: "KM 48 Highway Dhaba & Diesel", km: 48.2, detail: "Heavy truck parking · Hot tea & rest" },
      { id: "ye-layby-1", type: "LAYBY", name: "Tappal Emergency Truck Bay", km: 56.5, detail: "Dedicated 40-truck fog shelter" },
      { id: "ye-hosp-1", type: "HOSPITAL", name: "Kailash Trauma Aid Post", km: 44.0, detail: "24x7 Expressway Ambulance" },
    ],
  },
  "agra-lucknow": {
    id: "agra-lucknow",
    name: "Agra-Lucknow Expressway",
    subtitle: "Agra -> Etawah -> Lucknow",
    totalKm: 302,
    origin: { lat: 27.1767, lon: 78.0081 },
    defaultCenter: { lat: 27.0812, lon: 78.642 },
    waypoints: [
      { km: 0, label: "Etmaudpur Interchange, Agra", lat: 27.1767, lon: 78.0081 },
      { km: 64, label: "Firozabad Fog Zone", lat: 27.0812, lon: 78.642 },
      { km: 145, label: "Saifai Airstrip Lay-by", lat: 26.961, lon: 78.963 },
      { km: 302, label: "Mohan Road, Lucknow", lat: 26.8467, lon: 80.9462 },
    ],
    safeHavens: [
      { id: "al-toll-1", type: "TOLL", name: "Firozabad Toll Plaza", km: 58.0, detail: "Heavy-vehicle fog holding area" },
      { id: "al-fuel-1", type: "FUEL", name: "Karhal Wayside Amenity", km: 89.0, detail: "Diesel, Tyre check & Rest" },
      { id: "al-layby-1", type: "LAYBY", name: "Saifai Heavy Lay-by", km: 145.0, detail: "30+ truck capacity" },
      { id: "al-hosp-1", type: "HOSPITAL", name: "UPEIDA Trauma Response", km: 72.0, detail: "Emergency patrol unit" },
    ],
  },
  "nh-44": {
    id: "nh-44",
    name: "NH-44 Grand Trunk",
    subtitle: "Delhi -> Panipat -> Ambala",
    totalKm: 198,
    origin: { lat: 28.7041, lon: 77.1025 },
    defaultCenter: { lat: 29.1042, lon: 77.0185 },
    waypoints: [
      { km: 0, label: "Singhu Border, Delhi", lat: 28.8471, lon: 77.1292 },
      { km: 45, label: "Murthal Fog Corridor", lat: 29.0269, lon: 77.0716 },
      { km: 86, label: "Panipat Elevated Flyover", lat: 29.3909, lon: 76.9635 },
      { km: 198, label: "Ambala Cantt Junction", lat: 30.3782, lon: 76.7767 },
    ],
    safeHavens: [
      { id: "nh-fuel-1", type: "FUEL", name: "Murthal Truck Plaza & Dhaba", km: 46.0, detail: "24x7 heavy-vehicle parking" },
      { id: "nh-toll-1", type: "TOLL", name: "Panipat Toll Holding Bay", km: 84.0, detail: "NHAI Fog Patrol Station" },
      { id: "nh-layby-1", type: "LAYBY", name: "Karnal Highway Lay-by", km: 124.0, detail: "Wide shoulder bay" },
      { id: "nh-hosp-1", type: "HOSPITAL", name: "Panipat Civil Trauma", km: 88.5, detail: "Emergency highway care" },
    ],
  },
  "nh-48-chennai": {
    id: "nh-48-chennai",
    name: "NH-48 / Chennai Freight Corridor",
    subtitle: "Anna Nagar -> Sriperumbudur -> Vellore",
    totalKm: 138,
    origin: { lat: 13.085, lon: 80.2101 },
    defaultCenter: { lat: 13.0418, lon: 80.0689 },
    waypoints: [
      { km: 0, label: "Anna Nagar / Koyambedu", lat: 13.085, lon: 80.2101 },
      { km: 22, label: "Poonamallee Bypass", lat: 13.0473, lon: 80.0945 },
      { km: 42, label: "Sriperumbudur Industrial Hub", lat: 12.9675, lon: 79.9419 },
      { km: 138, label: "Vellore Freight Yard", lat: 12.9165, lon: 79.1325 },
    ],
    safeHavens: [
      { id: "ch-toll-1", type: "TOLL", name: "Sriperumbudur Toll Plaza", km: 38.0, detail: "Wide heavy-truck bay & patrol" },
      { id: "ch-fuel-1", type: "FUEL", name: "Poonamallee Highway Diesel", km: 21.5, detail: "24x7 truck fueling & rest" },
      { id: "ch-layby-1", type: "LAYBY", name: "ORR Logistics Lay-by", km: 28.0, detail: "Dedicated container parking" },
      { id: "ch-hosp-1", type: "HOSPITAL", name: "Saveetha Trauma Care", km: 31.2, detail: "24x7 NH-48 Emergency" },
    ],
  },
};

export function getRegionalDestinations(lat, lon) {
  // South India / Chennai region
  if (typeof lat === "number" && lat < 16.5) {
    return [
      {
        id: "dest-sriperumbudur",
        name: "Sriperumbudur Industrial Corridor (NH-48)",
        subtitle: "42 km · Heavy Freight & Auto Hub",
        lat: 12.9675,
        lon: 79.9419,
        corridorId: "nh-48-chennai",
      },
      {
        id: "dest-ennore",
        name: "Ennore / Kamarajar Port Terminal (NH-16)",
        subtitle: "28 km · Container & Port Highway",
        lat: 13.2611,
        lon: 80.3266,
        corridorId: "nh-48-chennai",
      },
      {
        id: "dest-oragadam",
        name: "Oragadam Logistics Park (ORR)",
        subtitle: "48 km · Chennai Outer Ring Road",
        lat: 12.8358,
        lon: 79.9517,
        corridorId: "nh-48-chennai",
      },
      {
        id: "dest-chengalpattu",
        name: "Chengalpattu Freight Bypass (NH-32)",
        subtitle: "58 km · Southbound GST Highway",
        lat: 12.6921,
        lon: 79.976,
        corridorId: "nh-48-chennai",
      },
    ];
  }
  return null;
}

export function haversineKm(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const r = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * r * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Snap stops onto the closest point on the OSRM route polyline and sort them
 * in exact travel order (routeFraction 0.12 .. 0.88) so the arrow stops right at each pin.
 */
export function snapStopsToRoute(stops, routeCoords) {
  if (!Array.isArray(stops) || stops.length === 0) return [];
  if (!Array.isArray(routeCoords) || routeCoords.length < 2) {
    return stops.map((s, idx) => ({
      ...s,
      routeFraction: (idx + 1) / (stops.length + 1),
    }));
  }

  const maxIdx = routeCoords.length - 1;
  const snapped = stops.slice(0, 5).map((stop, idx) => {
    let bestIdx = Math.min(
      maxIdx - 1,
      Math.max(1, Math.round(((idx + 1) / (stops.length + 1)) * maxIdx))
    );

    if (typeof stop.lat === "number" && typeof stop.lon === "number") {
      let bestDist = Infinity;
      for (let i = 1; i < maxIdx; i += 1) {
        const [lon, lat] = routeCoords[i];
        const d = (lat - stop.lat) ** 2 + (lon - stop.lon) ** 2;
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
    }

    const pt = routeCoords[bestIdx];
    const frac = Math.max(0.12, Math.min(0.88, bestIdx / maxIdx));
    return {
      ...stop,
      lon: pt[0],
      lat: pt[1],
      routeFraction: frac,
    };
  });

  // Sort in travel order and de-collide stops that snapped too close together
  snapped.sort((a, b) => a.routeFraction - b.routeFraction);
  for (let i = 1; i < snapped.length; i += 1) {
    if (snapped[i].routeFraction - snapped[i - 1].routeFraction < 0.14) {
      const shifted = Math.min(0.88, snapped[i - 1].routeFraction + 0.14);
      const pt = routeCoords[Math.min(maxIdx, Math.round(shifted * maxIdx))];
      snapped[i] = { ...snapped[i], routeFraction: shifted, lon: pt[0], lat: pt[1] };
    }
  }
  return snapped;
}

/**
 * Official YEIDA / NHAI / MoRTH winter fog guidelines & laden HMV air-brake stopping physics.
 */
export const HMV_FOG_GUIDELINES = {
  CLEAR: {
    safeSpeedKmph: 60,
    stoppingDistanceM: 90,
    speedAction: "Hold ≤ 60 km/h (HMV Winter Cap)",
    lightAction: "Low-beam + clean reflective tapes",
    ruleSource: "YEIDA / NHAI Winter HMV Speed Cap (60 km/h)",
  },
  PATCHY_FOG: {
    safeSpeedKmph: 45,
    stoppingDistanceM: 50,
    speedAction: "Slow to 45 km/h · No overtaking",
    lightAction: "Low-beam + Fog lamps ON (No high beam)",
    ruleSource: "MoRTH Fog Advisory · Air-brake wet distance ~50 m",
  },
  PILEUP_RISK: {
    safeSpeedKmph: 25,
    stoppingDistanceM: 25,
    speedAction: "BRAKE TO 25 km/h · Exit to lay-by",
    lightAction: "Hazard + Fog lamps ON · Never park on lane",
    ruleSource: "MoRTH Dense Fog Protocol · Sightline ≤ 25 m",
  },
};
