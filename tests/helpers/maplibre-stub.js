// Minimaler MapLibre-Ersatz für jsdom (kein WebGL): merkt sich Quellen, Layer (mit Reihenfolge),
// Marker, Popups und feature-state, damit Tests prüfen können, was die App auf die Karte legt.

export function createMaplibreStub() {
  class Map {
    constructor(options = {}) {
      this.options = options;
      this._layers = new globalThis.Map();
      this._order = []; // Layer-IDs von unten nach oben
      this._sources = new globalThis.Map();
      this._handlers = [];
      this._markers = new Set();
      this._popups = new Set();
      this._featureStates = new globalThis.Map();
      this._terrain = null;
      this._container = document.getElementById('map');
      this._canvas = document.createElement('canvas');
      this._queryRenderedFeatures = () => [];
      // Grundkarten-Layer, wie sie ein Stil mitbringt (Tests können sie vor 'load' ersetzen)
      this.setStyleLayers([{ id: 'background', type: 'background' }, { id: 'roads', type: 'line' }, { id: 'labels', type: 'symbol' }]);
    }
    setStyleLayers(layers) {
      for (const l of layers) {
        this._layers.set(l.id, { layout: {}, ...l });
        this._order.push(l.id);
      }
    }
    on(type, a, b) { this._handlers.push([type, a, b]); return this; }
    once() { return this; }
    off(type, a, b) { this._handlers = this._handlers.filter(h => !(h[0] === type && h[1] === a && h[2] === b)); return this; }
    fire(type, ev) { this._handlers.filter(h => h[0] === type && typeof h[1] === 'function').forEach(h => h[1](ev)); }
    addSource(id, s) {
      if (this._sources.has(id)) throw new Error('dup source ' + id);
      this._sources.set(id, { ...s, setDataCalls: 0, setData(d) { this.data = d; this.setDataCalls++; } });
    }
    getSource(id) { return this._sources.get(id); }
    removeSource(id) { this._sources.delete(id); }
    addLayer(l, beforeId) {
      if (this._layers.has(l.id)) throw new Error('dup layer ' + l.id);
      if (beforeId && !this._layers.has(beforeId)) throw new Error('unknown beforeId ' + beforeId);
      this._layers.set(l.id, { layout: {}, ...l, beforeId });
      if (beforeId) this._order.splice(this._order.indexOf(beforeId), 0, l.id);
      else this._order.push(l.id);
    }
    getLayer(id) { return this._layers.get(id); }
    removeLayer(id) { this._layers.delete(id); this._order = this._order.filter(x => x !== id); }
    setLayoutProperty(id, name, value) {
      const l = this._layers.get(id);
      if (!l) throw new Error('unknown layer ' + id);
      l.layout = { ...l.layout, [name]: value };
    }
    getLayoutProperty(id, name) { return this._layers.get(id)?.layout?.[name]; }
    setPaintProperty() {}
    setFeatureState(target, state) {
      const key = `${target.source}#${target.id}`;
      this._featureStates.set(key, { ...this._featureStates.get(key), ...state });
    }
    getFeatureState(target) { return this._featureStates.get(`${target.source}#${target.id}`) || {}; }
    setTerrain(t) { this._terrain = t; }
    getTerrain() { return this._terrain; }
    triggerRepaint() {}
    jumpTo() {}
    easeTo(o) { this._lastEase = o; }
    fitBounds(b, o) { this._lastFit = { bounds: b, options: o }; }
    addControl() {}
    isStyleLoaded() { return true; }
    getStyle() { return { layers: this._order.map(id => this._layers.get(id)) }; }
    getZoom() { return 13; }
    getCenter() { return { lat: 52.52, lng: 13.4 }; }
    getContainer() { return this._container; }
    getCanvas() { return this._canvas; }
    getBounds() { return { getWest: () => 13.3, getEast: () => 13.5, getSouth: () => 52.45, getNorth: () => 52.6 }; }
    queryRenderedFeatures(point, options) { return this._queryRenderedFeatures(point, options); }
    project() { return { x: 0, y: 0 }; }
  }

  class Marker {
    constructor(opts = {}) { this._el = opts.element; this._opts = opts; this._ll = { lng: 0, lat: 0 }; this._map = null; this._h = {}; }
    setLngLat(ll) { this._ll = Array.isArray(ll) ? { lng: ll[0], lat: ll[1] } : ll; return this; }
    getLngLat() { return this._ll; }
    addTo(map) { this._map = map; map._markers.add(this); return this; }
    remove() { if (this._map) this._map._markers.delete(this); this._map = null; return this; }
    on(t, fn) { (this._h[t] = this._h[t] || []).push(fn); return this; }
    fire(t) { (this._h[t] || []).forEach(fn => fn({ target: this })); }
    getElement() { return this._el; }
    setDraggable() { return this; }
  }

  class Popup {
    constructor(options = {}) { this.options = options; this._open = false; this._html = ''; this._ll = null; }
    setLngLat(ll) { this._ll = ll; return this; }
    setHTML(html) { this._html = html; return this; }
    setDOMContent() { return this; }
    addTo(map) { this._open = true; this._map = map; map._popups.add(this); return this; }
    remove() { this._open = false; this._map?._popups.delete(this); return this; }
    isOpen() { return this._open; }
  }

  class NavigationControl {
    onAdd() { return document.createElement('div'); }
  }

  class GPUInitializationError extends Error {}

  const protocols = new globalThis.Map();
  let workerUrl = '';
  // MapLibre 6: nur benannte Exporte (kein default)
  return {
    Map, Marker, Popup, NavigationControl, GPUInitializationError,
    addProtocol(name, fn) { protocols.set(name, fn); },
    setWorkerUrl(url) { workerUrl = url; },
    getWorkerUrl() { return workerUrl; },
    _protocols: protocols
  };
}
