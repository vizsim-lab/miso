// Einwohner in Reichweite: MVT lesen, Kacheln aus PMTiles (Range-Anfragen), keine Doppelzählung an
// Kachelgrenzen, Summen je Zeitschwelle und für die Analyse. Test-Archiv: tests/fixtures (z10–11).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as h3 from 'h3-js';
import { PMTiles } from 'pmtiles';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComputeTasks } from '../src/features/isochrones/compute-tasks.js';
import { readCenters } from '../src/features/population/mvt.js';
import { Population, tilesForBbox } from '../src/features/population/population.js';
import { formatPopulation } from '../src/features/population/population-format.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const ARCHIVE = new Uint8Array(fs.readFileSync(path.join(dir, 'population-test.pmtiles')));
const CELLS = JSON.parse(fs.readFileSync(path.join(dir, 'population-test.json'), 'utf8')); // [lng, lat, Einwohner]
const URL_ = 'https://tiles.example.org/zensus.pmtiles';
const SRC = { url: URL_, layer: 'rasters-polys', property: 'Einwohner' };
const TOTAL = CELLS.reduce((s, c) => s + c[2], 0);

let ranges;
function serveArchive() {
  ranges = [];
  vi.stubGlobal('fetch', async (url, init = {}) => {
    if (String(url) !== URL_) return new Response('', { status: 404 });
    const m = /bytes=(\d+)-(\d+)/.exec(new Headers(init.headers).get('range') || '');
    const start = Number(m[1]);
    const end = Math.min(Number(m[2]), ARCHIVE.length - 1);
    ranges.push([start, end]);
    return new Response(ARCHIVE.slice(start, end + 1), {
      status: 206,
      headers: { 'Content-Range': `bytes ${start}-${end}/${ARCHIVE.length}`, 'Content-Length': String(end - start + 1) }
    });
  });
}

/** Zeitfeld: Zellen (res) in einem Kreis um den Mittelpunkt, Sekunden = Entfernung / 5 m/s. */
function fieldAround([lng, lat], radiusM, res) {
  const center = h3.latLngToCell(lat, lng, res);
  const k = Math.ceil(radiusM / (h3.getHexagonEdgeLengthAvg(res, h3.UNITS.m) * 1.5));
  const cells = [];
  const secs = [];
  for (const cell of h3.gridDisk(center, k)) {
    const [la, ln] = h3.cellToLatLng(cell);
    const d = h3.greatCircleDistance([lat, lng], [la, ln], h3.UNITS.m);
    if (d > radiusM) continue;
    cells.push(cell);
    secs.push(d / 5);
  }
  return { res, cells, secs: Float64Array.from(secs) };
}

/** Erwartung direkt aus der Zellliste (Mittelpunkt → H3-Zelle). */
function expected(field, thresholds) {
  const time = new Map(field.cells.map((c, i) => [c, field.secs[i]]));
  return thresholds.map(th => CELLS.reduce((s, [lng, lat, pop]) => {
    const t = time.get(h3.latLngToCell(lat, lng, field.res));
    return t !== undefined && t <= th ? s + pop : s;
  }, 0));
}

beforeEach(() => {
  Population._reset();
  serveArchive();
});
afterEach(() => vi.unstubAllGlobals());

describe('MVT lesen', () => {
  it('Mittelpunkte und Werte einer Kachel', async () => {
    const pm = new PMTiles(URL_);
    const [t] = tilesForBbox([13.41, 52.52, 13.41, 52.52], 11);
    const tile = await pm.getZxy(11, t.x, t.y);
    const r = readCenters(new Uint8Array(tile.data), SRC);
    expect(r.extent).toBe(4096);
    expect(r.xs.length).toBeGreaterThan(100);
    expect(new Set(r.values)).toEqual(new Set([0, 5, 30, 80, 300, 1200, 2500]));
    expect(readCenters(new Uint8Array(tile.data), { ...SRC, layer: 'gibt-es-nicht' })).toBeNull();
    expect(readCenters(new Uint8Array(tile.data), { ...SRC, property: 'fehlt' }).xs).toEqual([]);
  });
});

