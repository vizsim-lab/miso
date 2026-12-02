import * as turf from '@turf/turf';
import * as h3 from 'h3-js';
import { describe, expect, it } from 'vitest';
import { OverlapCompute } from '../src/features/isochrones/overlap-compute.js';

// Quadrat um (cx, cy) mit halber Kantenlänge `half` (Grad) als Bucket-Feature
function square(cx, cy, half, bucket) {
  const ring = [[cx - half, cy - half], [cx + half, cy - half], [cx + half, cy + half], [cx - half, cy + half], [cx - half, cy - half]];
  return { type: 'Feature', properties: { bucket }, geometry: { type: 'Polygon', coordinates: [ring] } };
}

// Zwei Buckets à 5 min (time_limit 600 s): innen ±0,01°, außen ±0,02°
function squareStart(id, cx) {
  return { id, time_limit: 600, buckets: 2, polygons: [square(cx, 0, 0.01, 0), square(cx, 0, 0.02, 1)] };
}

const area = (feature) => turf.area(feature);

describe('OverlapCompute.computeOverlapPerBucket', () => {
  it('schneidet pro Bucket die Flächen aller Starts', () => {
    const a = squareStart(1, 0);
    const b = squareStart(2, 0.015);
    const res = OverlapCompute.computeOverlapPerBucket([a, b]);

    expect(res.map(r => r.bucket)).toEqual([0, 1]);
    expect(res.map(r => r.timeLabel)).toEqual(['0–5 min', '5–10 min']);
    // Bucket 0: x von 0,005 bis 0,01 → 0,005° × 0,02°; Bucket 1: x von -0,005 bis 0,02 → 0,025° × 0,04°
    const expected0 = area(square(0.0075, 0, 0.0025, 0)) * (0.02 / 0.005);
    expect(area(res[0].feature)).toBeCloseTo(expected0, -3);
    expect(area(res[1].feature)).toBeGreaterThan(area(res[0].feature));
  });

  it('überspringt Buckets, die nicht jeder Start hat', () => {
    const a = squareStart(1, 0);
    const b = { ...squareStart(2, 0.015), polygons: [square(0.015, 0, 0.02, 1)] };
    expect(OverlapCompute.computeOverlapPerBucket([a, b]).map(r => r.bucket)).toEqual([1]);
  });

  it('liefert nichts für weniger als zwei Starts', () => {
    expect(OverlapCompute.computeOverlapPerBucket([squareStart(1, 0)])).toEqual([]);
  });
});

describe('OverlapCompute.computeSystemOptimalCatchments (Turf-Pfad)', () => {
  it('teilt die gemeinsame Fläche nach Bucket-Kombination auf', () => {
    const a = squareStart(1, 0);
    const b = squareStart(2, 0.015);
    const res = OverlapCompute.computeSystemOptimalCatchments([a, b]);

    expect(res.length).toBeGreaterThan(0);
    expect(res.every(r => r.computePath === 'turf')).toBe(true);
    // Bucket-Mitten: 150 s und 450 s → Summen 300, 600 oder 900 s
    expect(new Set(res.map(r => r.sumSec))).toEqual(new Set([300, 600, 900]));
    const best = res.find(r => r.sumSec === 300);
    expect(best.bucketIndices).toEqual([0, 0]);
    expect(best.timeLabels).toEqual(['0–5 min', '0–5 min']);
    // Die Teilflächen ergeben zusammen die Schnittfläche der äußeren Buckets
    const total = res.reduce((s, r) => s + area(r.feature), 0);
    const outer = turf.intersect(a.polygons[1], b.polygons[1]);
    expect(total / area(outer)).toBeCloseTo(1, 3);
  });

  it('beachtet maxBucketByIndex', () => {
    const res = OverlapCompute.computeSystemOptimalCatchments(
      [squareStart(1, 0), squareStart(2, 0.015)],
      { maxBucketByIndex: [0, 0] }
    );
    expect(res.map(r => r.bucketIndices)).toEqual([[0, 0]]);
  });
});

describe('OverlapCompute.computeSystemOptimalCatchments (H3-Pfad)', () => {
  const RES = 9;
  const hexFeature = (cells, bucket, withCellCache) => {
    const f = {
      type: 'Feature',
      properties: { bucket, _hex_snapped: true, _hex_method: 'h3', _hex_res: RES },
      geometry: { type: 'MultiPolygon', coordinates: h3.cellsToMultiPolygon(cells, true) }
    };
    if (withCellCache) {
      f.__h3Cells = cells;
      f.__h3Res = RES;
    }
    return f;
  };
  const hexStart = (id, center, withCellCache = true) => ({
    id,
    time_limit: 600,
    buckets: 2,
    polygons: [hexFeature(h3.gridDisk(center, 2), 0, withCellCache), hexFeature(h3.gridDisk(center, 4), 1, withCellCache)]
  });
  const cA = h3.latLngToCell(52.52, 13.40, RES);
  const cB = h3.gridDisk(cA, 3).find(c => h3.gridDistance(cA, c) === 3);

  it('rechnet mit Zellmengen statt Polygon-Verschneidung', () => {
    const res = OverlapCompute.computeSystemOptimalCatchments([hexStart(1, cA), hexStart(2, cB)]);
    expect(res.length).toBeGreaterThan(0);
    expect(res.every(r => r.computePath === 'h3')).toBe(true);

    // Erwartung direkt aus den Zellmengen: gemeinsame Zellen, gruppiert nach (Bucket A, Bucket B)
    const bucketOf = (center, cell) => (h3.gridDistance(center, cell) <= 2 ? 0 : 1);
    const outerB = new Set(h3.gridDisk(cB, 4));
    const common = h3.gridDisk(cA, 4).filter(c => outerB.has(c));
    const expected = new Map();
    for (const c of common) {
      const key = `${bucketOf(cA, c)},${bucketOf(cB, c)}`;
      expected.set(key, (expected.get(key) || 0) + 1);
    }
    const got = new Map(res.map(r => [r.bucketIndices.join(','), r]));
    expect(new Set(got.keys())).toEqual(new Set(expected.keys()));
    // Fläche je Gruppe ≈ Anzahl Zellen × Zellfläche
    const cellArea = h3.cellArea(cA, h3.UNITS.m2);
    for (const [key, n] of expected) {
      expect(area(got.get(key).feature) / (n * cellArea)).toBeCloseTo(1, 1);
    }
  });

  it('nimmt den H3-Pfad auch ohne Zell-Cache (z. B. nach postMessage)', () => {
    const res = OverlapCompute.computeSystemOptimalCatchments([hexStart(1, cA, false), hexStart(2, cB, false)]);
    expect(res.length).toBeGreaterThan(0);
    expect(res.every(r => r.computePath === 'h3')).toBe(true);
  });
});
