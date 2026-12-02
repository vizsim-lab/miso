// ==== Karten-Einstellungen (Grundkarte, Gelände, Schummerung, Overlays) ====
// Die Oberfläche hält den Zustand (ausgewählter Button, Checkboxen, aktive Kacheln); nach dem Laden
// des Kartenstils wird er einmal auf die Karte übertragen (MAP_STYLE_READY).

import { CONFIG } from '../core/config.js';
import { EventBus, Events } from '../shared/core/events.js';
import { MapView } from '../visualization/map-view.js';

const THUMB_BASE = 'https://raw.githubusercontent.com/vizsim/missing_mapillary_gh-routing/main/thumbs';
const THUMB_URLS = {
  standard: THUMB_BASE + '/thumb-standard.png',
  osm: THUMB_BASE + '/thumb-osm.png',
  satellite: THUMB_BASE + '/thumb-satellite.png'
};

const $ = (id) => document.getElementById(id);
const basemapButtons = () => document.querySelectorAll('.basemap-btn');
const overlayTiles = () => document.querySelectorAll('.overlay-tile');

export const MapLayerControls = {
  _basemap: 'standard',

  init() {
    this._basemap = document.querySelector('.basemap-btn.selected')?.getAttribute('data-map') || 'standard';
    const einwohnerTile = document.querySelector('.overlay-tile[data-overlay="einwohner"]');
    if (einwohnerTile && CONFIG.POPULATION_LAYER_VISIBLE) einwohnerTile.classList.add('active');

    basemapButtons().forEach((btn) => {
      const key = btn.getAttribute('data-map');
      if (key && THUMB_URLS[key]) btn.style.backgroundImage = `url('${THUMB_URLS[key]}')`;
      btn.disabled = false;
      btn.addEventListener('click', () => {
        if (!key) return;
        this._basemap = key;
        basemapButtons().forEach(b => b.classList.toggle('selected', b === btn));
        MapView.setBasemap(key);
      });
    });

    $('toggleTerrain')?.addEventListener('change', (e) => MapView.setTerrain(e.target.checked));
    $('toggleHillshade')?.addEventListener('change', (e) => MapView.setHillshade(e.target.checked));
    overlayTiles().forEach((tile) => {
      tile.addEventListener('click', () => {
        if (tile.disabled) return;
        tile.classList.toggle('active');
        MapView.setOverlay(tile.getAttribute('data-overlay'), tile.classList.contains('active'));
      });
    });

    const toggle = $('map-settings-toggle');
    const panel = $('map-settings-panel');
    const menu = $('map-settings-menu');
    if (toggle && panel && menu) {
      toggle.addEventListener('click', (e) => {
        e.stopPropagation();
        panel.classList.toggle('hidden');
      });
      document.addEventListener('click', (e) => {
        if (!menu.contains(e.target)) panel.classList.add('hidden');
      });
    }

    EventBus.on(Events.MAP_STYLE_READY, () => this.applyToMap());
    if (MapView.isReady()) this.applyToMap();
  },

  /** Zustand der Oberfläche auf die Karte übertragen. */
  applyToMap() {
    MapView.setBasemap(this._basemap);
    MapView.setHillshade(!!$('toggleHillshade')?.checked);
    MapView.setTerrain(!!$('toggleTerrain')?.checked);
    overlayTiles().forEach((tile) => {
      MapView.setOverlay(tile.getAttribute('data-overlay'), tile.classList.contains('active'));
    });
  }
};
