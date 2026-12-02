// @vitest-environment jsdom
// MapView mit MapLibre-Stub: feste Quellen und Ebenen, Daten vor/nach dem Laden des Stils, Hover,
// POI-Popup, Startpunkt-Marker, Grundkarte und Overlays.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('maplibre-gl', async () => {
  const { createMaplibreStub } = await import('./helpers/maplibre-stub.js');
  return { default: createMaplibreStub() };
});
vi.mock('pmtiles', () => ({ Protocol: class { constructor() { this.tile = () => {}; } } }));

const { default: maplibregl } = await import('maplibre-gl');
const { MapView, MAP_LAYERS } = await import('../src/visualization/map-view.js');
const { EventBus, Events } = await import('../src/shared/core/events.js');
const { CONFIG } = await import('../src/core/config.js');

const square = (x, y, d) => ({ type: 'Polygon', coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] });
const isoFeature = (bucket, props = {}) => ({ type: 'Feature', geometry: square(0, 0, bucket + 1), properties: { key: '1', bucket, sortKey: 3 - bucket, tooltip: `B${bucket}`, ...props } });
const hit = (layer, id, props) => ({ layer: { id: layer }, source: layer.startsWith('miso-pois') ? 'miso-pois' : layer.startsWith('miso-analysis') ? 'miso-analysis' : 'miso-iso', id, properties: props, geometry: { type: 'Point', coordinates: [13.4, 52.5] } });
const move = (map, x = 5, y = 5) => { MapView._onMouseMove({ point: { x, y }, lngLat: { lng: 13.4, lat: 52.5 } }); return map; };

let map;
const styleReady = vi.fn();
EventBus.on(Events.MAP_STYLE_READY, styleReady);

beforeAll(() => {
  document.body.innerHTML = '<div id="map"></div><div id="custom-nav-control"></div><div id="population-legend-wrapper" style="display:none"><div id="population-legend"></div></div>';
  MapView.init();
  map = MapView.getMap();
  map.setStyleLayers([{ id: 'hidden-labels', type: 'symbol', layout: { visibility: 'none' } }]);
});

describe('vor dem Laden des Stils', () => {
  it('Daten werden gemerkt und nach „load“ in die festen Quellen geschrieben', () => {
    MapView.setIsochrones([isoFeature(0), isoFeature(1)]);
    expect(map.getSource('miso-iso')).toBeUndefined();
    map.fire('load');
    expect(MapView.isReady()).toBe(true);
    expect(styleReady).toHaveBeenCalledTimes(1);
    expect(map.getSource('miso-iso').data.features.map(f => f.id)).toEqual([1, 2]);
  });
});

describe('Ebenen', () => {
  it('Isochronen und Analyse unter den Beschriftungen, POIs darüber', () => {
    const order = map._order;
    const at = (id) => order.indexOf(id);
    expect(at(MAP_LAYERS.isoFill)).toBeLessThan(at(MAP_LAYERS.analysisFill));
    expect(at(MAP_LAYERS.analysisLineDashed)).toBeLessThan(at('labels'));
    expect(at(MAP_LAYERS.pois)).toBeGreaterThan(at('labels'));
    expect(at('osm-layer')).toBeLessThan(at(MAP_LAYERS.isoFill));
    expect(map.getLayer(MAP_LAYERS.isoFill).paint['fill-color']).toEqual(['get', 'fillColor']);
  });

  it('setData nur bei Änderungen; leer bleibt leer ohne Aufruf', () => {
    const src = map.getSource('miso-analysis');
    const n = src.setDataCalls;
    MapView.setAnalysis([]);
    expect(src.setDataCalls).toBe(n);
    MapView.setAnalysis([isoFeature(0, { kind: 'overlap' })]);
    MapView.setAnalysis([]);
    expect(src.setDataCalls).toBe(n + 2);
  });
});

