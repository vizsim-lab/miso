// ==== Overlap-Berechnung: Überlappung + Systemoptimal (Summe der Reisezeiten) ====
// Reine Geometrie-Berechnung ohne Karte/DOM: läuft im Web Worker (overlap-worker.js)
// und als Fallback im Hauptthread.

import * as turf from '@turf/turf';
import * as h3 from 'h3-js';
import { CONFIG } from '../../core/config.js';
import { getTimeBucketLabel } from './time-labels.js';

export const OverlapCompute = {
  /**
   * Holt ein Polygon-Feature (GeoJSON) aus einem Isochrone-Polygon-Eintrag.
   * @param {Object} feature - Feature mit geometry oder coordinates
   * @returns {Object|null} - GeoJSON Feature (Polygon oder MultiPolygon)
   */
  _toTurfFeature(feature) {
    const geom = feature.geometry || feature;
    if (!geom) return null;

    // Direktes GeoJSON (bevorzugt)
    if (geom.type === 'Polygon' && Array.isArray(geom.coordinates)) {
      return { type: 'Feature', geometry: { type: 'Polygon', coordinates: geom.coordinates }, properties: {} };
    }
    if (geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates)) {
      return { type: 'Feature', geometry: { type: 'MultiPolygon', coordinates: geom.coordinates }, properties: {} };
    }

    // Fallback: nur Koordinaten ohne type (Polygon)
    let coords = geom.coordinates || geom;
    if (!coords || !coords.length) return null;
    if (Array.isArray(coords[0]) && Array.isArray(coords[0][0]) && typeof coords[0][0][0] === 'number') {
      // Polygon-Format [[[lon,lat],...]]
      return { type: 'Feature', geometry: { type: 'Polygon', coordinates: coords }, properties: {} };
    }
    if (Array.isArray(coords[0]) && typeof coords[0][0] === 'number') {
      // Ring-Format [[lon,lat],...] -> Polygon
      return { type: 'Feature', geometry: { type: 'Polygon', coordinates: [coords] }, properties: {} };
    }
    return null;
  },

  _getBucketIndex(feature) {
    const rawBucket = feature?.properties?.bucket ?? feature?.bucket;
    const bucket = Number(rawBucket);
    return Number.isFinite(bucket) ? bucket : null;
  },

  _indexPolygonsByBucket(polygons) {
    const byBucket = new Map();
    for (const feature of (polygons || [])) {
      const bucket = this._getBucketIndex(feature);
      if (bucket == null || byBucket.has(bucket)) continue;
      byBucket.set(bucket, feature);
    }
    return byBucket;
  },

  /**
   * Berechnet die Schnittmenge mehrerer Polygone (pro Bucket).
   * @param {Array} savedIsochrones - [{ polygons, time_limit, buckets }, ...]
   * @returns {Array} - [{ bucket, timeLabel, feature }, ...] (Feature = GeoJSON Polygon/MultiPolygon)
   */
  computeOverlapPerBucket(savedIsochrones) {
    if (!savedIsochrones || savedIsochrones.length < 2) return [];

    const first = savedIsochrones[0];
    const buckets = first.buckets != null ? first.buckets : 5;
    const timeLimit = first.time_limit != null ? first.time_limit : 600;
    const results = [];
    const bucketIndexesByStart = savedIsochrones.map(item => this._indexPolygonsByBucket(item.polygons));

    for (let bucketIndex = 0; bucketIndex < buckets; bucketIndex++) {
      const features = [];
      for (const byBucket of bucketIndexesByStart) {
        const feat = byBucket.get(bucketIndex);
        if (!feat) continue;
        const turfFeat = this._toTurfFeature(feat);
        if (turfFeat) features.push(turfFeat);
      }
      // „Von allen erreichbar“: jeder Startpunkt muss diesen Bucket haben.
      if (features.length < savedIsochrones.length) continue;

      let intersection = features[0];
      for (let i = 1; i < features.length; i++) {
        try {
          intersection = turf.intersect(intersection, features[i]);
          if (!intersection || !intersection.geometry) break;
        } catch (e) {
          intersection = null;
          break;
        }
      }
      if (!intersection || !intersection.geometry) continue;
      const geom = intersection.geometry;
      if (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon') continue;
      const timeLabel = getTimeBucketLabel(bucketIndex, timeLimit, buckets);
      results.push({ bucket: bucketIndex, timeLabel, feature: intersection });
    }
    return results;
  },

  /**
   * Mittlere Zeit eines Buckets in Sekunden (für Vergleich „schneller“).
   * @param {number} bucketIndex - 0..buckets-1
   * @param {number} timeLimit - Zeitlimit Sekunden
   * @param {number} buckets - Anzahl Buckets
   * @returns {number}
   */
  _bucketMidpointSec(bucketIndex, timeLimit, buckets) {
    const n = Math.max(1, buckets);
    return (bucketIndex + 0.5) * (timeLimit / n);
  },

  _h3ResolutionForCellSizeM(cellSizeM) {
    const m = Math.max(1, Number(cellSizeM) || 250);
    if (m <= 120) return 10;
    if (m <= 250) return 9;
    if (m <= 600) return 8;
    if (m <= 1400) return 7;
    return 6;
  },

  _guessH3Resolution(feature, fallbackRes = null) {
    const res = feature?.__h3Res ?? feature?.properties?._hex_res;
    if (typeof res === 'number') return res;
    const fromCellM = feature?.properties?._hex_cell_m ?? feature?.properties?._hex_requested_m;
    if (typeof fromCellM === 'number') return this._h3ResolutionForCellSizeM(fromCellM);
    if (typeof fallbackRes === 'number') return fallbackRes;
    const cfgCell = CONFIG.ISOCHRONE_HEX_CELL_SIZE_M || 250;
    return this._h3ResolutionForCellSizeM(cfgCell);
  },

  _polyfillFeatureToH3Cells(feature, res) {
    const geom = feature?.geometry || feature;
    if (!geom || !geom.type || !Array.isArray(geom.coordinates)) return null;
    const flag = h3.POLYGON_TO_CELLS_FLAGS?.containmentOverlapping;
    const fillOne = (loops) => {
      try {
        return flag
          ? h3.polygonToCellsExperimental(loops, res, flag, true)
          : h3.polygonToCells(loops, res, true);
      } catch (_) {
        return [];
      }
    };
    if (geom.type === 'Polygon') return fillOne(geom.coordinates);
    if (geom.type === 'MultiPolygon') {
      const set = new Set();
      for (const poly of geom.coordinates) {
        for (const c of fillOne(poly)) set.add(c);
      }
      return Array.from(set);
    }
    return null;
  },

  _canUseH3FastPathFeature(feature) {
    if (!feature) return false;
    if (feature?.__h3Cells?.length && typeof feature?.__h3Res === 'number') return true;
    const props = feature?.properties || {};
    // Strict H3 marker
    if (props._hex_snapped === true && props._hex_method === 'h3' && typeof props._hex_res === 'number') return true;
    // Graceful compatibility: hex-snapped geometry without explicit _hex_method.
    return props._hex_snapped === true;
  },

  _isH3HexIsochroneFeature(feature) {
    return this._canUseH3FastPathFeature(feature);
  },

  _getH3CellsForFeature(feature, targetRes) {
    let res = this._guessH3Resolution(feature, targetRes);
    let cells = feature?.__h3Cells;
    if (!Array.isArray(cells) || cells.length === 0) {
      cells = this._polyfillFeatureToH3Cells(feature, res);
      if (Array.isArray(cells) && cells.length) {
        feature.__h3Cells = cells;
        feature.__h3Res = res;
      }
    }
    if (!Array.isArray(cells) || cells.length === 0) return null;
    if (typeof targetRes === 'number' && typeof res === 'number' && res > targetRes) {
      // auf gemeinsame gröbere Auflösung runterziehen
      const set = new Set();
      for (const c of cells) {
        try { set.add(h3.cellToParent(c, targetRes)); } catch (_) {}
      }
      cells = Array.from(set);
    }
    return cells;
  },

  _intersectionSets(aSet, bSet) {
    // iteriere über kleineres Set
    const out = new Set();
    if (!aSet || !bSet) return out;
    const [small, large] = aSet.size <= bSet.size ? [aSet, bSet] : [bSet, aSet];
    for (const v of small) if (large.has(v)) out.add(v);
    return out;
  },

  /**
   * Fast-Path für Hex-Modus: partitioniert die gemeinsame Fläche über H3-Zellmengen
   * (kein Turf intersect/difference).
   */
  computeSystemOptimalCatchmentsH3(savedIsochrones, options = {}) {
    if (!savedIsochrones || savedIsochrones.length < 2) return [];

    const first = savedIsochrones[0];
    const buckets = first.buckets != null ? first.buckets : 5;
    const timeLimit = first.time_limit != null ? first.time_limit : 600;
    const maxBucketByIndex = Array.isArray(options.maxBucketByIndex) ? options.maxBucketByIndex : null;
    const bucketIndexesByStart = savedIsochrones.map(item => this._indexPolygonsByBucket(item.polygons));

    // gemeinsame (gröbste) H3-Resolution wählen, damit Starts kompatibel sind
    const resList = [];
    for (const byBucket of bucketIndexesByStart) {
      const feat0 = byBucket.get(0);
      const r = feat0?.properties?._hex_res;
      if (typeof r === 'number') resList.push(r);
    }
    if (resList.length < savedIsochrones.length) return [];
    const commonRes = Math.min(...resList);

    // pro Start: kumulative Sets C_b (bis maxBucket) und daraus Ring-Sets R_b + cell->bucket Map
    const perStart = savedIsochrones.map((item, idx) => {
      const byBucket = bucketIndexesByStart[idx];
      const maxBucket = Math.max(0, Math.min(buckets - 1, (maxBucketByIndex?.[idx] ?? (buckets - 1))));
      const cumulativeSets = new Array(maxBucket + 1).fill(null);
      for (let b = 0; b <= maxBucket; b++) {
        const feat = byBucket.get(b);
        if (!feat || !this._isH3HexIsochroneFeature(feat)) return null;
        const cells = this._getH3CellsForFeature(feat, commonRes);
        if (!cells) return null;
        cumulativeSets[b] = new Set(cells);
      }
      const ringSets = new Array(maxBucket + 1).fill(null);
      const cellToBucket = new Map();
      let prev = new Set();
      for (let b = 0; b <= maxBucket; b++) {
        const cur = cumulativeSets[b];
        const ring = new Set();
        for (const c of cur) {
          if (!prev.has(c)) {
            ring.add(c);
            cellToBucket.set(c, b);
          }
        }
        ringSets[b] = ring;
        prev = cur;
      }
      return { maxBucket, cumulativeSets, ringSets, cellToBucket };
    });

    if (perStart.some(x => !x)) return [];

    // gemeinsame Fläche: Intersection der äußeren kumulativen Sets
    let common = null;
    for (let s = 0; s < perStart.length; s++) {
      const outer = perStart[s].cumulativeSets[perStart[s].maxBucket];
      common = common ? this._intersectionSets(common, outer) : new Set(outer);
      if (common.size === 0) return [];
    }

    // Zellen nach Bucket-Tuple gruppieren (diskret) -> 1 MultiPolygon pro Gruppe
    const groups = new Map(); // key -> { bucketIndices, cells: [] }
    for (const cell of common) {
      const bucketIndices = perStart.map(ps => ps.cellToBucket.get(cell));
      if (bucketIndices.some(v => typeof v !== 'number')) continue;
      const key = bucketIndices.join(',');
      let g = groups.get(key);
      if (!g) {
        g = { bucketIndices, cells: [] };
        groups.set(key, g);
      }
      g.cells.push(cell);
    }

    const results = [];
    for (const g of groups.values()) {
      if (!g.cells.length) continue;
      let mpCoords;
      try {
        mpCoords = h3.cellsToMultiPolygon(g.cells, true);
      } catch (_) {
        mpCoords = null;
      }
      if (!mpCoords || !mpCoords.length) continue;

      const sumSec = g.bucketIndices.reduce((acc, b) => acc + this._bucketMidpointSec(b, timeLimit, buckets), 0);
      const avgSec = sumSec / Math.max(1, g.bucketIndices.length);
      const timeLabels = g.bucketIndices.map(b => getTimeBucketLabel(b, timeLimit, buckets));
      results.push({
        feature: { type: 'Feature', geometry: { type: 'MultiPolygon', coordinates: mpCoords }, properties: {} },
        bucketIndices: g.bucketIndices,
        timeLabels,
        sumSec,
        avgSec,
        computePath: 'h3'
      });
    }

    return results;
  },

  /**
   * Systemoptimal: Teilt die von allen Starts erreichbare Fläche nach der Kombination der
   * Zeit-Buckets (ein Bucket pro Start) auf und bewertet jede Teilfläche mit der Summe der
   * Reisezeiten (Bucket-Mitten). Niedrige Summe = guter gemeinsamer Ort (z. B. Treffpunkt).
   * @param {Array} savedIsochrones - [{ polygons, time_limit, buckets, color }, ...]
   * @returns {Array} - [{ feature, bucketIndices, timeLabels, sumSec, avgSec, computePath }, ...]
   */
  computeSystemOptimalCatchments(savedIsochrones, options = {}) {
    // Fast path: Hex/H3 vorhanden -> Set-basierte Partitionierung
    try {
      const bucketIndexesByStart = Array.isArray(savedIsochrones)
        ? savedIsochrones.map(item => this._indexPolygonsByBucket(item.polygons))
        : [];
      const allHaveH3 = Array.isArray(savedIsochrones) && savedIsochrones.length >= 2 && savedIsochrones.every((item, idx) => {
        const firstFeature = bucketIndexesByStart[idx]
          ? Array.from(bucketIndexesByStart[idx].values())[0]
          : null;
        return firstFeature && this._isH3HexIsochroneFeature(firstFeature);
      });
      if (allHaveH3) return this.computeSystemOptimalCatchmentsH3(savedIsochrones, options);
    } catch (_) {
      // fallback below
    }

    if (!savedIsochrones || savedIsochrones.length < 2) return [];


    const first = savedIsochrones[0];
    const buckets = first.buckets != null ? first.buckets : 5;
    const timeLimit = first.time_limit != null ? first.time_limit : 600;
    const maxBucketByIndex = Array.isArray(options.maxBucketByIndex) ? options.maxBucketByIndex : null;
    const bucketIndexesByStart = savedIsochrones.map(item => this._indexPolygonsByBucket(item.polygons));

    const safeDifference = (a, b) => {
      try { return turf.difference(a, b); } catch (_) { return null; }
    };
    const safeIntersect = (a, b) => {
      try { return turf.intersect(a, b); } catch (_) { return null; }
    };

    // 1) Pro Start Bucket-Ringe bilden: ring_k = P_k \ P_{k-1}
    // Damit ist die Zeitklasse eindeutig (keine kumulativen Flächen).
    const ringsByStart = savedIsochrones.map((item, idx) => {
      const byBucket = bucketIndexesByStart[idx];
      const maxBucket = Math.max(0, Math.min(buckets - 1, (maxBucketByIndex?.[idx] ?? (buckets - 1))));
      const cumulative = [];
      for (let b = 0; b < buckets; b++) {
        if (b > maxBucket) { cumulative[b] = null; continue; }
        const feat = byBucket.get(b);
        cumulative[b] = feat ? this._toTurfFeature(feat) : null;
      }
      const rings = [];
      for (let b = 0; b < buckets; b++) {
        if (b > maxBucket) { rings[b] = null; continue; }
        const curr = cumulative[b];
        if (!curr || !curr.geometry) { rings[b] = null; continue; }
        if (b === 0) {
          rings[b] = curr;
        } else {
          const prev = cumulative[b - 1];
          rings[b] = (prev && prev.geometry) ? safeDifference(curr, prev) : curr;
        }
        if (!rings[b] || !rings[b].geometry) rings[b] = null;
      }
      return rings;
    });

    // Wenn ein Start gar keine Ringe hat, gibt es keine gemeinsame Überlappung.
    if (ringsByStart.some(rings => !rings || rings.every(r => !r))) return [];

    // 2) Überlappungsflächen (wo alle hinkommen) als Kreuzprodukt der Ringe schneiden.
    // Ergebnis ist eine Partition der gemeinsamen Fläche nach (bucket pro Start).
    let partial = [];
    const rings0 = ringsByStart[0];
    for (let b0 = 0; b0 < buckets; b0++) {
      const ring = rings0[b0];
      if (ring && ring.geometry) partial.push({ feature: ring, bucketIndices: [b0] });
    }
    for (let s = 1; s < ringsByStart.length; s++) {
      const next = [];
      const rings = ringsByStart[s];
      for (const p of partial) {
        for (let b = 0; b < buckets; b++) {
          const ring = rings[b];
          if (!ring || !ring.geometry) continue;
          const inter = safeIntersect(p.feature, ring);
          if (!inter || !inter.geometry) continue;
          const gt = inter.geometry.type;
          if (gt !== 'Polygon' && gt !== 'MultiPolygon') continue;
          next.push({ feature: inter, bucketIndices: [...p.bucketIndices, b] });
        }
      }
      partial = next;
      if (partial.length === 0) break;
    }

    if (partial.length === 0) return [];

    // 3) Kosten berechnen: Summe & Durchschnitt (Bucket-Midpoints)
    return partial.map(p => {
      const sumSec = p.bucketIndices.reduce((acc, b) => acc + this._bucketMidpointSec(b, timeLimit, buckets), 0);
      const avgSec = sumSec / Math.max(1, p.bucketIndices.length);
      const timeLabels = p.bucketIndices.map(b => getTimeBucketLabel(b, timeLimit, buckets));
      return {
        feature: p.feature,
        bucketIndices: p.bucketIndices,
        timeLabels,
        sumSec,
        avgSec,
        computePath: 'turf'
      };
    });
  }
};
