// ==== Isochrone-Service: Isochrone abfragen und als Zeitfeld aufbereiten ====
// GraphHopper liefert Bucket-Polygone, Transitous erreichte Haltestellen. Beides wird im Worker zum
// Zeitfeld (Reisezeit pro H3-Zelle); daraus entstehen bei Bedarf die Hex-Polygone zum Zeichnen.

import { CONFIG } from '../../core/config.js';
import { EventBus, Events } from '../../shared/core/events.js';
import { Utils } from '../../shared/core/utils.js';
import { API, ApiError } from '../../shared/domain/api.js';
import { ComputeClient } from './compute-client.js';

function normalizePolygons(data) {
  let polygons = data?.polygons;
  if (polygons && polygons.features) polygons = polygons.features;
  if (!polygons) polygons = data?.features || [];
  return Array.isArray(polygons) ? polygons : [];
}

export const IsochroneService = {
  /**
   * Zeitfeld und Polygone zum Zeichnen aus der Quelle der Isochrone. Rechnet im Worker.
   * GraphHopper wird nur mit „Vereinfachen“ als Hex-Raster gezeichnet, ÖPNV immer.
   * @param {{ kind:'gh', polygons:Object[] } | { kind:'transit', sources:Object[] }} source
   * @param {{ time_limit:number, buckets:number }} params
   * @returns {Promise<{ field:Object, polygons:Object[] }>}
   */
  async deriveGeometry(source, { time_limit: timeLimit, buckets }) {
    const cellSizeM = CONFIG.ISOCHRONE_HEX_CELL_SIZE_M || 250;
    const maxCells = CONFIG.ISOCHRONE_HEX_MAX_CELLS_PER_BUCKET || 12000;
    if (source?.kind === 'transit') {
      const { field, bands } = await ComputeClient.run('sourceField', {
        sources: source.sources,
        timeLimit,
        buckets,
        cellSizeM,
        maxCells,
        walkSpeedMps: Number(CONFIG.TRANSITOUS_WALK_SPEED_MPS || 1.4),
        maxWalkSec: Number(CONFIG.TRANSITOUS_MAX_PRE_POST_WALK_SEC ?? 900)
      });
      return { field, polygons: bands };
    }
    const hexSnap = !!CONFIG.ISOCHRONE_HEX_SNAP;
    const { field, bands } = await ComputeClient.run('bucketField', {
      polygons: source?.polygons || [],
      timeLimit,
      buckets,
      cellSizeM,
      maxCells,
      withBands: hexSnap
    });
    return { field, polygons: hexSnap ? bands : (source?.polygons || []) };
  },

  /**
   * Berechnet eine Isochrone für einen Punkt (Klick in die Karte).
   * @param {[number, number]} point - [lat, lng]
   * @param {Object} options - { time_limit, buckets, profile, silent, signal } - silent: true = kein Event, nur Rückgabe;
   *   signal: AbortSignal, um eine überholte Anfrage abzubrechen
   * @returns {Promise<Object|null>} - { center, polygons, field, source, time_limit, buckets, profile } oder null
   */
  async fetchIsochrone(point, options = {}) {
    if (!Utils.assertExists(point, 'Point')) return null;
    if (!Array.isArray(point) || point.length !== 2) {
      Utils.showError('Ungültiger Punkt');
      return null;
    }

    const timeLimit = options.time_limit ?? CONFIG.ISOCHRONE_TIME_LIMIT;
    const buckets = options.buckets ?? CONFIG.ISOCHRONE_BUCKETS;
    const profile = options.profile ?? CONFIG.PROFILE;

    try {
      EventBus.emit(Events.ISOCHRONE_CALCULATING, { active: true });
      ComputeClient.warmUp(); // Worker lädt, während die Anfrage läuft
      const data = await API.fetchIsochrone(point, {
        time_limit: timeLimit,
        buckets: buckets,
        profile: profile,
        signal: options.signal
      });

      let source;
      if (Array.isArray(data?.transitSources)) {
        source = { kind: 'transit', sources: data.transitSources };
      } else {
        const polygons = normalizePolygons(data);
        if (!polygons.length) {
          Utils.showError('Isochrone: Keine Polygone in der Antwort.');
          return null;
        }
        source = { kind: 'gh', polygons };
      }

      const { field, polygons } = await this.deriveGeometry(source, { time_limit: timeLimit, buckets });
      if (options.signal?.aborted) return null;
      if (!polygons.length) {
        Utils.showError('Isochrone: Keine erreichbare Fläche.');
        return null;
      }

      const result = {
        center: point,
        polygons,
        field,
        source,
        time_limit: timeLimit,
        buckets: buckets,
        profile: profile
      };

      if (!options.silent) {
        EventBus.emit(Events.ISOCHRONE_CALCULATED, result);
      }
      return result;
    } catch (err) {
      // Von einer neueren Anfrage abgelöst: kein Fehler für den Nutzer.
      if (err?.name === 'AbortError') return null;
      Utils.logError('IsochroneService.fetchIsochrone', err);
      Utils.showError(err instanceof ApiError ? err.message : `Isochrone-Fehler: ${err.message}`);
      return null;
    } finally {
      EventBus.emit(Events.ISOCHRONE_CALCULATING, { active: false });
    }
  }
};
