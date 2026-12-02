// ==== Export-Service: Export-Funktionalität ====

import { EventBus, Events } from '../shared/core/events.js';
import { State } from '../shared/core/state.js';
import { Utils } from '../shared/core/utils.js';

export const ExportService = {
  /**
   * Exportiert Isochrone(n) als GeoJSON. Bei "Startpunkte merken" alle gespeicherten, sonst die aktuelle.
   * @param {{ populationOf?: (result) => number[]|null }} options - Einwohner je Bucket (kumuliert), falls gezählt
   */
  exportToGeoJSON({ populationOf = () => null } = {}) {
    const saved = State.getSavedIsochrones();
    const single = State.getLastIsochroneResult();
    const hasSaved = saved && saved.length > 0;
    const hasSingle = single && single.polygons && single.polygons.length > 0;

    if (!hasSaved && !hasSingle) {
      Utils.showError('Keine Isochrone zum Exportieren vorhanden.');
      return;
    }

    const allFeatures = [];
    const metaCenters = [];

    // Einwohner bis zur Obergrenze des Buckets (kumuliert, ungerundet)
    const withPopulation = (props, result) => {
      const pop = populationOf(result)?.[props.bucket];
      return Number.isFinite(pop) ? { ...props, population: Math.round(pop) } : props;
    };

    if (hasSaved) {
      saved.forEach((result, idx) => {
        metaCenters.push(result.center);
        (result.polygons || []).forEach((f, i) => {
          allFeatures.push({
            type: 'Feature',
            geometry: f.geometry || { type: 'Polygon', coordinates: f.coordinates || [] },
            properties: withPopulation({
              center_index: idx,
              center: result.center,
              bucket: f.properties?.bucket ?? f.bucket ?? i,
              time_limit_sec: result.time_limit,
              buckets: result.buckets,
              profile: result.profile
            }, result)
          });
        });
      });
    } else {
      metaCenters.push(single.center);
      single.polygons.forEach((f, i) => {
        allFeatures.push({
          type: 'Feature',
          geometry: f.geometry || { type: 'Polygon', coordinates: f.coordinates || [] },
          properties: withPopulation({
            bucket: f.properties?.bucket ?? f.bucket ?? i,
            time_limit_sec: single.time_limit,
            buckets: single.buckets,
            profile: single.profile
          }, single)
        });
      });
    }

    const geoJson = {
      type: 'FeatureCollection',
      features: allFeatures,
      metadata: {
        exportDate: new Date().toISOString(),
        centers: metaCenters,
        count: metaCenters.length
      }
    };
    const blob = new Blob([JSON.stringify(geoJson, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `isochrones_${new Date().toISOString().split('T')[0]}.geojson`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    EventBus.emit(Events.EXPORT_COMPLETED, { format: 'geojson' });
  }
};

