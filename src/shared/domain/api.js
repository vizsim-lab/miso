// ==== API-Funktionen ====

import { CONFIG, isTransitProfileEnabled } from '../../core/config.js';
import { ConfigSetupHandlers } from '../../ui/config-setup-handlers.js';

/** Fehler, dessen Text so in der Oberfläche stehen kann. */
export class ApiError extends Error {}

/** Lesbare Meldung aus einer Fehlerantwort (GraphHopper/MOTIS schicken JSON mit „message“). */
async function errorDetail(res, maxLen) {
  const txt = await res.text().catch(() => '');
  try {
    const json = JSON.parse(txt);
    const msg = json?.message || json?.error?.message;
    if (msg) return String(msg).slice(0, maxLen);
  } catch (_) { /* kein JSON */ }
  return txt.slice(0, maxLen);
}

export const API = {
  _isTransitProfile(profile) {
    const p = String(profile || '').toLowerCase();
    return p === 'transit' || p === 'pt' || p === 'oepnv' || p === 'oev' || p === 'public_transport';
  },

  _isTransitEnabled() {
    return isTransitProfileEnabled();
  },

  /**
   * Isochrone abfragen:
   * - Standard: GraphHopper-Server (GET /isochrone)
   * - ÖPNV-Profil: Transitous one-to-all (erreichte Haltestellen)
   * @param {[number, number]} point - [lat, lng]
   * @param {Object} options - { time_limit (Sekunden), buckets, profile, reverse_flow, signal (AbortSignal) }
   * @returns {Promise<Object>} - GraphHopper: { polygons }, ÖPNV: { transitSources }
   */
  async fetchIsochrone(point, options = {}) {
    const timeLimit = options.time_limit ?? CONFIG.ISOCHRONE_TIME_LIMIT;
    const buckets = options.buckets ?? CONFIG.ISOCHRONE_BUCKETS;
    const profile = options.profile ?? CONFIG.PROFILE;
    if (this._isTransitProfile(profile)) {
      if (!this._isTransitEnabled()) {
        throw new ApiError('ÖPNV-Profil ist deaktiviert (TRANSIT_PROFILE_ENABLED / GitHub-Pages-Auto-Disable).');
      }
      return this._fetchTransitousIsochrone(point, { timeLimit, signal: options.signal });
    }

    const reverseFlow = options.reverse_flow !== undefined ? options.reverse_flow : false;
    const pointStr = `${point[0]},${point[1]}`;
    const params = new URLSearchParams({
      point: pointStr,
      time_limit: String(timeLimit),
      distance_limit: "0",
      profile: profile,
      buckets: String(buckets),
      reverse_flow: String(reverseFlow)
    });

    const url = `${CONFIG.GH_ISOCHRONE_URL}?${params}`;
    let res;
    try {
      res = await fetch(url, { signal: options.signal });
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      throw new ApiError(`Isochronen-Server nicht erreichbar (${err?.message || err}).`, { cause: err });
    }
    if (!res.ok) {
      throw new ApiError(`Isochrone-Fehler ${res.status}: ${await errorDetail(res, 200)}`);
    }

    return res.json();
  },

  /**
   * MOTIS one-to-all lesen: { one, all: [{ place: { lat, lon }, duration, k }] }.
   * duration ist in Minuten (MOTIS rechnet in Minuten), k = Anzahl genutzter Verbindungen
   * (0 = nur zu Fuß, 1 = direkt, 2 = ein Umstieg …).
   * @param {Object} json
   * @param {[number, number]} origin - Startpunkt [lat, lng]
   * @returns {Array<{lat:number, lng:number, tSec:number, k:number}>} - Start (t = 0) + erreichte Haltestellen
   */
  _transitSourcesFromResponse(json, origin) {
    const maxWalkSec = Number(CONFIG.TRANSITOUS_MAX_PRE_POST_WALK_SEC ?? 900);
    const sources = [{ lat: Number(origin[0]), lng: Number(origin[1]), tSec: 0, k: 0 }];
    for (const it of Array.isArray(json?.all) ? json.all : []) {
      const lat = Number(it?.place?.lat);
      const lng = Number(it?.place?.lon);
      const minutes = Number(it?.duration);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(minutes)) continue;
      const tSec = Math.abs(minutes) * 60;
      const k = Number.isFinite(Number(it?.k)) ? Number(it.k) : (tSec > maxWalkSec ? 1 : 0);
      sources.push({ lat, lng, tSec, k });
    }
    return sources;
  },

  _buildTransitousParams(point, maxTravelTimeMin) {
    // Nur was vom Standard abweicht bzw. zum Fußweg-Modell gehört (maxPreTransitTime).
    // transitModes fehlt absichtlich: Standard = alle Verkehrsmittel.
    return new URLSearchParams({
      one: `${point[0]},${point[1]}`,
      maxTravelTime: String(maxTravelTimeMin),
      time: ConfigSetupHandlers.getTransitDepartureTime().toISOString(),
      maxPreTransitTime: String(CONFIG.TRANSITOUS_MAX_PRE_POST_WALK_SEC ?? 900),
      maxTransfers: String(CONFIG.TRANSITOUS_MAX_TRANSFERS ?? 14)
    });
  },

  /**
   * Erreichte Haltestellen von Transitous holen. Die Fläche (Zeitfeld) rechnet der Worker.
   * @returns {Promise<{ transitSources: Array }>}
   */
  async _fetchTransitousIsochrone(point, { timeLimit, signal }) {
    const maxTravelTimeMin = Math.max(1, Math.round((timeLimit || 600) / 60));
    const url = `${CONFIG.TRANSITOUS_ONE_TO_ALL_URL}?${this._buildTransitousParams(point, maxTravelTimeMin)}`;
    let res;
    try {
      res = await fetch(url, { headers: { Accept: 'application/json' }, signal });
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      throw new ApiError(`Transitous ist nicht erreichbar (${err?.message || err}).`, { cause: err });
    }
    if (!res.ok) {
      throw new ApiError(`Transitous-Fehler ${res.status}: ${await errorDetail(res, 220)}`);
    }
    const json = await res.json();
    if (json?.error) {
      throw new ApiError(`Transitous-Fehler: ${json.error.message || json.error.code || 'unbekannt'}`);
    }
    const transitSources = this._transitSourcesFromResponse(json, point);
    if (transitSources.length <= 1) {
      throw new ApiError('Keine Haltestelle in Reichweite – bitte näher an einem ÖV-Haltepunkt suchen.');
    }
    return { transitSources };
  }
};
