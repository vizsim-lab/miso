// Zustand als Link: Kodieren, Lesen mit Prüfung, Vorrang Link vor Browser-Speicher, Schreiben.
import { describe, expect, it, vi } from 'vitest';
import { MAX_STARTS, Permalink, STORAGE_KEY } from '../src/shared/core/permalink.js';

const snap = {
  remember: true, profile: 'foot', timeMin: 30, bucketMin: 10, hex: false, cellM: 500,
  optMode: 'overlap', optBudgetMin: 20, population: true,
  starts: [
    { lat: 52.520004, lng: 13.38, profile: 'bike', timeMin: 30, buckets: 6, color: '#EF4444', visible: true },
    { lat: 52.5, lng: 13.43, profile: 'transit', timeMin: 20, buckets: 2, color: null, visible: false }
  ]
};
const memoryStorage = (init = {}) => {
  const data = new Map(Object.entries(init));
  return { getItem: k => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k), data };
};

describe('Permalink', () => {
  it('lesbar ohne Prozent-Kodierung, Hin- und Rückweg ergibt dasselbe', () => {
    const hash = Permalink.encode(snap);
    expect(hash).toBe('v=1&m=1&p=foot&t=30&b=10&hex=0&cell=500&o=overlap&ob=20&pop=1&s=52.52,13.38,bike,30,6,ef4444;52.5,13.43,transit,20,2,,0');
    const back = Permalink.decode('#' + hash);
    expect(back).toEqual({ ...snap, starts: [{ ...snap.starts[0], lat: 52.52, color: '#ef4444' }, snap.starts[1]] });
    expect(Permalink.encode(back)).toBe(hash);
  });

  it('Einzelmodus ohne Optimierung: kurze Form', () => {
    const hash = Permalink.encode({ ...snap, remember: false, optMode: 'none', population: false, starts: [{ lat: 1, lng: 2, profile: 'car', timeMin: 15, buckets: 3 }] });
    expect(hash).toBe('v=1&p=foot&t=30&b=10&hex=0&cell=500&s=1,2,car,15,3');
  });

  it('Unsinn wird verworfen: falsche Version, kaputte Startpunkte, unbekannte Werte', () => {
    expect(Permalink.decode('')).toBeNull();
    expect(Permalink.decode('p=bike&s=1,2,bike,10,2')).toBeNull();
    const d = Permalink.decode('v=1&p=<x>&t=999&b=0&cell=333&o=evil&ob=5&s=91,0,bike,10,2;1,2,bike,10,2;,,bike,10,2;1,2,bi ke,10,2;1,2,bike,10,99;1,2,car,10,2,zzzzzz');
    expect(d).toMatchObject({ profile: null, timeMin: null, bucketMin: null, cellM: null, optMode: 'none', optBudgetMin: null, hex: null });
    expect(d.starts).toEqual([
      { lat: 1, lng: 2, profile: 'bike', timeMin: 10, buckets: 2, color: null, visible: true },
      { lat: 1, lng: 2, profile: 'car', timeMin: 10, buckets: 2, color: null, visible: true }
    ]);
    const many = Array.from({ length: MAX_STARTS + 5 }, (_, i) => `1,${i},bike,10,2`).join(';');
    expect(Permalink.decode(`v=1&s=${many}`).starts).toHaveLength(MAX_STARTS);
  });

  it('Link hat Vorrang vor dem Browser-Speicher; gesperrter Speicher stört nicht', () => {
    const storage = memoryStorage({ [STORAGE_KEY]: 'v=1&p=car&t=10&b=5' });
    expect(Permalink.read({ hash: '#v=1&p=foot&t=20&b=5', storage })).toMatchObject({ source: 'link', snapshot: { profile: 'foot' } });
    expect(Permalink.read({ hash: '#kaputt', storage })).toMatchObject({ source: 'storage', snapshot: { profile: 'car' } });
    expect(Permalink.read({ hash: '', storage: memoryStorage() })).toBeNull();
    const locked = { getItem() { throw new Error('SecurityError'); } };
    expect(Permalink.read({ hash: '', storage: locked })).toBeNull();
  });

  it('Schreiben: Hash per replaceState, leer entfernt Hash und Speicher', () => {
    const loc = { pathname: '/miso/', search: '?x=1', hash: '' };
    const hist = { state: null, replaceState: vi.fn((s, t, url) => { loc.hash = url.includes('#') ? url.slice(url.indexOf('#')) : ''; }) };
    const storage = memoryStorage();
    Permalink.write('v=1&p=bike', { location: loc, history: hist, storage });
    expect(hist.replaceState).toHaveBeenLastCalledWith(null, '', '/miso/?x=1#v=1&p=bike');
    expect(storage.getItem(STORAGE_KEY)).toBe('v=1&p=bike');
    Permalink.write('v=1&p=bike', { location: loc, history: hist, storage });
    expect(hist.replaceState).toHaveBeenCalledTimes(1); // unverändert → kein Aufruf
    Permalink.write('', { location: loc, history: hist, storage });
    expect(hist.replaceState).toHaveBeenLastCalledWith(null, '', '/miso/?x=1');
    expect(storage.getItem(STORAGE_KEY)).toBeNull();
  });
});
