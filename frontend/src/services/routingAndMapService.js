/**
 * Free, zero-API-key real-world map services:
 * - Nominatim (OpenStreetMap) destination search
 * - OSRM driving route polyline & ETA
 * - Overpass API real nearby Safe Stops (Fuel, Toll, Rest Areas, Hospitals)
 * - Pure-JS GeoHash-6 encoder matching backend/consensus/geohash.py
 */

const BASE32 = "0123456789bcdefghjkmnpqrstuvwxyz";
const BITS = [16, 8, 4, 2, 1];

export function encodeGeohash6(lat, lon, precision = 6) {
  let latInterval = [-90.0, 90.0];
  let lonInterval = [-180.0, 180.0];
  let geohash = "";
  let isEven = true;
  let bit = 0;
  let ch = 0;

  while (geohash.length < precision) {
    if (isEven) {
      const mid = (lonInterval[0] + lonInterval[1]) / 2;
      if (lon >= mid) {
        ch |= BITS[bit];
        lonInterval[0] = mid;
      } else {
        lonInterval[1] = mid;
      }
    } else {
      const mid = (latInterval[0] + latInterval[1]) / 2;
      if (lat >= mid) {
        ch |= BITS[bit];
        latInterval[0] = mid;
      } else {
        latInterval[1] = mid;
      }
    }
    isEven = !isEven;
    if (bit < 4) {
      bit += 1;
    } else {
      geohash += BASE32[ch];
      bit = 0;
      ch = 0;
    }
  }
  return geohash;
}

export const FREIGHT_DESTINATIONS = [
  {
    id: "dest-agra",
    name: "Agra Freight Terminal (Yamuna Expy)",
    subtitle: "Via Jewar · Mathura · 165 km",
    lat: 27.1767,
    lon: 78.0081,
    corridorId: "yamuna-expressway",
  },
  {
    id: "dest-lucknow",
    name: "Lucknow Transport Nagar (Agra-Lucknow Expy)",
    subtitle: "Via Firozabad · Saifai · 302 km",
    lat: 26.8467,
    lon: 80.9462,
    corridorId: "agra-lucknow",
  },
  {
    id: "dest-ambala",
    name: "Ambala Cantt Logistics Hub (NH-44)",
    subtitle: "Via Murthal · Panipat · 198 km",
    lat: 30.3782,
    lon: 76.7767,
    corridorId: "nh-44",
  },
  {
    id: "dest-noida",
    name: "Greater Noida Zero Point",
    subtitle: "Yamuna Expressway Northbound",
    lat: 28.4744,
    lon: 77.504,
    corridorId: "yamuna-expressway",
  },
];

export async function searchPlaces(query) {
  const q = String(query || "").trim();
  if (q.length < 2) return FREIGHT_DESTINATIONS;

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 4000);
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&countrycodes=in&limit=5&q=${encodeURIComponent(q)}`;
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) throw new Error("Nominatim unavailable");
    const items = await resp.json();
    if (!Array.isArray(items) || items.length === 0) {
      return FREIGHT_DESTINATIONS.filter((d) =>
        d.name.toLowerCase().includes(q.toLowerCase())
      );
    }
    return items.map((item, idx) => ({
      id: `nom-${item.place_id || idx}`,
      name: String(item.display_name || "").split(",")[0],
      subtitle: String(item.display_name || "")
        .split(",")
        .slice(1, 3)
        .join(",")
        .trim(),
      lat: Number(item.lat),
      lon: Number(item.lon),
      corridorId: "yamuna-expressway",
    }));
  } catch {
    return FREIGHT_DESTINATIONS.filter((d) =>
      `${d.name} ${d.subtitle}`.toLowerCase().includes(q.toLowerCase())
    );
  } finally {
    window.clearTimeout(timer);
  }
}

export async function fetchHighwayRoute(origin, destination) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 5000);
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${origin.lon},${origin.lat};${destination.lon},${destination.lat}?overview=full&geometries=geojson&steps=true`;
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) throw new Error("OSRM routing failed");
    const data = await resp.json();
    const route = data?.routes?.[0];
    if (!route?.geometry?.coordinates?.length) {
      throw new Error("No route returned");
    }

    const coords = route.geometry.coordinates;
    const distanceKm = Math.round((route.distance / 1000) * 10) / 10;
    const durationMin = Math.round(route.duration / 60);
    const steps = (route.legs?.[0]?.steps || []).slice(0, 5).map((s) => ({
      instruction: s.maneuver?.type
        ? `${s.maneuver.type} ${s.maneuver.modifier || ""}`.trim()
        : "Continue",
      road: s.name || "Expressway",
      distanceM: Math.round(s.distance || 0),
    }));

    // Sample up to 6 GeoHashes along the real route
    const sampleCount = Math.min(6, coords.length);
    const sampledGeohashes = [];
    for (let i = 0; i < sampleCount; i += 1) {
      const idx = Math.floor((i * (coords.length - 1)) / Math.max(1, sampleCount - 1));
      const [lon, lat] = coords[idx];
      const gh = encodeGeohash6(lat, lon);
      if (!sampledGeohashes.some((item) => item.geohash === gh)) {
        sampledGeohashes.push({ geohash: gh, lat, lon });
      }
    }

    return {
      source: "osrm",
      coordinates: coords,
      distanceKm,
      durationMin,
      steps,
      sampledGeohashes,
    };
  } catch {
    return {
      source: "fallback",
      coordinates: [
        [origin.lon, origin.lat],
        [destination.lon, destination.lat],
      ],
      distanceKm: null,
      durationMin: null,
      steps: [],
      sampledGeohashes: [
        {
          geohash: encodeGeohash6(origin.lat, origin.lon),
          lat: origin.lat,
          lon: origin.lon,
        },
      ],
    };
  } finally {
    window.clearTimeout(timer);
  }
}

