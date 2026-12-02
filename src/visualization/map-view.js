// ==== Karte (MapLibre) ====
// Wenige feste Quellen: Isochronen, Analyse (Überlappung/Systemoptimal/Einzugsgebiete), POIs und
// POI-Suchradius. Gezeichnet wird mit setData(); Farbe, Deckkraft, Reihenfolge und Tooltip stehen
// in den Feature-Properties. Ein Hover-Popup für alles, Hover-Rand über feature-state.
// Isochronen und Analyse liegen unter den Beschriftungen der Grundkarte, POIs darüber.
// Startpunkte sind verschiebbare DOM-Marker (Schlüssel: 'current' oder Isochronen-ID).

import * as maplibregl from 'maplibre-gl';
// MapLibre 6 sucht seinen Worker neben maplibre-gl.mjs; nach dem Bündeln liegt er woanders (Vite: ?url)
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import * as pmtiles from 'pmtiles';
import { CONFIG } from '../core/config.js';
import { EventBus, Events } from '../shared/core/events.js';
import { State } from '../shared/core/state.js';
import { Utils } from '../shared/core/utils.js';

maplibregl.setWorkerUrl(maplibreWorkerUrl);

const STYLE_URL = 'https://tiles.openfreemap.org/styles/positron';
const OPNV_TILE_URL = 'https://pt.facilmap.org/tile/{z}/{x}/{y}.png';
const POPULATION_ATTRIBUTION = '© Statistisches Bundesamt (Destatis)';
const POPULATION_TICKS = [0, 10, 50, 100, 500, 2000];
const POPULATION_FILLS = ['rgba(255,255,245,0.08)', 'rgba(255,240,210,0.16)', 'rgba(255,215,160,0.24)',
  'rgba(245,170,90,0.34)', 'rgba(215,120,50,0.44)', 'rgba(170,80,30,0.55)'];

const SOURCES = { iso: 'miso-iso', analysis: 'miso-analysis', pois: 'miso-pois', poiRadius: 'miso-poi-radius' };
export const MAP_LAYERS = {
  isoFill: 'miso-iso-fill',
  isoLine: 'miso-iso-line',
  analysisFill: 'miso-analysis-fill',
  analysisLine: 'miso-analysis-line',
  analysisLineDashed: 'miso-analysis-line-dashed',
  poiRadiusFill: 'miso-poi-radius-fill',
  poiRadiusLine: 'miso-poi-radius-line',
  pois: 'miso-pois',
  populationFill: 'population-fill',
  populationLine: 'population-line'
};
// Für Tooltips: die oberste Ebene gewinnt
const HOVER_LAYERS = [MAP_LAYERS.pois, MAP_LAYERS.analysisFill, MAP_LAYERS.isoFill];
const HOVER = ['boolean', ['feature-state', 'hover'], false];

const collection = (features) => ({
  type: 'FeatureCollection',
  // fortlaufende IDs für feature-state (Hover)
  features: (features || []).map((f, i) => ({ ...f, id: i + 1 }))
});

function startMarkerElement() {
  const el = document.createElement('div');
  el.className = 'isochrone-start-point-icon';
  const inner = document.createElement('div');
  inner.className = 'isochrone-start-point-inner';
  inner.style.cssText = 'width:12px;height:12px;border-radius:50%;border:2px solid #fff;box-shadow:0 1px 3px rgba(0,0,0,0.3);';
  el.appendChild(inner);
  return el;
}

