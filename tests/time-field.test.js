import * as h3 from 'h3-js';
import { describe, expect, it } from 'vitest';
import { TimeField } from '../src/features/isochrones/time-field.js';
import { geometryAreaM2, haversineM } from '../src/shared/core/geo.js';
import { ghLikeIsochrone, offset } from './helpers/synth.js';

const RES = 9;
const fieldMap = (field) => new Map(field.cells.map((c, i) => [c, field.secs[i]]));

// Feld direkt aus H3-Scheiben: innerhalb Ring 2 → 300 s, bis Ring 4 → 600 s (zwei 5-min-Buckets)
function diskField(center, { inner = 2, outer = 4, step = 300 } = {}) {
  const map = new Map();
  for (const c of h3.gridDisk(center, outer)) map.set(c, h3.gridDistance(center, c) <= inner ? step : 2 * step);
  return { res: h3.getResolution(center), cells: [...map.keys()], secs: Float64Array.from(map.values()) };
}
const cA = h3.latLngToCell(52.52, 13.40, RES);
const cB = h3.gridDisk(cA, 3).find(c => h3.gridDistance(cA, c) === 3);

describe('TimeField.fromBuckets (GraphHopper)', () => {
  const iso = ghLikeIsochrone([13.4, 52.52], { buckets: 6, rMaxM: 5500, timeLimitSec: 1800 });

  it('gibt jeder Zelle die Obergrenze des kleinsten Buckets, in dem ihre Mitte liegt', () => {
    const field = TimeField.fromBuckets(iso.polygons, { timeLimit: 1800, buckets: 6, requestedRes: RES, maxCells: 50000 });
    expect(field.res).toBe(RES);
    // Referenz: h3.polygonToCells (Zellmitte im Polygon) pro Bucket, kleinster Bucket gewinnt
    const ref = new Map();
    for (const p of iso.polygons) {
      for (const c of h3.polygonToCells(p.geometry.coordinates, RES, true)) {
        const t = (p.properties.bucket + 1) * 300;
        if (!ref.has(c) || t < ref.get(c)) ref.set(c, t);
      }
    }
    expect(fieldMap(field)).toEqual(ref);
  });

  it('wird gröber, wenn sonst zu viele Zellen entstehen', () => {
    const field = TimeField.fromBuckets(iso.polygons, { timeLimit: 1800, buckets: 6, requestedRes: 10, maxCells: 3000 });
    expect(field.res).toBeLessThan(10);
    expect(field.cells.length).toBeLessThanOrEqual(3000 * 1.3);
  });
});

describe('TimeField.toBands', () => {
  it('liefert kumulative Bucket-Polygone wie GraphHopper', () => {
    const field = diskField(cA);
    const bands = TimeField.toBands(field, { stepSec: 300, buckets: 2 });
    expect(bands.map(b => b.properties.bucket)).toEqual([0, 1]);
    expect(bands.map(b => b.properties._hex_cells)).toEqual([h3.gridDisk(cA, 2).length, h3.gridDisk(cA, 4).length]);
    expect(bands[0].geometry.type).toBe('MultiPolygon');
    const cellArea = h3.cellArea(cA, h3.UNITS.m2);
    expect(geometryAreaM2(bands[1]) / (h3.gridDisk(cA, 4).length * cellArea)).toBeCloseTo(1, 1);
  });
});

