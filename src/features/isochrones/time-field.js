// ==== Zeitfeld: Reisezeit pro H3-Zelle ====
// Jede Isochrone wird zu „Zelle → Sekunden“: Obergrenze der Reisezeit bis zur Zellmitte.
// Überlappung, Systemoptimal und die Hex-Darstellung arbeiten nur noch auf diesen Feldern.
// Reine Funktionen ohne Karte/DOM: laufen im Web Worker oder als Fallback im Hauptthread.
//
// Feld = { res, cells: string[], secs: Float64Array } (parallele Arrays, lassen sich schnell an
// den Worker schicken).

import * as h3 from 'h3-js';
import { geometryAreaM2, haversineM } from '../../shared/core/geo.js';
import { getTimeBucketLabel } from './time-labels.js';

const MIN_RES = 5;
const EPS = 1e-6;

// ---- Punkt-in-Polygon mit Streifen-Index -------------------------------------------------
// h3.polygonToCells prüft jede Zelle gegen alle Kanten – bei GraphHopper-Polygonen mit Tausenden
// Punkten dauert das Sekunden. Hier: Kanten nach Breitenstreifen einsortieren, dann prüft jeder
// Punkt nur die Kanten seines Streifens (even-odd über alle Ringe, Löcher inklusive).

function buildPolygonIndex(geometry) {
  const polys = geometry?.type === 'Polygon' ? [geometry.coordinates]
    : geometry?.type === 'MultiPolygon' ? geometry.coordinates : [];
  const x1 = [], y1 = [], x2 = [], y2 = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const poly of polys) {
    for (const ring of poly || []) {
      if (!Array.isArray(ring) || ring.length < 3) continue;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[j], b = ring[i];
        if (a[1] === b[1]) continue; // waagrechte Kanten kreuzen keinen Strahl
        x1.push(a[0]); y1.push(a[1]); x2.push(b[0]); y2.push(b[1]);
        if (a[0] < minX) minX = a[0]; if (a[0] > maxX) maxX = a[0];
        if (b[0] < minX) minX = b[0]; if (b[0] > maxX) maxX = b[0];
        if (a[1] < minY) minY = a[1]; if (a[1] > maxY) maxY = a[1];
        if (b[1] < minY) minY = b[1]; if (b[1] > maxY) maxY = b[1];
      }
    }
  }
  const n = x1.length;
  if (!n) return null;
  const slabs = Math.max(1, Math.min(4096, Math.ceil(n / 4)));
  const height = (maxY - minY) / slabs || 1;
  const slabOf = (y) => Math.min(slabs - 1, Math.max(0, Math.floor((y - minY) / height)));
  const offsets = new Uint32Array(slabs + 1);
  for (let e = 0; e < n; e++) {
    const lo = slabOf(Math.min(y1[e], y2[e]));
    const hi = slabOf(Math.max(y1[e], y2[e]));
    for (let s = lo; s <= hi; s++) offsets[s + 1]++;
  }
  for (let s = 0; s < slabs; s++) offsets[s + 1] += offsets[s];
  const cursor = offsets.slice(0, slabs);
  const edges = new Uint32Array(offsets[slabs]);
  for (let e = 0; e < n; e++) {
    const lo = slabOf(Math.min(y1[e], y2[e]));
    const hi = slabOf(Math.max(y1[e], y2[e]));
    for (let s = lo; s <= hi; s++) edges[cursor[s]++] = e;
  }
  return { x1, y1, x2, y2, minX, minY, maxX, maxY, slabOf, offsets, edges };
}

function indexContains(ix, x, y) {
  if (!ix || y < ix.minY || y > ix.maxY || x < ix.minX || x > ix.maxX) return false;
  const s = ix.slabOf(y);
  let inside = false;
  for (let k = ix.offsets[s]; k < ix.offsets[s + 1]; k++) {
    const e = ix.edges[k];
    const ya = ix.y1[e], yb = ix.y2[e];
    if ((ya > y) !== (yb > y)) {
      const xi = ix.x1[e] + ((y - ya) * (ix.x2[e] - ix.x1[e])) / (yb - ya);
      if (x < xi) inside = !inside;
    }
  }
  return inside;
}

