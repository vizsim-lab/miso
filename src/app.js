// ==== Haupt-Orchestrierung ====
// Der Zustand liegt in State. render() zeichnet daraus Isochronen und Startpunkte – ein Codepfad für
// den Einzelmodus (Schlüssel 'current') und „Startpunkte merken“ (Schlüssel = Isochronen-ID) – und
// stößt danach die Analyse (Überlappung, Systemoptimal, Einzugsgebiete) im Worker an.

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
import { ContextMenu } from './ui/context-menu.js';
import { MapLayerControls } from './ui/map-layer-controls.js';
import { SavedIsochronesList } from './ui/saved-isochrones-list.js';
import { AsyncHelpers } from './utils/async-helpers.js';
import { Geocoder } from './utils/geocoder.js';
import { MapView } from './visualization/map-view.js';

const BUSY_MESSAGE = 'Isochrone wird berechnet …';
const BUSY_DELAY_MS = 300; // kurze Anfragen ohne Meldung
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export const App = {
  /**
   * Initialisiert die Anwendung
   */
  async init() {
    this._overlapComputeCache = new Map();
    this._overlapRecomputeRunId = 0;
    this._lastSystemOptimalConsoleStatus = '';
    this._featureCache = new WeakMap(); // polygons → Features (Farbe/Schlüssel im Vergleich)
    this._pendingCenters = new Map(); // ID → verschobener Startpunkt, solange die neue Isochrone lädt
    this._markerHandlers = {
      onDragEnd: (key, latlng) => (key === 'current'
        ? this._onIsochroneStartPointDragged(latlng)
        : this._onSavedIsochroneStartPointDragged(key, latlng)),
      onClick: (key) => this.selectIsochroneStart(key),
      onHover: (key, on) => {
        if (!on && State.getSelectedIsochroneStartKey() === key) return;
        if (key === 'current') MapView.setStartMarkerHighlight(key, on);
        else SavedIsochronesList.highlightRow(key, on);
      }
    };

    MapView.init();
    MapLayerControls.init();
    ContextMenu.init();
    await this._initUI();
    this._registerEventListeners();
    this._setupPanelCollapse();
    this.render();

    console.log('App initialisiert');
  },

  /**
   * Initialisiert UI-Komponenten
   */
  async _initUI() {
    Geocoder.init((lat, lng) => this._handleGeocoderSelect(lat, lng));

    Utils.getElement('#export-btn')?.addEventListener('click', () => ExportService.exportToGeoJSON());

    this._isochroneCalculating = false;
    Utils.getElement('#btn-calculate-isochrone')?.addEventListener('click', () => this._onCalculateIsochroneClick());

    SavedIsochronesList.init();
    SavedIsochronesList.toggle(CONFIG.REMEMBER_ISOCHRONE_STARTS);
    this._applyTransitProfileAvailability();

    this._setupRememberIsochroneStarts();
    this._setupOptimizationOverlap();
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

  // ---------- Zeichnen ----------

  /**
   * Zeichnet alles, was aus dem State folgt: Isochronen, Startpunkte, Liste, Hinweise und Buttons;
   * danach die Analyse (asynchron, im Worker).
   */
  render() {
    const starts = this._visibleStarts();
    MapView.setIsochrones(starts.flatMap(start => this._isochroneFeatures(start)));
    const selected = State.getSelectedIsochroneStartKey();
    MapView.syncStartMarkers(starts.map(start => ({
      key: start.key,
      lat: start.center[0],
      lng: start.center[1],
      color: start.color,
      highlighted: start.key === selected
    })), this._markerHandlers);
    SavedIsochronesList.update();
    this._updateNoTargetHint();
    this._updateCalculateIsochroneButton();
    this._updateExportButton();
    this._renderOptimizationAdvancedControls();
    this._recomputeSavedOverlapIfNeeded().catch(e => console.warn('Overlap recompute failed', e));
  },

  /** Startpunkte auf der Karte: Einzelmodus = ein Eintrag ('current'), sonst alle sichtbaren gemerkten. */
  _visibleStarts() {
    if (isRememberIsochroneStarts()) {
      return (State.getSavedIsochrones() || [])
        .filter(item => item.visible !== false && item.center)
        .map(item => ({
          key: item.id,
          center: this._pendingCenters.get(item.id) || item.center,
          color: HEX_COLOR.test(item.color || '') ? item.color : CONFIG.DEFAULT_ISOCHRONE_COLOR,
          result: item
        }));
    }
    const target = State.getLastTarget();
    if (!target) return [];
    return [{ key: 'current', center: target, color: CONFIG.DEFAULT_ISOCHRONE_COLOR, result: State.getLastIsochroneResult() }];
  },

  _isochroneFeatures({ key, color, result }) {
    if (!result?.polygons?.length) return [];
    const sig = `${key}|${color}|${result.time_limit}|${result.buckets}`;
    const cached = this._featureCache.get(result.polygons);
    if (cached?.sig === sig) return cached.features;
    const features = IsochroneRenderer.toFeatures(result, { key, color });
    this._featureCache.set(result.polygons, { sig, features });
    return features;
  },

  /**
   * Wendet die aktuelle Startpunkt-Auswahl (Klick-Lock) an: ein ausgewählter Punkt bleibt hervorgehoben.
   */
  applyIsochroneSelectionHighlight() {
    const key = State.getSelectedIsochroneStartKey();
    SavedIsochronesList.clearAllHighlights();
    MapView.highlightStartMarkers(key);
    if (key != null && key !== 'current') SavedIsochronesList.highlightRow(key, true);
  },

  selectIsochroneStart(key) {
    State.setSelectedIsochroneStartKey(key);
    this.applyIsochroneSelectionHighlight();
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

  _updateExportButton() {
    const btn = Utils.getElement('#export-btn');
    if (!btn) return;
    const hasData = !!State.getLastIsochroneResult()?.polygons?.length || (State.getSavedIsochrones() || []).length > 0;
    btn.disabled = !hasData;
    btn.title = hasData ? 'Isochrone(n) als GeoJSON herunterladen' : 'Isochrone als GeoJSON exportieren';
  },

  /** Meldung „wird berechnet“, solange mindestens eine Anfrage länger als BUSY_DELAY_MS läuft. */
  _updateBusyMessage(wasBusy) {
    if (this._isochroneCalculating && !wasBusy) {
      this._busyTimer = setTimeout(() => Utils.showInfo(BUSY_MESSAGE, { duration: 0 }), BUSY_DELAY_MS);
    } else if (!this._isochroneCalculating && wasBusy) {
      clearTimeout(this._busyTimer);
      Utils.hideMessage(BUSY_MESSAGE);
    }
  },

  // ---------- Abfragen ----------

  _currentParams() {
    this._getIsochroneParamsFromUI();
    return { time_limit: CONFIG.ISOCHRONE_TIME_LIMIT, buckets: CONFIG.ISOCHRONE_BUCKETS, profile: CONFIG.PROFILE };
  },

  async _onCalculateIsochroneClick() {
    const center = State.getLastTarget();
    if (!center) return;
    const params = this._currentParams();
    if (!isRememberIsochroneStarts()) {
      await this._fetchSingleIsochrone(center, params);
      return;
    }
    const result = await IsochroneService.fetchIsochrone(center, { ...params, silent: true });
    if (!result) return;
    const existing = (State.getSavedIsochrones() || []).find(item => item.center && item.center[0] === center[0] && item.center[1] === center[1]);
    if (existing) this._updateSavedIsochrone(existing.id, result);
    else this._addSavedIsochrone(result);
  },

  /**
   * Isochrone im Einzelmodus abfragen. Eine noch laufende ältere Anfrage wird abgebrochen,
   * und nur die Antwort der jüngsten Anfrage wird gezeichnet (sonst gewinnt bei schnellen
   * Klicks die langsamere, veraltete Antwort).
   */
  async _fetchSingleIsochrone(center, params) {
    if (this._singleIsochroneAbort) this._singleIsochroneAbort.abort();
    const controller = new AbortController();
    this._singleIsochroneAbort = controller;
    const requestId = (this._singleIsochroneRequestId || 0) + 1;
    this._singleIsochroneRequestId = requestId;
    const result = await IsochroneService.fetchIsochrone(center, { ...params, silent: true, signal: controller.signal });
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
    this._savedIsochroneRequests.get(isochroneId)?.controller.abort();
    const entry = { controller: new AbortController() };
    this._savedIsochroneRequests.set(isochroneId, entry);
    return {
      signal: entry.controller.signal,
      isCurrent: () => this._savedIsochroneRequests.get(isochroneId) === entry
    };
  },

  // ---------- Gemerkte Startpunkte ----------

  _addSavedIsochrone(result) {
    const id = State.getNextIsochroneId();
    State.incrementNextIsochroneId();
    State.setSavedIsochrones([...(State.getSavedIsochrones() || []), { id, visible: true, color: CONFIG.DEFAULT_ISOCHRONE_COLOR, ...result }]);
    this.render();
    return id;
  },

  /** Eintrag ersetzen (neues Objekt) und neu zeichnen. false, wenn es die ID nicht mehr gibt. */
  _updateSavedIsochrone(id, patch) {
    const saved = State.getSavedIsochrones() || [];
    const idx = saved.findIndex(item => item.id === id);
    if (idx < 0) return false;
    const next = [...saved];
    next[idx] = { ...saved[idx], ...patch };
    State.setSavedIsochrones(next);
    this.render();
    return true;
  },

  toggleSavedIsochroneVisibility(id) {
    const item = State.getSavedIsochrone(id);
    if (!item) return;
    const visible = item.visible === false;
    if (!visible && State.getSelectedIsochroneStartKey() === id) State.setSelectedIsochroneStartKey(null);
    this._updateSavedIsochrone(id, { visible });
  },

  removeSavedIsochrone(id) {
    this._savedIsochroneRequests?.get(id)?.controller.abort();
    this._savedIsochroneRequests?.delete(id);
    this._pendingCenters.delete(id);
    if (State.getSelectedIsochroneStartKey() === id) State.setSelectedIsochroneStartKey(null);
    State.setSavedIsochrones((State.getSavedIsochrones() || []).filter(item => item.id !== id));
    this.render();
  },

  clearSavedIsochrones() {
    this._savedIsochroneRequests?.forEach(entry => entry.controller.abort());
    this._savedIsochroneRequests?.clear();
    this._pendingCenters.clear();
    State.clearSavedIsochrones();
    this.render();
  },

  /**
   * Registriert Event-Listener
   */
  _registerEventListeners() {
    EventBus.on(Events.MAP_CLICK, (data) => {
      this.handleMapClick(data.latlng);
    });

    EventBus.on(Events.ISOCHRONE_CALCULATING, (data) => {
      // Mehrere Anfragen können gleichzeitig laufen: erst „fertig“, wenn keine mehr offen ist.
      const wasBusy = !!this._isochroneCalculating;
      this._isochroneInflight = Math.max(0, (this._isochroneInflight || 0) + (data.active ? 1 : -1));
      this._isochroneCalculating = this._isochroneInflight > 0;
      this._updateCalculateIsochroneButton();
      this._updateBusyMessage(wasBusy);

      // Transit-Panel aktualisieren (Abfahrtszeit wird bei jeder Berechnung neu gesetzt)
      if (data.active && CONFIG.PROFILE === 'transit') {
        ConfigSetupHandlers.updateTransitInfoPanel();
      }
    });

    EventBus.on(Events.ISOCHRONE_CALCULATED, (data) => {
      if (isRememberIsochroneStarts()) {
        this._addSavedIsochrone(data);
      } else {
        State.setLastIsochroneResult(data);
        this.render();
      }
    });

    // Config: Profil geändert (nur im Einzelmodus neu berechnen)
    EventBus.on(Events.CONFIG_PROFILE_CHANGED, async () => {
      if (isRememberIsochroneStarts()) return;
      const center = State.getLastTarget();
      if (!center) return;
      const { timeLimitSec, buckets } = this._getIsochroneParamsFromUI();
      await this._fetchSingleIsochrone(center, { time_limit: timeLimitSec, buckets, profile: CONFIG.PROFILE });
    });

    ConfigSetupHandlers.setupProfileButtons();
    this._setupIsochroneParams();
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
        // Die Isochrone aus dem Einzelmodus wird der erste gemerkte Startpunkt.
        const last = State.getLastIsochroneResult();
        State.setLastIsochroneResult(null);
        State.setSelectedIsochroneStartKey(null);
        if (last?.polygons?.length) {
          const id = State.getNextIsochroneId();
          State.incrementNextIsochroneId();
          State.setSavedIsochrones([{ id, visible: true, color: CONFIG.DEFAULT_ISOCHRONE_COLOR, ...last }]);
        }
      } else {
        this._savedIsochroneRequests?.forEach(entry => entry.controller.abort());
        this._savedIsochroneRequests?.clear();
        this._pendingCenters.clear();
        State.clearSavedIsochrones();
      }
      const optGroup = Utils.getElement('#optimization-overlap-group');
      if (optGroup) optGroup.style.display = CONFIG.REMEMBER_ISOCHRONE_STARTS ? 'block' : 'none';
      this.render();
    });
  },

  async _recomputeSavedOverlapIfNeeded() {
    return OverlapController.recomputeSavedOverlapIfNeeded(this);
  },

  _scheduleOverlapRecompute(delayMs = 120) {
    OverlapController.scheduleOverlapRecompute(this, delayMs);
  },

  /**
   * Richtet Optimierungs-Modus ein (Keine / Überlappung / Systemoptimal / Einzugsgebiete)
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
      const next = savedNow.map((item) => {
        const i = saved.findIndex(x => x.id === item.id);
        // nur übernehmen, wenn der Start inzwischen nicht neu abgefragt wurde
        return i >= 0 && derived[i] && saved[i].source === item.source ? { ...item, ...derived[i] } : item;
      });
      State.setSavedIsochrones(next);
      this.render();
      return;
    }
    const last = State.getLastIsochroneResult();
    if (isRememberIsochroneStarts() || !last?.source) return;
    const derived = await IsochroneService.deriveGeometry(last.source, last).catch(() => null);
    if (!derived || runId !== this._rederiveRunId || State.getLastIsochroneResult() !== last) return;
    State.setLastIsochroneResult({ ...last, ...derived });
    this.render();
  },

  /**
   * Geocoder-Auswahl: Karte hinbewegen und wie ein Klick behandeln.
   */
  async _handleGeocoderSelect(lat, lng) {
    const map = MapView.getMap();
    if (!map) return;
    MapView.flyTo({ lat, lng }, Math.max(map.getZoom(), 15));
    await this.handleMapClick({ lat, lng });
  },

  /**
   * Konfiguration eines gespeicherten Startpunkts anpassen (Zeitlimit, Buckets, Profil, Farbe, Ort)
   * → Isochrone neu berechnen; bei reiner Farbänderung nur neu zeichnen.
   * @param {number} id - ID des Startpunkts
   */
  async _onEditSavedIsochroneConfig(id, config) {
    const item = State.getSavedIsochrone(id);
    if (!item?.center) return;
    const newCenter = (config && Array.isArray(config.center) && config.center.length === 2)
      ? [Number(config.center[0]), Number(config.center[1])]
      : null;
    const center = newCenter && !isNaN(newCenter[0]) && !isNaN(newCenter[1]) ? newCenter : [item.center[0], item.center[1]];
    const color = (config.color != null && HEX_COLOR.test(config.color)) ? config.color : (item.color || CONFIG.DEFAULT_ISOCHRONE_COLOR);

    const sameCenter = Math.abs(item.center[0] - center[0]) < 1e-10 && Math.abs(item.center[1] - center[1]) < 1e-10;
    const sameTime = Number(item.time_limit) === Number(config.time_limit);
    const sameBuckets = Number(item.buckets) === Number(config.buckets);
    const sameProfile = String(item.profile || '') === String(config.profile || '');
    if (sameCenter && sameTime && sameBuckets && sameProfile && color !== item.color) {
      this._updateSavedIsochrone(id, { color }); // nur neu zeichnen
      return;
    }
    // sonst neu abfragen – auch ohne Änderung (z. B. neue ÖPNV-Abfahrtszeit)

    const request = this._beginSavedIsochroneRequest(id);
    const result = await IsochroneService.fetchIsochrone(center, {
      time_limit: config.time_limit,
      buckets: config.buckets,
      profile: config.profile,
      silent: true,
      signal: request.signal
    });
    if (!result || !request.isCurrent()) return;
    this._updateSavedIsochrone(id, { ...result, center, color });
  },

  /**
   * Wird aufgerufen, wenn ein gespeicherter Startpunkt verschoben wurde → Isochrone für diesen Punkt neu berechnen
   */
  async _onSavedIsochroneStartPointDragged(id, newLatLng) {
    const item = State.getSavedIsochrone(id);
    if (!item) return;
    const center = [newLatLng.lat, newLatLng.lng];
    // Marker bleibt am neuen Ort, bis die Isochrone da ist (bei Fehler springt er zurück)
    this._pendingCenters.set(id, center);
    // Eigene Einstellungen des Startpunkts behalten (nicht die aktuellen Panel-Werte).
    const fallback = (item.time_limit == null || item.buckets == null) ? this._getIsochroneParamsFromUI() : null;
    const request = this._beginSavedIsochroneRequest(id);
    const result = await IsochroneService.fetchIsochrone(center, {
      time_limit: item.time_limit ?? fallback.timeLimitSec,
      buckets: item.buckets ?? fallback.buckets,
      profile: item.profile || CONFIG.PROFILE,
      silent: true,
      signal: request.signal
    });
    if (!request.isCurrent()) return;
    this._pendingCenters.delete(id);
    if (!result || !this._updateSavedIsochrone(id, { ...result, center })) this.render();
  },

  /**
   * Wird aufgerufen, wenn der (einzige) Startpunkt verschoben wurde → Isochrone neu berechnen
   */
  async _onIsochroneStartPointDragged(newLatLng) {
    const center = [newLatLng.lat, newLatLng.lng];
    State.setLastTarget(center);
    const { timeLimitSec, buckets } = this._getIsochroneParamsFromUI();
    await this._fetchSingleIsochrone(center, { time_limit: timeLimitSec, buckets, profile: CONFIG.PROFILE });
  },

  /**
   * Klick in die Karte: Isochrone um den Klickpunkt berechnen. Im Einzelmodus ersetzt sie die bisherige,
   * sonst kommt ein gemerkter Startpunkt dazu.
   */
  async handleMapClick(latlng) {
    State.setSelectedIsochroneStartKey(null);
    const center = [latlng.lat, latlng.lng];
    State.setLastTarget(center);
    const params = this._currentParams();

    if (isRememberIsochroneStarts()) {
      this.applyIsochroneSelectionHighlight();
      this._updateCalculateIsochroneButton();
      this._updateNoTargetHint();
      await IsochroneService.fetchIsochrone(center, params); // → ISOCHRONE_CALCULATED
      return;
    }

    State.setLastIsochroneResult(null);
    this.render();
    await this._fetchSingleIsochrone(center, params);
  },

  /**
   * Richtet Panel-Ein-/Ausklappen ein
   */
  _setupPanelCollapse() {
    const collapseBtn = Utils.getElement('#collapse-panel');
    const panel = Utils.getElement('#main-panel');
    const arrow = collapseBtn?.querySelector('svg');
    if (!collapseBtn || !panel || !arrow) return;
    arrow.classList.add('toggle-arrow');
    collapseBtn.addEventListener('click', () => {
      panel.classList.toggle('collapsed');
    });
  }
};
