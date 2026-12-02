// ==== Einstiegspunkt (Vite) ====
// Reihenfolge der CSS-Imports = Reihenfolge der früheren <link>-Tags.
import 'maplibre-gl/dist/maplibre-gl.css';
import 'flatpickr/dist/flatpickr.min.css';
import '../style.css';

// Seiteneffekt-Modul: meldet sich für MAP_READY an, bevor App.init() die Karte erzeugt.
import './ui/map-layer-controls.js';
import { App } from './app.js';
import { CONFIG } from './core/config.js';
import { EventBus, Events } from './shared/core/events.js';
import { State } from './shared/core/state.js';
import { MapRenderer } from './visualization/map-renderer.js';

// Nur im Dev-Server: die früher globalen Objekte für die Browser-Konsole (z. B. miso.State.getMap()).
if (import.meta.env.DEV) {
  window.miso = { App, CONFIG, EventBus, Events, State, MapRenderer };
}

// Erst starten, wenn alle Module ausgewertet sind (Zyklen wie app ↔ saved-isochrones-list
// sind dann aufgelöst). Modul-Skripte laufen ohnehin erst nach dem Parsen des HTML.
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => App.init());
} else {
  App.init();
}