describe('Population', () => {
  it('alle Einwohner genau einmal – auch Zellen auf Kachelgrenzen', async () => {
    const map = await Population.cellMap(SRC, [13.25, 52.45, 13.57, 52.6], 9);
    const sum = [...map.values()].reduce((a, b) => a + b, 0);
    expect(sum).toBe(TOTAL);
    expect(tilesForBbox([13.25, 52.45, 13.57, 52.6], 11).length).toBeGreaterThan(1); // es gibt Grenzen
  });

  it('feinste Zoomstufe des Archivs, gröber nur bei zu vielen Kacheln', async () => {
    expect(await Population.zoomFor(SRC, [13.3, 52.47, 13.52, 52.58])).toBe(11);
    expect(await Population.zoomFor(SRC, [12.5, 52.0, 14.5, 53.2])).toBe(10); // z11: > 64 Kacheln
    await expect(Population.zoomFor(SRC, [-10, 35, 30, 60])).rejects.toThrow(/zu groß/);
  });

  it('Summen je Zeitschwelle (kumuliert) wie direkt aus der Zellliste', async () => {
    const field = fieldAround([13.41, 52.525], 4000, 9);
    const thresholds = [200, 400, 600, 800];
    const map = await Population.cellMapForFields(SRC, [field], 9);
    const got = Population.byThresholds(field, map, thresholds);
    const want = expected(field, thresholds);
    got.forEach((v, i) => expect(Math.abs(v - want[i])).toBeLessThanOrEqual(want[i] * 0.01));
    expect(got).toEqual([...got].sort((a, b) => a - b)); // kumuliert
  });

  it('Kacheln werden zwischengespeichert', async () => {
    const field = fieldAround([13.41, 52.525], 3000, 9);
    await ComputeTasks.population({ source: SRC, field, thresholdsSec: [600] });
    const n = ranges.length;
    await ComputeTasks.population({ source: SRC, field, thresholdsSec: [300, 600] });
    expect(ranges.length).toBe(n);
  });
});

describe('Aufträge', () => {
  it('population: Einwohner je Bucket', async () => {
    const field = fieldAround([13.40, 52.52], 3500, 10);
    const r = await ComputeTasks.population({ source: SRC, field, thresholdsSec: [350, 700] });
    const want = expected(field, [350, 700]);
    r.cumulative.forEach((v, i) => expect(Math.abs(v - want[i])).toBeLessThanOrEqual(want[i] * 0.01));
  });

  it('Einzugsgebiete und Überlappung bekommen Einwohner, ohne Quelle nicht', async () => {
    const a = fieldAround([13.38, 52.52], 4000, 9);
    const b = fieldAround([13.44, 52.52], 4000, 9);
    const union = new Set([...a.cells, ...b.cells]);
    const map = await Population.cellMap(SRC, [13.25, 52.45, 13.57, 52.6], 9);
    const unionPop = [...union].reduce((s, c) => s + (map.get(c) || 0), 0);

    const catchments = await ComputeTasks.catchments({ fields: [a, b], budgetsSec: [800, 800], population: SRC });
    expect(catchments.reduce((s, r) => s + r.population, 0)).toBe(unionPop);
    const overlap = await ComputeTasks.overlap({ fields: [a, b], budgetsSec: [800, 800], stepSec: 200, population: SRC });
    const pops = overlap.map(r => r.population);
    expect(pops.length).toBeGreaterThan(1);
    expect(pops).toEqual([...pops].sort((x, y) => x - y));
    const plain = await ComputeTasks.overlap({ fields: [a, b], budgetsSec: [800, 800], stepSec: 200 });
    expect(plain.every(r => r.population === undefined)).toBe(true);
  });

  it('Quelle nicht erreichbar: Analyse läuft ohne Einwohner weiter', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const a = fieldAround([13.38, 52.52], 2000, 9);
    const b = fieldAround([13.40, 52.52], 2000, 9);
    const r = await ComputeTasks.catchments({ fields: [a, b], budgetsSec: [800, 800], population: { ...SRC, url: 'https://tiles.example.org/fehlt.pmtiles' } });
    expect(r.length).toBeGreaterThan(0);
    expect(r.every(x => x.population === undefined)).toBe(true);
  });
});

describe('Anzeige', () => {
  it('gerundet: unter 1.000 auf 10, sonst auf 100', () => {
    expect(formatPopulation(4)).toBe('≈ 0');
    expect(formatPopulation(987)).toBe('≈ 990');
    expect(formatPopulation(12345)).toBe('≈ 12.300');
    expect(formatPopulation(NaN)).toBe('');
  });
});