describe('TimeField.fromSources (ÖPNV)', () => {
  const origin = [52.52, 13.4];
  const opts = { timeLimit: 1800, requestedRes: RES, maxCells: 50000 };

  it('Start: zu Fuß bis 15 min (1260 m), Zeit = Weg / 1,4 m/s', () => {
    const field = TimeField.fromSources([{ lat: origin[0], lng: origin[1], tSec: 0, k: 0 }], opts);
    const home = h3.latLngToCell(origin[0], origin[1], RES);
    for (let i = 0; i < field.cells.length; i++) {
      if (field.cells[i] === home) continue;
      const [lat, lng] = h3.cellToLatLng(field.cells[i]);
      const d = haversineM(origin[0], origin[1], lat, lng);
      expect(d).toBeLessThanOrEqual(1260 + 1e-6);
      expect(field.secs[i]).toBeCloseTo(d / 1.4, 6);
    }
    const disk = Math.PI * 1260 ** 2 / h3.cellArea(home, h3.UNITS.m2);
    expect(field.cells.length / disk).toBeGreaterThan(0.8);
    expect(field.cells.length / disk).toBeLessThan(1.25);
  });

  it('Fußweg nach der Fahrt (k ≥ 1) max. 15 min, ohne Fahrt (k = 0) 15 min ab Start', () => {
    const stop = offset([13.4, 52.52], 3000, 0);
    const walked = TimeField.fromSources([{ lat: stop[1], lng: stop[0], tSec: 600, k: 0 }], opts);
    const rode = TimeField.fromSources([{ lat: stop[1], lng: stop[0], tSec: 600, k: 1 }], opts);
    // Restweg zu Fuß: 300 s (420 m) bzw. 900 s (1260 m) → Fläche ≈ Faktor 9
    expect(rode.cells.length / walked.cells.length).toBeGreaterThan(6);
    expect(Math.max(...walked.secs)).toBeLessThanOrEqual(900 + 1e-6);
    expect(Math.max(...rode.secs)).toBeLessThanOrEqual(1500 + 1e-6);
  });

  it('die Zelle einer Haltestelle zählt immer, auch ganz am Zeitlimit', () => {
    const field = TimeField.fromSources([{ lat: 52.6, lng: 13.5, tSec: 1800, k: 2 }], opts);
    expect(field.cells).toEqual([h3.latLngToCell(52.6, 13.5, RES)]);
    expect([...field.secs]).toEqual([1800]);
  });

  it('nimmt pro Zelle die schnellste Quelle', () => {
    const field = TimeField.fromSources([
      { lat: 52.52, lng: 13.4, tSec: 900, k: 1 },
      { lat: 52.52, lng: 13.4, tSec: 300, k: 1 }
    ], opts);
    expect(fieldMap(field).get(h3.latLngToCell(52.52, 13.4, RES))).toBe(300);
  });

  it('fasst zu viele Zellen auf eine gröbere Auflösung zusammen', () => {
    const field = TimeField.fromSources([{ lat: 52.52, lng: 13.4, tSec: 0, k: 0 }], { ...opts, requestedRes: 10, maxCells: 100 });
    expect(field.res).toBeLessThan(10);
    expect(field.cells.length).toBeLessThanOrEqual(100);
  });
});

describe('TimeField.coarsen', () => {
  it('Elternzelle bekommt die kleinste Zeit ihrer Kinder', () => {
    const field = diskField(cA);
    const coarse = TimeField.coarsen(field, RES - 1);
    const parent = h3.cellToParent(cA, RES - 1);
    expect(coarse.res).toBe(RES - 1);
    expect(fieldMap(coarse).get(parent)).toBe(300);
  });
});

describe('TimeField.overlap', () => {
  it('Zeit = langsamster Start, kumulative Flächen je Schwelle', () => {
    const res = TimeField.overlap([diskField(cA), diskField(cB)], { budgetsSec: [600, 600], stepSec: 300 });
    expect(res.map(r => r.thresholdSec)).toEqual([300, 600]);
    expect(res.map(r => r.timeLabel)).toEqual(['bis 5 min', 'bis 10 min']);
    const both = (a, b) => h3.gridDisk(cA, a).filter(c => new Set(h3.gridDisk(cB, b)).has(c)).length;
    const cellArea = h3.cellArea(cA, h3.UNITS.m2);
    expect(res[0].areaM2 / cellArea).toBeCloseTo(both(2, 2), 2);
    expect(res[1].areaM2 / cellArea).toBeCloseTo(both(4, 4), 2);
  });

  it('beachtet das Budget jedes Starts', () => {
    const res = TimeField.overlap([diskField(cA), diskField(cB)], { budgetsSec: [300, 600], stepSec: 300 });
    expect(res.map(r => r.thresholdSec)).toEqual([300]);
  });

  it('vergleicht Starts mit verschiedener Bucket-Größe über Minuten', () => {
    const fine = diskField(cA, { step: 300 });   // 5 / 10 min
    const coarse = diskField(cB, { step: 600 }); // 10 / 20 min
    const res = TimeField.overlap([fine, coarse], { budgetsSec: [600, 1200], stepSec: 300 });
    // B erreicht nichts in 5 min → erste Fläche bei 10 min
    expect(res.map(r => r.thresholdSec)).toEqual([600]);
  });

  it('kommt mit unbegrenztem Budget aus', () => {
    const res = TimeField.overlap([diskField(cA), diskField(cB)], { budgetsSec: [Infinity, Infinity], stepSec: 300 });
    expect(res.map(r => r.thresholdSec)).toEqual([300, 600]);
  });
});

