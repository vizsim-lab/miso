// ==== Overlap / Optimization Controller ====
// Überlappung und Systemoptimal rechnen auf den Zeitfeldern der Startpunkte (im Worker).
// Zeitbudgets sind Minuten – Starts mit verschiedener Bucket-Größe lassen sich so vergleichen.

import { CONFIG, isRememberIsochroneStarts } from '../../core/config.js';
import { State } from '../../shared/core/state.js';
import { Utils } from '../../shared/core/utils.js';
import { MapView } from '../../visualization/map-view.js';
import { ComputeClient } from './compute-client.js';
import { IsochroneService } from './isochrone-service.js';
import { OverlapRenderer } from './overlap-renderer.js';

const limitSecOf = (it) => Number(it?.time_limit) || CONFIG.ISOCHRONE_TIME_LIMIT;
const bucketsOf = (it) => Math.max(1, Number(it?.buckets) || CONFIG.ISOCHRONE_BUCKETS || 1);
const stepSecOf = (it) => limitSecOf(it) / bucketsOf(it);
const toMin = (sec) => Math.round(sec / 60);

// Zeitfelder werden bei jeder Änderung neu erzeugt: ihre Identität ist der Cache-Schlüssel.
const fieldIds = new WeakMap();
let nextFieldId = 1;
function fieldId(field) {
  if (!fieldIds.has(field)) fieldIds.set(field, nextFieldId++);
  return fieldIds.get(field);
}

