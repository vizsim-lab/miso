// ==== Overlap-Renderer: zeichnet Überlappung + Systemoptimal ====
// Berechnung: overlap-compute.js

import * as turf from '@turf/turf';
import { State } from '../../shared/core/state.js';
import { MapRenderer } from '../../visualization/map-renderer.js';

const OVERLAP_COLOR = '#1a1a2e';
const OVERLAP_FILL_OPACITY = 0.35;
const OVERLAP_WEIGHT = 2;
const SYSTEM_OPTIMAL_TOP_FRACTION = 0.30;
const SYSTEM_OPTIMAL_LARGE_AREA_M2 = 15 * 1000 * 1000; // 15 km²
const SYSTEM_OPTIMAL_MIN_SEGMENTS_FOR_TRIM = 8;

export const OverlapRenderer = {
  /**
   * Zeichnet die Überlappungs-Polygone auf der Karte.
   * @param {Array} overlapResults - Ergebnis von OverlapCompute.computeOverlapPerBucket
   * @returns {Object[]} - Gezeichnete Layer
   */
  drawOverlaps(overlapResults) {
    const layerGroup = State.getLayerGroup();
    if (!layerGroup || !overlapResults || overlapResults.length === 0) return [];

    const layers = [];
    // Größte Überlappung (längste Zeit) zuerst zeichnen → unten; kleinste (kürzeste Zeit) zuletzt → oben
    const sorted = [...overlapResults].sort((a, b) => b.bucket - a.bucket);
    sorted.forEach(({ feature, timeLabel }) => {
      const geom = feature && feature.geometry;
      if (!geom || (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon')) return;
      // Ganze Geometrie (inkl. Löcher) als ein Layer – nicht nur die Außenringe einzeln.
      const poly = MapRenderer.createGeoJsonGeometryLayer(geom, {
        color: OVERLAP_COLOR,
        fillColor: OVERLAP_COLOR,
        fillOpacity: OVERLAP_FILL_OPACITY,
        weight: OVERLAP_WEIGHT,
        dashArray: '6,4'
      });
      if (!poly) return;
      poly._isOverlapLayer = true;
      poly.bindTooltip('Von allen erreichbar: ' + timeLabel, {
        permanent: false,
        direction: 'top',
        className: 'isochrone-tooltip overlap-tooltip'
      });
      poly.addTo(layerGroup);
      layers.push(poly);
    });
    return layers;
  },

  _escapeHtml(str) {
    return String(str)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;');
  },

  /**
   * Zeichnet die Systemoptimal-Teilflächen (grün = geringe, rot = hohe Summe der Reisezeiten).
   * @param {Array} catchmentResults - Ergebnis von OverlapCompute.computeSystemOptimalCatchments
   * @param {Array} savedIsochrones - für Start-Labels
   * @returns {Object[]}
   */
  drawSystemOptimalCatchments(catchmentResults, savedIsochrones) {
    const layerGroup = State.getLayerGroup();
    if (!layerGroup || !catchmentResults || catchmentResults.length === 0) return [];

    let resultsToRender = catchmentResults;
    if (this._shouldTrimSystemOptimalResults(catchmentResults)) {
      const keepCount = Math.max(1, Math.ceil(catchmentResults.length * SYSTEM_OPTIMAL_TOP_FRACTION));
      resultsToRender = [...catchmentResults]
        .sort((a, b) => a.sumSec - b.sumSec) // niedrigere Summe = besser
        .slice(0, keepCount);
    }

    const layers = [];
    const sums = resultsToRender.map(r => r.sumSec);
    const minSum = Math.min(...sums);
    const maxSum = Math.max(...sums);
    const denom = Math.max(1e-9, (maxSum - minSum));

    const lerp = (a, b, t) => Math.round(a + (b - a) * t);
    const colorFor = (t) => {
      // t: 0 = gut (grün), 1 = schlecht (rot)
      const g = { r: 46, g: 204, b: 113 };
      const r = { r: 231, g: 76, b: 60 };
      return `rgb(${lerp(g.r, r.r, t)},${lerp(g.g, r.g, t)},${lerp(g.b, r.b, t)})`;
    };

    // Gute Bereiche oben zeichnen (kleinere Summe zuletzt → oben)
    const sorted = [...resultsToRender].sort((a, b) => b.sumSec - a.sumSec);

    sorted.forEach((res) => {
      const { feature, sumSec, avgSec, timeLabels } = res;
      const geom = feature.geometry;

      const t = (sumSec - minSum) / denom;
      const fill = colorFor(t);
      const sumMin = Math.round(sumSec / 60);
      const avgMin = Math.round((avgSec / 60) * 10) / 10;

      // "Besonders gut": Top 10% (niedrigste Summe)
      const isVeryGood = t <= 0.10;

      const header = `<div><strong>Summe:</strong> ${this._escapeHtml(sumMin)} min &nbsp; <strong>Ø:</strong> ${this._escapeHtml(avgMin)} min</div>`;
      const perStart = (savedIsochrones || []).map((_, i) => {
        const lbl = timeLabels?.[i] ?? '';
        return `<div>Start ${i + 1}: ${this._escapeHtml(lbl)}</div>`;
      }).join('');
      const tooltipHtml = header + `<div style="margin-top:6px;">${perStart}</div>`;

      const opts = {
        color: isVeryGood ? '#111' : fill,
        fillColor: fill,
        fillOpacity: isVeryGood ? 0.55 : 0.45,
        weight: isVeryGood ? 3 : 2,
        opacity: 0.9
      };
      if (!geom || (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon')) return;
      // Ganze Geometrie (inkl. Löcher) als ein Layer – nicht nur die Außenringe einzeln.
      const poly = MapRenderer.createGeoJsonGeometryLayer(geom, opts);
      if (!poly) return;
      poly._isOverlapLayer = true;
      poly.bindTooltip(tooltipHtml, {
        permanent: false,
        direction: 'top',
        sticky: true,
        offset: [0, -8],
        className: 'isochrone-tooltip overlap-tooltip'
      });
      // Tooltip zuerst, dann (leicht) Rand highlighten – ohne Extra-Layer
      const origHoverStyle = {
        weight: poly.options?.weight ?? opts.weight ?? 2,
        opacity: poly.options?.opacity ?? opts.opacity ?? 0.9,
        color: poly.options?.color ?? opts.color ?? '#444'
      };
      const clearHover = () => {
        try { poly.setStyle(origHoverStyle); } catch (_) {}
      };
      poly.on('mouseover', () => {
        if (poly.openTooltip) poly.openTooltip();
        try {
          poly.setStyle({ weight: (origHoverStyle.weight || 2) + 1, opacity: 1, color: '#444' });
        } catch (_) {}
      });
      poly.on('mouseout', clearHover);
      poly.on('tooltipclose', clearHover);
      poly.on('remove', clearHover);
      poly.addTo(layerGroup);
      layers.push(poly);
    });
    return layers;
  },

  _getFeatureAreaM2(feature) {
    if (!feature) return 0;
    try {
      const area = turf.area(feature);
      return Number.isFinite(area) && area > 0 ? area : 0;
    } catch (_) {
      return 0;
    }
  },

  _shouldTrimSystemOptimalResults(catchmentResults) {
    if (!Array.isArray(catchmentResults) || catchmentResults.length < SYSTEM_OPTIMAL_MIN_SEGMENTS_FOR_TRIM) return false;
    const totalArea = catchmentResults.reduce((acc, item) => acc + this._getFeatureAreaM2(item?.feature), 0);
    return totalArea >= SYSTEM_OPTIMAL_LARGE_AREA_M2;
  }
};
