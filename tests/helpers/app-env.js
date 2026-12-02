// Gemeinsame Umgebung für App-Tests in jsdom: index.html laden und alle Netzwerk-Anfragen
// (GraphHopper, Transitous, Overpass, Photon) mit synthetischen Antworten simulieren.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ghLikeIsochrone, transitStops } from './synth.js';

export const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/** Wartet, bis predicate() wahr ist (höchstens timeoutMs). */
export async function waitFor(predicate, timeoutMs = 3000) {
  const end = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > end) throw new Error('waitFor: Zeit abgelaufen');
    await sleep(10);
  }
}

/** Body aus index.html übernehmen (ohne Skripte). */
export function loadIndexHtml() {
  const html = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../index.html'), 'utf8');
  document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>')).replace(/<script[\s\S]*?<\/script>/g, '');
}

function jsonResponse(obj) {
  return new Response(JSON.stringify(obj), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

/**
 * Simuliertes Netz: fetch() mit Verzögerung (ctl.delays, sonst 5 ms) und Abbruch über AbortSignal.
 * log = alle URLs, idle() wartet, bis keine Anfrage mehr offen ist.
 * files: { url: Uint8Array } werden mit Range-Anfragen ausgeliefert (z. B. PMTiles).
 */
export function createFakeNetwork({ files = {} } = {}) {
  const log = [];
  const pending = new Set();
  const ctl = { delays: [] };

  function fetch(url, init = {}) {
    const u = new URL(String(url), 'http://localhost/');
    log.push(u.toString());
    const delay = ctl.delays.length ? ctl.delays.shift() : 5;
    const p = new Promise((resolve, reject) => {
      const signal = init && init.signal;
      const t = setTimeout(() => {
        if (files[u.toString()]) {
          const data = files[u.toString()];
          const m = /bytes=(\d+)-(\d+)/.exec(new Headers(init.headers).get('range') || '');
          const start = m ? Number(m[1]) : 0;
          const end = Math.min(m ? Number(m[2]) : data.length - 1, data.length - 1);
          resolve(new Response(data.slice(start, end + 1), {
            status: 206,
            headers: { 'Content-Range': `bytes ${start}-${end}/${data.length}`, 'Content-Length': String(end - start + 1) }
          }));
        } else if (u.pathname.endsWith('/isochrone')) {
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

  async function idle(extra = 50) {
    for (let i = 0; i < 200; i++) {
      await sleep(20);
      if (pending.size === 0) break;
    }
    await sleep(extra);
  }

  return { fetch, log, pending, ctl, idle };
}
