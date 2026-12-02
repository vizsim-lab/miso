// ==== Rechenaufträge ====
// Dieselben Aufträge laufen im Web Worker (compute-worker.js) oder – falls er fehlt – im Hauptthread.
// Eingaben und Ergebnisse sind reine Daten (lassen sich per postMessage verschicken).

import { TimeField } from './time-field.js';

export const ComputeTasks = {
  /**
   * GraphHopper-Buckets → Zeitfeld; mit withBands auch die Hex-Polygone für die Darstellung.
   * @returns {{ field: Object, bands: Object[]|null }}
   */
  bucketField({ polygons, timeLimit, buckets, cellSizeM, maxCells, withBands }) {
    const field = TimeField.fromBuckets(polygons, {
      timeLimit,
      buckets,
      requestedRes: TimeField.resolutionForCellSize(cellSizeM),
      maxCells
    });
    const bands = withBands ? TimeField.toBands(field, { stepSec: timeLimit / buckets, buckets }) : null;
    return { field, bands };
  },

  /**
   * ÖPNV: erreichte Haltestellen (und Start) → Zeitfeld + Hex-Polygone.
   * @returns {{ field: Object, bands: Object[] }}
   */
  sourceField({ sources, timeLimit, buckets, cellSizeM, maxCells, walkSpeedMps, maxWalkSec }) {
    const field = TimeField.fromSources(sources, {
      timeLimit,
      requestedRes: TimeField.resolutionForCellSize(cellSizeM),
      maxCells,
      walkSpeedMps,
      maxWalkSec
    });
    return { field, bands: TimeField.toBands(field, { stepSec: timeLimit / buckets, buckets }) };
  },

  overlap({ fields, budgetsSec, stepSec }) {
    return TimeField.overlap(fields, { budgetsSec, stepSec });
  },

  catchments({ fields, budgetsSec }) {
    return TimeField.catchments(fields, { budgetsSec });
  },

  systemOptimal({ fields, budgetsSec, stepsSec, timeLimits, bucketCounts }) {
    return TimeField.systemOptimal(fields, { budgetsSec, stepsSec, timeLimits, bucketCounts });
  }
};

export function runComputeTask(type, payload) {
  const task = ComputeTasks[type];
  if (!task) throw new Error(`Unbekannter Rechenauftrag: ${type}`);
  return task(payload || {});
}
