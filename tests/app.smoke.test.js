// @vitest-environment jsdom
// Durchlauf durch die wichtigsten Abläufe der echten App in jsdom: MapLibre ist durch einen
// Stub ersetzt, alle Netzwerk-Anfragen (GraphHopper, Transitous, Overpass, Photon) sind simuliert.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ghLikeIsochrone, transitStops } from './helpers/synth.js';

vi.mock('maplibre-gl', async () => {
  const { createMaplibreStub } = await import('./helpers/maplibre-stub.js');
  return { default: createMaplibreStub() };
});
vi.mock('pmtiles', () => ({ Protocol: class { constructor() { this.tile = () => {}; } } }));

// ---- Netzwerk simulieren ----
const fetchLog = [];
const pending = new Set();
let delays = [];

function jsonResponse(obj) {
  return new Response(JSON.stringify(obj), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function fakeFetch(url, init = {}) {
  const u = new URL(String(url), 'http://localhost/');
  fetchLog.push(u.toString());
  const delay = delays.length ? delays.shift() : 5;
  const p = new Promise((resolve, reject) => {
    const signal = init && init.signal;
    const t = setTimeout(() => {
      if (u.pathname.endsWith('/isochrone')) {
        const [lat, lng] = u.searchParams.get('point').split(',').map(Number);
        const tl = Number(u.searchParams.get('time_limit'));
        const b = Number(u.searchParams.get('buckets'));
        const iso = ghLikeIsochrone([lng, lat], { buckets: b, rMaxM: 5500 * tl / 1800, timeLimitSec: tl, seed: Math.round(lat * 1000 + lng * 1000) });
        resolve(jsonResponse({ polygons: iso.polygons }));
      } else if (u.pathname.endsWith('/one-to-all')) {
        const [lat, lng] = u.searchParams.get('one').split(',').map(Number);
        const maxMin = Number(u.searchParams.get('maxTravelTime')) || 30;
        const stops = transitStops([lng, lat], { n: 300, maxMin, seed: 3 });
        resolve(jsonResponse({ one: { lat, lon: lng, name: 'START' }, all: stops.map((s, i) => ({ place: { lat: s.coord[1], lon: s.coord[0], name: 'S' + i }, duration: Math.round(s.tSec / 60), k: s.k })) }));
      } else if (u.pathname.endsWith('/interpreter')) {
        resolve(jsonResponse({ elements: [
          { type: 'node', id: 1, lat: 52.521, lon: 13.401, tags: { amenity: 'cafe', name: 'Café Eins' } },
          { type: 'node', id: 2, lat: 52.522, lon: 13.402, tags: { amenity: 'cafe', name: 'Café Zwei' } }
        ] }));
      } else if (u.hostname.includes('photon')) {
        resolve(jsonResponse({ features: [] }));
      } else {
        resolve(new Response('not stubbed', { status: 404 }));
      }
    }, delay);
    if (signal) {
      const abort = () => { clearTimeout(t); reject(new DOMException('The operation was aborted.', 'AbortError')); };
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort);
    }
  });
  pending.add(p);
  p.finally(() => pending.delete(p)).catch(() => {});
  return p;
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function idle(extra = 50) {
  for (let i = 0; i < 200; i++) {
    await sleep(20);
    if (pending.size === 0) break;
  }
  await sleep(extra);
}

// ---- App laden ----
const errors = [];
const alerts = [];
let App, State, EventBus, Events, SavedIsochronesList, OverlapRenderer, ExportService, map;

const click = (lat, lng) => EventBus.emit(Events.MAP_CLICK, { latlng: { lat, lng } });
const el = (id) => document.getElementById(id);
const changeValue = (id, value) => { el(id).value = value; el(id).dispatchEvent(new Event('change')); };
const setCheckbox = (id, checked) => { el(id).checked = checked; el(id).dispatchEvent(new Event('change')); };

beforeAll(async () => {
  const html = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../index.html'), 'utf8');
  document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>')).replace(/<script[\s\S]*?<\/script>/g, '');
  vi.stubGlobal('fetch', fakeFetch);
  vi.stubGlobal('alert', (m) => alerts.push(m));
  URL.createObjectURL = () => 'blob:stub';
  URL.revokeObjectURL = () => {};
  vi.spyOn(console, 'error').mockImplementation((...a) => errors.push(a.map(x => x?.stack || String(x)).join(' ')));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});

  await import('../src/ui/map-layer-controls.js');
  ({ App } = await import('../src/app.js'));
  ({ State } = await import('../src/shared/core/state.js'));
  ({ EventBus, Events } = await import('../src/shared/core/events.js'));
  ({ SavedIsochronesList } = await import('../src/ui/saved-isochrones-list.js'));
  ({ OverlapRenderer } = await import('../src/features/isochrones/overlap-renderer.js'));
  ({ ExportService } = await import('../src/services/export-service.js'));
  await App.init();
  map = State.getMap();
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('App-Durchlauf (jsdom)', () => {
  it('startet ohne Fehler', () => {
    expect(map).toBeTruthy();
    expect(errors).toEqual([]);
  });

  it('Einzelmodus: zeichnet die Isochrone und behält den Startmarker', async () => {
    click(52.52, 13.40); await idle();
    const r = State.getLastIsochroneResult();
    expect(r.polygons).toHaveLength(r.buckets);
    expect(map._markers.size).toBe(1);
    expect(el('export-btn').disabled).toBe(false);
    expect(el('btn-calculate-isochrone').textContent).toBe('Isochronen berechnen');
  });

  it('Profilwechsel rechnet neu', async () => {
    el('profile-car').click(); await idle();
    expect(State.getLastIsochroneResult().profile).toBe('car');
    expect(map._markers.size).toBe(1);
  });

  it('schnelle Klicks: nur die jüngste Antwort zählt', async () => {
    delays = [300, 20];
    click(52.50, 13.30); await sleep(40); click(52.55, 13.50); await idle(400);
    expect(State.getLastIsochroneResult().center).toEqual([52.55, 13.5]);
    expect(alerts).toEqual([]);
  });

  it('Geocoder-Auswahl berechnet eine Isochrone', async () => {
    await App._handleGeocoderSelect(52.53, 13.41, {}); await idle();
    expect(State.getLastIsochroneResult().center).toEqual([52.53, 13.41]);
    expect(map._markers.size).toBe(1);
  });

  it('Bucket-Größe 20 min wird übernommen', () => {
    changeValue('config-isochrone-bucket-size', '20');
    expect(el('config-isochrone-time').step).toBe('20');
    changeValue('config-isochrone-bucket-size', '5');
  });

  it('Startpunkte merken: drei Startpunkte mit Liste und Markern', async () => {
    setCheckbox('config-remember-isochrone-starts', true);
    expect(State.getSavedIsochrones()).toHaveLength(1);
    changeValue('config-isochrone-time', '30');
    click(52.52, 13.38); await idle();
    click(52.52, 13.43); await idle();
    expect(State.getSavedIsochrones()).toHaveLength(3);
    expect(map._markers.size).toBe(3);
    expect(document.querySelectorAll('.saved-isochrone-row')).toHaveLength(3);
  });

  it('Sichtbarkeit umschalten', async () => {
    document.querySelectorAll('.saved-isochrone-eye-btn')[0].click(); await idle();
    expect(map._markers.size).toBe(2);
    expect(State.getSavedIsochrones()[0].visible).toBe(false);
    document.querySelectorAll('.saved-isochrone-eye-btn')[0].click(); await idle();
    expect(map._markers.size).toBe(3);
  });

  it('nur die Farbe ändern löst keine neue Anfrage aus', async () => {
    const n = fetchLog.length;
    await App._onEditSavedIsochroneConfig(1, { ...State.getSavedIsochrones()[1], color: '#22c55e' }); await idle();
    expect(fetchLog.length).toBe(n);
    expect(State.getSavedIsochrones()[1].color).toBe('#22c55e');
  });

  it('Bearbeiten-Dialog behält 60 min / 3 Buckets (20-min-Buckets)', async () => {
    await App._onEditSavedIsochroneConfig(2, { time_limit: 3600, buckets: 3, profile: 'bike', color: '#ef4444' }); await idle();
    SavedIsochronesList._openEditModal(2);
    expect(el('edit-isochrone-bucket-size').value).toBe('20');
    expect(el('edit-isochrone-time').value).toBe('60');
    SavedIsochronesList._onEditApply(); await idle();
    const it2 = State.getSavedIsochrones()[2];
    expect([it2.time_limit, it2.buckets]).toEqual([3600, 3]);
  });

  it('gemischte Bucket-Größen: Überlappung wird über Minuten verglichen', async () => {
    changeValue('config-optimization-mode', 'overlap'); await idle(300);
    expect(el('optimization-status').textContent).toBe('Ausgewählt: 3 Startpunkte.');
    expect(State.getOverlapPolygonLayers().length).toBeGreaterThan(0);
  });

  it('Zeitbudget-Regler in Minuten begrenzt die Überlappung', async () => {
    const range = el('config-opt-global-budget');
    expect([range.min, range.max, range.step]).toEqual(['5', '60', '5']);
    range.value = '20'; range.dispatchEvent(new Event('input')); await idle(400);
    expect(el('config-opt-global-budget-label').textContent).toBe('Max. Zeit: 20 min');
    // Start 3 hat 20-min-Buckets: gemeinsame Fläche gibt es nur genau bei 20 min
    expect(State.getOverlapPolygonLayers()).toHaveLength(1);
    range.value = range.max; range.dispatchEvent(new Event('input')); await idle(400);
    expect(State.getOptimizationSettings().globalBudgetMin).toBeNull();
  });

  it('Überlappung nach Bearbeiten neu gerechnet', async () => {
    await App._onEditSavedIsochroneConfig(2, { time_limit: 1800, buckets: 6, profile: 'bike', color: '#ef4444' }); await idle(300);
    expect(State.getOverlapPolygonLayers().length).toBeGreaterThan(0);
  });

  it('Löcher bleiben beim Zeichnen erhalten (ein Layer pro Fläche)', () => {
    const outer = [[13.30, 52.50], [13.50, 52.50], [13.50, 52.60], [13.30, 52.60], [13.30, 52.50]];
    const hole = [[13.38, 52.54], [13.38, 52.56], [13.42, 52.56], [13.42, 52.54], [13.38, 52.54]];
    const feature = { type: 'Feature', geometry: { type: 'MultiPolygon', coordinates: [[outer, hole], [[[13.6, 52.5], [13.7, 52.5], [13.7, 52.6], [13.6, 52.5]]]] }, properties: {} };
    const a = OverlapRenderer.drawOverlaps([{ bucket: 0, timeLabel: 'Test', feature }]);
    const b = OverlapRenderer.drawSystemOptimalCatchments([{ feature, sumSec: 600, avgSec: 300, timeLabels: ['0–5 min', '0–5 min'] }], [{}, {}]);
    const holesOf = (layers) => layers.reduce((n, l) => n + l._geometry.coordinates.reduce((k, poly) => k + poly.length - 1, 0), 0);
    expect([a.length, holesOf(a), b.length, holesOf(b)]).toEqual([1, 1, 1, 1]);
    a.concat(b).forEach(l => State.getLayerGroup().removeLayer(l));
  });

  it('Systemoptimal wird gezeichnet und mit „Aus“ wieder entfernt', async () => {
    changeValue('config-optimization-mode', 'system_optimal'); await idle(500);
    expect(State.getOverlapPolygonLayers().length).toBeGreaterThan(0);
    changeValue('config-optimization-mode', 'none'); await idle();
    expect(State.getOverlapPolygonLayers()).toHaveLength(0);
  });

  it('Einzugsgebiete: eine Fläche je schnellstem Start (plus Gleichstand)', async () => {
    changeValue('config-optimization-mode', 'catchments'); await idle(500);
    const layers = State.getOverlapPolygonLayers();
    expect(layers.length).toBeGreaterThanOrEqual(3);
    expect(layers.length).toBeLessThanOrEqual(7);
    changeValue('config-optimization-mode', 'none'); await idle();
  });

  it('Hex-Raster aus/an wirkt sofort, ohne neue Abfrage', async () => {
    const n = fetchLog.length;
    setCheckbox('config-isochrone-hex-snap', false); await idle(400);
    expect(State.getSavedIsochrones().every(it => !it.polygons[0].properties._hex_snapped)).toBe(true);
    setCheckbox('config-isochrone-hex-snap', true); await idle(400);
    expect(State.getSavedIsochrones().every(it => it.polygons[0].properties._hex_snapped)).toBe(true);
    expect(State.getSavedIsochrones().every(it => it.field.cells.length > 0)).toBe(true);
    expect(fetchLog.length).toBe(n);
  });

  it('Löschen entfernt Startpunkt und Marker', async () => {
    document.querySelectorAll('.saved-isochrone-row .btn-close')[1].click(); await idle();
    expect(State.getSavedIsochrones()).toHaveLength(2);
    expect(map._markers.size).toBe(2);
  });

  it('Export erzeugt einen GeoJSON-Download', () => {
    let downloaded = null;
    const spy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () { downloaded = this.download; });
    ExportService.exportToGeoJSON();
    spy.mockRestore();
    expect(downloaded).toMatch(/^isochrones_.*\.geojson$/);
  });

  it('POI-Suche über das Kontextmenü zeichnet Cafés', async () => {
    map.fire('contextmenu', { lngLat: { lat: 52.52, lng: 13.4 }, point: { x: 10, y: 10 }, originalEvent: { preventDefault() {} } });
    el('context-menu-cafes').click(); await idle();
    expect(State.getCafeMarkers()).toHaveLength(2);
  });

  it('ÖPNV-Isochrone (Transitous) im Einzelmodus', async () => {
    setCheckbox('config-remember-isochrone-starts', false); await idle();
    el('profile-transit').click(); await idle();
    expect(el('transit-departure-time')._flatpickr).toBeTruthy();
    click(52.52, 13.40); await idle(800);
    const r = State.getLastIsochroneResult();
    expect(r.profile).toBe('transit');
    expect(r.polygons.length).toBeGreaterThan(0);
    expect(r.polygons.every(p => p.properties._hex_snapped)).toBe(true);
    expect(r.source.kind).toBe('transit');
  });

  it('keine Konsolenfehler', () => {
    expect(errors).toEqual([]);
  });
});
