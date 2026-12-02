// Reproduzierbare Testdaten: GraphHopper-ähnliche Isochronen (verschachtelte Buckets, gezackt,
// mit Löchern) und ÖPNV-Haltestellen mit Reisezeiten wie bei Transitous/MOTIS.

export function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const M_PER_DEG_LAT = 111320;

/** [lng, lat] um dxM/dyM Meter verschieben. */
export function offset([lng, lat], dxM, dyM) {
  return [lng + dxM / (M_PER_DEG_LAT * Math.cos(lat * Math.PI / 180)), lat + dyM / M_PER_DEG_LAT];
}

function circleRing(center, radiusM, n, clockwise = false) {
  const ring = [];
  for (let i = 0; i < n; i++) {
    const a = (clockwise ? -1 : 1) * (i / n) * 2 * Math.PI;
    ring.push(offset(center, radiusM * Math.cos(a), radiusM * Math.sin(a)));
  }
  ring.push(ring[0]);
  return ring;
}

/**
 * GraphHopper-ähnliche Isochrone: `buckets` kumulative Polygone, äußerer Radius rMaxM.
 * @param {[number, number]} center - [lng, lat]
 */
export function ghLikeIsochrone(center, { buckets = 6, rMaxM = 5500, seed = 1, timeLimitSec = 1800 } = {}) {
  const r = rng(seed);
  const ph = [r() * 6.28, r() * 6.28, r() * 6.28, r() * 6.28];
  const f = (a) => 1 + 0.18 * Math.sin(3 * a + ph[0]) + 0.10 * Math.sin(11 * a + ph[1]) + 0.06 * Math.sin(29 * a + ph[2]) + 0.03 * Math.sin(67 * a + ph[3]);
  const holeCenters = [0, 1, 2].map(() => {
    const a = r() * 6.28;
    return offset(center, 1900 * Math.cos(a), 1900 * Math.sin(a));
  });
  const features = [];
  for (let b = 0; b < buckets; b++) {
    const Rb = rMaxM * (b + 1) / buckets;
    const n = 300 + 250 * b;
    const outer = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * 2 * Math.PI;
      const jitter = 1 + 0.015 * (r() - 0.5);
      const rad = Rb * f(a) * jitter;
      outer.push(offset(center, rad * Math.cos(a), rad * Math.sin(a)));
    }
    outer.push(outer[0]);
    const rings = [outer];
    if (b >= 3) holeCenters.forEach((hc) => rings.push(circleRing(hc, 280, 24, true)));
    features.push({ type: 'Feature', properties: { bucket: b }, geometry: { type: 'Polygon', coordinates: rings } });
  }
  return { center: [center[1], center[0]], polygons: features, time_limit: timeLimitSec, buckets };
}

/** Erreichbare Haltestellen mit Reisezeit in Sekunden (Minutenauflösung wie MOTIS) und k (Verbindungen). */
export function transitStops(center, { n = 1600, maxRadiusM = 16000, seed = 7, maxMin = 30 } = {}) {
  const r = rng(seed);
  const pts = [];
  // nur zu Fuß erreicht (k = 0)
  for (let i = 0; i < 40; i++) {
    const d = 1100 * Math.sqrt(r());
    const a = r() * 6.28;
    pts.push({ coord: offset(center, d * Math.cos(a), d * Math.sin(a)), tSec: Math.max(1, Math.round(d / 1.4 / 60)) * 60, k: 0 });
  }
  while (pts.length < n) {
    const d = maxRadiusM * Math.pow(r(), 0.75);
    const a = r() * 6.28;
    const min = Math.round(4 + (d / 1000) * (60 / 28) + r() * 8);
    if (min > maxMin) continue;
    pts.push({ coord: offset(center, d * Math.cos(a), d * Math.sin(a)), tSec: min * 60, k: 1 + Math.floor(r() * 3) });
  }
  return pts;
}