export const MapView = {
  _map: null,
  _ready: false,
  _data: { iso: collection([]), analysis: collection([]), pois: collection([]), poiRadius: collection([]) },
  _markers: new Map(),
  _markerHandlers: {},
  _hoverPopup: null,
  _hoverHtml: null,
  _hovered: null,
  _pendingMove: null,
  _clickPopup: null,
  _labelLayerId: undefined,
  _baseSymbolVisibility: new Map(), // Beschriftungen der Grundkarte → Sichtbarkeit laut Stil
  _basemap: 'standard',
  _pmtilesProtocol: null,

  init() {
    let map;
    try {
      map = new maplibregl.Map({
        container: 'map',
        center: [CONFIG.MAP_CENTER[1], CONFIG.MAP_CENTER[0]],
        zoom: CONFIG.MAP_ZOOM,
        style: STYLE_URL,
        transformRequest: (url) => this._transformRequest(url)
      });
    } catch (err) {
      // MapLibre 6 braucht WebGL2; ohne wirft der Konstruktor
      if (err instanceof maplibregl.GPUInitializationError) {
        Utils.showError('Die Karte braucht WebGL2 – dieser Browser bzw. diese Grafikkarte unterstützt es nicht.', { duration: 0 });
        return;
      }
      throw err;
    }
    const navEl = document.getElementById('custom-nav-control');
    const nav = new maplibregl.NavigationControl();
    if (navEl) navEl.appendChild(nav.onAdd(map));
    else map.addControl(nav, 'bottom-left');

    this._map = map;
    State.setMap(map);
    map.on('load', () => this._onStyleReady());
    map.on('click', (e) => this._onClick(e));
    map.on('mousemove', (e) => this._scheduleHover(e));
    map.on('mouseout', () => this._clearHover());
    map.on('contextmenu', (e) => {
      e.originalEvent?.preventDefault?.();
      EventBus.emit(Events.MAP_CONTEXTMENU, { latlng: { lat: e.lngLat.lat, lng: e.lngLat.lng }, point: e.point });
    });
    if ((CONFIG.POPULATION_PMTILES_URL || '').trim()) this._renderPopulationLegend();
  },

  getMap() { return this._map; },
  isReady() { return this._ready; },

  // ---------- Daten ----------

  setIsochrones(features) { this._setSource('iso', features); },
  setAnalysis(features) { this._setSource('analysis', features); },
  setPois(features) { this._setSource('pois', features); },
  setPoiRadius(feature) { this._setSource('poiRadius', feature ? [feature] : []); },

  /** Aktuelle Features einer Quelle ('iso' | 'analysis' | 'pois' | 'poiRadius'). */
  getFeatures(key) { return this._data[key]?.features || []; },

  _setSource(key, features) {
    if (!features?.length && !this._data[key].features.length) return; // leer bleibt leer
    this._data[key] = collection(features);
    if (this._hovered?.source === SOURCES[key]) this._clearHover();
    if (!this._ready) return; // wird nach dem Laden des Stils gesetzt
    this._map.getSource(SOURCES[key])?.setData(this._data[key]);
  },

  // ---------- Stil, Ebenen ----------

  _onStyleReady() {
    const map = this._map;
    const styleLayers = map.getStyle()?.layers || [];
    this._labelLayerId = styleLayers.find(l => l.type === 'symbol')?.id;
    this._baseSymbolVisibility = new Map(styleLayers.filter(l => l.type === 'symbol').map(l => [l.id, l.layout?.visibility || 'visible']));
    this._addBasemapOverlays();
    this._addDataLayers();
    this._ready = true;
    for (const key of Object.keys(SOURCES)) map.getSource(SOURCES[key])?.setData(this._data[key]);
    this.setBasemap(this._basemap);
    EventBus.emit(Events.MAP_STYLE_READY, { map });
  },

  _addLayer(layer, beforeId) {
    const map = this._map;
    if (map.getLayer(layer.id)) return;
    map.addLayer(layer, beforeId && map.getLayer(beforeId) ? beforeId : undefined);
  },

  _addDataLayers() {
    const map = this._map;
    for (const key of Object.keys(SOURCES)) {
      if (!map.getSource(SOURCES[key])) map.addSource(SOURCES[key], { type: 'geojson', data: this._data[key] });
    }
    const below = this._labelLayerId;
    this._addLayer({
      id: MAP_LAYERS.isoFill, type: 'fill', source: SOURCES.iso,
      layout: { 'fill-sort-key': ['get', 'sortKey'] },
      paint: { 'fill-color': ['get', 'fillColor'], 'fill-opacity': ['get', 'fillOpacity'] }
    }, below);
    this._addLayer({
      id: MAP_LAYERS.isoLine, type: 'line', source: SOURCES.iso,
      layout: { 'line-sort-key': ['get', 'sortKey'] },
      paint: {
        'line-color': ['case', HOVER, '#333', ['get', 'lineColor']],
        'line-opacity': ['case', HOVER, 1, ['get', 'strokeOpacity']],
        'line-width': ['case', HOVER, 3.5, 2.5]
      }
    }, below);
    this._addLayer({
      id: MAP_LAYERS.analysisFill, type: 'fill', source: SOURCES.analysis,
      layout: { 'fill-sort-key': ['get', 'sortKey'] },
      paint: { 'fill-color': ['get', 'fillColor'], 'fill-opacity': ['get', 'fillOpacity'] }
    }, below);
    const analysisLinePaint = {
      'line-color': ['case', HOVER, '#333', ['get', 'lineColor']],
      'line-opacity': ['case', HOVER, 1, ['get', 'lineOpacity']],
      'line-width': ['+', ['get', 'lineWidth'], ['case', HOVER, 1, 0]]
    };
    this._addLayer({
      id: MAP_LAYERS.analysisLine, type: 'line', source: SOURCES.analysis,
      filter: ['!', ['to-boolean', ['get', 'dashed']]],
      layout: { 'line-sort-key': ['get', 'sortKey'] },
      paint: analysisLinePaint
    }, below);
    this._addLayer({
      id: MAP_LAYERS.analysisLineDashed, type: 'line', source: SOURCES.analysis,
      filter: ['to-boolean', ['get', 'dashed']],
      paint: { ...analysisLinePaint, 'line-dasharray': [3, 2] }
    }, below);
    this._addLayer({
      id: MAP_LAYERS.poiRadiusFill, type: 'fill', source: SOURCES.poiRadius,
      paint: { 'fill-color': '#999', 'fill-opacity': 0.2 }
    });
    this._addLayer({
      id: MAP_LAYERS.poiRadiusLine, type: 'line', source: SOURCES.poiRadius,
      paint: { 'line-color': '#666', 'line-opacity': 0.5, 'line-width': 2 }
    });
    this._addLayer({
      id: MAP_LAYERS.pois, type: 'circle', source: SOURCES.pois,
      paint: {
        'circle-color': ['get', 'color'],
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 4, 14, 8, 18, 14],
        'circle-stroke-color': '#fff',
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 10, 1, 16, 2.5]
      }
    });
  },

  /** Rasterkarten, Gelände und ÖPNV-Overlay – alle unter den Beschriftungen und den Isochronen. */
  _addBasemapOverlays() {
    const map = this._map;
    const addSource = (id, def) => { if (!map.getSource(id)) map.addSource(id, def); };
    const below = this._labelLayerId;
    addSource('osm', { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, attribution: '© OpenStreetMap contributors' });
    addSource('satellite', { type: 'raster', tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], tileSize: 256, attribution: 'Tiles © Esri' });
    // Gelände und Schummerung mit getrennten Quellen (MapLibre empfiehlt das)
    const dem = { type: 'raster-dem', url: 'https://tiles.mapterhorn.com/tilejson.json', tileSize: 512, encoding: 'terrarium', attribution: '© Mapterhorn - https://mapterhorn.com' };
    addSource('terrain', dem);
    addSource('hillshade', { ...dem });
    addSource('overlay-opnv', { type: 'raster', tiles: [(CONFIG.OVERLAY_OPNV_TILE_URL || '').trim() || OPNV_TILE_URL], tileSize: 256, attribution: '© FacilMap / OSM' });
    this._addLayer({ id: 'osm-layer', type: 'raster', source: 'osm', layout: { visibility: 'none' } }, below);
    this._addLayer({ id: 'satellite-layer', type: 'raster', source: 'satellite', layout: { visibility: 'none' } }, below);
    this._addLayer({
      id: 'hillshade-layer', type: 'hillshade', source: 'hillshade', layout: { visibility: 'none' },
      paint: { 'hillshade-shadow-color': '#000000', 'hillshade-highlight-color': '#ffffff', 'hillshade-accent-color': '#000000' }
    }, below);
    this._addLayer({ id: 'overlay-opnv-layer', type: 'raster', source: 'overlay-opnv', layout: { visibility: 'none' } }, below);
  },

  /**
   * pt.facilmap.org sendet keine CORS-Header: die Kacheln laufen über den CORS-Proxy
   * (OVERLAY_OPNV_CORS_PROXY). Mit eigener Kachel-URL (OVERLAY_OPNV_TILE_URL) bleibt alles, wie es ist.
   */
  _transformRequest(url) {
    if ((CONFIG.OVERLAY_OPNV_TILE_URL || '').trim() || !String(url).startsWith('https://pt.facilmap.org/')) return undefined;
    const proxy = (CONFIG.OVERLAY_OPNV_CORS_PROXY || '').trim() || 'https://corsproxy.io/?';
    return { url: proxy + encodeURIComponent(url) };
  },

  _setVisible(layerId, visible) {
    if (this._map?.getLayer(layerId)) this._map.setLayoutProperty(layerId, 'visibility', visible ? 'visible' : 'none');
  },

  /** Grundkarte: 'standard' (Vektor), 'osm' oder 'satellite' (Raster unter den Beschriftungen). */
  setBasemap(key) {
    this._basemap = key;
    if (!this._ready) return;
    this._setVisible('osm-layer', key === 'osm');
    this._setVisible('satellite-layer', key === 'satellite');
    // Das OSM-Raster bringt eigene Beschriftungen mit → die der Vektorkarte ausblenden
    for (const [id, visibility] of this._baseSymbolVisibility) {
      this._setVisible(id, key !== 'osm' && visibility !== 'none');
    }
  },

  setHillshade(on) {
    if (this._ready) this._setVisible('hillshade-layer', !!on);
  },

  setTerrain(on) {
    if (!this._ready) return;
    this._map.setTerrain(on && this._map.getSource('terrain') ? { source: 'terrain', exaggeration: 1.5 } : null);
  },

  /** Overlay ein-/ausblenden: 'opnv' (Raster) oder 'einwohner' (PMTiles). */
  setOverlay(id, visible) {
    if (!this._ready) return;
    if (id === 'opnv') this._setVisible('overlay-opnv-layer', !!visible);
    if (id === 'einwohner') this._setPopulationVisible(!!visible);
  },

  // ---------- Einwohner (PMTiles) ----------
  // Ohne eigenes minzoom/maxzoom an der Quelle gilt der Zoombereich aus dem Archiv (TileJSON des
  // pmtiles-Protokolls); oberhalb vergrößert MapLibre die Kacheln der höchsten Stufe selbst.

  _setPopulationVisible(visible) {
    const url = (CONFIG.POPULATION_PMTILES_URL || '').trim();
    if (!url) return;
    this._setPopulationLegendVisible(visible);
    if (visible) this._ensurePopulationLayers(url);
    this._setVisible(MAP_LAYERS.populationFill, visible);
    this._setVisible(MAP_LAYERS.populationLine, visible);
  },

  _ensurePopulationLayers(url) {
    const map = this._map;
    if (!this._pmtilesProtocol) {
      this._pmtilesProtocol = new pmtiles.Protocol();
      maplibregl.addProtocol('pmtiles', this._pmtilesProtocol.tile);
    }
    if (!map.getSource('population-source')) {
      map.addSource('population-source', { type: 'vector', url: `pmtiles://${url}`, attribution: POPULATION_ATTRIBUTION });
    }
    const layerName = (CONFIG.POPULATION_LAYER_NAME || '').trim() || 'rasters-polys';
    const propName = (CONFIG.POPULATION_PROPERTY || '').trim() || 'Einwohner';
    const pop = ['to-number', ['coalesce', ['get', propName], ['get', propName.toLowerCase()], 0]];
    const steps = POPULATION_TICKS.slice(1).flatMap((t, i) => [t, POPULATION_FILLS[i + 1]]);
    // unter den Isochronen
    this._addLayer({
      id: MAP_LAYERS.populationFill, type: 'fill', source: 'population-source', 'source-layer': layerName,
      paint: { 'fill-color': ['step', pop, POPULATION_FILLS[0], ...steps] }
    }, MAP_LAYERS.isoFill);
    this._addLayer({
      id: MAP_LAYERS.populationLine, type: 'line', source: 'population-source', 'source-layer': layerName,
      paint: { 'line-color': 'rgba(253, 248, 248, 0.94)', 'line-width': 0.8 }
    }, MAP_LAYERS.isoFill);
  },

  _renderPopulationLegend() {
    const el = document.getElementById('population-legend');
    if (!el) return;
    el.innerHTML = '<h4 class="population-legend-title">Einwohner</h4>'
      + '<p class="population-legend-subtitle">pro 100×100 m (Zensus)</p>'
      + `<div class="population-legend-bar">${POPULATION_TICKS.map((v, i) => `<span class="population-legend-segment" style="background:${POPULATION_FILLS[i]}" title="${v}"></span>`).join('')}</div>`
      + `<div class="population-legend-labels">${POPULATION_TICKS.map(v => `<span class="population-legend-tick">${v}</span>`).join('')}</div>`;
  },

  _setPopulationLegendVisible(visible) {
    const wrapper = document.getElementById('population-legend-wrapper');
    const el = document.getElementById('population-legend');
    if (wrapper) wrapper.style.display = visible ? 'block' : 'none';
    if (el) el.setAttribute('aria-hidden', visible ? 'false' : 'true');
  },

  // ---------- Hover & Klick ----------

  /** Oberstes Feature unter dem Punkt: erst nach Ebene, dann nach sortKey (innerer Bucket oben). */
  _topFeature(point) {
    const layers = HOVER_LAYERS.filter(id => this._map.getLayer(id));
    const hits = layers.length ? this._map.queryRenderedFeatures(point, { layers }) || [] : [];
    const rank = (f) => HOVER_LAYERS.length - HOVER_LAYERS.indexOf(f.layer?.id);
    let best = null;
    for (const f of hits) {
      if (!best) { best = f; continue; }
      const d = rank(f) - rank(best);
      if (d > 0 || (d === 0 && (f.properties?.sortKey ?? 0) > (best.properties?.sortKey ?? 0))) best = f;
    }
    return best;
  },

  // höchstens einmal pro Frame auswerten
  _scheduleHover(e) {
    const pending = this._pendingMove;
    this._pendingMove = e;
    if (pending) return;
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 16);
    raf(() => {
      const ev = this._pendingMove;
      this._pendingMove = null;
      if (ev) this._onMouseMove(ev);
    });
  },

  _onMouseMove(e) {
    if (!this._ready) return;
    const top = this._topFeature(e.point);
    this._map.getCanvas().style.cursor = top?.layer?.id === MAP_LAYERS.pois ? 'pointer' : '';
    if (!top) {
      this._clearHover();
      return;
    }
    if (this._hovered?.source !== top.source || this._hovered?.id !== top.id) {
      this._clearHover();
      if (top.id != null) {
        this._hovered = { source: top.source, id: top.id };
        this._map.setFeatureState(this._hovered, { hover: true });
      }
    }
    const html = top.properties?.tooltip;
    // Für einen angeklickten Ort steht alles im Popup – kein Tooltip darüber
    const poiPopupOpen = top.layer?.id === MAP_LAYERS.pois && this._clickPopup?.isOpen();
    if (!html || poiPopupOpen) {
      this._hoverPopup?.remove();
      return;
    }
    if (!this._hoverPopup) {
      this._hoverPopup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 12, className: 'isochrone-tooltip', maxWidth: '280px' });
    }
    if (html !== this._hoverHtml) {
      this._hoverPopup.setHTML(html);
      this._hoverHtml = html;
    }
    this._hoverPopup.setLngLat(e.lngLat);
    if (!this._hoverPopup.isOpen()) this._hoverPopup.addTo(this._map);
  },

  _clearHover() {
    this._pendingMove = null;
    if (this._hovered && this._map) {
      try { this._map.setFeatureState(this._hovered, { hover: false }); } catch (_) { /* Quelle neu gesetzt */ }
    }
    this._hovered = null;
    this._hoverPopup?.remove();
  },

  _onClick(e) {
    if (this._ready) {
      const poi = (this._map.queryRenderedFeatures(e.point, { layers: [MAP_LAYERS.pois] }) || [])[0];
      if (poi) {
        this._hoverPopup?.remove();
        this._clickPopup?.remove();
        this._clickPopup = new maplibregl.Popup({ closeButton: true, closeOnClick: true, className: 'poi-popup', maxWidth: '250px' })
          .setLngLat(poi.geometry.coordinates)
          .setHTML(poi.properties?.popupHtml || '')
          .addTo(this._map);
        return;
      }
    }
    EventBus.emit(Events.MAP_CLICK, { latlng: { lat: e.lngLat.lat, lng: e.lngLat.lng } });
  },

  // ---------- Startpunkte ----------

  /**
   * Startpunkt-Marker abgleichen: vorhandene bleiben (Position und Farbe werden angepasst),
   * neue kommen dazu, fehlende werden entfernt.
   * @param {Array<{ key:string|number, lat:number, lng:number, color:string, highlighted?:boolean }>} entries
   * @param {{ onDragEnd?:Function, onClick?:Function, onHover?:Function }} handlers - erhalten den Schlüssel
   */
  syncStartMarkers(entries, handlers = {}) {
    if (!this._map) return;
    this._markerHandlers = handlers;
    const keep = new Set();
    for (const entry of entries || []) {
      const id = String(entry.key);
      keep.add(id);
      let m = this._markers.get(id);
      if (!m) {
        m = this._createStartMarker(entry.key);
        m.marker.setLngLat([entry.lng, entry.lat]).addTo(this._map);
        this._markers.set(id, m);
      } else {
        const ll = m.marker.getLngLat();
        if (ll.lng !== entry.lng || ll.lat !== entry.lat) m.marker.setLngLat([entry.lng, entry.lat]);
      }
      m.el.firstChild.style.background = entry.color;
      m.el.classList.toggle('isochrone-start-point-icon--highlight', !!entry.highlighted);
    }
    for (const [id, m] of this._markers) {
      if (keep.has(id)) continue;
      m.marker.remove();
      this._markers.delete(id);
    }
  },

  _createStartMarker(key) {
    const el = startMarkerElement();
    const marker = new maplibregl.Marker({ element: el, draggable: true, anchor: 'center' });
    // Klick auf den Marker wählt ihn aus – nicht zur Karte durchreichen (sonst neuer Startpunkt)
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      this._markerHandlers.onClick?.(key);
    });
    el.addEventListener('mouseenter', () => this._markerHandlers.onHover?.(key, true));
    el.addEventListener('mouseleave', () => this._markerHandlers.onHover?.(key, false));
    marker.on('dragend', () => {
      const ll = marker.getLngLat();
      this._markerHandlers.onDragEnd?.(key, { lat: ll.lat, lng: ll.lng });
    });
    return { marker, el };
  },

  setStartMarkerHighlight(key, on) {
    this._markers.get(String(key))?.el.classList.toggle('isochrone-start-point-icon--highlight', !!on);
  },

  /** Genau den ausgewählten Marker hervorheben (key = null: keinen). */
  highlightStartMarkers(selectedKey) {
    for (const [id, m] of this._markers) {
      m.el.classList.toggle('isochrone-start-point-icon--highlight', selectedKey != null && id === String(selectedKey));
    }
  },

  // ---------- Ansicht ----------

  flyTo({ lat, lng }, zoom) {
    if (!this._map) return;
    this._map.easeTo({ center: [lng, lat], zoom: zoom ?? this._map.getZoom() });
  },

  /** Auf alle Features einer Quelle zoomen. false, wenn die Quelle leer ist. */
  fitToData(key, { padding = 40, maxZoom = 14 } = {}) {
    let minLng = Infinity, minLat = Infinity, maxLng = -Infinity, maxLat = -Infinity;
    const visit = (c) => {
      if (typeof c[0] === 'number') {
        minLng = Math.min(minLng, c[0]); maxLng = Math.max(maxLng, c[0]);
        minLat = Math.min(minLat, c[1]); maxLat = Math.max(maxLat, c[1]);
      } else {
        c.forEach(visit);
      }
    };
    for (const f of this.getFeatures(key)) if (f.geometry?.coordinates) visit(f.geometry.coordinates);
    if (!this._map || !Number.isFinite(minLng)) return false;
    this._map.fitBounds([[minLng, minLat], [maxLng, maxLat]], { padding, maxZoom });
    return true;
  },

  /** Auf Punkte ({lat,lng}) zoomen. */
  fitToPoints(points, { padding = 50, maxZoom = 16 } = {}) {
    if (!this._map || !points?.length) return;
    let minLng = Infinity, minLat = Infinity, maxLng = -Infinity, maxLat = -Infinity;
    for (const p of points) {
      minLng = Math.min(minLng, p.lng); maxLng = Math.max(maxLng, p.lng);
      minLat = Math.min(minLat, p.lat); maxLat = Math.max(maxLat, p.lat);
    }
    this._map.fitBounds([[minLng, minLat], [maxLng, maxLat]], { padding, maxZoom });
  }
};
