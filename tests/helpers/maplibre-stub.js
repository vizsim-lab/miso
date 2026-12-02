// Minimaler MapLibre-Ersatz für jsdom (kein WebGL): merkt sich Quellen, Layer und Marker,
// damit Tests prüfen können, was die App auf die Karte legt.

export function createMaplibreStub() {
  class Map {
    constructor() {
      this._layers = new globalThis.Map();
      this._sources = new globalThis.Map();
      this._handlers = [];
      this._markers = new Set();
      this._container = document.getElementById('map');
    }
    on(type, a, b) { this._handlers.push([type, a, b]); return this; }
    once() { return this; }
    off(type, a, b) { this._handlers = this._handlers.filter(h => !(h[0] === type && h[1] === a && h[2] === b)); return this; }
    fire(type, ev) { this._handlers.filter(h => h[0] === type && typeof h[1] === 'function').forEach(h => h[1](ev)); }
    addSource(id, s) {
      if (this._sources.has(id)) throw new Error('dup source ' + id);
      this._sources.set(id, { ...s, setData(d) { this.data = d; } });
    }
    getSource(id) { return this._sources.get(id); }
    removeSource(id) { this._sources.delete(id); }
    addLayer(l, beforeId) {
      if (this._layers.has(l.id)) throw new Error('dup layer ' + l.id);
      this._layers.set(l.id, { ...l, beforeId });
    }
    getLayer(id) { return this._layers.get(id); }
    removeLayer(id) { this._layers.delete(id); }
    setLayoutProperty() {}
    setPaintProperty() {}
    setFeatureState() {}
    setTerrain() {}
    triggerRepaint() {}
    jumpTo() {}
    easeTo() {}
    fitBounds() {}
    addControl() {}
    isStyleLoaded() { return true; }
    getStyle() { return { layers: [] }; }
    getZoom() { return 13; }
    getCenter() { return { lat: 52.52, lng: 13.4 }; }
    getContainer() { return this._container; }
    getBounds() { return { getWest: () => 13.3, getEast: () => 13.5, getSouth: () => 52.45, getNorth: () => 52.6 }; }
    queryRenderedFeatures() { return []; }
    project() { return { x: 0, y: 0 }; }
  }

  class Marker {
    constructor(opts = {}) { this._el = opts.element; this._ll = { lng: 0, lat: 0 }; this._map = null; this._h = {}; }
    setLngLat(ll) { this._ll = Array.isArray(ll) ? { lng: ll[0], lat: ll[1] } : ll; return this; }
    getLngLat() { return this._ll; }
    addTo(map) { this._map = map; map._markers.add(this); return this; }
    remove() { if (this._map) this._map._markers.delete(this); this._map = null; return this; }
    on(t, fn) { (this._h[t] = this._h[t] || []).push(fn); return this; }
    getElement() { return this._el; }
    setDraggable() { return this; }
  }

  class Popup {
    setLngLat() { return this; }
    setHTML() { return this; }
    setDOMContent() { return this; }
    addTo() { return this; }
    remove() { return this; }
  }

  class NavigationControl {
    onAdd() { return document.createElement('div'); }
  }

  return { Map, Marker, Popup, NavigationControl, addProtocol() {} };
}
