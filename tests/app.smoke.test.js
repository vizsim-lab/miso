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
const errorToasts = [];
let App, State, EventBus, Events, SavedIsochronesList, ExportService, MapView, Utils, map;

const click = (lat, lng) => EventBus.emit(Events.MAP_CLICK, { latlng: { lat, lng } });
const analysis = () => MapView.getFeatures('analysis');
const savedId = (i) => State.getSavedIsochrones()[i].id;
const markerOf = (key) => [...map._markers].find(m => m === MapView._markers.get(String(key))?.marker);
const el = (id) => document.getElementById(id);
const changeValue = (id, value) => { el(id).value = value; el(id).dispatchEvent(new Event('change')); };
const setCheckbox = (id, checked) => { el(id).checked = checked; el(id).dispatchEvent(new Event('change')); };

beforeAll(async () => {
  const html = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../index.html'), 'utf8');
  document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>')).replace(/<script[\s\S]*?<\/script>/g, '');
  vi.stubGlobal('fetch', fakeFetch);
  URL.createObjectURL = () => 'blob:stub';
  URL.revokeObjectURL = () => {};
  vi.spyOn(console, 'error').mockImplementation((...a) => errors.push(a.map(x => x?.stack || String(x)).join(' ')));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});

  ({ App } = await import('../src/app.js'));
  ({ State } = await import('../src/shared/core/state.js'));
  ({ EventBus, Events } = await import('../src/shared/core/events.js'));
  ({ SavedIsochronesList } = await import('../src/ui/saved-isochrones-list.js'));
  ({ ExportService } = await import('../src/services/export-service.js'));
  ({ MapView } = await import('../src/visualization/map-view.js'));
  ({ Utils } = await import('../src/shared/core/utils.js'));
  const showError = Utils.showError.bind(Utils);
  vi.spyOn(Utils, 'showError').mockImplementation((m, o) => { errorToasts.push(m); showError(m, o); });
  await App.init();
  map = State.getMap();
  map.fire('load');
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('App-Durchlauf (jsdom)', () => {
  it('startet ohne Fehler, eigene Ebenen liegen unter den Beschriftungen', () => {
    expect(map).toBeTruthy();
    expect(errors).toEqual([]);
    const order = map._order;
    expect(order.indexOf('miso-iso-fill')).toBeLessThan(order.indexOf('labels'));
    expect(order.indexOf('miso-analysis-fill')).toBeLessThan(order.indexOf('labels'));
    expect(order.indexOf('miso-pois')).toBeGreaterThan(order.indexOf('labels'));
  });

  it('Einzelmodus: zeichnet die Isochrone und behält den Startmarker', async () => {
    click(52.52, 13.40); await idle();
    const r = State.getLastIsochroneResult();
    expect(r.polygons).toHaveLength(r.buckets);
    expect(map.getSource('miso-iso').data.features).toHaveLength(r.buckets);
    expect(MapView.getFeatures('iso').every(f => f.properties.key === 'current')).toBe(true);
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
    expect(errorToasts).toEqual([]);
  });

  it('langsame Anfrage: Meldung „wird berechnet“, danach weg', async () => {
    delays = [700];
    click(52.52, 13.40); await sleep(450);
    const toast = el('toast');
    expect(toast.hidden).toBe(false);
    expect(toast.textContent).toMatch(/wird berechnet/);
    await idle();
    expect(toast.hidden).toBe(true);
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
    const keys = new Set(MapView.getFeatures('iso').map(f => f.properties.key));
    expect([...keys]).toEqual(State.getSavedIsochrones().map(it => String(it.id)));
  });

  it('Klick auf einen Startpunkt wählt ihn aus (kein neuer Startpunkt)', async () => {
    const n = fetchLog.length;
    const id = savedId(1);
    markerOf(id).getElement().dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await idle();
    expect(State.getSelectedIsochroneStartKey()).toBe(id);
    expect(State.getSavedIsochrones()).toHaveLength(3);
    expect(fetchLog.length).toBe(n);
    expect(document.querySelector(`.saved-isochrone-row[data-id="${id}"]`).classList.contains('saved-isochrone-row--highlight')).toBe(true);
    expect(markerOf(id).getElement().classList.contains('isochrone-start-point-icon--highlight')).toBe(true);
  });

  it('Verschieben eines gemerkten Startpunkts rechnet nur diesen neu', async () => {
    const id = savedId(1);
    const before = State.getSavedIsochrones().map(it => it.field);
    const marker = markerOf(id);
    marker.setLngLat([13.45, 52.53]);
    marker.fire('dragend'); await idle();
    const after = State.getSavedIsochrones();
    expect(after[1].center).toEqual([52.53, 13.45]);
    expect(after[1].field).not.toBe(before[1]);
    expect([after[0].field, after[2].field]).toEqual([before[0], before[2]]);
    expect(markerOf(id).getLngLat()).toEqual({ lng: 13.45, lat: 52.53 });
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
    await App._onEditSavedIsochroneConfig(savedId(1), { ...State.getSavedIsochrones()[1], color: '#22c55e' }); await idle();
    expect(fetchLog.length).toBe(n);
    expect(State.getSavedIsochrones()[1].color).toBe('#22c55e');
    const fills = MapView.getFeatures('iso').filter(f => f.properties.key === String(savedId(1))).map(f => f.properties.fillColor);
    expect(new Set(fills)).toEqual(new Set(['rgb(34,197,94)']));
  });

  it('Bearbeiten-Dialog behält 60 min / 3 Buckets (20-min-Buckets)', async () => {
    await App._onEditSavedIsochroneConfig(savedId(2), { time_limit: 3600, buckets: 3, profile: 'bike', color: '#ef4444' }); await idle();
    SavedIsochronesList._openEditModal(savedId(2));
    expect(el('edit-isochrone-modal-title').textContent).toBe('Startpunkt S3 bearbeiten');
    expect(el('edit-isochrone-bucket-size').value).toBe('20');
    expect(el('edit-isochrone-time').value).toBe('60');
    SavedIsochronesList._onEditApply(); await idle();
    const it2 = State.getSavedIsochrones()[2];
    expect([it2.time_limit, it2.buckets]).toEqual([3600, 3]);
  });

  it('gemischte Bucket-Größen: Überlappung wird über Minuten verglichen', async () => {
    changeValue('config-optimization-mode', 'overlap'); await idle(300);
    expect(el('optimization-status').textContent).toBe('Ausgewählt: 3 Startpunkte.');
    expect(analysis().length).toBeGreaterThan(0);
    expect(analysis().every(f => f.properties.kind === 'overlap' && f.properties.dashed)).toBe(true);
  });

  it('Zeitbudget-Regler in Minuten begrenzt die Überlappung', async () => {
    const range = el('config-opt-global-budget');
    expect([range.min, range.max, range.step]).toEqual(['5', '60', '5']);
    range.value = '20'; range.dispatchEvent(new Event('input')); await idle(400);
    expect(el('config-opt-global-budget-label').textContent).toBe('Max. Zeit: 20 min');
    // Start 3 hat 20-min-Buckets: gemeinsame Fläche gibt es nur genau bei 20 min
    expect(analysis()).toHaveLength(1);
    range.value = range.max; range.dispatchEvent(new Event('input')); await idle(400);
    expect(State.getOptimizationSettings().globalBudgetMin).toBeNull();
  });

  it('Überlappung nach Bearbeiten neu gerechnet', async () => {
    await App._onEditSavedIsochroneConfig(savedId(2), { time_limit: 1800, buckets: 6, profile: 'bike', color: '#ef4444' }); await idle(300);
    expect(analysis().length).toBeGreaterThan(0);
  });

  it('Ausblenden eines Starts rechnet die Überlappung ohne ihn', async () => {
    const id = savedId(0);
    App.toggleSavedIsochroneVisibility(id); await idle(300);
    expect(el('optimization-status').textContent).toBe('Ausgewählt: 2 Startpunkte.');
    expect(MapView.getFeatures('iso').some(f => f.properties.key === String(id))).toBe(false);
    App.toggleSavedIsochroneVisibility(id); await idle(300);
    expect(el('optimization-status').textContent).toBe('Ausgewählt: 3 Startpunkte.');
  });

  it('Systemoptimal wird gezeichnet und mit „Aus“ wieder entfernt', async () => {
    changeValue('config-optimization-mode', 'system_optimal'); await idle(500);
    expect(analysis().length).toBeGreaterThan(0);
    expect(analysis().every(f => f.properties.kind === 'system_optimal')).toBe(true);
    changeValue('config-optimization-mode', 'none'); await idle();
    expect(analysis()).toHaveLength(0);
    expect(map.getSource('miso-analysis').data.features).toHaveLength(0);
  });

  it('Einzugsgebiete: eine Fläche je schnellstem Start (plus Gleichstand)', async () => {
    changeValue('config-optimization-mode', 'catchments'); await idle(500);
    const features = analysis();
    expect(features.length).toBeGreaterThanOrEqual(3);
    expect(features.length).toBeLessThanOrEqual(7);
    expect(features.every(f => f.properties.kind === 'catchment')).toBe(true);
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
    const id = savedId(1);
    document.querySelectorAll('.saved-isochrone-row .btn-close')[1].click(); await idle();
    expect(State.getSavedIsochrones()).toHaveLength(2);
    expect(map._markers.size).toBe(2);
    expect(MapView.getFeatures('iso').some(f => f.properties.key === String(id))).toBe(false);
    expect(State.getSelectedIsochroneStartKey()).toBeNull(); // war ausgewählt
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
    expect(el('context-menu').style.display).toBe('block');
    expect(el('context-menu-clear-pois').style.display).toBe('none');
    el('context-menu-cafes').click(); await idle();
    expect(State.getPois().cafe).toHaveLength(2);
    expect(MapView.getFeatures('pois')).toHaveLength(2);
    expect(MapView.getFeatures('poiRadius')).toHaveLength(1);
    expect(el('toast').textContent).toBe('2 Cafés gefunden.');
  });

  it('zweite Suche am selben Ort: keine Dubletten; „Orte entfernen“ leert die Karte', async () => {
    map.fire('contextmenu', { lngLat: { lat: 52.52, lng: 13.4 }, point: { x: 10, y: 10 }, originalEvent: { preventDefault() {} } });
    expect(el('context-menu-clear-pois').style.display).toBe('');
    el('context-menu-cafes').click(); await idle();
    expect(MapView.getFeatures('pois')).toHaveLength(2);
    el('context-menu-clear-pois').click();
    expect(MapView.getFeatures('pois')).toHaveLength(0);
    expect(State.getPois().cafe).toHaveLength(0);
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
