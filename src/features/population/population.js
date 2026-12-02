// ==== Einwohner in Reichweite ====
// Quelle: dieselbe PMTiles-Datei wie das Overlay „Einwohner“ (Zensus-Raster als Vektorkacheln).
// Jede Rasterzelle zählt über ihren Mittelpunkt zur H3-Zelle, in der er liegt; Summen je Zeitschwelle
// kommen aus dem Zeitfeld. Läuft im Worker; Kacheln und Zellsummen werden zwischengespeichert.

import * as h3 from 'h3-js';
import { PMTiles } from 'pmtiles';
import { readCenters } from './mvt.js';

const MAX_TILES = 64; // mehr Kacheln → gröbere Zoomstufe (sofern das Archiv eine hat)
const TILE_CACHE = 192;
const CELL_CACHE = 192;
const FETCH_CONCURRENCY = 6;
const EPS = 1e-6;

const archives = new Map(); // url → PMTiles
const tiles = new Map(); // `${url}|${z}/${x}/${y}|${layer}|${property}` → Promise<Float64Array> (lng, lat, Einwohner …)
const cellSums = new Map(); // tileKey + `|${res}` → Map<H3-Zelle, Einwohner>

function remember(cache, key, value, limit) {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > limit) cache.delete(cache.keys().next().value);
  return value;
}

function archive(url) {
  if (!archives.has(url)) archives.set(url, new PMTiles(url));
  return archives.get(url);
}

const lngToX = (lng, n) => ((lng + 180) / 360) * n;
const latToY = (lat, n) => {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
};
const yToLat = (y, n) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;

/** Kacheln (z/x/y), die eine Box [west, süd, ost, nord] abdecken. */
export function tilesForBbox([w, s, e, n], z) {
  const count = 2 ** z;
  const clamp = (v) => Math.max(0, Math.min(count - 1, Math.floor(v)));
  const x0 = clamp(lngToX(w, count));
  const x1 = clamp(lngToX(e, count));
  const y0 = clamp(latToY(Math.min(85, n), count));
  const y1 = clamp(latToY(Math.max(-85, s), count));
  const out = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push({ z, x, y });
  return out;
}

/** Umgebungsbox eines Zeitfelds, um eine Zellgröße erweitert. */
export function fieldBbox(field) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const cell of field.cells) {
    const [lat, lng] = h3.cellToLatLng(cell);
    if (lng < w) w = lng;
    if (lng > e) e = lng;
    if (lat < s) s = lat;
    if (lat > n) n = lat;
  }
  if (w === Infinity) return null;
  const padKm = h3.getHexagonEdgeLengthAvg(field.res, h3.UNITS.km) * 2;
  const dLat = padKm / 111.32;
  const dLng = padKm / (111.32 * Math.cos(((s + n) / 2) * Math.PI / 180));
  return [w - dLng, s - dLat, e + dLng, n + dLat];
}

/**
 * Kachel laden und Mittelpunkte in lng/lat umrechnen. Ein Feature zählt nur in der Kachel, in der sein
 * Mittelpunkt liegt – Features aus dem Randpuffer der Nachbarkachel fallen weg (sonst doppelt gezählt).
 */
function loadTile(src, { z, x, y }) {
  const key = `${src.url}|${z}/${x}/${y}|${src.layer}|${src.property}`;
  if (tiles.has(key)) return remember(tiles, key, tiles.get(key), TILE_CACHE);
  const promise = archive(src.url).getZxy(z, x, y).then((resp) => {
    if (!resp?.data) return new Float64Array(0);
    const decoded = readCenters(new Uint8Array(resp.data), src);
    if (!decoded) return new Float64Array(0);
    const { extent, xs, ys, values } = decoded;
    const count = 2 ** z;
    const out = [];
    for (let i = 0; i < xs.length; i++) {
      if (!(values[i] > 0) || xs[i] < 0 || ys[i] < 0 || xs[i] >= extent || ys[i] >= extent) continue;
      const lng = ((x + xs[i] / extent) / count) * 360 - 180;
      const lat = yToLat(y + ys[i] / extent, count);
      out.push(lng, lat, values[i]);
    }
    return Float64Array.from(out);
  });
  promise.catch(() => tiles.delete(key)); // Fehler nicht zwischenspeichern
  return remember(tiles, key, promise, TILE_CACHE);
}

async function mapWithLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

export const Population = {
  /** Feinste Zoomstufe des Archivs, bei der die Box höchstens MAX_TILES Kacheln braucht. */
  async zoomFor(src, bbox) {
    const header = await archive(src.url).getHeader();
    for (let z = header.maxZoom; z >= header.minZoom; z--) {
      if (tilesForBbox(bbox, z).length <= MAX_TILES) return z;
    }
    throw new Error('Gebiet zu groß für die Einwohnerzählung');
  },

  /**
   * Einwohner je H3-Zelle (Auflösung res) für eine Box.
   * @param {{ url: string, layer: string, property: string }} src
   * @returns {Promise<Map<string, number>>}
   */
  async cellMap(src, bbox, res) {
    const z = await this.zoomFor(src, bbox);
    const list = tilesForBbox(bbox, z);
    const perTile = await mapWithLimit(list, FETCH_CONCURRENCY, async (t) => {
      const key = `${src.url}|${t.z}/${t.x}/${t.y}|${src.layer}|${src.property}|${res}`;
      if (cellSums.has(key)) return remember(cellSums, key, cellSums.get(key), CELL_CACHE);
      const pts = await loadTile(src, t);
      const sums = new Map();
      for (let i = 0; i < pts.length; i += 3) {
        const cell = h3.latLngToCell(pts[i + 1], pts[i], res);
        sums.set(cell, (sums.get(cell) || 0) + pts[i + 2]);
      }
      return remember(cellSums, key, sums, CELL_CACHE);
    });
    if (perTile.length === 1) return perTile[0];
    const merged = new Map();
    for (const sums of perTile) for (const [cell, v] of sums) merged.set(cell, (merged.get(cell) || 0) + v);
    return merged;
  },

  /** Einwohner-Karte für mehrere Zeitfelder auf einer gemeinsamen Auflösung. */
  async cellMapForFields(src, fields, res) {
    const boxes = fields.map(fieldBbox).filter(Boolean);
    if (!boxes.length) return new Map();
    const bbox = [
      Math.min(...boxes.map(b => b[0])), Math.min(...boxes.map(b => b[1])),
      Math.max(...boxes.map(b => b[2])), Math.max(...boxes.map(b => b[3]))
    ];
    return this.cellMap(src, bbox, res);
  },

  /**
   * Einwohner, die innerhalb der Zeitschwellen erreichbar sind (kumuliert, eine Zahl pro Schwelle).
   * Eine Zelle zählt ab der ersten Schwelle, die ihre Zeit erreicht.
   */
  byThresholds(field, cellPop, thresholdsSec) {
    const counts = new Array(thresholdsSec.length).fill(0);
    for (let i = 0; i < field.cells.length; i++) {
      const pop = cellPop.get(field.cells[i]);
      if (!pop) continue;
      const t = field.secs[i];
      const b = thresholdsSec.findIndex(th => t <= th + EPS);
      if (b >= 0) counts[b] += pop;
    }
    for (let i = 1; i < counts.length; i++) counts[i] += counts[i - 1];
    return counts;
  },

  /** Nur für Tests: Zwischenspeicher leeren. */
  _reset() {
    archives.clear();
    tiles.clear();
    cellSums.clear();
  }
};
