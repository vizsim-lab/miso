// ==== Haupt-Orchestrierung (neu strukturiert) ====

import { CONFIG, isRememberIsochroneStarts, isTransitProfileEnabled } from './core/config.js';
import { IsochroneParams } from './features/isochrones/isochrone-params.js';
import { IsochroneRenderer } from './features/isochrones/isochrone-renderer.js';
import { IsochroneService } from './features/isochrones/isochrone-service.js';
import { OverlapController } from './features/isochrones/overlap-controller.js';
import { ExportService } from './services/export-service.js';
import { EventBus, Events } from './shared/core/events.js';
import { State } from './shared/core/state.js';
import { Utils } from './shared/core/utils.js';
import { ConfigSetupHandlers } from './ui/config-setup-handlers.js';
import { SavedIsochronesList } from './ui/saved-isochrones-list.js';
import { AsyncHelpers } from './utils/async-helpers.js';
import { Geocoder } from './utils/geocoder.js';
import { MapRenderer } from './visualization/map-renderer.js';
import { Visualization } from './visualization/visualization.js';

export const App = {
  /**
   * Initialisiert die Anwendung
   */
  async init() {
    this._overlapComputeCache = new Map();
    this._savedIsochroneGeometryVersionById = {};
    this._overlapRecomputeRunId = 0;
    this._lastSystemOptimalConsoleStatus = '';

    // Map initialisieren
    MapRenderer.init();
    
    // UI-Komponenten initialisieren
    await this._initUI();
    
    // Event-Listener registrieren
    this._registerEventListeners();
    
    // Panel Collapse Handler
    this._setupPanelCollapse();
    
    console.log('App initialisiert');
  },
  
  /**
   * Initialisiert UI-Komponenten
   */
  async _initUI() {
    // Geocoder initialisieren
    Geocoder.init((lat, lng, suggestion) => {
      this._handleGeocoderSelect(lat, lng, suggestion);
    });
    
    // Export-Button Handler und initialer Status
    const exportBtn = Utils.getElement('#export-btn');
    if (exportBtn) {
      exportBtn.addEventListener('click', () => {
        ExportService.exportToGeoJSON();
      });
      exportBtn.disabled = !State.getLastIsochroneResult() && (!State.getSavedIsochrones() || State.getSavedIsochrones().length === 0);
    }

    this._isochroneCalculating = false;
    const calcBtn = Utils.getElement('#btn-calculate-isochrone');
    if (calcBtn) {
      calcBtn.addEventListener('click', () => this._onCalculateIsochroneClick());
    }
    this._updateCalculateIsochroneButton();
    
    SavedIsochronesList.init();
    SavedIsochronesList.toggle(CONFIG.REMEMBER_ISOCHRONE_STARTS);
    if (SavedIsochronesList.update) SavedIsochronesList.update();
    this._applyTransitProfileAvailability();
    
    this._setupRememberIsochroneStarts();
    this._setupOptimizationOverlap();
    
    // Hinweis „Noch kein Ziel“ initial anzeigen/verstecken
    this._updateNoTargetHint();
  },

  _applyTransitProfileAvailability() {
    const enabled = isTransitProfileEnabled();
    const mainTransitBtn = Utils.getElement('#profile-transit');
    const editTransitBtn = document.querySelector('#edit-isochrone-profile-btns .edit-profile-btn[data-profile="transit"]');
    if (mainTransitBtn) mainTransitBtn.style.display = enabled ? '' : 'none';
    if (editTransitBtn) {
      editTransitBtn.style.display = enabled ? '' : 'none';
      if (!enabled) editTransitBtn.classList.remove('active');
    }

    if (!enabled && String(CONFIG.PROFILE || '').toLowerCase() === 'transit') {
      CONFIG.PROFILE = 'foot';
    }

    const mainBtns = Utils.getElements('.profile-btn:not(.edit-profile-btn)');
    if (mainBtns && mainBtns.length) {
      let hasActiveVisible = false;
      mainBtns.forEach((btn) => {
        const profile = btn.dataset.profile || '';
        if (profile === 'transit' && !enabled) return;
        const shouldBeActive = profile === CONFIG.PROFILE;
        btn.classList.toggle('active', shouldBeActive);
        if (shouldBeActive) hasActiveVisible = true;
      });
      if (!hasActiveVisible) {
        const fallback = Array.from(mainBtns).find(btn => (btn.dataset.profile || '') === 'foot');
        if (fallback) {
          fallback.classList.add('active');
          CONFIG.PROFILE = 'foot';
        }
      }
    }
  },

  /**
   * Zeigt oder versteckt den Hinweis „Noch kein Ziel“ je nach Ziel-Status
   */
  _updateNoTargetHint() {
    const hint = Utils.getElement('#no-target-hint');
    if (!hint) return;
    const saved = State.getSavedIsochrones();
    const hasTarget = State.getLastTarget() !== null || State.getLastIsochroneResult() !== null || (saved && saved.length > 0);
    hint.classList.toggle('is-hidden', hasTarget);
  },

  _updateCalculateIsochroneButton() {
    const btn = Utils.getElement('#btn-calculate-isochrone');
    if (!btn) return;
    const loading = !!this._isochroneCalculating;
    const hasTarget = State.getLastTarget() !== null;
    btn.textContent = loading ? 'Berechne....' : 'Isochronen berechnen';
    btn.disabled = loading || !hasTarget;
  },

  async _onCalculateIsochroneClick() {
    const center = State.getLastTarget();
    if (!center) return;
    this._getIsochroneParamsFromUI();
    if (isRememberIsochroneStarts()) {
      const result = await IsochroneService.fetchIsochrone(center, {
        time_limit: CONFIG.ISOCHRONE_TIME_LIMIT,
        buckets: CONFIG.ISOCHRONE_BUCKETS,
        profile: CONFIG.PROFILE,
        silent: true
      });
      if (result) {
        const saved = State.getSavedIsochrones();
        const idx = saved.findIndex(item => item.center && item.center[0] === center[0] && item.center[1] === center[1]);
        if (idx >= 0) {
          saved[idx] = { ...saved[idx], ...result };
          State.setSavedIsochrones([...saved]);
          // Bestehenden Startpunkt inkrementell aktualisieren.
          this._replaceSavedIsochroneRenderAtIndex(idx);
        } else {
          const id = State.getNextIsochroneId();
          State.incrementNextIsochroneId();
          saved.push({ id, visible: true, color: CONFIG.DEFAULT_ISOCHRONE_COLOR, ...result });
          State.setSavedIsochrones(saved);
          // Neuer Startpunkt: inkrementell rendern statt alles neu zu zeichnen.
          this._appendSavedIsochroneRender(saved[saved.length - 1], saved.length - 1);
        }
        SavedIsochronesList.update();
      }
    } else {
      await this._fetchSingleIsochrone(center, {
        time_limit: CONFIG.ISOCHRONE_TIME_LIMIT,
        buckets: CONFIG.ISOCHRONE_BUCKETS,
        profile: CONFIG.PROFILE
      });
    }
  },

  /**
   * Isochrone im Einzelmodus abfragen. Eine noch laufende ältere Anfrage wird abgebrochen,
   * und nur die Antwort der jüngsten Anfrage wird gezeichnet (sonst gewinnt bei schnellen
   * Klicks die langsamere, veraltete Antwort).
   */
  async _fetchSingleIsochrone(center, params) {
    if (this._singleIsochroneAbort) this._singleIsochroneAbort.abort();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this._singleIsochroneAbort = controller;
    const requestId = (this._singleIsochroneRequestId || 0) + 1;
    this._singleIsochroneRequestId = requestId;
    const result = await IsochroneService.fetchIsochrone(center, {
      ...params,
      silent: true,
      signal: controller ? controller.signal : undefined
    });
    if (requestId !== this._singleIsochroneRequestId) return null;
    this._singleIsochroneAbort = null;
    if (result) EventBus.emit(Events.ISOCHRONE_CALCULATED, result);
    return result;
  },

  /**
   * Startet eine Anfrage für einen gespeicherten Startpunkt und bricht eine ältere Anfrage
   * für denselben Startpunkt ab. isCurrent() ist nach dem await nur für die jüngste Anfrage true.
   */
  _beginSavedIsochroneRequest(isochroneId) {
    this._savedIsochroneRequests = this._savedIsochroneRequests || new Map();
    const prev = this._savedIsochroneRequests.get(isochroneId);
    if (prev && prev.controller) prev.controller.abort();
    const entry = { controller: typeof AbortController !== 'undefined' ? new AbortController() : null };
    this._savedIsochroneRequests.set(isochroneId, entry);
    return {
      signal: entry.controller ? entry.controller.signal : undefined,
      isCurrent: () => this._savedIsochroneRequests.get(isochroneId) === entry
    };
  },

  /**
   * Registriert Event-Listener
   */
  _registerEventListeners() {
    // Map-Click
    EventBus.on(Events.MAP_CLICK, (data) => {
      this.handleMapClick(data.latlng);
    });
    
    EventBus.on(Events.ISOCHRONE_CALCULATING, (data) => {
      // Mehrere Anfragen können gleichzeitig laufen: erst „fertig“, wenn keine mehr offen ist.
      this._isochroneInflight = Math.max(0, (this._isochroneInflight || 0) + (data.active ? 1 : -1));
      this._isochroneCalculating = this._isochroneInflight > 0;
      this._updateCalculateIsochroneButton();
      
      // Transit-Panel aktualisieren (Abfahrtszeit wird bei jeder Berechnung neu gesetzt)
      if (data.active && CONFIG.PROFILE === 'transit') {
        ConfigSetupHandlers.updateTransitInfoPanel();
      }
    });

    // Isochrone berechnet
    EventBus.on(Events.ISOCHRONE_CALCULATED, (data) => {
      if (isRememberIsochroneStarts()) {
        const id = State.getNextIsochroneId();
        State.incrementNextIsochroneId();
        const saved = State.getSavedIsochrones();
        saved.push({ id, visible: true, color: CONFIG.DEFAULT_ISOCHRONE_COLOR, ...data });
        State.setSavedIsochrones(saved);
        this._appendSavedIsochroneRender(saved[saved.length - 1], saved.length - 1);
        SavedIsochronesList.update();
      } else {
        // Nur die alten Flächen entfernen – der Startpunkt-Marker bleibt sichtbar und verschiebbar.
        MapRenderer.clearIsochronePolygons();
        const layers = IsochroneRenderer.drawIsochrones(data);
        State.setIsochronePolygonLayers(layers);
        State.setLastIsochroneResult(data);
      }
      this._updateNoTargetHint();
      this._updateCalculateIsochroneButton();
    const exportBtn = Utils.getElement('#export-btn');
    if (exportBtn) {
      exportBtn.disabled = false;
      exportBtn.title = 'Isochrone(n) als GeoJSON herunterladen';
    }
    });
    
    // Config: Profil geändert (nur im Einzelmodus neu berechnen)
    EventBus.on(Events.CONFIG_PROFILE_CHANGED, async (data) => {
      if (isRememberIsochroneStarts()) return;
      const center = State.getLastTarget();
      if (center) {
        const { timeLimitSec, buckets } = this._getIsochroneParamsFromUI();
        Utils.showInfo('Isochrone wird neu berechnet…', false);
        await this._fetchSingleIsochrone(center, {
          time_limit: timeLimitSec,
          buckets,
          profile: CONFIG.PROFILE
        });
        Utils.showInfo('', false);
      }
    });
    
    // Profil-Buttons
    this._setupProfileButtons();
    
    // Isochrone-Parameter (Zeitlimit, Buckets)
    this._setupIsochroneParams();
  },
  
  /**
   * Richtet die Profil-Buttons ein
   */
  _setupProfileButtons() {
    ConfigSetupHandlers.setupProfileButtons();
  },

  
  
  
  /**
   * Richtet "Startpunkte merken" (Isochronen) ein
   */
  _setupRememberIsochroneStarts() {
    const cb = Utils.getElement('#config-remember-isochrone-starts');
    if (!cb) return;
    cb.checked = !!CONFIG.REMEMBER_ISOCHRONE_STARTS;
    cb.addEventListener('change', () => {
      CONFIG.REMEMBER_ISOCHRONE_STARTS = cb.checked;
      SavedIsochronesList.toggle(CONFIG.REMEMBER_ISOCHRONE_STARTS);
      if (CONFIG.REMEMBER_ISOCHRONE_STARTS) {
        const last = State.getLastIsochroneResult();
        if (last && last.polygons && last.polygons.length > 0) {
          const id = State.getNextIsochroneId();
          State.incrementNextIsochroneId();
          State.setSavedIsochrones([{ id, color: CONFIG.DEFAULT_ISOCHRONE_COLOR, ...last }]);
          this._redrawAllSavedIsochrones();
          SavedIsochronesList.update();
          const exportBtn = Utils.getElement('#export-btn');
          if (exportBtn) exportBtn.disabled = false;
        }
        const optGroup = Utils.getElement('#optimization-overlap-group');
        if (optGroup) optGroup.style.display = 'block';
      } else {
        State.clearSavedIsochrones();
        MapRenderer.clearIsochrones();
        MapRenderer.clearOverlap();
        this._savedIsochroneGeometryVersionById = {};
        this._overlapComputeCache.clear();
        SavedIsochronesList.update();
        this._updateNoTargetHint();
        const exportBtn = Utils.getElement('#export-btn');
        if (exportBtn) exportBtn.disabled = !State.getLastIsochroneResult();
        const optGroup = Utils.getElement('#optimization-overlap-group');
        if (optGroup) optGroup.style.display = 'none';
      }
    });
  },

  _markIsochroneGeometryChanged(isochroneId) {
    OverlapController.markIsochroneGeometryChanged(this, isochroneId);
  },

  _dropIsochroneGeometryVersion(isochroneId) {
    OverlapController.dropIsochroneGeometryVersion(this, isochroneId);
  },

  /**
   * Zeichnet einen gespeicherten Isochronen-Startpunkt inkrementell (ohne Full-Redraw).
   * Wird bei neu hinzugefügten Startpunkten im "Startpunkte merken"-Modus verwendet.
   */
  _appendSavedIsochroneRender(item, index) {
    if (!item) return;
    const layerGroup = State.getLayerGroup();
    if (!layerGroup) return;

    const isVisible = item.visible !== false;
    const currentLayers = State.getIsochronePolygonLayers() || [];
    const currentMarkers = State.getSavedIsochroneMarkers() || [];
    while (currentMarkers.length <= index) currentMarkers.push(null);

    if (isVisible) {
      const newLayer = IsochroneRenderer.drawSavedIsochroneBatch(item) || IsochroneRenderer.drawIsochrones(item);
      const newLayers = newLayer ? (Array.isArray(newLayer) ? newLayer : [newLayer]) : [];
      State.setIsochronePolygonLayers([...currentLayers, ...newLayers]);
      const marker = Visualization.drawIsochroneStartPoint(item.center, {
        index,
        color: item.color,
        onDragEnd: (newLatLng) => this._onSavedIsochroneStartPointDragged(index, newLatLng),
        onSelect: () => {
          State.setSelectedIsochroneStartKey(index);
          this.applyIsochroneSelectionHighlight();
        }
      });
      if (marker) marker._isSavedIsochroneCenter = true;
      currentMarkers[index] = marker || null;
      State.setSavedIsochroneMarkers(currentMarkers);
      this._markIsochroneGeometryChanged(item.id);
    } else {
      State.setIsochronePolygonLayers(currentLayers);
      currentMarkers[index] = null;
      State.setSavedIsochroneMarkers(currentMarkers);
    }

    this._recomputeSavedOverlapIfNeeded().catch(e => console.warn('Overlap recompute failed', e));
    this._updateNoTargetHint();
    this._renderOptimizationAdvancedControls();
  },

  async _recomputeSavedOverlapIfNeeded() {
    return OverlapController.recomputeSavedOverlapIfNeeded(this);
  },

  _scheduleOverlapRecompute(delayMs = 120) {
    OverlapController.scheduleOverlapRecompute(this, delayMs);
  },

  _updateSavedIsochroneColorInPlace(index, color) {
    const saved = State.getSavedIsochrones();
    if (!saved || index < 0 || index >= saved.length) return;
    const item = saved[index];
    if (!item) return;

    const layers = State.getIsochronePolygonLayers() || [];
    layers.forEach(layer => {
      if (!layer || layer._savedIsochroneId !== item.id) return;
      if (layer._isIsochroneBatch && typeof layer.setColor === 'function') {
        layer.setColor(color);
        return;
      }
      const bucket = Number.isFinite(layer._isochroneBucket) ? layer._isochroneBucket : 0;
      const buckets = Number.isFinite(layer._isochroneBuckets) ? layer._isochroneBuckets : (item.buckets || 1);
      const style = IsochroneRenderer.getStyleForBucket(bucket, buckets, color);
      try {
        layer.setStyle({
          color: style.lineColor,
          fillColor: style.fillColor,
          fillOpacity: style.fillOpacity,
          opacity: style.strokeOpacity,
          weight: 2.5
        });
      } catch (_) {
        // ignore style failures for non-styleable layers
      }
    });

    const markerRefs = State.getSavedIsochroneMarkers() || [];
    const oldMarker = markerRefs[index];
    if (oldMarker) {
      const layerGroup = State.getLayerGroup();
      if (layerGroup) layerGroup.removeLayer(oldMarker);
    }
    const marker = Visualization.drawIsochroneStartPoint(item.center, {
      index,
      color,
      onDragEnd: (newLatLng) => this._onSavedIsochroneStartPointDragged(index, newLatLng),
      onSelect: () => {
        State.setSelectedIsochroneStartKey(index);
        this.applyIsochroneSelectionHighlight();
      }
    });
    if (marker) marker._isSavedIsochroneCenter = true;
    while (markerRefs.length <= index) markerRefs.push(null);
    markerRefs[index] = marker || null;
    State.setSavedIsochroneMarkers(markerRefs);
  },

  _replaceSavedIsochroneRenderAtIndex(index) {
    const saved = State.getSavedIsochrones();
    if (!saved || index < 0 || index >= saved.length) return;
    const item = saved[index];
    if (!item) return;
    const layerGroup = State.getLayerGroup();
    if (!layerGroup) return;

    const oldLayers = State.getIsochronePolygonLayers() || [];
    const keptLayers = [];
    let targetBatchLayer = null;
    oldLayers.forEach(layer => {
      if (layer && layer._savedIsochroneId === item.id) {
        if (layer._isIsochroneBatch && !targetBatchLayer) {
          targetBatchLayer = layer;
        } else {
          layerGroup.removeLayer(layer);
        }
      } else if (layer) {
        keptLayers.push(layer);
      }
    });

    const visible = item.visible !== false;
    if (visible) {
      if (targetBatchLayer && typeof targetBatchLayer.setIsochroneData === 'function') {
        targetBatchLayer.setIsochroneData(item);
        State.setIsochronePolygonLayers([...keptLayers, targetBatchLayer]);
      } else {
        const newLayer = IsochroneRenderer.drawSavedIsochroneBatch(item) || IsochroneRenderer.drawIsochrones(item);
        const newLayers = newLayer ? (Array.isArray(newLayer) ? newLayer : [newLayer]) : [];
        State.setIsochronePolygonLayers([...keptLayers, ...newLayers]);
      }
      this._markIsochroneGeometryChanged(item.id);
    } else {
      if (targetBatchLayer) layerGroup.removeLayer(targetBatchLayer);
      State.setIsochronePolygonLayers(keptLayers);
    }

    const markerRefs = State.getSavedIsochroneMarkers() || [];
    while (markerRefs.length <= index) markerRefs.push(null);
    const oldMarker = markerRefs[index];
    if (oldMarker) layerGroup.removeLayer(oldMarker);

    if (visible) {
      const marker = Visualization.drawIsochroneStartPoint(item.center, {
        index,
        color: item.color,
        onDragEnd: (newLatLng) => this._onSavedIsochroneStartPointDragged(index, newLatLng),
        onSelect: () => {
          State.setSelectedIsochroneStartKey(index);
          this.applyIsochroneSelectionHighlight();
        }
      });
      if (marker) marker._isSavedIsochroneCenter = true;
      markerRefs[index] = marker || null;
    } else {
      markerRefs[index] = null;
    }
    State.setSavedIsochroneMarkers(markerRefs);

    this._recomputeSavedOverlapIfNeeded().catch(e => console.warn('Overlap recompute failed', e));
    this._updateNoTargetHint();
    this._renderOptimizationAdvancedControls();
  },

  _removeSavedIsochroneRenderAtIndex(index, removedItem) {
    const layerGroup = State.getLayerGroup();
    if (!layerGroup || !removedItem) return;

    const oldLayers = State.getIsochronePolygonLayers() || [];
    const keptLayers = [];
    oldLayers.forEach(layer => {
      if (layer && layer._savedIsochroneId === removedItem.id) {
        layerGroup.removeLayer(layer);
      } else if (layer) {
        keptLayers.push(layer);
      }
    });
    State.setIsochronePolygonLayers(keptLayers);

    const oldMarkers = State.getSavedIsochroneMarkers() || [];
    oldMarkers.forEach(marker => { if (marker) layerGroup.removeLayer(marker); });

    const saved = State.getSavedIsochrones() || [];
    const newMarkers = [];
    saved.forEach((item, i) => {
      if (item.visible === false) {
        newMarkers.push(null);
        return;
      }
      const marker = Visualization.drawIsochroneStartPoint(item.center, {
        index: i,
        color: item.color,
        onDragEnd: (newLatLng) => this._onSavedIsochroneStartPointDragged(i, newLatLng),
        onSelect: () => {
          State.setSelectedIsochroneStartKey(i);
          this.applyIsochroneSelectionHighlight();
        }
      });
      if (marker) marker._isSavedIsochroneCenter = true;
      newMarkers.push(marker || null);
    });
    State.setSavedIsochroneMarkers(newMarkers);
    this._dropIsochroneGeometryVersion(removedItem.id);

    const selected = State.getSelectedIsochroneStartKey();
    if (typeof selected === 'number') {
      if (selected === index) State.setSelectedIsochroneStartKey(null);
      else if (selected > index) State.setSelectedIsochroneStartKey(selected - 1);
    }
    this.applyIsochroneSelectionHighlight();
    this._recomputeSavedOverlapIfNeeded().catch(e => console.warn('Overlap recompute failed', e));
    this._updateNoTargetHint();
    this._renderOptimizationAdvancedControls();
  },

  _toggleSavedIsochroneVisibilityInPlace(index) {
    const saved = State.getSavedIsochrones();
    if (!saved || index < 0 || index >= saved.length) return;
    const item = saved[index];
    if (!item) return;
    const layerGroup = State.getLayerGroup();
    if (!layerGroup) return;

    const oldLayers = State.getIsochronePolygonLayers() || [];
    const keptLayers = [];
    oldLayers.forEach(layer => {
      if (layer && layer._savedIsochroneId === item.id) {
        layerGroup.removeLayer(layer);
      } else if (layer) {
        keptLayers.push(layer);
      }
    });

    const markerRefs = State.getSavedIsochroneMarkers() || [];
    while (markerRefs.length <= index) markerRefs.push(null);
    const oldMarker = markerRefs[index];
    if (oldMarker) layerGroup.removeLayer(oldMarker);

    if (item.visible !== false) {
      const newLayer = IsochroneRenderer.drawSavedIsochroneBatch(item) || IsochroneRenderer.drawIsochrones(item);
      const newLayers = newLayer ? (Array.isArray(newLayer) ? newLayer : [newLayer]) : [];
      State.setIsochronePolygonLayers([...keptLayers, ...newLayers]);
      const marker = Visualization.drawIsochroneStartPoint(item.center, {
        index,
        color: item.color,
        onDragEnd: (newLatLng) => this._onSavedIsochroneStartPointDragged(index, newLatLng),
        onSelect: () => {
          State.setSelectedIsochroneStartKey(index);
          this.applyIsochroneSelectionHighlight();
        }
      });
      if (marker) marker._isSavedIsochroneCenter = true;
      markerRefs[index] = marker || null;
    } else {
      State.setIsochronePolygonLayers(keptLayers);
      markerRefs[index] = null;
      const selected = State.getSelectedIsochroneStartKey();
      if (selected === index) State.setSelectedIsochroneStartKey(null);
    }

    State.setSavedIsochroneMarkers(markerRefs);
    this.applyIsochroneSelectionHighlight();
    this._recomputeSavedOverlapIfNeeded().catch(e => console.warn('Overlap recompute failed', e));
    this._updateNoTargetHint();
    this._renderOptimizationAdvancedControls();
  },

  _clearSavedIsochroneRenderState() {
    this._savedIsochroneGeometryVersionById = {};
    this._overlapComputeCache.clear();
    MapRenderer.clearIsochrones();
    MapRenderer.clearOverlap();
    State.setOverlapPolygonLayers([]);
  },

  /**
   * Zeichnet alle gespeicherten Isochronen und deren Startpunkt-Marker neu
   */
  _redrawAllSavedIsochrones() {
    MapRenderer.clearIsochrones();
    const saved = State.getSavedIsochrones();
    if (!saved || saved.length === 0) return;
    const layerGroup = State.getLayerGroup();
    if (!layerGroup) return;

    const allLayers = [];
    const markers = [];
    saved.forEach((item, index) => {
      const visible = item.visible !== false;
      if (!visible) {
        markers.push(null);
        return;
      }
      const layer = IsochroneRenderer.drawSavedIsochroneBatch(item) || IsochroneRenderer.drawIsochrones(item);
      const layers = layer ? (Array.isArray(layer) ? layer : [layer]) : [];
      allLayers.push(...layers);
      const marker = Visualization.drawIsochroneStartPoint(item.center, {
        index,
        color: item.color,
        onDragEnd: (newLatLng) => this._onSavedIsochroneStartPointDragged(index, newLatLng),
        onSelect: () => {
          State.setSelectedIsochroneStartKey(index);
          this.applyIsochroneSelectionHighlight();
        }
      });
      marker._isSavedIsochroneCenter = true;
      markers.push(marker);
      this._markIsochroneGeometryChanged(item.id);
    });
    State.setIsochronePolygonLayers(allLayers);
    State.setSavedIsochroneMarkers(markers);
    this._recomputeSavedOverlapIfNeeded().catch(e => console.warn('Overlap recompute failed', e));
    this._updateNoTargetHint();
    this._renderOptimizationAdvancedControls();
  },

  /**
   * Richtet Optimierungs-Modus ein (Keine / Überlappung / Systemoptimal)
   */
  _setupOptimizationOverlap() {
    OverlapController.setupOptimizationOverlap(this);
  },

  _renderOptimizationAdvancedControls() {
    OverlapController.renderOptimizationAdvancedControls(this);
  },

  /**
   * Führt async Aufgaben mit Concurrency-Limit aus (z. B. mehrere GH-Isochronen parallel).
   * @template T,U
   * @param {T[]} items
   * @param {number} limit
   * @param {(item: T, index: number) => Promise<U>} mapper
   * @returns {Promise<(U|null)[]>}
   */
  async _mapWithConcurrency(items, limit, mapper) {
    return AsyncHelpers.mapWithConcurrency(items, limit, mapper);
  },


  /**
   * Liest Bucket-Größe und Zeitlimit aus der UI, rundet Zeitlimit auf Vielfaches der Bucket-Größe,
   * aktualisiert CONFIG und gibt { timeLimitSec, buckets } zurück.
   */
  _getIsochroneParamsFromUI() {
    return IsochroneParams.getFromUI();
  },

  /**
   * Holt Bucket-Größe (Min.) aus der UI und setzt CONFIG.ISOCHRONE_BUCKET_SIZE_MIN
   */
  _getIsochroneBucketSizeMin() {
    return IsochroneParams.getBucketSizeMin();
  },

  /**
   * Rundet Zeitlimit (Min.) auf Vielfaches der Bucket-Größe und setzt Zeitlimit-Input min/step
   */
  /**
   * Wendet die aktuelle Startpunkt-Auswahl (Klick-Lock) an: ein ausgewählter Punkt bleibt blau/groß.
   * Wird nach Klick auf Startpunkt, Klick auf Karte (Abwahl) und nach Listen-Update aufgerufen.
   */
  applyIsochroneSelectionHighlight() {
    const key = State.getSelectedIsochroneStartKey();
    const currentMarker = State.getCurrentTargetMarker();
    if (currentMarker && currentMarker._icon) {
      currentMarker._icon.classList.toggle('isochrone-start-point-icon--highlight', key === 'current');
    }
    SavedIsochronesList.clearAllHighlights();
    if (key !== null && key !== 'current' && typeof key === 'number') {
      SavedIsochronesList.highlightRow(key, true);
    }
  },

  _syncIsochroneTimeToBucketSize() {
    return IsochroneParams.syncTimeToBucketSize();
  },

  /**
   * Richtet Isochrone-Parameter (Bucket-Größe, Zeitlimit in Schritten) ein
   */
  _setupIsochroneParams() {
    const timeInput = Utils.getElement('#config-isochrone-time');
    const bucketSizeSelect = Utils.getElement('#config-isochrone-bucket-size');
    const hexSnapCb = Utils.getElement('#config-isochrone-hex-snap');
    const hexSizeSelect = Utils.getElement('#config-isochrone-hex-size');
    const timeLimitMin = Math.round((CONFIG.ISOCHRONE_TIME_LIMIT || 600) / 60);
    const bucketSizeMin = CONFIG.ISOCHRONE_BUCKET_SIZE_MIN || 5;
    if (bucketSizeSelect) {
      bucketSizeSelect.value = String(bucketSizeMin);
      bucketSizeSelect.addEventListener('change', () => {
        this._syncIsochroneTimeToBucketSize();
      });
    }
    if (timeInput) {
      timeInput.min = bucketSizeMin;
      timeInput.step = bucketSizeMin;
      const rounded = Math.round(timeLimitMin / bucketSizeMin) * bucketSizeMin;
      timeInput.value = Math.max(bucketSizeMin, Math.min(120, rounded));
      CONFIG.ISOCHRONE_TIME_LIMIT = (timeInput.value | 0) * 60;
      CONFIG.ISOCHRONE_BUCKETS = Math.round((timeInput.value | 0) / bucketSizeMin);
      timeInput.addEventListener('change', () => {
        const bucketSize = this._getIsochroneBucketSizeMin();
        const v = parseInt(timeInput.value, 10) || bucketSize;
        const rounded = Math.round(v / bucketSize) * bucketSize;
        const clamped = Math.max(bucketSize, Math.min(120, rounded));
        timeInput.value = clamped;
        CONFIG.ISOCHRONE_TIME_LIMIT = clamped * 60;
        CONFIG.ISOCHRONE_BUCKETS = Math.round(clamped / bucketSize);
      });
    }

    // Hex-Raster: Darstellung und Detailgrad – wirkt sofort auf alle Isochronen (ohne neue Abfrage)
    if (hexSnapCb) {
      hexSnapCb.checked = !!CONFIG.ISOCHRONE_HEX_SNAP;
      hexSnapCb.addEventListener('change', () => {
        CONFIG.ISOCHRONE_HEX_SNAP = !!hexSnapCb.checked;
        this._rederiveIsochroneGeometry();
      });
    }
    if (hexSizeSelect) {
      const v = parseInt(hexSizeSelect.value, 10) || CONFIG.ISOCHRONE_HEX_CELL_SIZE_M || 250;
      hexSizeSelect.value = String(CONFIG.ISOCHRONE_HEX_CELL_SIZE_M || v);
      hexSizeSelect.addEventListener('change', () => {
        const val = parseInt(hexSizeSelect.value, 10) || 250;
        CONFIG.ISOCHRONE_HEX_CELL_SIZE_M = [100, 250, 500, 1000].includes(val) ? val : 250;
        hexSizeSelect.value = String(CONFIG.ISOCHRONE_HEX_CELL_SIZE_M);
        this._rederiveIsochroneGeometry();
      });
    }
  },

  /**
   * Zeitfelder und Polygone aller Isochronen aus ihrer gespeicherten Quelle (GraphHopper-Buckets bzw.
   * ÖPNV-Haltestellen) neu ableiten – nach Änderung von Hex-Darstellung oder Zellgröße.
   */
  async _rederiveIsochroneGeometry() {
    const runId = (this._rederiveRunId || 0) + 1;
    this._rederiveRunId = runId;
    const saved = State.getSavedIsochrones() || [];
    if (saved.length) {
      const derived = await AsyncHelpers.mapWithConcurrency(saved, 2, (item) =>
        (item.source ? IsochroneService.deriveGeometry(item.source, item) : Promise.resolve(null)));
      if (runId !== this._rederiveRunId) return;
      const savedNow = State.getSavedIsochrones() || [];
      saved.forEach((item, i) => {
        const idx = savedNow.findIndex(x => x.id === item.id);
        // nur übernehmen, wenn der Start inzwischen nicht neu abgefragt wurde
        if (derived[i] && idx >= 0 && savedNow[idx].source === item.source) {
          savedNow[idx] = { ...savedNow[idx], ...derived[i] };
        }
      });
      State.setSavedIsochrones([...savedNow]);
      this._redrawAllSavedIsochrones();
      SavedIsochronesList.update();
      return;
    }
    const last = State.getLastIsochroneResult();
    if (isRememberIsochroneStarts() || !last?.source) return;
    const derived = await IsochroneService.deriveGeometry(last.source, last).catch(() => null);
    if (!derived || runId !== this._rederiveRunId || State.getLastIsochroneResult() !== last) return;
    const next = { ...last, ...derived };
    MapRenderer.clearIsochronePolygons();
    State.setIsochronePolygonLayers(IsochroneRenderer.drawIsochrones(next));
    State.setLastIsochroneResult(next);
  },

  
  
  
  
  /**
   * Behandelt Geocoder-Auswahl: Karte bewegen und Isochrone berechnen
   */
  async _handleGeocoderSelect(lat, lng, suggestion) {
    const map = State.getMap();
    if (!map) return;

    map.setView([lat, lng], Math.max(map.getZoom(), 15));

    const center = [lat, lng];
    State.setLastTarget(center);
    this._updateCalculateIsochroneButton();
    this._getIsochroneParamsFromUI();

    if (isRememberIsochroneStarts()) {
      Utils.showInfo('Isochrone wird berechnet…', false);
      await IsochroneService.fetchIsochrone(center, {
        time_limit: CONFIG.ISOCHRONE_TIME_LIMIT,
        buckets: CONFIG.ISOCHRONE_BUCKETS,
        profile: CONFIG.PROFILE
      });
      Utils.showInfo('', false);
      return;
    }

    State.setSelectedIsochroneStartKey(null);
    this.applyIsochroneSelectionHighlight();
    MapRenderer.clearIsochrones();
    State.resetIsochroneData();
    MapRenderer.clearLayersExceptSchools();
    const marker = Visualization.drawIsochroneStartPoint(center, {
      onDragEnd: (newLatLng) => this._onIsochroneStartPointDragged(newLatLng),
      onSelect: () => {
        State.setSelectedIsochroneStartKey('current');
        this.applyIsochroneSelectionHighlight();
      }
    });
    State.setCurrentTargetMarker(marker);
    this._updateNoTargetHint();
    Utils.showInfo('Isochrone wird berechnet…', false);
    await this._fetchSingleIsochrone(center, {
      time_limit: CONFIG.ISOCHRONE_TIME_LIMIT,
      buckets: CONFIG.ISOCHRONE_BUCKETS,
      profile: CONFIG.PROFILE
    });
    Utils.showInfo('', false);
  },

  /**
   * Konfiguration eines gespeicherten Startpunkts anpassen (Zeitlimit, Buckets, Profil) → Isochrone neu berechnen
   */
  async _onEditSavedIsochroneConfig(index, config) {
    const i = Number(index);
    const saved = State.getSavedIsochrones();
    if (!saved || !Array.isArray(saved) || i < 0 || i >= saved.length) return;
    const item = saved[i];
    if (!item || !item.center) return;
    const newCenter = (config && Array.isArray(config.center) && config.center.length === 2)
      ? [Number(config.center[0]), Number(config.center[1])]
      : null;
    const center = newCenter && !isNaN(newCenter[0]) && !isNaN(newCenter[1])
      ? newCenter
      : (item.center.slice ? item.center.slice() : [item.center[0], item.center[1]]);
    const color = (config.color != null && /^#[0-9a-fA-F]{6}$/.test(config.color)) ? config.color : (item.color || CONFIG.DEFAULT_ISOCHRONE_COLOR);

    const sameCenter = !!item.center && Math.abs(item.center[0] - center[0]) < 1e-10 && Math.abs(item.center[1] - center[1]) < 1e-10;
    const sameTime = Number(item.time_limit) === Number(config.time_limit);
    const sameBuckets = Number(item.buckets) === Number(config.buckets);
    const sameProfile = String(item.profile || '') === String(config.profile || '');
    const onlyColorChanged = sameCenter && sameTime && sameBuckets && sameProfile && color !== (item.color || CONFIG.DEFAULT_ISOCHRONE_COLOR);

    if (onlyColorChanged) {
      const savedNow = State.getSavedIsochrones();
      if (!savedNow || i >= savedNow.length) return;
      savedNow[i] = { ...savedNow[i], color };
      State.setSavedIsochrones([...savedNow]);
      this._updateSavedIsochroneColorInPlace(i, color);
      SavedIsochronesList.update();
      return;
    }

    Utils.showInfo('Isochrone wird neu berechnet…', false);
    const request = this._beginSavedIsochroneRequest(item.id);
    const result = await IsochroneService.fetchIsochrone(center, {
      time_limit: config.time_limit,
      buckets: config.buckets,
      profile: config.profile,
      silent: true,
      signal: request.signal
    });
    Utils.showInfo('', false);
    if (!result || !request.isCurrent()) return;
    // Index nach dem await neu bestimmen: die Liste kann sich inzwischen geändert haben.
    const savedNow = State.getSavedIsochrones() || [];
    const idx = savedNow.findIndex(it => it.id === item.id);
    if (idx < 0) return;
    savedNow[idx] = { ...savedNow[idx], ...result, center, color };
    State.setSavedIsochrones([...savedNow]);
    this._replaceSavedIsochroneRenderAtIndex(idx);
    SavedIsochronesList.update();
  },

  /**
   * Wird aufgerufen, wenn ein gespeicherter Startpunkt verschoben wurde → Isochrone für diesen Punkt neu berechnen
   */
  async _onSavedIsochroneStartPointDragged(index, newLatLng) {
    const saved = State.getSavedIsochrones();
    if (index < 0 || index >= saved.length) return;
    const item = saved[index];
    const center = [newLatLng.lat, newLatLng.lng];
    // Eigene Einstellungen des Startpunkts behalten (nicht die aktuellen Panel-Werte).
    const fallback = (item.time_limit == null || item.buckets == null) ? this._getIsochroneParamsFromUI() : null;
    Utils.showInfo('Isochrone wird neu berechnet…', false);
    const request = this._beginSavedIsochroneRequest(item.id);
    const result = await IsochroneService.fetchIsochrone(center, {
      time_limit: item.time_limit ?? fallback.timeLimitSec,
      buckets: item.buckets ?? fallback.buckets,
      profile: item.profile || CONFIG.PROFILE,
      silent: true,
      signal: request.signal
    });
    Utils.showInfo('', false);
    if (!result || !request.isCurrent()) return;
    // Index nach dem await neu bestimmen: die Liste kann sich inzwischen geändert haben.
    const savedNow = State.getSavedIsochrones() || [];
    const idx = savedNow.findIndex(it => it.id === item.id);
    if (idx < 0) return;
    savedNow[idx] = { ...savedNow[idx], ...result, center };
    State.setSavedIsochrones([...savedNow]);
    this._replaceSavedIsochroneRenderAtIndex(idx);
    SavedIsochronesList.update();
  },

  /**
   * Wird aufgerufen, wenn der (einzige) Startpunkt verschoben wurde → Isochrone neu berechnen
   */
  async _onIsochroneStartPointDragged(newLatLng) {
    const center = [newLatLng.lat, newLatLng.lng];
    State.setLastTarget(center);
    const { timeLimitSec, buckets } = this._getIsochroneParamsFromUI();
    Utils.showInfo('Isochrone wird neu berechnet…', false);
    await this._fetchSingleIsochrone(center, {
      time_limit: timeLimitSec,
      buckets,
      profile: CONFIG.PROFILE
    });
    Utils.showInfo('', false);
  },

  /**
   * Behandelt Map-Click: Isochrone um den Klickpunkt berechnen
   */
  async handleMapClick(latlng) {
    State.setSelectedIsochroneStartKey(null);
    this.applyIsochroneSelectionHighlight();

    const center = [latlng.lat, latlng.lng];
    State.setLastTarget(center);
    this._updateCalculateIsochroneButton();
    this._getIsochroneParamsFromUI();
    
    if (isRememberIsochroneStarts()) {
      Utils.showInfo('Isochrone wird berechnet…', false);
      await IsochroneService.fetchIsochrone(center, {
        time_limit: CONFIG.ISOCHRONE_TIME_LIMIT,
        buckets: CONFIG.ISOCHRONE_BUCKETS,
        profile: CONFIG.PROFILE
      });
      Utils.showInfo('', false);
      return;
    }
    
    MapRenderer.clearIsochrones();
    State.resetIsochroneData();
    MapRenderer.clearLayersExceptSchools();
    const marker = Visualization.drawIsochroneStartPoint(center, {
      onDragEnd: (newLatLng) => this._onIsochroneStartPointDragged(newLatLng),
      onSelect: () => {
        State.setSelectedIsochroneStartKey('current');
        this.applyIsochroneSelectionHighlight();
      }
    });
    State.setCurrentTargetMarker(marker);
    
    this._updateNoTargetHint();
    Utils.showInfo('Isochrone wird berechnet…', false);
    await this._fetchSingleIsochrone(center, {
      time_limit: CONFIG.ISOCHRONE_TIME_LIMIT,
      buckets: CONFIG.ISOCHRONE_BUCKETS,
      profile: CONFIG.PROFILE
    });
    Utils.showInfo('', false);
  },
  
  
  
  
  
  
  /**
   * Richtet Panel-Ein-/Ausklappen ein
   */
  _setupPanelCollapse() {
    const collapseBtn = Utils.getElement('#collapse-panel');
    const panel = Utils.getElement('#main-panel');
    const arrow = collapseBtn?.querySelector('svg');
    
    if (!collapseBtn || !panel || !arrow) return;
    
    // Arrow-Klasse hinzufügen
    if (arrow) {
      arrow.classList.add('toggle-arrow');
    }
    
    collapseBtn.addEventListener('click', () => {
      panel.classList.toggle('collapsed');
    });
  },
  
};
