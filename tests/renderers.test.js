// Feature-Builder für die Karte: Isochronen, Analyse und POIs (reine Funktionen).
import { describe, expect, it } from 'vitest';
import { IsochroneRenderer } from '../src/features/isochrones/isochrone-renderer.js';
import { OverlapRenderer } from '../src/features/isochrones/overlap-renderer.js';
import { PoiRenderer } from '../src/features/pois/poi-renderer.js';

const square = (x, y, d) => [[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]];
const poly = (x, y, d, props = {}) => ({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [square(x, y, d)] }, properties: props });

const outer = square(13.30, 52.50, 0.2);
const hole = [[13.38, 52.54], [13.38, 52.56], [13.42, 52.56], [13.42, 52.54], [13.38, 52.54]];
const withHole = { type: 'Feature', geometry: { type: 'MultiPolygon', coordinates: [[outer, hole], [square(13.6, 52.5, 0.1)]] }, properties: {} };
const holesOf = (features) => features.reduce((n, f) => n + f.geometry.coordinates.reduce((k, p) => k + p.length - 1, 0), 0);

describe('IsochroneRenderer.toFeatures', () => {
  const result = { time_limit: 900, buckets: 3, polygons: [poly(0, 0, 3, { bucket: 2 }), poly(0, 0, 1, { bucket: 0 }), poly(0, 0, 2, { bucket: 1 })] };

  it('ein Feature pro Bucket, innerer Bucket oben, Tooltip mit Zeitintervall', () => {
    const features = IsochroneRenderer.toFeatures(result, { key: 7, color: '#ef4444' });
    expect(features.map(f => f.properties.bucket)).toEqual([2, 0, 1]);
    expect(features.map(f => f.properties.sortKey)).toEqual([1, 3, 2]);
    expect(features.every(f => f.properties.key === '7')).toBe(true);
    expect(features.find(f => f.properties.bucket === 0).properties.tooltip).toBe('0–5 min');
    expect(features[0].properties.fillColor).toBe('rgb(239,68,68)');
    // innen kräftiger als außen
    const op = (b) => features.find(f => f.properties.bucket === b).properties.fillOpacity;
    expect(op(0)).toBeGreaterThan(op(2));
  });

  it('ohne Bucket-Angabe: größere Fläche = äußerer Bucket', () => {
    const features = IsochroneRenderer.toFeatures({ time_limit: 600, buckets: 2, polygons: [poly(0, 0, 2), poly(0, 0, 1)] }, { key: 'current' });
    expect(features.map(f => f.properties.bucket)).toEqual([1, 0]);
  });

  it('kaputte Ringe werden verworfen, offene geschlossen', () => {
    const open = { type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1]], [[0, 0], [1, 1]]] }, properties: { bucket: 0 } };
    const [f] = IsochroneRenderer.toFeatures({ time_limit: 300, buckets: 1, polygons: [open, { type: 'Feature', geometry: null }] }, { key: 1 });
    expect(f.geometry.coordinates).toEqual([[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]]);
  });
});

describe('OverlapRenderer', () => {
  it('Überlappung: gestrichelt, Löcher bleiben erhalten, kürzere Zeit oben', () => {
    const features = OverlapRenderer.overlapFeatures([
      { bucket: 1, timeLabel: 'bis 10 min', feature: withHole },
      { bucket: 0, timeLabel: 'bis 5 min', feature: poly(13.4, 52.52, 0.01) }
    ]);
    expect(features).toHaveLength(2);
    expect(holesOf([features[0]])).toBe(1);
    expect(features.every(f => f.properties.dashed && f.properties.kind === 'overlap')).toBe(true);
    expect(features[1].properties.sortKey).toBeGreaterThan(features[0].properties.sortKey);
    expect(features[0].properties.tooltip).toBe('Von allen erreichbar: bis 10 min');
  });

  it('Systemoptimal: grün = kleinste Summe, beste Fläche dunkel umrandet', () => {
    const items = [{ id: 1 }, { id: 2 }];
    const features = OverlapRenderer.systemOptimalFeatures([
      { feature: withHole, sumSec: 600, avgSec: 300, timeLabels: ['0–5 min', '5–10 min'] },
      { feature: poly(13.4, 52.52, 0.01), sumSec: 1800, avgSec: 900, timeLabels: ['10–15 min', '15–20 min'] }
    ], items);
    expect(holesOf([features[0]])).toBe(1);
    expect(features[0].properties.fillColor).toBe('rgb(46,204,113)');
    expect(features[1].properties.fillColor).toBe('rgb(231,76,60)');
    expect(features[0].properties.lineColor).toBe('#111');
    expect(features[0].properties.sortKey).toBeGreaterThan(features[1].properties.sortKey);
    expect(features[0].properties.tooltip).toContain('S1: 0–5 min');
  });

  it('Einzugsgebiete: Farbe des schnellsten Starts, Gleichstand grau; Tooltip escaped', () => {
    const items = [{ id: 1, color: '#ef4444' }, { id: 2, color: '#22c55e' }];
    const features = OverlapRenderer.catchmentFeatures([
      { startIndex: 1, tie: false, startIndices: [1], feature: poly(0, 0, 1) },
      { startIndex: 0, tie: true, startIndices: [0, 1], feature: poly(1, 0, 1) }
    ], items);
    expect(features[0].properties.fillColor).toBe('#22c55e');
    expect(features[0].properties.tooltip).toBe('Am schnellsten: S2');
    expect(features[1].properties.fillColor).toBe('#8a8f98');
    expect(features[1].properties.tooltip).toBe('Gleich schnell: S1, S2');
  });

  it('Linien und Punkte werden nicht als Fläche gezeichnet', () => {
    const line = { type: 'Feature', geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] } };
    expect(OverlapRenderer.overlapFeatures([{ bucket: 0, timeLabel: 'x', feature: line }])).toEqual([]);
  });
});

describe('PoiRenderer', () => {
  const place = {
    lat: 52.5, lng: 13.4, name: '<b>Café</b>',
    tags: { website: 'javascript:alert(1)', phone: '"030"', 'addr:street': 'A<script>', 'addr:housenumber': '1' }
  };

  it('Popup: alle Werte escaped, nur http(s)-Links', () => {
    const html = PoiRenderer.popupHtml(place);
    expect(html).toContain('&lt;b&gt;Café&lt;/b&gt;');
    expect(html).toContain('A&lt;script&gt; 1');
    expect(html).toContain('Tel: &quot;030&quot;');
    expect(html).not.toContain('javascript:');
    expect(PoiRenderer.popupHtml({ name: 'x', tags: { website: 'example.org/menu' } })).toContain('href="https://example.org/menu"');
  });

  it('Features: Farbe je Typ, ungültige Koordinaten fallen weg', () => {
    const features = PoiRenderer.toFeatures({ cafe: [place, { lat: NaN, lng: 1, name: 'x' }], bar: [{ lat: 1, lng: 2, name: 'Bar' }] });
    expect(features).toHaveLength(2);
    expect(features.map(f => f.properties.poiType)).toEqual(['cafe', 'bar']);
    expect(features[0].geometry.coordinates).toEqual([13.4, 52.5]);
    expect(features[0].properties.tooltip).toContain('&lt;b&gt;');
  });

  it('Suchradius als geschlossener Kreis', () => {
    const ring = PoiRenderer.radiusFeature(52.5, 13.4, 600).geometry.coordinates[0];
    expect(ring).toHaveLength(65);
    expect(ring[0]).toEqual(ring[64]);
    const dLatM = (ring[16][1] - 52.5) * 111320;
    expect(dLatM).toBeCloseTo(600, -1);
  });
});