// ---- Hilfen ------------------------------------------------------------------------------

function toFeature(input) {
  if (!input) return null;
  if (input.type === 'Feature' && input.geometry) return input;
  const geometry = input.geometry || input;
  if (!geometry?.type || !geometry.coordinates) return null;
  return { type: 'Feature', geometry, properties: input.properties || {} };
}

function fieldFromMap(res, map) {
  const cells = new Array(map.size);
  const secs = new Float64Array(map.size);
  let i = 0;
  for (const [cell, sec] of map) {
    cells[i] = cell;
    secs[i] = sec;
    i++;
  }
  return { res, cells, secs };
}

function fieldToMap(field) {
  const map = new Map();
  for (let i = 0; i < field.cells.length; i++) map.set(field.cells[i], field.secs[i]);
  return map;
}

function cellsToFeature(cells, properties) {
  return {
    type: 'Feature',
    properties,
    geometry: { type: 'MultiPolygon', coordinates: h3.cellsToMultiPolygon(cells, true) }
  };
}

/** Einwohner der Zellen ergänzen (nur mit Einwohner-Karte). */
function withPopulation(result, cells, cellPop) {
  if (cellPop) result.population = cells.reduce((sum, cell) => sum + (cellPop.get(cell) || 0), 0);
  return result;
}

function cellsAreaM2(cells) {
  return cells.length ? h3.cellArea(cells[0], h3.UNITS.m2) * cells.length : 0;
}