async function nominatimBoundedSearch(queryText, viewbox, limit = 3) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 5000);
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&countrycodes=in&q=${encodeURIComponent(
      queryText
    )}&viewbox=${viewbox}&bounded=1&limit=${limit}`;
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) return [];
    const data = await resp.json();
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  } finally {
    window.clearTimeout(timer);
  }
}

export async function fetchNearbySafeStops(lat, lon, routeCoords = []) {
  // Build route viewbox (west,north,east,south) around the actual OSRM route
  let south = lat - 0.08;
  let north = lat + 0.08;
  let west = lon - 0.08;
  let east = lon + 0.08;

  if (Array.isArray(routeCoords) && routeCoords.length >= 2) {
    south = 90;
    north = -90;
    west = 180;
    east = -180;
    routeCoords.forEach(([ptLon, ptLat]) => {
      if (ptLat < south) south = ptLat;
      if (ptLat > north) north = ptLat;
      if (ptLon < west) west = ptLon;
      if (ptLon > east) east = ptLon;
    });
    const pad = 0.03;
    south -= pad;
    north += pad;
    west -= pad;
    east += pad;
  }

  const viewbox = `${west.toFixed(4)},${north.toFixed(4)},${east.toFixed(4)},${south.toFixed(4)}`;

  const [tolls, fuels, hospitals] = await Promise.all([
    nominatimBoundedSearch("toll plaza", viewbox, 2),
    nominatimBoundedSearch("fuel", viewbox, 3),
    nominatimBoundedSearch("hospital", viewbox, 2),
  ]);

  const rawItems = [
    ...tolls.map((item) => ({ ...item, _type: "TOLL" })),
    ...fuels.map((item) => ({ ...item, _type: "FUEL" })),
    ...hospitals.map((item) => ({ ...item, _type: "HOSPITAL" })),
  ];

  const seenNames = new Set();
  const stops = [];
  for (let idx = 0; idx < rawItems.length && stops.length < 6; idx += 1) {
    const item = rawItems[idx];
    const elLat = Number(item.lat);
    const elLon = Number(item.lon);
    if (Number.isNaN(elLat) || Number.isNaN(elLon)) continue;

    const cleanName =
      String(item.name || "").trim() ||
      String(item.display_name || "").split(",")[0].trim();
    if (!cleanName || seenNames.has(cleanName.toLowerCase())) continue;
    seenNames.add(cleanName.toLowerCase());

    const subtitleParts = String(item.display_name || "")
      .split(",")
      .slice(1, 3)
      .join(",")
      .trim();

    stops.push({
      id: `nom-stop-${item.place_id || idx}`,
      type: item._type,
      name: cleanName,
      detail: subtitleParts || "Live OpenStreetMap POI",
      lat: elLat,
      lon: elLon,
      source: "osm-nominatim",
    });
  }
  return stops;
}

/**
 * Dynamically discover real nearby cities/towns 15-120 km around ANY GPS location
 * (Madurai, Kerala, Chennai, UP, etc.) using Nominatim bounded search.
 */
export async function fetchNearbyHighwayDestinations(lat, lon) {
  const viewbox = `${(lon - 1.0).toFixed(3)},${(lat + 1.0).toFixed(3)},${(lon + 1.0).toFixed(3)},${(lat - 1.0).toFixed(3)}`;
  const places = await nominatimBoundedSearch("town", viewbox, 8);
  const results = [];
  const seen = new Set();

  for (let i = 0; i < places.length; i += 1) {
    const item = places[i];
    const name =
      String(item.name || "").trim() ||
      String(item.display_name || "").split(",")[0].trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    const pLat = Number(item.lat);
    const pLon = Number(item.lon);
    if (Number.isNaN(pLat) || Number.isNaN(pLon)) continue;

    const dLat = (pLat - lat) * 111;
    const dLon = (pLon - lon) * 111 * Math.cos((lat * Math.PI) / 180);
    const distKm = Math.round(Math.sqrt(dLat * dLat + dLon * dLon));
    if (distKm < 12) continue;
    seen.add(name.toLowerCase());

    results.push({
      id: `nom-dest-${item.place_id || i}`,
      name: `${name} Highway Corridor`,
      subtitle: `~${distKm} km from your GPS · Live OSM Route`,
      lat: pLat,
      lon: pLon,
      corridorId: "yamuna-expressway",
      distKm,
    });
  }

  results.sort((a, b) => a.distKm - b.distKm);
  return results.slice(0, 5);
}
