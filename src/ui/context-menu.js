// ==== Kontextmenü der Karte (Rechtsklick) ====
// Isochrone am Punkt berechnen, OSM-Objektabfrage, POIs im Umkreis suchen bzw. wieder entfernen.

import { OverpassService, POI_TYPES } from '../features/pois/overpass-service.js';
import { PoiRenderer } from '../features/pois/poi-renderer.js';
import { EventBus, Events } from '../shared/core/events.js';
import { State } from '../shared/core/state.js';
import { Utils } from '../shared/core/utils.js';
import { MapView } from '../visualization/map-view.js';

const SEARCH_RADIUS_M = 600;
const RADIUS_VISIBLE_MS = 3000;
const POI_BUTTONS = { cafe: '#context-menu-cafes', restaurant: '#context-menu-restaurants', bar: '#context-menu-bars' };

export const ContextMenu = {
  _el: null,
  _latlng: null,
  _searches: new Map(), // poiType → AbortController der laufenden Suche
  _radiusTimer: null,
  _radiusOwner: null, // Suche, deren Radius gerade zu sehen ist

  init() {
    this._el = Utils.getElement('#context-menu');
    if (!this._el) return;
    EventBus.on(Events.MAP_CONTEXTMENU, ({ latlng, point }) => this.open(latlng, point));

    Utils.getElement('#context-menu-set-end')?.addEventListener('click', () => {
      const latlng = this._latlng;
      this.close();
      if (latlng) EventBus.emit(Events.MAP_CLICK, { latlng });
    });
    for (const [poiType, selector] of Object.entries(POI_BUTTONS)) {
      Utils.getElement(selector)?.addEventListener('click', () => {
        const latlng = this._latlng;
        this.close();
        if (latlng) this.searchPois(poiType, latlng);
      });
    }
    Utils.getElement('#context-menu-clear-pois')?.addEventListener('click', () => {
      this.close();
      this.clearPois();
    });

    document.addEventListener('click', (e) => {
      if (!this._el.contains(e.target)) this.close();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.close();
    });
  },

  open(latlng, point) {
    this._latlng = latlng;
    const osmLink = Utils.getElement('#context-menu-osm-query');
    if (osmLink) osmLink.href = `https://www.openstreetmap.org/query?lat=${latlng.lat}&lon=${latlng.lng}`;
    const hasPois = Object.values(State.getPois()).some(list => list.length);
    const clearItem = Utils.getElement('#context-menu-clear-pois');
    if (clearItem) clearItem.style.display = hasPois ? '' : 'none';
    this._el.style.left = `${point.x}px`;
    this._el.style.top = `${point.y}px`;
    this._el.style.display = 'block';
  },

  close() {
    if (this._el) this._el.style.display = 'none';
  },

  /** POIs eines Typs im Umkreis suchen und zu den vorhandenen hinzufügen (ohne Dubletten). */
  async searchPois(poiType, { lat, lng }) {
    const label = POI_TYPES[poiType]?.label || poiType;
    this._searches.get(poiType)?.abort();
    const controller = new AbortController();
    this._searches.set(poiType, controller);

    clearTimeout(this._radiusTimer);
    this._radiusOwner = controller;
    MapView.setPoiRadius(PoiRenderer.radiusFeature(lat, lng, SEARCH_RADIUS_M));
    Utils.showInfo(`Suche nach ${label} …`, { duration: 0 });
    try {
      const places = await OverpassService.search(poiType, lat, lng, SEARCH_RADIUS_M, { signal: controller.signal });
      const pois = State.getPois();
      const known = new Set(pois[poiType].map(p => p.id));
      State.setPois({ ...pois, [poiType]: [...pois[poiType], ...places.filter(p => !known.has(p.id))] });
      MapView.setPois(PoiRenderer.toFeatures(State.getPois()));
      if (places.length) {
        Utils.showInfo(`${places.length} ${label} gefunden.`);
        MapView.fitToPoints([...places, { lat, lng }]);
      } else {
        Utils.showInfo(`Keine ${label} in der Nähe gefunden.`);
      }
    } catch (err) {
      if (controller.signal.aborted) return; // von einer neueren Suche abgelöst
      Utils.showError(err?.message || `Fehler beim Laden der ${label}.`);
    } finally {
      if (this._searches.get(poiType) === controller) this._searches.delete(poiType);
      if (this._radiusOwner === controller) {
        this._radiusTimer = setTimeout(() => MapView.setPoiRadius(null), RADIUS_VISIBLE_MS);
      }
    }
  },

  clearPois() {
    this._searches.forEach(c => c.abort());
    this._searches.clear();
    State.setPois({ cafe: [], restaurant: [], bar: [] });
    MapView.setPois([]);
    MapView.setPoiRadius(null);
  }
};
