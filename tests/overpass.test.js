// Overpass: Abfrage (nwr + out center), Mittelpunkte von Wegen, Server-Fallback, Zeitlimit, Abbruch.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONFIG } from '../src/core/config.js';
import { OverpassService } from '../src/features/pois/overpass-service.js';

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
const queryOf = (init) => decodeURIComponent(String(init.body).replace(/^data=/, ''));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('OverpassService.search', () => {
  it('eine Abfrage für Knoten, Wege und Relationen; Wege kommen als Mittelpunkt', async () => {
    const calls = [];
    vi.stubGlobal('fetch', async (url, init) => {
      calls.push({ url, query: queryOf(init) });
      return json({ elements: [
        { type: 'node', id: 1, lat: 52.5, lon: 13.4, tags: { amenity: 'pub', name: 'Eck' } },
        { type: 'way', id: 2, center: { lat: 52.51, lon: 13.41 }, tags: { amenity: 'bar' } },
        { type: 'relation', id: 3, tags: { amenity: 'bar' } } // ohne Koordinaten → weg
      ] });
    });
    const places = await OverpassService.search('bar', 52.5, 13.4, 600);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(CONFIG.OVERPASS_SERVERS[0] + 'interpreter');
    expect(calls[0].query).toBe('[out:json][timeout:12];nwr["amenity"~"^(bar|pub)$"](around:600,52.5,13.4);out center tags;');
    expect(places).toEqual([
      { id: 'node/1', type: 'node', lat: 52.5, lng: 13.4, name: 'Eck', tags: { amenity: 'pub', name: 'Eck' } },
      { id: 'way/2', type: 'way', lat: 52.51, lng: 13.41, name: 'Unbenannte Bar', tags: { amenity: 'bar' } }
    ]);
  });

  it('nächster Server, wenn einer ausfällt', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const urls = [];
    vi.stubGlobal('fetch', async (url) => {
      urls.push(url);
      if (urls.length === 1) throw new TypeError('Failed to fetch');
      if (urls.length === 2) return json({}, 503);
      return json({ elements: [{ type: 'node', id: 5, lat: 1, lon: 2, tags: { amenity: 'cafe' } }] });
    });
    const places = await OverpassService.search('cafe', 1, 2, 100);
    expect(urls).toHaveLength(3);
    expect(places[0].name).toBe('Unbenanntes Café');
  });

  it('alle Server überlastet: verständliche Meldung', async () => {
    vi.stubGlobal('fetch', async () => json({}, 504));
    await expect(OverpassService.search('restaurant', 1, 2, 100)).rejects.toThrow(/nicht rechtzeitig geantwortet/);
  });

  it('Abbruch durch den Aufrufer wird nicht als Serverfehler behandelt', async () => {
    const controller = new AbortController();
    let calls = 0;
    vi.stubGlobal('fetch', (url, init) => new Promise((_, reject) => {
      calls++;
      init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    const p = OverpassService.search('cafe', 1, 2, 100, { signal: controller.signal });
    controller.abort();
    await expect(p).rejects.toThrow(/aborted/);
    expect(calls).toBe(1); // kein weiterer Server
  });

  it('unbekannter Typ', async () => {
    await expect(OverpassService.search('kiosk', 1, 2, 100)).rejects.toThrow(/Unbekannter POI-Typ/);
  });
});