export const OverlapController = {
  /** Schlüssel der beteiligten Zeitfelder (ohne Modus/Budget) – ändert er sich, ist der Cache veraltet. */
  _fieldsKey(includedSaved) {
    return includedSaved.map(it => `${fieldId(it.field)}/${limitSecOf(it)}/${bucketsOf(it)}`).join(',');
  },

  buildOverlapCacheKey(mode, includedSaved, budgetsSec, withPopulation = false) {
    return `${mode}|${this._fieldsKey(includedSaved)}|${budgetsSec.map(Math.round).join(',')}|${withPopulation ? 'p' : ''}`;
  },

  setOverlapCacheEntry(app, key, value) {
    app._overlapComputeCache.set(key, value);
    if (app._overlapComputeCache.size > 40) {
      const oldestKey = app._overlapComputeCache.keys().next().value;
      app._overlapComputeCache.delete(oldestKey);
    }
  },

  logSystemOptimalComputePath(app, results, fromCache = false) {
    const first = Array.isArray(results) && results.length ? results[0] : null;
    const path = first?.computePath || 'unknown';
    const msg = `[Systemoptimal] compute path: ${path}${fromCache ? ' (cache hit)' : ''}`;
    if (msg === app._lastSystemOptimalConsoleStatus) return;
    app._lastSystemOptimalConsoleStatus = msg;
    console.info(msg);
  },

  /** Features für die Analyse-Quelle der Karte. */
  analysisFeatures(mode, results, includedSaved) {
    if (mode === 'overlap') return OverlapRenderer.overlapFeatures(results);
    if (mode === 'catchments') return OverlapRenderer.catchmentFeatures(results, includedSaved);
    return OverlapRenderer.systemOptimalFeatures(results, includedSaved);
  },

  /**
   * Analyse neu rechnen (im Worker, mit Cache) und zeichnen. Bis das Ergebnis da ist, bleibt das alte
   * stehen; ein neuerer Aufruf macht ältere ungültig.
   */
  async recomputeSavedOverlapIfNeeded(app) {
    const runId = ++app._overlapRecomputeRunId;
    const mode = CONFIG.OPTIMIZATION_MODE || 'none';
    const visibleSaved = isRememberIsochroneStarts() ? (State.getSavedIsochrones() || []).filter(it => it.visible !== false) : [];
    const { includedSaved, budgetsSec } = this.getOptimizationSelectionAndBudgets(visibleSaved);
    if (mode === 'none' || includedSaved.length < 2 || includedSaved.some(it => !it.field)) {
      MapView.setAnalysis([]);
      return;
    }
    // Cache nur für die aktuellen Zeitfelder (Budgets und Modus wechseln, Felder nicht)
    const fieldsKey = this._fieldsKey(includedSaved);
    if (app._overlapCacheFieldsKey !== fieldsKey) {
      app._overlapComputeCache.clear();
      app._overlapCacheFieldsKey = fieldsKey;
    }
    const population = app._populationSource(); // mit Quelle: Einwohner je Fläche
    const cacheKey = this.buildOverlapCacheKey(mode, includedSaved, budgetsSec, !!population);

    const drawIfCurrent = (results) => {
      if (runId !== app._overlapRecomputeRunId) return;
      MapView.setAnalysis(results?.length ? this.analysisFeatures(mode, results, includedSaved) : []);
    };

    if (app._overlapComputeCache.has(cacheKey)) {
      const cached = app._overlapComputeCache.get(cacheKey);
      if (mode === 'system_optimal') this.logSystemOptimalComputePath(app, cached, true);
      drawIfCurrent(cached);
      return;
    }

    const fields = includedSaved.map(it => it.field);
    let results = [];
    try {
      if (mode === 'overlap') {
        results = await ComputeClient.run('overlap', { fields, budgetsSec, stepSec: Math.min(...includedSaved.map(stepSecOf)), population });
      } else if (mode === 'catchments') {
        results = await ComputeClient.run('catchments', { fields, budgetsSec, population });
      } else {
        results = await ComputeClient.run('systemOptimal', {
          fields,
          budgetsSec,
          stepsSec: includedSaved.map(stepSecOf),
          timeLimits: includedSaved.map(limitSecOf),
          bucketCounts: includedSaved.map(bucketsOf),
          population
        });
      }
    } catch (err) {
      console.warn('Overlap recompute failed', err);
    }
    this.setOverlapCacheEntry(app, cacheKey, results || []);
    if (mode === 'system_optimal') this.logSystemOptimalComputePath(app, results, false);
    drawIfCurrent(results);
  },

  scheduleOverlapRecompute(app, delayMs = 120) {
    if (app._overlapRecomputeTimer) clearTimeout(app._overlapRecomputeTimer);
    app._overlapRecomputeTimer = setTimeout(() => {
      app._overlapRecomputeTimer = null;
      app._recomputeSavedOverlapIfNeeded().catch(e => console.warn('Overlap recompute failed', e));
    }, Math.max(0, delayMs));
  },

  getOptimizationSettings() {
    const cur = State.getOptimizationSettings && State.getOptimizationSettings();
    if (cur && typeof cur === 'object') {
      cur.budgetMinByIsochroneId = cur.budgetMinByIsochroneId || {};
      return cur;
    }
    return { includedIsochroneIds: null, linkBudgets: true, globalBudgetMin: null, budgetMinByIsochroneId: {} };
  },

  _includedSaved(s, visibleSaved) {
    const includedIds = Array.isArray(s.includedIsochroneIds) ? new Set(s.includedIsochroneIds) : null;
    return includedIds ? visibleSaved.filter(it => includedIds.has(it.id)) : visibleSaved;
  },

  /** Regler-Bereich in Minuten: kleinste Bucket-Größe bis größtes Zeitlimit der ausgewählten Starts. */
  _globalBudgetRange(includedSaved) {
    const items = includedSaved.length ? includedSaved : [{}];
    const stepMin = Math.max(1, Math.min(...items.map(it => toMin(stepSecOf(it)))));
    const maxMin = Math.max(stepMin, ...items.map(it => toMin(limitSecOf(it))));
    return { stepMin, maxMin };
  },

  _clampGlobalBudget(s, range) {
    const v = s.globalBudgetMin == null ? range.maxMin : Number(s.globalBudgetMin);
    return Math.max(range.stepMin, Math.min(range.maxMin, Number.isFinite(v) ? v : range.maxMin));
  },

  /** Budget eines Starts in Minuten (gekoppelt = globaler Wert), höchstens sein Zeitlimit. */
  _budgetMinFor(s, it, globalMin) {
    const per = s.budgetMinByIsochroneId?.[it.id];
    const v = s.linkBudgets || per == null ? globalMin : Number(per);
    return Math.max(toMin(stepSecOf(it)), Math.min(toMin(limitSecOf(it)), v));
  },

  getOptimizationSelectionAndBudgets(visibleSaved) {
    const s = this.getOptimizationSettings();
    const includedSaved = this._includedSaved(s, visibleSaved);
    const globalMin = this._clampGlobalBudget(s, this._globalBudgetRange(includedSaved));
    const budgetsSec = includedSaved.map(it => Math.min(limitSecOf(it), this._budgetMinFor(s, it, globalMin) * 60));
    return { includedSaved, budgetsSec };
  },

  updateOptimizationGlobalBudgetLabel(labelEl, minutes) {
    if (!labelEl) return;
    labelEl.textContent = `Max. Zeit: ${minutes} min`;
  },

  renderOptimizationAdvancedControls(app) {
    const advanced = Utils.getElement('#optimization-advanced-controls');
    const select = Utils.getElement('#config-optimization-mode');
    const cbLink = Utils.getElement('#config-opt-link-budgets');
    const globalRange = Utils.getElement('#config-opt-global-budget');
    const globalLabel = Utils.getElement('#config-opt-global-budget-label');
    const startsContainer = Utils.getElement('#optimization-starts-container');
    const statusEl = Utils.getElement('#optimization-status');
    if (!advanced || !select || !startsContainer) return;

    const mode = select.value || (CONFIG.OPTIMIZATION_MODE || 'none');
    const visibleSaved = (State.getSavedIsochrones() || []).filter(it => it.visible !== false);
    const show = isRememberIsochroneStarts() && mode !== 'none' && visibleSaved.length >= 2;
    advanced.style.display = show ? 'block' : 'none';
    if (!show) return;

    const s = this.getOptimizationSettings();
    const includedIds = Array.isArray(s.includedIsochroneIds) ? new Set(s.includedIsochroneIds) : null;
    const includedSaved = this._includedSaved(s, visibleSaved);
    const range = this._globalBudgetRange(includedSaved);
    const globalMin = this._clampGlobalBudget(s, range);
    if (cbLink) cbLink.checked = !!s.linkBudgets;

    if (globalRange) {
      globalRange.min = String(range.stepMin);
      globalRange.max = String(range.maxMin);
      globalRange.step = String(range.stepMin);
      globalRange.value = String(globalMin);
    }
    this.updateOptimizationGlobalBudgetLabel(globalLabel, globalMin);

    const allSaved = State.getSavedIsochrones() || [];
    // Bei Einzugsgebieten zeigt das Farbfeld die Farbe auf der Karte (ggf. Palette)
    const catchmentColors = mode === 'catchments' ? OverlapRenderer.catchmentColors(includedSaved) : null;
    const rows = visibleSaved.map((it) => {
      const included = includedIds ? includedIds.has(it.id) : true;
      const name = `S${allSaved.findIndex(x => x.id === it.id) + 1}`;
      const includedIdx = includedSaved.indexOf(it);
      const value = this._budgetMinFor(s, it, globalMin);
      const stepMin = Math.max(1, toMin(stepSecOf(it)));
      const color = (catchmentColors && includedIdx >= 0 ? catchmentColors[includedIdx] : null) || it.color || CONFIG.DEFAULT_ISOCHRONE_COLOR;
      return `
        <div class="config-group" style="margin-top: 8px; padding: 8px; border: 1px solid #eee; border-radius: 6px;">
          <div style="display:flex; align-items:center; gap:8px;">
            <input type="checkbox" data-opt-include="1" data-iso-id="${it.id}" ${included ? 'checked' : ''} style="width:auto; margin:0;" />
            <span style="display:inline-block; width:10px; height:10px; border-radius: 2px; background:${color}; border:1px solid rgba(0,0,0,0.15);"></span>
            <div style="flex:1; font-size: 12px; font-weight: 600; color:#333;">${name}</div>
            <div style="font-size: 11px; color:#666;" data-opt-time-label="${it.id}">bis ${value} min</div>
          </div>
          <div style="margin-top: 6px; opacity:${included ? 1 : 0.45};">
            <input type="range" data-opt-budget="1" data-iso-id="${it.id}" min="${stepMin}" max="${toMin(limitSecOf(it))}" step="${stepMin}" value="${value}" ${s.linkBudgets ? 'disabled' : ''}/>
          </div>
        </div>
      `;
    }).join('');
    startsContainer.innerHTML = rows;

    startsContainer.querySelectorAll('input[data-opt-include="1"]').forEach(el => {
      el.addEventListener('change', () => {
        const isoId = parseInt(el.getAttribute('data-iso-id'), 10);
        const set = includedIds ? new Set(includedIds) : new Set(visibleSaved.map(v => v.id));
        if (el.checked) set.add(isoId);
        else set.delete(isoId);
        s.includedIsochroneIds = Array.from(set);
        State.setOptimizationSettings(s);
        app._renderOptimizationAdvancedControls();
        app._scheduleOverlapRecompute(0);
      });
    });
    startsContainer.querySelectorAll('input[data-opt-budget="1"]').forEach(el => {
      el.addEventListener('input', () => {
        const isoId = parseInt(el.getAttribute('data-iso-id'), 10);
        const v = parseInt(el.value, 10) || 0;
        s.budgetMinByIsochroneId[isoId] = v;
        State.setOptimizationSettings(s);
        const labelEl = startsContainer.querySelector(`[data-opt-time-label="${isoId}"]`);
        if (labelEl) labelEl.textContent = `bis ${v} min`;
      });
      el.addEventListener('change', () => {
        app._scheduleOverlapRecompute(0);
      });
    });

    if (statusEl) {
      statusEl.textContent = `Ausgewählt: ${includedSaved.length} Startpunkte.`;
    }
  },

  /** Alle ausgewählten Starts um einen Bucket (ihrer eigenen Größe) verlängern und neu abfragen. */
  async extendIsochroneBucketsForOverlap(app, statusEl, deltaBuckets = 1) {
    if (app._optimizationExtendingBuckets) return;
    app._optimizationExtendingBuckets = true;
    try {
      const visibleSaved = (State.getSavedIsochrones() || []).filter(it => it.visible !== false);
      const s = this.getOptimizationSettings();
      const includedSaved = this._includedSaved(s, visibleSaved);
      if (includedSaved.length < 2) {
        if (statusEl) statusEl.textContent = 'Zu wenige ausgewählte Startpunkte.';
        return;
      }

      if (statusEl) statusEl.textContent = 'Berechne Isochronen neu…';
      const delta = Math.max(1, deltaBuckets);
      const fetched = await app._mapWithConcurrency(includedSaved, 3, async (it) => {
        const buckets = Math.min(60, bucketsOf(it) + delta);
        try {
          return await IsochroneService.fetchIsochrone(it.center, {
            time_limit: Math.round(stepSecOf(it) * buckets),
            buckets,
            profile: it.profile ?? CONFIG.PROFILE,
            silent: true
          });
        } catch (_) {
          return null;
        }
      });
      const savedAll = State.getSavedIsochrones() || [];
      includedSaved.forEach((it, i) => {
        const result = fetched[i];
        if (!result) return;
        const idx = savedAll.findIndex(x => x.id === it.id);
        if (idx >= 0) {
          savedAll[idx] = { ...savedAll[idx], ...result, id: savedAll[idx].id, color: savedAll[idx].color, visible: savedAll[idx].visible };
        }
      });
      State.setSavedIsochrones([...savedAll]);

      // Budgets wieder auf „alles“, damit die neue Reichweite sichtbar wird
      s.globalBudgetMin = null;
      includedSaved.forEach(it => { delete s.budgetMinByIsochroneId[it.id]; });
      State.setOptimizationSettings(s);

      app.render();
      if (statusEl) statusEl.textContent = `Um ${delta} Bucket${delta > 1 ? 's' : ''} verlängert.`;
    } catch (e) {
      if (statusEl) statusEl.textContent = `Fehler beim Erweitern: ${e?.message || e}`;
    } finally {
      app._optimizationExtendingBuckets = false;
    }
  },

  setupOptimizationOverlap(app) {
    const group = Utils.getElement('#optimization-overlap-group');
    const select = Utils.getElement('#config-optimization-mode');
    if (!select) return;
    if (group) group.style.display = isRememberIsochroneStarts() ? 'block' : 'none';
    const mode = CONFIG.OPTIMIZATION_MODE || 'none';
    if (['none', 'overlap', 'system_optimal', 'catchments'].includes(mode)) select.value = mode;
    select.addEventListener('change', () => {
      CONFIG.OPTIMIZATION_MODE = select.value;
      app._scheduleOverlapRecompute(0); // bei „Aus“: Analyse entfernen
      app._renderOptimizationAdvancedControls();
    });

    const cbLink = Utils.getElement('#config-opt-link-budgets');
    const globalRange = Utils.getElement('#config-opt-global-budget');
    const globalLabel = Utils.getElement('#config-opt-global-budget-label');
    const btnAddBuckets = Utils.getElement('#optimization-add-buckets');
    const btnReset = Utils.getElement('#optimization-reset-budgets');
    const statusEl = Utils.getElement('#optimization-status');

    if (cbLink) {
      cbLink.addEventListener('change', () => {
        const s = this.getOptimizationSettings();
        s.linkBudgets = !!cbLink.checked;
        State.setOptimizationSettings(s);
        app._renderOptimizationAdvancedControls();
        app._scheduleOverlapRecompute(0);
      });
    }
    if (globalRange) {
      globalRange.addEventListener('input', () => {
        const s = this.getOptimizationSettings();
        const v = parseInt(globalRange.value, 10);
        // Ganz rechts = „alles“ (bleibt so, wenn Starts mit längerem Zeitlimit dazukommen)
        s.globalBudgetMin = (Number.isFinite(v) && v < Number(globalRange.max)) ? v : null;
        if (s.linkBudgets) s.budgetMinByIsochroneId = {};
        State.setOptimizationSettings(s);
        this.updateOptimizationGlobalBudgetLabel(globalLabel, Number.isFinite(v) ? v : Number(globalRange.max));
        app._renderOptimizationAdvancedControls();
        if ((CONFIG.OPTIMIZATION_MODE || 'none') !== 'none') app._scheduleOverlapRecompute(120);
      });
      globalRange.addEventListener('change', () => {
        if ((CONFIG.OPTIMIZATION_MODE || 'none') !== 'none') app._scheduleOverlapRecompute(0);
      });
    }
    if (btnReset) {
      btnReset.addEventListener('click', () => {
        State.setOptimizationSettings({
          includedIsochroneIds: null,
          linkBudgets: true,
          globalBudgetMin: null,
          budgetMinByIsochroneId: {}
        });
        app._renderOptimizationAdvancedControls();
        app._scheduleOverlapRecompute(0);
      });
    }
    if (btnAddBuckets) {
      btnAddBuckets.addEventListener('click', () => {
        this.extendIsochroneBucketsForOverlap(app, statusEl, 1);
      });
    }
    app._renderOptimizationAdvancedControls();
  }
};
