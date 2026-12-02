// ==== Analyse → Features für die Karte (Überlappung, Systemoptimal, Einzugsgebiete) ====
// Berechnung: time-field.js (im Worker). Hier nur Farben, Reihenfolge und Tooltips als
// Feature-Properties; gezeichnet wird in map-view.js über eine gemeinsame Quelle.

import { geometryAreaM2 } from '../../shared/core/geo.js';
import { State } from '../../shared/core/state.js';
import { populationLine } from '../population/population-format.js';

const OVERLAP_COLOR = '#1a1a2e';
const SYSTEM_OPTIMAL_TOP_FRACTION = 0.30;
const SYSTEM_OPTIMAL_LARGE_AREA_M2 = 15 * 1000 * 1000; // 15 km²
const SYSTEM_OPTIMAL_MIN_SEGMENTS_FOR_TRIM = 8;
const CATCHMENT_TIE_COLOR = '#8a8f98';
// Farben der Palette im Bearbeiten-Dialog (+ zwei weitere), falls Starts dieselbe Farbe haben
const CATCHMENT_PALETTE = ['#3388ff', '#22c55e', '#f59e0b', '#ef4444', '#a855f7', '#14b8a6', '#ec4899', '#84cc16'];

const isArea = (geom) => geom && (geom.type === 'Polygon' || geom.type === 'MultiPolygon');

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

/** Bezeichnung wie in der Liste „Gespeicherte Startpunkte“ (S1, S2, …). */
function startLabel(item, fallbackIndex) {
  const idx = (State.getSavedIsochrones() || []).findIndex(it => it.id === item?.id);
  return `S${(idx >= 0 ? idx : fallbackIndex) + 1}`;
}

function feature(geometry, properties) {
  return { type: 'Feature', geometry, properties };
}

export const OverlapRenderer = {
  /**
   * Überlappung: kumulative Flächen, gestrichelt umrandet; kürzere Zeit liegt oben.
   * @param {Array} results - Ergebnis von TimeField.overlap
   */
  overlapFeatures(results) {
    return (results || []).filter(r => isArea(r?.feature?.geometry)).map(r => feature(r.feature.geometry, {
      kind: 'overlap',
      sortKey: 1000 - r.bucket,
      fillColor: OVERLAP_COLOR,
      fillOpacity: 0.35,
      lineColor: OVERLAP_COLOR,
      lineWidth: 2,
      lineOpacity: 0.8,
      dashed: true,
      tooltip: escapeHtml(`Von allen erreichbar: ${r.timeLabel}`) + populationLine(r.population)
    }));
  },

  /**
   * Systemoptimal: grün = geringe, rot = hohe Summe der Reisezeiten. Bei sehr vielen großen
   * Teilflächen werden nur die besten 30 % gezeichnet.
   * @param {Array} results - Ergebnis von TimeField.systemOptimal
   * @param {Array} items - die einbezogenen Starts (für die Bezeichnungen)
   */
  systemOptimalFeatures(results, items) {
    let rows = (results || []).filter(r => isArea(r?.feature?.geometry));
    if (!rows.length) return [];
    if (this._shouldTrimSystemOptimalResults(rows)) {
      const keepCount = Math.max(1, Math.ceil(rows.length * SYSTEM_OPTIMAL_TOP_FRACTION));
      rows = [...rows].sort((a, b) => a.sumSec - b.sumSec).slice(0, keepCount);
    }
    const sums = rows.map(r => r.sumSec);
    const minSum = Math.min(...sums);
    const denom = Math.max(1e-9, Math.max(...sums) - minSum);
    const lerp = (a, b, t) => Math.round(a + (b - a) * t);
    const colorFor = (t) => `rgb(${lerp(46, 231, t)},${lerp(204, 76, t)},${lerp(113, 60, t)})`; // grün → rot

    return rows.map((r) => {
      const t = (r.sumSec - minSum) / denom;
      const fill = colorFor(t);
      const veryGood = t <= 0.10; // beste 10 %: dunkel umrandet
      const header = `<div><strong>Summe:</strong> ${Math.round(r.sumSec / 60)} min &nbsp; <strong>Ø:</strong> ${Math.round((r.avgSec / 60) * 10) / 10} min</div>`;
      const perStart = (items || []).map((item, i) => `<div>${startLabel(item, i)}: ${escapeHtml(r.timeLabels?.[i] ?? '')}</div>`).join('');
      return feature(r.feature.geometry, {
        kind: 'system_optimal',
        sortKey: Math.round(1e6 - r.sumSec), // gute Bereiche oben
        fillColor: fill,
        fillOpacity: veryGood ? 0.55 : 0.45,
        lineColor: veryGood ? '#111' : fill,
        lineWidth: veryGood ? 3 : 2,
        lineOpacity: 0.9,
        dashed: false,
        tooltip: `${header}<div style="margin-top:6px;">${perStart}</div>${populationLine(r.population).replace(/^<br>/, '')}`
      });
    });
  },

  /**
   * Farben für Einzugsgebiete: die eigenen Farben der Starts, wenn sie sich unterscheiden – sonst eine
   * Palette (lauter gleiche Farben wären nutzlos).
   * @param {Array} items - einbezogene Starts
   * @returns {string[]}
   */
  catchmentColors(items) {
    const own = (items || []).map(it => String(it?.color || '').toLowerCase());
    const distinct = own.every(Boolean) && new Set(own).size === own.length;
    return own.map((c, i) => (distinct ? c : CATCHMENT_PALETTE[i % CATCHMENT_PALETTE.length]));
  },

  /**
   * Einzugsgebiete: eine Farbe je schnellstem Start, Gleichstand grau.
   * @param {Array} results - Ergebnis von TimeField.catchments
   * @param {Array} items - die einbezogenen Starts (Reihenfolge wie bei der Berechnung)
   */
  catchmentFeatures(results, items) {
    const colors = this.catchmentColors(items);
    return (results || []).filter(r => isArea(r?.feature?.geometry)).map((r) => {
      const color = r.tie ? CATCHMENT_TIE_COLOR : colors[r.startIndex];
      const names = r.startIndices.map(i => startLabel(items?.[i], i));
      return feature(r.feature.geometry, {
        kind: 'catchment',
        sortKey: r.tie ? 0 : 1,
        fillColor: color,
        fillOpacity: r.tie ? 0.3 : 0.45,
        lineColor: color,
        lineWidth: 2,
        lineOpacity: 0.9,
        dashed: false,
        tooltip: escapeHtml(r.tie ? `Gleich schnell: ${names.join(', ')}` : `Am schnellsten: ${names[0]}`) + populationLine(r.population)
      });
    });
  },

  _shouldTrimSystemOptimalResults(results) {
    if (!Array.isArray(results) || results.length < SYSTEM_OPTIMAL_MIN_SEGMENTS_FOR_TRIM) return false;
    const totalArea = results.reduce((acc, item) => acc + (item?.areaM2 ?? geometryAreaM2(item?.feature)), 0);
    return totalArea >= SYSTEM_OPTIMAL_LARGE_AREA_M2;
  }
};
