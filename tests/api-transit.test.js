// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONFIG } from '../src/core/config.js';
import { API, ApiError } from '../src/shared/domain/api.js';

// MOTIS one-to-all: { one, all: [{ place: { lat, lon }, duration (min), k }] }
function motisResponse(entries) {
  return { one: { lat: 52.52, lon: 13.4 }, all: entries.map(([lat, lon, duration, k]) => ({ place: { lat, lon, name: 'S' }, duration, k })) };
}

describe('Transitous-Antwort nach Schema lesen', () => {
  it('Start zuerst, dann Haltestellen mit Dauer in Sekunden und k', () => {
    const sources = API._transitSourcesFromResponse(motisResponse([[52.5, 13.41, 7, 1], [52.51, 13.42, 3, 0]]), [52.52, 13.4]);
    expect(sources).toEqual([
      { lat: 52.52, lng: 13.4, tSec: 0, k: 0 },
      { lat: 52.5, lng: 13.41, tSec: 420, k: 1 },
      { lat: 52.51, lng: 13.42, tSec: 180, k: 0 }
    ]);
  });

  it('überspringt unvollständige Einträge', () => {
    const json = { all: [{ place: { lat: 52.5 }, duration: 5, k: 1 }, { duration: 5 }, { place: { lat: 52.5, lon: 13.4 }, k: 1 }] };
    expect(API._transitSourcesFromResponse(json, [52.52, 13.4])).toHaveLength(1);
  });

  it('ohne k: über 15 min Fahrt angenommen, sonst Fußweg', () => {
    const json = { all: [{ place: { lat: 52.5, lon: 13.4 }, duration: 20 }, { place: { lat: 52.5, lon: 13.41 }, duration: 10 }] };
    expect(API._transitSourcesFromResponse(json, [52.52, 13.4]).slice(1).map(s => s.k)).toEqual([1, 0]);
  });
});

describe('Transitous-Abfrage', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('fragt nur die konfigurierte URL ab, ohne transitModes', async () => {
    const urls = [];
    vi.stubGlobal('fetch', async (url) => {
      urls.push(String(url));
      return new Response(JSON.stringify(motisResponse([[52.5, 13.41, 7, 1]])), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const res = await API.fetchIsochrone([52.52, 13.4], { profile: 'transit', time_limit: 1800, buckets: 6 });
    expect(res.transitSources).toHaveLength(2);
    expect(urls).toHaveLength(1);
    const u = new URL(urls[0]);
    expect(`${u.origin}${u.pathname}`).toBe(CONFIG.TRANSITOUS_ONE_TO_ALL_URL);
    expect(u.searchParams.get('one')).toBe('52.52,13.4');
    expect(u.searchParams.get('maxTravelTime')).toBe('30');
    expect(u.searchParams.get('maxPreTransitTime')).toBe('900');
    expect(u.searchParams.has('transitModes')).toBe(false);
  });

  it('meldet, wenn keine Haltestelle erreichbar ist', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ one: {}, all: [] }), { status: 200 }));
    await expect(API.fetchIsochrone([52.52, 13.4], { profile: 'transit', time_limit: 1800 })).rejects.toThrow(/Keine Haltestelle/);
  });

  it('gibt HTTP-Fehler mit Status weiter', async () => {
    vi.stubGlobal('fetch', async () => new Response('kaputt', { status: 500 }));
    await expect(API.fetchIsochrone([52.52, 13.4], { profile: 'transit', time_limit: 1800 })).rejects.toThrow(/Transitous-Fehler 500/);
  });
});

describe('Fehlermeldungen für die Oberfläche', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('GraphHopper: Text aus „message“ statt rohem JSON', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ message: 'Point 0 is out of bounds' }), { status: 400 }));
    const err = await API.fetchIsochrone([0, 0], { profile: 'bike', time_limit: 600, buckets: 2 }).catch(e => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.message).toBe('Isochrone-Fehler 400: Point 0 is out of bounds');
  });

  it('Server nicht erreichbar; Abbruch bleibt AbortError', async () => {
    vi.stubGlobal('fetch', async () => { throw new TypeError('Failed to fetch'); });
    await expect(API.fetchIsochrone([52.5, 13.4], { profile: 'bike' })).rejects.toThrow('Isochronen-Server nicht erreichbar (Failed to fetch).');
    vi.stubGlobal('fetch', async () => { throw new DOMException('aborted', 'AbortError'); });
    await expect(API.fetchIsochrone([52.5, 13.4], { profile: 'bike' })).rejects.toMatchObject({ name: 'AbortError' });
  });
});