export const TimeField = {
  /** H3-Auflösung zur gewählten Zellgröße (durchschnittliche Kantenlänge: res 10 ≈ 66 m, 9 ≈ 174 m, 8 ≈ 461 m). */
  resolutionForCellSize(cellSizeM) {
    const m = Math.max(1, Number(cellSizeM) || 250);
    if (m <= 120) return 10;
    if (m <= 250) return 9;
    if (m <= 600) return 8;
    if (m <= 1400) return 7;
    return 6;
  },

  /** Gröbste nötige Auflösung, damit eine Fläche höchstens maxCells Zellen hat. */
  resolutionForArea(areaM2, requestedRes, maxCells) {
    let res = requestedRes;
    while (res > MIN_RES && areaM2 / h3.getHexagonAreaAvg(res, h3.UNITS.m2) > maxCells) res--;
    return res;
  },

  /**
   * Zeitfeld aus kumulativen Bucket-Polygonen (GraphHopper): Jede Zelle bekommt die Obergrenze des
   * kleinsten Buckets, in dem ihre Mitte liegt.
   * @param {Object[]} polygons - Features mit properties.bucket (0 = innen)
   * @param {{ timeLimit:number, buckets:number, requestedRes:number, maxCells:number }} opts
   */
  fromBuckets(polygons, { timeLimit, buckets, requestedRes = 9, maxCells = 12000 }) {
    const stepSec = timeLimit / Math.max(1, buckets);
    const feats = (polygons || []).map(toFeature).filter(Boolean)
      .map((f, i) => ({ f, bucket: Number.isFinite(Number(f.properties?.bucket)) ? Number(f.properties.bucket) : i }))
      .sort((a, b) => a.bucket - b.bucket);
    if (!feats.length) return { res: requestedRes, cells: [], secs: new Float64Array(0) };

    const outer = feats[feats.length - 1];
    const indexes = feats.map(({ f }) => buildPolygonIndex(f.geometry));
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const ix of indexes) {
      if (!ix) continue;
      minX = Math.min(minX, ix.minX); minY = Math.min(minY, ix.minY);
      maxX = Math.max(maxX, ix.maxX); maxY = Math.max(maxY, ix.maxY);
    }
    if (!Number.isFinite(minX)) return { res: requestedRes, cells: [], secs: new Float64Array(0) };

    // Kandidaten: alle Zellen, deren Mitte in der Bounding Box liegt (Rechteck = 4 Kanten, schnell).
    // Auflösung nach Fläche der Isochrone; die Box darf höchstens 8× so viele Kandidaten liefern.
    const bbox = [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY], [minX, minY]];
    const bboxAreaM2 = geometryAreaM2({ type: 'Polygon', coordinates: [bbox] });
    const res = Math.min(
      this.resolutionForArea(geometryAreaM2(outer.f.geometry), requestedRes, maxCells),
      this.resolutionForArea(bboxAreaM2, requestedRes, maxCells * 8)
    );
    const candidates = h3.polygonToCells(bbox, res, true);
    const map = new Map();
    for (const cell of candidates) {
      const [lat, lng] = h3.cellToLatLng(cell);
      for (let b = 0; b < feats.length; b++) {
        if (indexContains(indexes[b], lng, lat)) {
          map.set(cell, (feats[b].bucket + 1) * stepSec);
          break;
        }
      }
    }
    return fieldFromMap(res, map);
  },

  /**
   * Zeitfeld aus erreichten Punkten (ÖPNV): Von jeder Haltestelle (und dem Start) aus zu Fuß weiter.
   * Fußweg max. maxWalkSec – nach einer Fahrt ab der Haltestelle, ohne Fahrt (k = 0) insgesamt ab Start.
   * Die Zelle einer Haltestelle zählt immer (die Haltestelle selbst ist zur Zeit t erreicht).
   * @param {Array<{lat:number, lng:number, tSec:number, k:number}>} sources
   */
  fromSources(sources, { timeLimit, requestedRes = 9, maxCells = 12000, walkSpeedMps = 1.4, maxWalkSec = 900 }) {
    const res = requestedRes;
    const spacingM = h3.getHexagonEdgeLengthAvg(res, h3.UNITS.m) * Math.sqrt(3); // Abstand Zellmitte–Zellmitte
    const best = new Map();
    const centers = new Map();
    const setMin = (cell, sec) => {
      const prev = best.get(cell);
      if (prev === undefined || sec < prev) best.set(cell, sec);
    };
    for (const s of sources || []) {
      const t = Number(s.tSec);
      if (!(t >= 0 && t <= timeLimit) || !Number.isFinite(s.lat) || !Number.isFinite(s.lng)) continue;
      const walkCap = s.k > 0 ? maxWalkSec : maxWalkSec - t;
      const remaining = Math.min(walkCap, timeLimit - t);
      if (remaining < 0) continue;
      const radiusM = remaining * walkSpeedMps;
      const home = h3.latLngToCell(s.lat, s.lng, res);
      setMin(home, t);
      const k = Math.ceil(radiusM / spacingM) + 1;
      for (const cell of h3.gridDisk(home, k)) {
        let c = centers.get(cell);
        if (!c) {
          c = h3.cellToLatLng(cell);
          centers.set(cell, c);
        }
        const d = haversineM(s.lat, s.lng, c[0], c[1]);
        if (d <= radiusM) setMin(cell, t + d / walkSpeedMps);
      }
    }
    const field = fieldFromMap(res, best);
    if (field.cells.length <= maxCells) return field;
    // zu fein: auf die nächstgröbere Auflösung zusammenfassen, bis es passt
    let coarse = field;
    while (coarse.cells.length > maxCells && coarse.res > MIN_RES) coarse = this.coarsen(coarse, coarse.res - 1);
    return coarse;
  },

  /** Feld auf eine gröbere Auflösung bringen (Elternzelle = kleinste Zeit ihrer Kinder). */
  coarsen(field, res) {
    if (!field || field.res <= res) return field;
    const map = new Map();
    for (let i = 0; i < field.cells.length; i++) {
      const parent = h3.cellToParent(field.cells[i], res);
      const prev = map.get(parent);
      if (prev === undefined || field.secs[i] < prev) map.set(parent, field.secs[i]);
    }
    return fieldFromMap(res, map);
  },

  /**
   * Kumulative Bucket-Polygone aus einem Feld (Bucket b = alle Zellen mit Zeit ≤ (b+1)·Schritt),
   * im selben Format wie die GraphHopper-Antwort.
   */
  toBands(field, { stepSec, buckets }) {
    const out = [];
    if (!field?.cells?.length) return out;
    const order = Array.from(field.secs.keys()).sort((a, b) => field.secs[a] - field.secs[b]);
    const acc = [];
    let cursor = 0;
    for (let b = 0; b < buckets; b++) {
      const threshold = (b + 1) * stepSec + EPS;
      while (cursor < order.length && field.secs[order[cursor]] <= threshold) acc.push(field.cells[order[cursor++]]);
      if (!acc.length) continue;
      out.push(cellsToFeature(acc, { bucket: b, _hex_snapped: true, _hex_res: field.res, _hex_cells: acc.length }));
    }
    return out;
  },

  /** Alle Felder auf die gröbste gemeinsame Auflösung bringen und als Maps liefern. */
  _prepare(fields) {
    const res = Math.min(...fields.map(f => f.res));
    const same = fields.map(f => this.coarsen(f, res));
    return { res, fields: same, maps: same.map(fieldToMap) };
  },

  /**
   * Überlappung: Zellen, die alle Starts innerhalb ihres Budgets erreichen. Zeit = langsamster Start.
   * Ergebnis: kumulative Flächen je Schwelle (Schritt, 2·Schritt, … bis zum kleinsten Budget).
   * @param {Object[]} fields
   * @param {{ budgetsSec:number[], stepSec:number }} opts
   */
  /** cellPop (optional): Einwohner je Zelle auf der gemeinsamen Auflösung → population je Ergebnis. */
  overlap(fields, { budgetsSec, stepSec, cellPop = null }) {
    if (!Array.isArray(fields) || fields.length < 2) return [];
    const { fields: same, maps } = this._prepare(fields);
    // Budget nie größer als das, was ein Start überhaupt erreicht (sonst endlose Schwellen)
    const budgets = same.map((f, s) => {
      const b = Number(budgetsSec?.[s]);
      const reach = f.secs.reduce((m, t) => (t > m ? t : m), 0);
      return Math.min(Number.isFinite(b) ? b : Infinity, reach);
    });
    const limit = Math.min(...budgets);
    if (!(limit > 0)) return [];
    const step = stepSec > 0 ? stepSec : limit;
    const base = same.reduce((a, f, i) => (f.cells.length < same[a].cells.length ? i : a), 0);
    const cells = [];
    const times = [];
    for (let i = 0; i < same[base].cells.length; i++) {
      const cell = same[base].cells[i];
      let worst = 0;
      let ok = true;
      for (let s = 0; s < maps.length; s++) {
        const t = s === base ? same[base].secs[i] : maps[s].get(cell);
        if (t === undefined || t > budgets[s] + EPS) { ok = false; break; }
        if (t > worst) worst = t;
      }
      if (ok) { cells.push(cell); times.push(worst); }
    }
    if (!cells.length) return [];

    const thresholds = [];
    for (let k = 1; k * step < limit - EPS; k++) thresholds.push(k * step);
    thresholds.push(limit);
    const order = times.map((_, i) => i).sort((a, b) => times[a] - times[b]);
    const out = [];
    const acc = [];
    let cursor = 0;
    let population = 0;
    thresholds.forEach((threshold, bucket) => {
      const before = acc.length;
      while (cursor < order.length && times[order[cursor]] <= threshold + EPS) {
        const cell = cells[order[cursor++]];
        acc.push(cell);
        if (cellPop) population += cellPop.get(cell) || 0;
      }
      if (!acc.length || acc.length === before) return; // nichts Neues → keine doppelte Fläche
      const result = {
        bucket,
        thresholdSec: threshold,
        timeLabel: `bis ${Math.round(threshold / 60)} min`,
        areaM2: cellsAreaM2(acc),
        feature: cellsToFeature(acc, { bucket })
      };
      if (cellPop) result.population = population;
      out.push(result);
    });
    return out;
  },

  /**
   * Einzugsgebiete: Jede Zelle, die mindestens ein Start innerhalb seines Budgets erreicht, gehört dem
   * schnellsten Start. Gleich schnelle Starts (häufig bei gleichen Buckets) ergeben eine eigene Fläche.
   * @param {Object[]} fields
   * @param {{ budgetsSec:number[] }} opts
   * @returns {Array<{ startIndex:number, tie:boolean, startIndices:number[], areaM2:number, feature:Object }>}
   */
  catchments(fields, { budgetsSec, cellPop = null }) {
    if (!Array.isArray(fields) || fields.length < 2) return [];
    const { fields: same, maps } = this._prepare(fields);
    const n = same.length;
    const budgets = same.map((_, s) => (Number.isFinite(Number(budgetsSec?.[s])) ? Number(budgetsSec[s]) : Infinity));
    const groups = new Map();
    const seen = new Set();
    for (let s0 = 0; s0 < n; s0++) {
      for (const cell of same[s0].cells) {
        if (seen.has(cell)) continue;
        seen.add(cell);
        let best = Infinity;
        let winners = [];
        for (let s = 0; s < n; s++) {
          const t = maps[s].get(cell);
          if (t === undefined || t > budgets[s] + EPS) continue;
          if (t < best - EPS) { best = t; winners = [s]; }
          else if (Math.abs(t - best) <= EPS) winners.push(s);
        }
        if (!winners.length) continue;
        const key = winners.join(',');
        let g = groups.get(key);
        if (!g) {
          g = { startIndices: winners, cells: [] };
          groups.set(key, g);
        }
        g.cells.push(cell);
      }
    }
    return Array.from(groups.values()).map(g => withPopulation({
      startIndex: g.startIndices.length === 1 ? g.startIndices[0] : -1,
      tie: g.startIndices.length > 1,
      startIndices: g.startIndices,
      areaM2: cellsAreaM2(g.cells),
      feature: cellsToFeature(g.cells, { startIndex: g.startIndices.length === 1 ? g.startIndices[0] : -1 })
    }, g.cells, cellPop));
  },

  /**
   * Systemoptimal: Für jede von allen erreichte Zelle die Bucket-Kombination der Starts; Summe der
   * Reisezeiten über die Bucket-Mitten. Zellen mit gleicher Kombination werden eine Fläche.
   * @param {Object[]} fields
   * @param {{ budgetsSec:number[], stepsSec:number[], timeLimits:number[], bucketCounts:number[] }} opts
   */
  systemOptimal(fields, { budgetsSec, stepsSec, timeLimits, bucketCounts, cellPop = null }) {
    if (!Array.isArray(fields) || fields.length < 2) return [];
    const { fields: same, maps } = this._prepare(fields);
    const n = same.length;
    const budgets = same.map((_, s) => (Number.isFinite(Number(budgetsSec?.[s])) ? Number(budgetsSec[s]) : Infinity));
    const base = same.reduce((a, f, i) => (f.cells.length < same[a].cells.length ? i : a), 0);
    const groups = new Map();
    const bands = new Array(n);
    for (let i = 0; i < same[base].cells.length; i++) {
      const cell = same[base].cells[i];
      let ok = true;
      for (let s = 0; s < n; s++) {
        const t = s === base ? same[base].secs[i] : maps[s].get(cell);
        if (t === undefined || t > budgets[s] + EPS) { ok = false; break; }
        bands[s] = Math.max(0, Math.ceil(t / stepsSec[s] - EPS) - 1);
      }
      if (!ok) continue;
      const key = bands.join(',');
      let g = groups.get(key);
      if (!g) {
        g = { bucketIndices: bands.slice(), cells: [] };
        groups.set(key, g);
      }
      g.cells.push(cell);
    }
    const out = [];
    for (const g of groups.values()) {
      const sumSec = g.bucketIndices.reduce((sum, b, s) => sum + (b + 0.5) * stepsSec[s], 0);
      out.push(withPopulation({
        bucketIndices: g.bucketIndices,
        sumSec,
        avgSec: sumSec / n,
        timeLabels: g.bucketIndices.map((b, s) => getTimeBucketLabel(b, timeLimits[s], bucketCounts[s])),
        areaM2: cellsAreaM2(g.cells),
        computePath: 'h3',
        feature: cellsToFeature(g.cells, { sumSec })
      }, g.cells, cellPop));
    }
    return out;
  }
};
