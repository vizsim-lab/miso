// ==== Isochronen → Features für die Karte ====
// Einfarbig (optional pro Startpunkt): innen kräftig, nach außen abnehmende Intensität.
// Reine Funktionen: Farbe, Deckkraft und Reihenfolge stehen in den Feature-Properties, gezeichnet
// wird in map-view.js über eine gemeinsame Quelle.

import { CONFIG } from '../../core/config.js';
import { geometryAreaM2 } from '../../shared/core/geo.js';
import { populationLine } from '../population/population-format.js';
import { getTimeBucketLabel } from './time-labels.js';

function hexToRgb(hex) {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || '');
  return m ? { r: parseInt(m[1], 16), g: parseInt(m[2], 16), b: parseInt(m[3], 16) } : null;
}

/**
 * Gibt für einen Bucket Fill-Farbe und Opacity zurück. baseRgb = Hauptfarbe (innen), sonst Default-Blau.
 */
function getBucketStyle(bucket, buckets, baseRgb) {
  const rgb = baseRgb || hexToRgb(CONFIG.DEFAULT_ISOCHRONE_COLOR);
  if (!rgb) return { fillColor: CONFIG.DEFAULT_ISOCHRONE_COLOR, lineColor: '#4f80ff', fillOpacity: 0.5, strokeOpacity: 0.9 };
  const n = Math.max(1, buckets);
  const t = n === 1 ? 1 : 1 - bucket / (n - 1); // 1 innen, 0 außen
  const tClamped = Math.max(0, Math.min(1, t));
  // Opacity: außen deutlich schwächer, innen kräftiger (Exponent > 1 drückt kleine Werte nach unten)
  const tOpacity = Math.pow(tClamped, 1.5);
  const fillColor = `rgb(${rgb.r},${rgb.g},${rgb.b})`;
  const lineColor = `rgb(${Math.max(0, rgb.r - 24)},${Math.max(0, rgb.g - 32)},${Math.max(0, rgb.b - 42)})`;
  return { fillColor, lineColor, fillOpacity: 0.08 + 0.35 * tOpacity, strokeOpacity: 0.55 + 0.40 * tOpacity };
}

const isFiniteCoord = (pt) => Array.isArray(pt) && pt.length >= 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1]);

function cleanRing(ring) {
  const pts = (Array.isArray(ring) ? ring : []).filter(isFiniteCoord).map(pt => [Number(pt[0]), Number(pt[1])]);
  if (pts.length < 3) return null;
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) pts.push([first[0], first[1]]);
  return pts.length >= 4 ? pts : null;
}

function cleanPolygon(rings) {
  const out = (Array.isArray(rings) ? rings : []).map(cleanRing).filter(Boolean);
  return out.length ? out : null;
}

export const IsochroneRenderer = {
  /** Nur gültige, geschlossene Ringe behalten (GeoJSON aus Servern ist nicht immer sauber). */
  sanitizeGeometry(geom) {
    if (!geom || !Array.isArray(geom.coordinates)) return null;
    if (geom.type === 'Polygon') {
      const rings = cleanPolygon(geom.coordinates);
      return rings ? { type: 'Polygon', coordinates: rings } : null;
    }
    if (geom.type === 'MultiPolygon') {
      const polys = geom.coordinates.map(cleanPolygon).filter(Boolean);
      return polys.length ? { type: 'MultiPolygon', coordinates: polys } : null;
    }
    return null;
  },

  /**
   * Features einer Isochrone (ein Feature pro Bucket, kumulativ). Innere Buckets liegen oben
   * (höherer sortKey), der Tooltip nennt das Zeitintervall.
   * @param {Object} result - { polygons, time_limit, buckets, color? }
   * @param {{ key: string|number, color?: string, population?: number[] }} opts - key = 'current' oder
   *   Isochronen-ID; population = Einwohner je Bucket (kumuliert)
   * @returns {Object[]}
   */
  toFeatures(result, { key, color, population = null } = {}) {
    const polygons = Array.isArray(result?.polygons) ? result.polygons : [];
    const buckets = Number(result?.buckets) || polygons.length || 1;
    const baseRgb = hexToRgb(color || result?.color);
    const rows = polygons.map((p) => {
      const bucket = Number(p?.properties?.bucket ?? p?.bucket);
      return { bucket: Number.isFinite(bucket) ? bucket : null, geom: this.sanitizeGeometry(p?.geometry || p) };
    }).filter(r => r.geom);
    // Ohne Bucket-Angabe: größere Fläche = äußerer Bucket
    if (rows.some(r => r.bucket == null)) {
      [...rows].sort((a, b) => geometryAreaM2(a.geom) - geometryAreaM2(b.geom))
        .forEach((r, i) => { if (r.bucket == null) r.bucket = i; });
    }
    return rows.map(({ geom, bucket }) => {
      const style = getBucketStyle(bucket, buckets, baseRgb);
      return {
        type: 'Feature',
        geometry: geom,
        properties: {
          key: String(key),
          bucket,
          sortKey: buckets - bucket,
          tooltip: getTimeBucketLabel(bucket, result.time_limit, buckets)
            + populationLine(population?.[bucket], `Einwohner bis ${Math.round(((bucket + 1) * result.time_limit) / buckets / 60)} min`),
          fillColor: style.fillColor,
          lineColor: style.lineColor,
          fillOpacity: style.fillOpacity,
          strokeOpacity: style.strokeOpacity
        }
      };
    });
  }
};