describe('Hover und Klick', () => {
  beforeEach(() => { MapView._clearHover(); });

  it('oberste Ebene gewinnt, innerhalb einer Ebene der höchste sortKey; Rand über feature-state', () => {
    map._queryRenderedFeatures = () => [hit(MAP_LAYERS.isoFill, 2, { sortKey: 2, tooltip: 'außen' }), hit(MAP_LAYERS.isoFill, 1, { sortKey: 3, tooltip: 'innen' })];
    move(map);
    expect(MapView._hoverPopup._html).toBe('innen');
    expect(MapView._hoverPopup.isOpen()).toBe(true);
    expect(map.getFeatureState({ source: 'miso-iso', id: 1 })).toEqual({ hover: true });

    map._queryRenderedFeatures = () => [hit(MAP_LAYERS.isoFill, 1, { sortKey: 3, tooltip: 'innen' }), hit(MAP_LAYERS.analysisFill, 1, { sortKey: 0, tooltip: 'Analyse' })];
    move(map);
    expect(MapView._hoverPopup._html).toBe('Analyse');
    expect(map.getFeatureState({ source: 'miso-iso', id: 1 })).toEqual({ hover: false });
    expect(map.getFeatureState({ source: 'miso-analysis', id: 1 })).toEqual({ hover: true });
  });

  it('nichts unter der Maus: Popup zu, Hover zurückgesetzt', () => {
    map._queryRenderedFeatures = () => [hit(MAP_LAYERS.isoFill, 1, { sortKey: 3, tooltip: 'innen' })];
    move(map);
    map._queryRenderedFeatures = () => [];
    move(map);
    expect(MapView._hoverPopup.isOpen()).toBe(false);
    expect(map.getFeatureState({ source: 'miso-iso', id: 1 })).toEqual({ hover: false });
  });

  it('Zeiger über POIs, Klick öffnet Popup statt neuer Isochrone', () => {
    const clicks = vi.fn();
    EventBus.on(Events.MAP_CLICK, clicks);
    map._queryRenderedFeatures = (pt, opts) => (opts.layers.includes(MAP_LAYERS.pois) ? [hit(MAP_LAYERS.pois, 1, { tooltip: 'Café', popupHtml: '<b>Café</b>' })] : []);
    move(map);
    expect(map.getCanvas().style.cursor).toBe('pointer');
    MapView._onClick({ point: { x: 1, y: 1 }, lngLat: { lng: 13.4, lat: 52.5 } });
    expect(clicks).not.toHaveBeenCalled();
    expect([...map._popups].some(p => p.options.className === 'poi-popup' && p._html === '<b>Café</b>')).toBe(true);
    move(map); // Popup offen: kein Tooltip darüber
    expect(MapView._hoverPopup.isOpen()).toBe(false);

    map._queryRenderedFeatures = () => [];
    MapView._onClick({ point: { x: 1, y: 1 }, lngLat: { lng: 13.4, lat: 52.5 } });
    expect(clicks).toHaveBeenCalledWith({ latlng: { lat: 52.5, lng: 13.4 } });
    EventBus.off(Events.MAP_CLICK, clicks);
  });
});

