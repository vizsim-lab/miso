// @vitest-environment jsdom
// App startet mit einem Link: Einstellungen und Startpunkte werden übernommen und neu abgefragt,
// Änderungen landen wieder im Link und im Browser-Speicher.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createFakeNetwork, loadIndexHtml, sleep } from './helpers/app-env.js';

vi.mock('maplibre-gl', async () => {
  const { createMaplibreStub } = await import('./helpers/maplibre-stub.js');
  return { default: createMaplibreStub() };
});
vi.mock('pmtiles', () => ({ Protocol: class { constructor() { this.tile = () => {}; } } }));

const LINK = 'v=1&m=1&p=foot&t=30&b=10&hex=1&cell=500&o=overlap&ob=20'
  + '&s=52.52,13.38,bike,30,6,ef4444;52.52,13.43,foot,20,2,22c55e;52.54,13.41,car,15,3,a855f7,0';
const net = createFakeNetwork();
const errors = [];
let App, State, CONFIG, MapView, map;
const el = (id) => document.getElementById(id);
const settle = async () => { await net.idle(); await sleep(400); };

beforeAll(async () => {
  loadIndexHtml();
  vi.stubGlobal('fetch', net.fetch);
  vi.spyOn(console, 'error').mockImplementation((...a) => errors.push(a.join(' ')));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  localStorage.setItem('miso:state', 'v=1&p=car&t=10&b=5&s=48.1,11.5,car,10,2'); // älterer Zustand im Browser
  window.location.hash = LINK;
  ({ App } = await import('../src/app.js'));
  ({ State } = await import('../src/shared/core/state.js'));
  ({ CONFIG } = await import('../src/core/config.js'));
  ({ MapView } = await import('../src/visualization/map-view.js'));
  await App.init();
  map = State.getMap();
  map.fire('load');
  await settle();
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Start mit Link', () => {
  it('Einstellungen aus dem Link (nicht aus dem Browser-Speicher)', () => {
    expect(CONFIG.REMEMBER_ISOCHRONE_STARTS).toBe(true);
    expect(el('config-remember-isochrone-starts').checked).toBe(true);
    expect(document.querySelector('.profile-btn.active:not(.edit-profile-btn)').dataset.profile).toBe('foot');
    expect([el('config-isochrone-time').value, el('config-isochrone-bucket-size').value, el('config-isochrone-hex-size').value]).toEqual(['30', '10', '500']);
    expect(el('config-optimization-mode').value).toBe('overlap');
    expect(State.getOptimizationSettings().globalBudgetMin).toBe(20);
  });

  it('Startpunkte werden mit eigenen Einstellungen neu abgefragt, Reihenfolge und Farben bleiben', () => {
    const requests = net.log.filter(u => u.includes('/isochrone')).map(u => new URL(u).searchParams);
    expect(requests.map(p => [p.get('point'), p.get('profile'), p.get('time_limit'), p.get('buckets')])).toEqual([
      ['52.52,13.38', 'bike', '1800', '6'], ['52.52,13.43', 'foot', '1200', '2'], ['52.54,13.41', 'car', '900', '3']
    ]);
    const saved = State.getSavedIsochrones();
    expect(saved.map(it => [it.center, it.color, it.visible])).toEqual([
      [[52.52, 13.38], '#ef4444', true], [[52.52, 13.43], '#22c55e', true], [[52.54, 13.41], '#a855f7', false]
    ]);
    expect(map._markers.size).toBe(2);
    expect(MapView.getFeatures('analysis').length).toBeGreaterThan(0); // Überlappung der zwei sichtbaren
    expect(map._lastFit).toBeTruthy(); // auf die Isochronen gezoomt
    expect(errors).toEqual([]);
  });

  it('nach dem Laden steht derselbe Zustand im Link und im Browser', () => {
    expect(window.location.hash).toBe('#' + LINK);
    expect(localStorage.getItem('miso:state')).toBe(LINK);
  });

  it('Änderungen landen im Link', async () => {
    App.toggleSavedIsochroneVisibility(State.getSavedIsochrones()[2].id);
    await settle();
    expect(window.location.hash).toContain('52.54,13.41,car,15,3,a855f7;'.slice(0, -1));
    expect(window.location.hash).not.toContain('a855f7,0');
    el('config-optimization-mode').value = 'catchments';
    el('config-optimization-mode').dispatchEvent(new Event('change'));
    await settle();
    expect(window.location.hash).toContain('&o=catchments&ob=20&');
    expect(localStorage.getItem('miso:state')).toBe(window.location.hash.slice(1));
  });

  it('„Link kopieren“ legt die aktuelle Adresse in die Zwischenablage', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    el('share-btn').click();
    await sleep(10);
    expect(writeText).toHaveBeenCalledWith(window.location.href);
    expect(el('toast').textContent).toBe('Link kopiert.');
  });

  it('„Alle löschen“: Startpunkte verschwinden aus dem Link, Einstellungen bleiben', async () => {
    el('saved-isochrones-clear-all').click();
    await settle();
    expect(window.location.hash).not.toContain('&s=');
    expect(window.location.hash).toContain('p=foot&t=30&b=10');
  });
});
