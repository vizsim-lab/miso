// ==== Einstiegspunkt (Vite) ====
// Reihenfolge der CSS-Imports = Reihenfolge der früheren <link>-Tags.
import 'maplibre-gl/dist/maplibre-gl.css';
import 'flatpickr/dist/flatpickr.min.css';
import '../style.css';

import { App } from './app.js';
import { CONFIG } from './core/config.js';
import { EventBus, Events } from './shared/core/events.js';
import { State } from './shared/core/state.js';
import { MapView } from './visualization/map-view.js';

// Nur im Dev-Server: die wichtigsten Objekte für die Browser-Konsole (z. B. miso.MapView.getFeatures('iso')).
if (import.meta.env.DEV) {
  window.miso = { App, CONFIG, EventBus, Events, State, MapView };
}

// Erst starten, wenn alle Module ausgewertet sind (Zyklen wie app ↔ saved-isochrones-list
// sind dann aufgelöst). Modul-Skripte laufen ohnehin erst nach dem Parsen des HTML.
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => App.init());
} else {
  App.init();
}