describe('TimeField.catchments', () => {
  it('jede Zelle gehört dem schnellsten Start, Gleichstand extra', () => {
    const res = TimeField.catchments([diskField(cA), diskField(cB)], { budgetsSec: [600, 600] });
    const all = new Set([...h3.gridDisk(cA, 4), ...h3.gridDisk(cB, 4)]);
    const expected = new Map();
    const tA = (c) => (h3.gridDistance(cA, c) <= 2 ? 300 : h3.gridDistance(cA, c) <= 4 ? 600 : Infinity);
    const tB = (c) => (h3.gridDistance(cB, c) <= 2 ? 300 : h3.gridDistance(cB, c) <= 4 ? 600 : Infinity);
    for (const c of all) {
      const key = tA(c) < tB(c) ? '0' : tB(c) < tA(c) ? '1' : 'tie';
      expected.set(key, (expected.get(key) || 0) + 1);
    }
    const got = new Map(res.map(r => [r.tie ? 'tie' : String(r.startIndex), r]));
    expect(new Set(got.keys())).toEqual(new Set(expected.keys()));
    const cellArea = h3.cellArea(cA, h3.UNITS.m2);
    for (const [key, n] of expected) expect(Math.round(got.get(key).areaM2 / cellArea)).toBe(n);
    expect(got.get('tie').startIndices).toEqual([0, 1]);
  });

  it('Budget begrenzt, was ein Start beansprucht', () => {
    const res = TimeField.catchments([diskField(cA), diskField(cB)], { budgetsSec: [300, 600] });
    const a = res.find(r => r.startIndex === 0);
    const cellArea = h3.cellArea(cA, h3.UNITS.m2);
    // A erreicht nur noch Ring ≤ 2; dort ist B nie schneller als 300 s
    expect(a.areaM2 / cellArea).toBeLessThanOrEqual(h3.gridDisk(cA, 2).length + 1e-6);
  });
});

describe('TimeField.systemOptimal', () => {
  it('gruppiert gemeinsame Zellen nach Bucket-Kombination', () => {
    const res = TimeField.systemOptimal([diskField(cA), diskField(cB)], {
      budgetsSec: [600, 600], stepsSec: [300, 300], timeLimits: [600, 600], bucketCounts: [2, 2]
    });
    const bucketOf = (center, cell) => (h3.gridDistance(center, cell) <= 2 ? 0 : 1);
    const outerB = new Set(h3.gridDisk(cB, 4));
    const expected = new Map();
    for (const c of h3.gridDisk(cA, 4).filter(x => outerB.has(x))) {
      const key = `${bucketOf(cA, c)},${bucketOf(cB, c)}`;
      expected.set(key, (expected.get(key) || 0) + 1);
    }
    const got = new Map(res.map(r => [r.bucketIndices.join(','), r]));
    expect(new Set(got.keys())).toEqual(new Set(expected.keys()));
    const cellArea = h3.cellArea(cA, h3.UNITS.m2);
    for (const [key, n] of expected) expect(got.get(key).areaM2 / cellArea).toBeCloseTo(n, 2);
    // Bucket-Mitten: 150 s / 450 s
    expect(got.get('0,0').sumSec).toBe(300);
    expect(got.get('1,1').sumSec).toBe(900);
    expect(got.get('0,1').timeLabels).toEqual(['0–5 min', '5–10 min']);
    expect(res.every(r => r.computePath === 'h3')).toBe(true);
  });

  it('beachtet die Budgets', () => {
    const res = TimeField.systemOptimal([diskField(cA), diskField(cB)], {
      budgetsSec: [300, 300], stepsSec: [300, 300], timeLimits: [600, 600], bucketCounts: [2, 2]
    });
    expect(res.map(r => r.bucketIndices)).toEqual([[0, 0]]);
  });

  it('rechnet Felder verschiedener Auflösung auf die gröbere um', () => {
    const fine = diskField(cA);
    const coarse = TimeField.coarsen(diskField(cB), RES - 1);
    const res = TimeField.systemOptimal([fine, coarse], {
      budgetsSec: [600, 600], stepsSec: [300, 300], timeLimits: [600, 600], bucketCounts: [2, 2]
    });
    expect(res.length).toBeGreaterThan(0);
    expect(res.every(r => r.feature.geometry.type === 'MultiPolygon')).toBe(true);
  });
});
