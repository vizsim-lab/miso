// @vitest-environment jsdom
import * as turf from '@turf/turf';
import { describe, expect, it } from 'vitest';
import { API } from '../src/shared/domain/api.js';

// MOTIS one-to-all: { all: [{ place: { lat, lon }, duration (min), k }] }
function motisResponse(entries) {
  return { one: { lat: 52.52, lon: 13.4 }, all: entries.map(([lat, lon, duration, k], i) => ({ place: { lat, lon, name: `S${i}` }, duration, k })) };
}

describe('Transitous-Antwort lesen', () => {
  it('liest Koordinaten, Dauer und k und behält bei Dubletten die kürzeste Zeit', () => {
    const entries = Array.from({ length: 12 }, (_, i) => [52.5 + i * 0.001, 13.4, 5 + i, i % 3]);
    entries.push([52.5, 13.4, 3, 1]); // Dublette von Eintrag 0, schneller
    const pts = API._extractTransitousReachedPoints(motisResponse(entries));
    expect(pts).toHaveLength(12);
    const first = pts.find(p => p.coord[1] === 52.5);
    expect(first).toEqual({ coord: [13.4, 52.5], tSec: 3, k: 1 });
  });

  it('erkennt Minuten automatisch und rechnet in Sekunden um', () => {
    const pts = [{ coord: [13.4, 52.5], tSec: 12, k: 1 }, { coord: [13.41, 52.5], tSec: 28, k: 2 }];
    const out = API._normalizeTransitousDurations(pts, { timeLimitSec: 1800, maxTravelTimeMin: 30 });
    expect(out.map(p => p.tSec)).toEqual([720, 1680]);
  });

  it('lässt Sekundenwerte unverändert', () => {
    const pts = [{ coord: [13.4, 52.5], tSec: 720, k: 1 }, { coord: [13.41, 52.5], tSec: 1680, k: 2 }];
    expect(API._normalizeTransitousDurations(pts, { timeLimitSec: 1800, maxTravelTimeMin: 30 })).toBe(pts);
  });
});

describe('ÖPNV-Bucket-Polygone', () => {
  const opts = { timeLimit: 1800, buckets: 1 };
  const areaOf = (features) => features.reduce((s, f) => s + turf.area(f), 0);

  it('begrenzt den Fußweg nach einer ÖPNV-Fahrt auf 15 min, ohne Fahrt auf 15 min ab Start', () => {
    // dieselbe Haltestelle nach 10 min: einmal zu Fuß erreicht (k = 0), einmal per Bahn (k = 1)
    const walked = API._buildTransitousBucketPolygons([{ coord: [13.4, 52.5], tSec: 600, k: 0 }], opts);
    const rode = API._buildTransitousBucketPolygons([{ coord: [13.4, 52.5], tSec: 600, k: 1 }], opts);
    // Restzeit: zu Fuß 900 − 600 = 300 s (420 m), nach Fahrt min(1200, 900) = 900 s (1260 m) → Faktor ≈ 9
    expect(areaOf(rode) / areaOf(walked)).toBeGreaterThan(7);
    expect(areaOf(rode) / areaOf(walked)).toBeLessThan(10);
  });

  it('nimmt den Startpunkt selbst als Fußweg-Quelle dazu', () => {
    const res = API._buildTransitousBucketPolygons([], { ...opts, origin: [52.52, 13.4] });
    expect(res).toHaveLength(1);
    // 900 s × 1,4 m/s = 1260 m Radius (Puffer als Achteck-Näherung etwas kleiner als der Kreis)
    const circle = Math.PI * 1260 * 1260;
    expect(areaOf(res) / circle).toBeGreaterThan(0.85);
    expect(areaOf(res) / circle).toBeLessThanOrEqual(1.01);
  });

  it('liefert kumulative Buckets', () => {
    const pts = [{ coord: [13.4, 52.5], tSec: 300, k: 1 }, { coord: [13.45, 52.5], tSec: 1500, k: 2 }];
    const res = API._buildTransitousBucketPolygons(pts, { timeLimit: 1800, buckets: 3, origin: [52.5, 13.4] });
    expect(res.map(f => f.properties.bucket)).toEqual([0, 1, 2]);
    const areas = res.map(f => turf.area(f));
    expect(areas[1]).toBeGreaterThan(areas[0]);
    expect(areas[2]).toBeGreaterThan(areas[1]);
  });
});