describe('Startpunkt-Marker', () => {
  it('abgleichen nach Schlüssel: bleiben, wandern, verschwinden', () => {
    const handlers = { onClick: vi.fn(), onDragEnd: vi.fn(), onHover: vi.fn() };
    MapView.syncStartMarkers([{ key: 1, lat: 52.5, lng: 13.4, color: '#ff0000' }, { key: 2, lat: 52.6, lng: 13.5, color: '#00ff00', highlighted: true }], handlers);
    expect(map._markers.size).toBe(2);
    const first = MapView._markers.get('1').marker;
    const second = MapView._markers.get('2');
    expect(second.el.classList.contains('isochrone-start-point-icon--highlight')).toBe(true);

    MapView.syncStartMarkers([{ key: 1, lat: 52.55, lng: 13.45, color: '#0000ff' }], handlers);
    expect(map._markers.size).toBe(1);
    expect(MapView._markers.get('1').marker).toBe(first);
    expect(first.getLngLat()).toEqual({ lng: 13.45, lat: 52.55 });
    expect(MapView._markers.get('1').el.firstChild.style.background).toBe('rgb(0, 0, 255)');

    const el = MapView._markers.get('1').el;
    const bubbled = vi.fn();
    document.body.appendChild(el);
    document.body.addEventListener('click', bubbled);
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(handlers.onClick).toHaveBeenCalledWith(1);
    expect(bubbled).not.toHaveBeenCalled(); // kein Klick auf die Karte darunter

    first.setLngLat([13.46, 52.56]);
    first.fire('dragend');
    expect(handlers.onDragEnd).toHaveBeenCalledWith(1, { lat: 52.56, lng: 13.46 });
    MapView.highlightStartMarkers(1);
    expect(el.classList.contains('isochrone-start-point-icon--highlight')).toBe(true);
    MapView.highlightStartMarkers(null);
    expect(el.classList.contains('isochrone-start-point-icon--highlight')).toBe(false);
    MapView.syncStartMarkers([], handlers);
    expect(map._markers.size).toBe(0);
  });
});

describe('Grundkarte und Overlays', () => {
  it('OSM-Raster blendet die Beschriftungen der Vektorkarte aus (im Stil versteckte bleiben versteckt)', () => {
    MapView.setBasemap('osm');
    expect(map.getLayoutProperty('osm-layer', 'visibility')).toBe('visible');
    expect(map.getLayoutProperty('labels', 'visibility')).toBe('none');
    MapView.setBasemap('satellite');
    expect(map.getLayoutProperty('osm-layer', 'visibility')).toBe('none');
    expect(map.getLayoutProperty('satellite-layer', 'visibility')).toBe('visible');
    expect(map.getLayoutProperty('labels', 'visibility')).toBe('visible');
    expect(map.getLayoutProperty('hidden-labels', 'visibility')).toBe('none');
  });

  it('Gelände und Schummerung', () => {
    MapView.setTerrain(true);
    expect(map.getTerrain()).toEqual({ source: 'terrain', exaggeration: 1.5 });
    MapView.setTerrain(false);
    expect(map.getTerrain()).toBeNull();
    MapView.setHillshade(true);
    expect(map.getLayoutProperty('hillshade-layer', 'visibility')).toBe('visible');
  });

  it('ÖPNV-Kacheln über den CORS-Proxy, andere Anfragen unverändert', () => {
    const transform = map.options.transformRequest;
    expect(transform('https://pt.facilmap.org/tile/12/2200/1343.png').url)
      .toBe(CONFIG.OVERLAY_OPNV_CORS_PROXY + encodeURIComponent('https://pt.facilmap.org/tile/12/2200/1343.png'));
    expect(transform('https://tile.openstreetmap.org/1/1/1.png')).toBeUndefined();
    MapView.setOverlay('opnv', true);
    expect(map.getLayoutProperty('overlay-opnv-layer', 'visibility')).toBe('visible');
  });

  it('Einwohner: Zoombereich aus dem Archiv (kein min/maxzoom an der Quelle), unter den Isochronen', () => {
    MapView.setOverlay('einwohner', true);
    const src = map.getSource('population-source');
    expect(src.url).toBe(`pmtiles://${CONFIG.POPULATION_PMTILES_URL}`);
    expect(src.minzoom).toBeUndefined();
    expect(src.maxzoom).toBeUndefined();
    expect(maplibregl._protocols.has('pmtiles')).toBe(true);
    expect(map._order.indexOf(MAP_LAYERS.populationFill)).toBeLessThan(map._order.indexOf(MAP_LAYERS.isoFill));
    expect(document.getElementById('population-legend-wrapper').style.display).toBe('block');
    MapView.setOverlay('einwohner', false);
    expect(map.getLayoutProperty(MAP_LAYERS.populationFill, 'visibility')).toBe('none');
    expect(document.getElementById('population-legend-wrapper').style.display).toBe('none');
  });
});
