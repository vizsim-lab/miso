// ==== Geometrie-Helfer (ohne Turf) ====
// Reine Funktionen, auch im Web Worker nutzbar.

const EARTH_RADIUS_M = 6371008.8;
const WGS84_RADIUS_M = 6378137;
const RAD = Math.PI / 180;

/** Großkreis-Distanz in Metern. */
export function haversineM(lat1, lng1, lat2, lng2) {
  const dLat = (lat2 - lat1) * RAD;
  const dLng = (lng2 - lng1) * RAD;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Fläche eines Rings [[lng, lat], …] in m² mit Vorzeichen (sphärische Näherung wie geojson-area/Turf).
 */
function ringArea(ring) {
  const n = ring.length;
  if (n < 3) return 0;
  let area = 0;
  for (let i = 0; i < n; i++) {
    const p1 = ring[i];
    const p2 = ring[(i + 1) % n];
    const p3 = ring[(i + 2) % n];
    area += (p3[0] - p1[0]) * RAD * Math.sin(p2[1] * RAD);
  }
  return (area * WGS84_RADIUS_M * WGS84_RADIUS_M) / 2;
}

function polygonArea(rings) {
  if (!Array.isArray(rings) || !rings.length) return 0;
  let area = Math.abs(ringArea(rings[0]));
  for (let i = 1; i < rings.length; i++) area -= Math.abs(ringArea(rings[i]));
  return Math.max(0, area);
}

/** Fläche einer Polygon-/MultiPolygon-Geometrie (oder eines Features) in m². */
export function geometryAreaM2(input) {
  const geom = input?.type === 'Feature' ? input.geometry : input;
  if (!geom || !Array.isArray(geom.coordinates)) return 0;
  if (geom.type === 'Polygon') return polygonArea(geom.coordinates);
  if (geom.type === 'MultiPolygon') return geom.coordinates.reduce((sum, poly) => sum + polygonArea(poly), 0);
  return 0;
}
