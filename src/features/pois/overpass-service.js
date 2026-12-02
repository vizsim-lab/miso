// ==== Overpass Service: POIs aus OpenStreetMap ====
// Eine Abfrage für Knoten, Wege und Relationen (`nwr`), Wege/Relationen kommen als Mittelpunkt
// (`out center`) – kein Zusammensetzen von Geometrien. Pro Server 15 s Zeit, dann der nächste.

import { CONFIG } from '../../core/config.js';

const REQUEST_TIMEOUT_MS = 15000;
const DEFAULT_SERVERS = [
  'https://overpass-api.de/api/',
  'https://overpass.kumi.systems/api/',
  'https://maps.mail.ru/osm/tools/overpass/api/',
  'https://overpass.openstreetmap.ru/api/'
];

export const POI_TYPES = {
  cafe: { values: ['cafe'], label: 'Cafés', defaultName: 'Unbenanntes Café' },
  restaurant: { values: ['restaurant'], label: 'Restaurants', defaultName: 'Unbenanntes Restaurant' },
  bar: { values: ['bar', 'pub'], label: 'Bars/Kneipen', defaultName: 'Unbenannte Bar' }
};

/** Signal, das nach ms abbricht – oder wenn das Signal des Aufrufers abbricht. */
function withTimeout(signal, ms) {
  if (typeof AbortSignal === 'undefined' || typeof AbortSignal.timeout !== 'function') return signal;
  const timeout = AbortSignal.timeout(ms);
  if (!signal) return timeout;
  return typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, timeout]) : signal;
}

export const OverpassService = {
  _servers() {
    return CONFIG.OVERPASS_SERVERS?.length ? CONFIG.OVERPASS_SERVERS : DEFAULT_SERVERS;
  },

  /** Overpass-Abfrage mit Server-Fallback. Wirft eine Fehlermeldung für die Oberfläche. */
  async _query(query, { signal } = {}) {
    let lastProblem = null;
    for (const base of this._servers()) {
      const url = base.replace(/\/?$/, '/') + 'interpreter';
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: `data=${encodeURIComponent(query)}`,
          signal: withTimeout(signal, REQUEST_TIMEOUT_MS)
        });
        if (res.ok) return await res.json();
        lastProblem = res.status === 504 || res.status === 429 ? 'timeout' : `HTTP ${res.status}`;
      } catch (err) {
        if (signal?.aborted) throw err; // vom Aufrufer abgebrochen
        lastProblem = err?.name === 'TimeoutError' ? 'timeout' : 'network';
        console.warn(`Overpass ${url} fehlgeschlagen:`, err?.message || err);
      }
    }
    if (lastProblem === 'timeout') {
      throw new Error('Overpass hat nicht rechtzeitig geantwortet – bitte näher heranzoomen oder später erneut versuchen.');
    }
    throw new Error('Overpass ist gerade nicht erreichbar – bitte später erneut versuchen.');
  },

  /**
   * POIs eines Typs im Umkreis.
   * @param {'cafe'|'restaurant'|'bar'} poiType
   * @returns {Promise<Array<{ id:string, type:string, lat:number, lng:number, name:string, tags:Object }>>}
   */
  async search(poiType, lat, lng, radiusM, { signal } = {}) {
    const def = POI_TYPES[poiType];
    if (!def) throw new Error(`Unbekannter POI-Typ: ${poiType}`);
    const match = def.values.length === 1 ? `["amenity"="${def.values[0]}"]` : `["amenity"~"^(${def.values.join('|')})$"]`;
    const query = `[out:json][timeout:12];nwr${match}(around:${Math.round(radiusM)},${lat},${lng});out center tags;`;
    const data = await this._query(query, { signal });
    return (data?.elements || []).map((el) => {
      const pLat = Number(el.lat ?? el.center?.lat);
      const pLng = Number(el.lon ?? el.center?.lon);
      if (!Number.isFinite(pLat) || !Number.isFinite(pLng)) return null;
      return { id: `${el.type}/${el.id}`, type: el.type, lat: pLat, lng: pLng, name: el.tags?.name || def.defaultName, tags: el.tags || {} };
    }).filter(Boolean);
  }
};
