// ==== Rechenaufträge ====
// Dieselben Aufträge laufen im Web Worker (compute-worker.js) oder – falls er fehlt – im Hauptthread.
// Eingaben und Ergebnisse sind reine Daten (lassen sich per postMessage verschicken).

import { Population } from '../population/population.js';
import { TimeField } from './time-field.js';

/** Einwohner je Zelle für die Analyse; ohne Quelle oder bei Fehlern null (Analyse läuft trotzdem). */
async function cellPopFor(source, fields) {
  if (!source?.url || !Array.isArray(fields) || fields.length < 2) return null;
  try {
    return await Population.cellMapForFields(source, fields, Math.min(...fields.map(f => f.res)));
  } catch (err) {
    console.warn('Einwohner nicht verfügbar:', err?.message || err);
    return null;
  }
}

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

  /**
   * Einwohner in Reichweite einer Isochrone, kumuliert je Zeitschwelle.
   * @param {{ source: { url, layer, property }, field: Object, thresholdsSec: number[] }} payload
   * @returns {Promise<{ cumulative: number[] }>}
   */
  async population({ source, field, thresholdsSec }) {
    const cellPop = await Population.cellMapForFields(source, [field], field.res);
    return { cumulative: Population.byThresholds(field, cellPop, thresholdsSec) };
  },

  // Analyse; mit population (Quelle) bekommt jedes Ergebnis zusätzlich die Einwohnerzahl
  async overlap({ fields, budgetsSec, stepSec, population }) {
    return TimeField.overlap(fields, { budgetsSec, stepSec, cellPop: await cellPopFor(population, fields) });
  },

  async catchments({ fields, budgetsSec, population }) {
    return TimeField.catchments(fields, { budgetsSec, cellPop: await cellPopFor(population, fields) });
  },

  async systemOptimal({ fields, budgetsSec, stepsSec, timeLimits, bucketCounts, population }) {
    return TimeField.systemOptimal(fields, { budgetsSec, stepsSec, timeLimits, bucketCounts, cellPop: await cellPopFor(population, fields) });
  }
};

/** Führt einen Auftrag aus; Ergebnis ist ein Wert oder ein Promise. */
export function runComputeTask(type, payload) {
  const task = ComputeTasks[type];
  if (!task) throw new Error(`Unbekannter Rechenauftrag: ${type}`);
  return task(payload || {});
}
