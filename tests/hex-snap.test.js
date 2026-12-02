// @vitest-environment jsdom
import * as h3 from 'h3-js';
import { describe, expect, it } from 'vitest';
import { IsochroneService } from '../src/features/isochrones/isochrone-service.js';
import { ghLikeIsochrone } from './helpers/synth.js';

describe('Hex-Raster (H3)', () => {
  const iso = ghLikeIsochrone([13.4, 52.52], { buckets: 6, rMaxM: 5500 });

  it('legt alle Buckets auf dasselbe globale H3-Raster', () => {
    const snapped = IsochroneService._hexSnapPolygons(iso.polygons, 250, 12000);
    expect(snapped).toHaveLength(6);
    for (const f of snapped) {
      expect(f.properties).toMatchObject({ _hex_snapped: true, _hex_method: 'h3', _hex_res: 9 });
      expect(f.geometry.type).toBe('MultiPolygon');
    }
    // Zellen wachsen mit dem Bucket und liegen auf Auflösung 9
    const counts = snapped.map(f => f.__h3Cells.length);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
    expect(snapped.every(f => f.__h3Cells.every(c => h3.getResolution(c) === 9))).toBe(true);
    // innere Buckets liegen (fast) vollständig in den äußeren
    const outer = new Set(snapped[5].__h3Cells);
    const inner = snapped[2].__h3Cells;
    expect(inner.filter(c => outer.has(c)).length / inner.length).toBeGreaterThan(0.99);
  });

  it('wird gröber, wenn sonst zu viele Zellen entstehen', () => {
    const snapped = IsochroneService._hexSnapPolygons(iso.polygons, 100, 3000);
    expect(snapped[5].properties._hex_upscaled).toBe(true);
    expect(snapped[5].properties._hex_res).toBeLessThan(10);
    expect(snapped[5].properties._hex_cells).toBeLessThanOrEqual(3000);
  });
});
