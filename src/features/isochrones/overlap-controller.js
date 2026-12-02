// ==== Overlap / Optimization Controller ====

import { CONFIG, isRememberIsochroneStarts } from '../../core/config.js';
import { State } from '../../shared/core/state.js';
import { Utils } from '../../shared/core/utils.js';
import { SavedIsochronesList } from '../../ui/saved-isochrones-list.js';
import { MapRenderer } from '../../visualization/map-renderer.js';
import { IsochroneService } from './isochrone-service.js';
import { OverlapCompute } from './overlap-compute.js';
import { OverlapRenderer } from './overlap-renderer.js';
import { getTimeBucketLabel } from './time-labels.js';

export const OverlapController = {
  initOverlapComputeWorker(app) {
    if (app._overlapComputeWorker || app._overlapWorkerFailed) return;
    if (typeof Worker === 'undefined') return;
    try {
      const worker = new Worker(new URL('../../workers/overlap-worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = (event) => {
        const data = event?.data || {};
        const pending = app._overlapWorkerPending.get(data.id);
        if (!pending) return;
        app._overlapWorkerPending.delete(data.id);
        if (data.ok) pending.resolve(data.result);
        else pending.reject(new Error(data.error || 'Worker error'));
      };
      worker.onerror = (error) => {
        // Worker nicht ladbar oder abgestürzt: offene Aufträge abbrechen (der Aufrufer rechnet
        // dann im Hauptthread) und keinen neuen Worker mehr starten – sonst hingen spätere
        // Aufträge an einem toten Worker.
        const pendings = Array.from(app._overlapWorkerPending.values());
        app._overlapWorkerPending.clear();
        pendings.forEach(p => p.reject(error));
        worker.terminate();
        app._overlapComputeWorker = null;
        app._overlapWorkerFailed = true;
      };
      app._overlapComputeWorker = worker;
    } catch (_) {
      app._overlapComputeWorker = null;
      app._overlapWorkerFailed = true;
    }
  },

  runOverlapWorkerTask(app, type, payload) {
    // Worker (und damit sein Turf/H3-Bundle) erst laden, wenn wirklich gerechnet wird.
    this.initOverlapComputeWorker(app);
    if (!app._overlapComputeWorker) return Promise.reject(new Error('No overlap worker'));
    const id = app._overlapWorkerReqSeq++;
    return new Promise((resolve, reject) => {
      app._overlapWorkerPending.set(id, { resolve, reject });
      app._overlapComputeWorker.postMessage({ id, type, payload });
    });
  },

  markIsochroneGeometryChanged(app, isochroneId) {
    if (isochroneId == null) return;
    const cur = Number(app._savedIsochroneGeometryVersionById[isochroneId] || 0);
    app._savedIsochroneGeometryVersionById[isochroneId] = cur + 1;
    app._overlapComputeCache.clear();
  },

  dropIsochroneGeometryVersion(app, isochroneId) {
    if (isochroneId == null) return;
    delete app._savedIsochroneGeometryVersionById[isochroneId];
    app._overlapComputeCache.clear();
  },

  getSavedIsochroneBatchLayerById(_app, isochroneId) {
    const layers = State.getIsochronePolygonLayers() || [];
    return layers.find(layer => layer && layer._isIsochroneBatch === true && layer._savedIsochroneId === isochroneId) || null;
  },

  buildOverlapCacheKey(app, mode, includedSaved, maxBucketByIndex) {
    const parts = includedSaved.map((item, idx) => {
      const rev = Number(app._savedIsochroneGeometryVersionById[item.id] || 0);
      const maxBucket = Array.isArray(maxBucketByIndex) ? Number(maxBucketByIndex[idx]) : -1;
      return `${item.id}:${rev}:${maxBucket}`;
    });
    return `${mode}|${parts.join('|')}`;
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

  /**
   * Überlappung und Systemoptimal vergleichen Buckets über ihren Index. Das ist nur richtig,
   * wenn alle Startpunkte dieselbe Bucket-Größe haben. Sonst gibt es einen Hinweistext zurück.
   * @returns {string|null}
   */
  getMixedBucketSizeMessage(includedSaved) {
    const stepsSec = Array.from(new Set((includedSaved || []).map(it => {
      const timeLimit = Number(it.time_limit);
      const buckets = Number(it.buckets);
      return (timeLimit > 0 && buckets > 0) ? Math.round(timeLimit / buckets) : null;
    }).filter(v => v != null))).sort((a, b) => a - b);
    if (stepsSec.length <= 1) return null;
    const label = stepsSec.map(sec => Math.round((sec / 60) * 10) / 10).join(' / ');
    return `Unterschiedliche Bucket-Größen (${label} min): Überlappung und Systemoptimal brauchen bei allen Startpunkten dieselbe Bucket-Größe.`;
  },

  async recomputeSavedOverlapIfNeeded(app) {
    MapRenderer.clearOverlap();
    const saved = State.getSavedIsochrones() || [];
    const visibleSaved = saved.filter(item => item.visible !== false);
    const mode = CONFIG.OPTIMIZATION_MODE || 'none';
    if (visibleSaved.length < 2 || mode === 'none') return;
    const { includedSaved, maxBucketByIndex } = app._getOptimizationSelectionAndBudgets(visibleSaved);
    const runId = ++app._overlapRecomputeRunId;
    if (this.getMixedBucketSizeMessage(includedSaved)) {
      // Hinweis steht im Optimierungs-Panel (renderOptimizationAdvancedControls); nichts Falsches zeichnen.
      State.setOverlapPolygonLayers([]);
      return;
    }
    const cacheKey = app._buildOverlapCacheKey(mode, includedSaved, maxBucketByIndex);

    const drawIfCurrent = (results) => {
      if (runId !== app._overlapRecomputeRunId) return;
      if (!results || !results.length) {
        State.setOverlapPolygonLayers([]);
        return;
      }
      if (mode === 'overlap') {
        const overlapLayers = OverlapRenderer.drawOverlaps(results);
        State.setOverlapPolygonLayers(overlapLayers);
        return;
      }
      const overlapLayers = OverlapRenderer.drawSystemOptimalCatchments(results, includedSaved);
      State.setOverlapPolygonLayers(overlapLayers);
    };

    if (app._overlapComputeCache.has(cacheKey)) {
      if (mode === 'system_optimal') {
        app._logSystemOptimalComputePath(app._overlapComputeCache.get(cacheKey), true);
      }
      drawIfCurrent(app._overlapComputeCache.get(cacheKey));
      return;
    }

    if (mode === 'overlap') {
      if (includedSaved.length >= 2) {
        let overlapResults;
        try {
          overlapResults = await app._runOverlapWorkerTask('overlap', { savedIsochrones: includedSaved });
        } catch (_) {
          overlapResults = OverlapCompute.computeOverlapPerBucket(includedSaved);
        }
        app._setOverlapCacheEntry(cacheKey, overlapResults || []);
        drawIfCurrent(overlapResults);
      }
      return;
    }
    if (mode === 'system_optimal' && includedSaved.length >= 2) {
      let catchmentResults;
      try {
        catchmentResults = await app._runOverlapWorkerTask('system_optimal', {
          savedIsochrones: includedSaved,
          maxBucketByIndex
        });
      } catch (_) {
        catchmentResults = OverlapCompute.computeSystemOptimalCatchments(includedSaved, { maxBucketByIndex });
      }
      app._setOverlapCacheEntry(cacheKey, catchmentResults || []);
      app._logSystemOptimalComputePath(catchmentResults, false);
      drawIfCurrent(catchmentResults);
    }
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
      cur.maxBucketByIsochroneId = cur.maxBucketByIsochroneId || {};
      return cur;
    }
    return { includedIsochroneIds: null, linkBudgets: true, globalMaxBucket: null, maxBucketByIsochroneId: {} };
  },

  getOptimizationSelectionAndBudgets(app, visibleSaved) {
    const s = app._getOptimizationSettings();
    const includedIds = Array.isArray(s.includedIsochroneIds) ? new Set(s.includedIsochroneIds) : null;
    const includedSaved = includedIds ? visibleSaved.filter(it => includedIds.has(it.id)) : visibleSaved;
    const buckets = Math.min(...includedSaved.map(it => it.buckets ?? Infinity));
    const maxBucketDefault = Math.max(0, buckets - 1);
    const global = (s.globalMaxBucket == null) ? maxBucketDefault : Math.max(0, Math.min(maxBucketDefault, s.globalMaxBucket));
    const maxBucketByIndex = includedSaved.map(it => {
      const per = s.maxBucketByIsochroneId?.[it.id];
      const v = s.linkBudgets ? global : (per == null ? global : per);
      return Math.max(0, Math.min(maxBucketDefault, v));
    });
    return { includedSaved, maxBucketByIndex };
  },

  updateOptimizationGlobalBudgetLabel(_app, labelEl, bucketIndex, refIsochrone) {
    if (!labelEl) return;
    const timeLimit = refIsochrone?.time_limit != null ? refIsochrone.time_limit : CONFIG.ISOCHRONE_TIME_LIMIT;
    const buckets = refIsochrone?.buckets != null ? refIsochrone.buckets : CONFIG.ISOCHRONE_BUCKETS;
    const lbl = getTimeBucketLabel(bucketIndex, timeLimit, buckets);
    labelEl.textContent = `Max. Zeit: ${lbl}`;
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

    const s = app._getOptimizationSettings();
    const includedIds = Array.isArray(s.includedIsochroneIds) ? new Set(s.includedIsochroneIds) : null;
    const includedSaved = includedIds ? visibleSaved.filter(it => includedIds.has(it.id)) : visibleSaved;
    const first = includedSaved[0] || visibleSaved[0] || {};
    const buckets = Math.min(...includedSaved.map(it => it.buckets ?? Infinity));
    const maxBucketDefault = Math.max(0, buckets - 1);
    if (s.globalMaxBucket == null) s.globalMaxBucket = maxBucketDefault;
    s.globalMaxBucket = Math.max(0, Math.min(maxBucketDefault, s.globalMaxBucket));
    if (cbLink) cbLink.checked = !!s.linkBudgets;

    if (globalRange) {
      globalRange.min = '0';
      globalRange.max = String(maxBucketDefault);
      globalRange.step = '1';
      globalRange.value = String(s.globalMaxBucket);
    }
    app._updateOptimizationGlobalBudgetLabel(globalLabel, s.globalMaxBucket, first);

    const rows = visibleSaved.map((it, idx) => {
      const included = includedIds ? includedIds.has(it.id) : true;
      const per = s.maxBucketByIsochroneId?.[it.id];
      const bucketVal = s.linkBudgets ? s.globalMaxBucket : (per == null ? s.globalMaxBucket : per);
      const clamped = Math.max(0, Math.min(maxBucketDefault, bucketVal));
      const timeLbl = getTimeBucketLabel(clamped, it.time_limit ?? CONFIG.ISOCHRONE_TIME_LIMIT, it.buckets ?? CONFIG.ISOCHRONE_BUCKETS);
      const color = it.color || CONFIG.DEFAULT_ISOCHRONE_COLOR;
      return `
        <div class="config-group" style="margin-top: 8px; padding: 8px; border: 1px solid #eee; border-radius: 6px;">
          <div style="display:flex; align-items:center; gap:8px;">
            <input type="checkbox" data-opt-include="1" data-iso-id="${it.id}" ${included ? 'checked' : ''} style="width:auto; margin:0;" />
            <span style="display:inline-block; width:10px; height:10px; border-radius: 2px; background:${color}; border:1px solid rgba(0,0,0,0.15);"></span>
            <div style="flex:1; font-size: 12px; font-weight: 600; color:#333;">Start ${idx + 1}</div>
            <div style="font-size: 11px; color:#666;" data-opt-time-label="${it.id}">${timeLbl}</div>
          </div>
          <div style="margin-top: 6px; opacity:${included ? 1 : 0.45};">
            <input type="range" data-opt-budget="1" data-iso-id="${it.id}" min="0" max="${maxBucketDefault}" step="1" value="${clamped}" ${s.linkBudgets ? 'disabled' : ''}/>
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
        app._scheduleOverlapRecompute(0);
      });
    });
    startsContainer.querySelectorAll('input[data-opt-budget="1"]').forEach(el => {
      el.addEventListener('input', () => {
        const isoId = parseInt(el.getAttribute('data-iso-id'), 10);
        const v = parseInt(el.value, 10) || 0;
        s.maxBucketByIsochroneId[isoId] = v;
        State.setOptimizationSettings(s);
        const it = visibleSaved.find(x => x.id === isoId);
        const lbl = getTimeBucketLabel(v, it?.time_limit ?? CONFIG.ISOCHRONE_TIME_LIMIT, it?.buckets ?? CONFIG.ISOCHRONE_BUCKETS);
        const labelEl = startsContainer.querySelector(`[data-opt-time-label="${isoId}"]`);
        if (labelEl) labelEl.textContent = lbl;
      });
      el.addEventListener('change', () => {
        app._scheduleOverlapRecompute(0);
      });
    });

    if (statusEl) {
      const includedCount = Array.isArray(s.includedIsochroneIds) ? s.includedIsochroneIds.length : visibleSaved.length;
      const mixedMsg = this.getMixedBucketSizeMessage(includedSaved);
      statusEl.textContent = mixedMsg || `Ausgewählt: ${includedCount} Startpunkte.`;
    }
  },

  async extendIsochroneBucketsForOverlap(app, statusEl, deltaBuckets = 1) {
    if (app._optimizationExtendingBuckets) return;
    app._optimizationExtendingBuckets = true;
    try {
      const visibleSaved = (State.getSavedIsochrones() || []).filter(it => it.visible !== false);
      if (visibleSaved.length < 2) {
        if (statusEl) statusEl.textContent = 'Zu wenige Startpunkte.';
        return;
      }
      const s = app._getOptimizationSettings();
      const includedIds = Array.isArray(s.includedIsochroneIds) ? new Set(s.includedIsochroneIds) : null;
      const includedSaved = includedIds ? visibleSaved.filter(it => includedIds.has(it.id)) : visibleSaved;
      if (includedSaved.length < 2) {
        if (statusEl) statusEl.textContent = 'Zu wenige ausgewählte Startpunkte.';
        return;
      }

      const currentMaxBuckets = Math.max(...includedSaved.map(it => it.buckets ?? 0));
      const targetBuckets = Math.min(60, Math.max(1, currentMaxBuckets + Math.max(1, deltaBuckets)));
      const first = includedSaved[0];
      const stepSec = Math.round((first.time_limit ?? CONFIG.ISOCHRONE_TIME_LIMIT) / Math.max(1, (first.buckets ?? CONFIG.ISOCHRONE_BUCKETS)));
      const targetTimeLimit = targetBuckets * (stepSec || (CONFIG.ISOCHRONE_BUCKET_SIZE_MIN * 60));

      if (statusEl) statusEl.textContent = `Berechne Isochronen neu… (${targetBuckets} Buckets)`;

      const savedAll = State.getSavedIsochrones() || [];
      const fetched = await app._mapWithConcurrency(includedSaved, 3, async (it) => {
        try {
          return await IsochroneService.fetchIsochrone(it.center, {
            time_limit: targetTimeLimit,
            buckets: targetBuckets,
            profile: it.profile ?? CONFIG.PROFILE,
            silent: true
          });
        } catch (_) {
          return null;
        }
      });
      includedSaved.forEach((it, i) => {
        const result = fetched[i];
        if (!result) return;
        const idx = savedAll.findIndex(x => x.id === it.id);
        if (idx >= 0) {
          savedAll[idx] = { ...savedAll[idx], ...result, id: savedAll[idx].id, color: savedAll[idx].color, visible: savedAll[idx].visible };
        }
      });
      State.setSavedIsochrones([...savedAll]);
      SavedIsochronesList.update();

      const newMaxBucket = targetBuckets - 1;
      if (s.globalMaxBucket == null || s.globalMaxBucket < newMaxBucket) s.globalMaxBucket = newMaxBucket;
      includedSaved.forEach(it => { s.maxBucketByIsochroneId[it.id] = Math.max(s.maxBucketByIsochroneId[it.id] ?? 0, newMaxBucket); });
      State.setOptimizationSettings(s);

      if (statusEl) statusEl.textContent = `Erweitert auf ${targetBuckets} Buckets.`;
      app._renderOptimizationAdvancedControls();
      app._redrawAllSavedIsochrones();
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
    if (['none', 'overlap', 'system_optimal'].includes(mode)) select.value = mode;
    select.addEventListener('change', () => {
      CONFIG.OPTIMIZATION_MODE = select.value;
      if (CONFIG.OPTIMIZATION_MODE === 'none') MapRenderer.clearOverlap();
      else app._scheduleOverlapRecompute(0);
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
        const s = app._getOptimizationSettings();
        s.linkBudgets = !!cbLink.checked;
        State.setOptimizationSettings(s);
        app._renderOptimizationAdvancedControls();
        app._scheduleOverlapRecompute(0);
      });
    }
    if (globalRange) {
      globalRange.addEventListener('input', () => {
        const s = app._getOptimizationSettings();
        s.globalMaxBucket = parseInt(globalRange.value, 10) || 0;
        if (s.linkBudgets) {
          const vis = (State.getSavedIsochrones() || []).filter(it => it.visible !== false);
          vis.forEach(it => { s.maxBucketByIsochroneId[it.id] = s.globalMaxBucket; });
        }
        State.setOptimizationSettings(s);
        app._updateOptimizationGlobalBudgetLabel(globalLabel, s.globalMaxBucket, (State.getSavedIsochrones() || [])[0]);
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
          globalMaxBucket: null,
          maxBucketByIsochroneId: {}
        });
        app._renderOptimizationAdvancedControls();
        app._scheduleOverlapRecompute(0);
      });
    }
    if (btnAddBuckets) {
      btnAddBuckets.addEventListener('click', () => {
        app._extendIsochroneBucketsForOverlap(statusEl, 1);
      });
    }
    app._renderOptimizationAdvancedControls();
  }
};

