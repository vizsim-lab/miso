// @vitest-environment jsdom
// Einwohner in Reichweite in der App: Link mit pop=1 → Zählung im Hauptthread-Ersatz des Workers,
// Anzeige in Tooltip, Liste, Analyse und Export. Kacheln kommen aus dem Test-Archiv.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CONFIG } from '../src/core/config.js';
import { createFakeNetwork, loadIndexHtml, waitFor } from './helpers/app-env.js';

vi.mock('maplibre-gl', async () => {
  const { createMaplibreStub } = await import('./helpers/maplibre-stub.js');
  return { default: createMaplibreStub() };
});

const archive = new Uint8Array(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/population-test.pmtiles')));
const net = createFakeNetwork({ files: { [CONFIG.POPULATION_PMTILES_URL]: archive } });
const errors = [];
let App, State, MapView;
const el = (id) => document.getElementById(id);

beforeAll(async () => {
  loadIndexHtml();
  vi.stubGlobal('fetch', net.fetch);
  vi.spyOn(console, 'error').mockImplementation((...a) => errors.push(a.join(' ')));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  window.location.hash = 'v=1&m=1&p=bike&t=20&b=5&hex=1&cell=250&o=catchments&pop=1'
    + '&s=52.52,13.38,bike,20,4,ef4444;52.52,13.43,bike,20,4,22c55e';
  ({ App } = await import('../src/app.js'));
  ({ State } = await import('../src/shared/core/state.js'));
  ({ MapView } = await import('../src/visualization/map-view.js'));
  await App.init();
  State.getMap().fire('load');
  await waitFor(() => MapView.getFeatures('iso').some(f => f.properties.tooltip.includes('Einwohner')), 8000);
  await waitFor(() => MapView.getFeatures('analysis').some(f => f.properties.tooltip.includes('Einwohner')), 8000);
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Einwohner in Reichweite', () => {
  it('Schalter aus dem Link übernommen, nur mit Einwohner-Archiv sichtbar', () => {
    expect(el('config-population-count').checked).toBe(true);
    expect(el('population-count-group').style.display).toBe('');
  });

  it('Tooltip je Bucket: Einwohner bis zur Obergrenze, kumuliert', () => {
    const tips = MapView.getFeatures('iso').filter(f => f.properties.key === String(State.getSavedIsochrones()[0].id))
      .sort((a, b) => a.properties.bucket - b.properties.bucket)
      .map(f => f.properties.tooltip);
    expect(tips[0]).toMatch(/^0–5 min<br><span class="tooltip-population">Einwohner bis 5 min: ≈ [\d.]+<\/span>$/);
    const nums = tips.map(t => Number(t.match(/≈ ([\d.]+)/)[1].replaceAll('.', '')));
    expect(nums).toEqual([...nums].sort((a, b) => a - b));
    expect(nums.at(-1)).toBeGreaterThan(0);
  });

  it('Liste zeigt die Einwohner im ganzen Zeitlimit', () => {
    const rows = [...document.querySelectorAll('.saved-isochrone-row')].map(r => r.textContent);
    expect(rows).toHaveLength(2);
    rows.forEach(t => expect(t).toMatch(/S\d \| bike \| 20 min \| 4 Buckets \| ≈ [\d.]+ EW/));
  });

  it('Einzugsgebiete mit Einwohnern', () => {
    const tips = MapView.getFeatures('analysis').map(f => f.properties.tooltip);
    expect(tips.every(t => /Einwohner: ≈ [\d.]+/.test(t))).toBe(true);
  });

  it('Export enthält die Einwohner je Bucket', async () => {
    const { ExportService } = await import('../src/services/export-service.js');
    let json = null;
    const OrigBlob = globalThis.Blob;
    vi.stubGlobal('Blob', class extends OrigBlob { constructor(parts, opts) { super(parts, opts); json = JSON.parse(parts[0]); } });
    URL.createObjectURL = () => 'blob:stub';
    URL.revokeObjectURL = () => {};
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    ExportService.exportToGeoJSON({ populationOf: (r) => App._populationOf(r) });
    click.mockRestore();
    const props = json.features.filter(f => f.properties.center_index === 0).map(f => f.properties.population);
    expect(props.every(Number.isInteger)).toBe(true);
    expect(props).toEqual([...props].sort((a, b) => a - b));
  });

  it('Ausschalten entfernt die Zahlen wieder', async () => {
    const cb = el('config-population-count');
    cb.checked = false;
    cb.dispatchEvent(new Event('change'));
    await waitFor(() => MapView.getFeatures('analysis').every(f => !f.properties.tooltip.includes('Einwohner')), 5000);
    expect(MapView.getFeatures('iso').some(f => f.properties.tooltip.includes('Einwohner'))).toBe(false);
    expect(errors).toEqual([]);
  });
});
