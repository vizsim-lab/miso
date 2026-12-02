# Miso – Isochronen

Web-Anwendung zur Berechnung und Darstellung von **Isochronen** (Erreichbarkeitsflächen) auf einer Karte mit **MapLibre GL JS**. Nutzt GraphHopper (Straßenprofile), Transitous one-to-all (ÖPNV) und OpenStreetMap (Overpass) für POI-Suchen.
Jede Isochrone wird zu einem **Zeitfeld** auf einem H3-Hex-Raster (Reisezeit pro Zelle); Überlappung und Systemoptimal rechnen darauf in einem Web Worker.

## Features

- **Isochronen berechnen**: Klick auf die Karte setzt einen Startpunkt und berechnet die Erreichbarkeit (Fuß, Fahrrad, Auto, ÖPNV) in konfigurierbaren Zeitstufen.
- **Bucket-Größe & Zeitlimit**: Zeitintervalle z. B. 5 Min – Zeitlimit nur in diesen Schritten (5, 10, 15 … Min). Bucket-Größen: 5, 10 oder 20 Minuten.
- **Startpunkte merken**: Mehrere Isochronen speichern, einzeln ein-/ausblenden, bearbeiten, verschieben.
- **Farbe pro Startpunkt**: Jeder gespeicherte Startpunkt kann eine eigene Hauptfarbe haben (z. B. Blau, Rot, Grün); Darstellung innen kräftig, nach außen abnehmend.
- **Überlappung & Systemoptimal**: Flächen, die alle sichtbaren Startpunkte in derselben Zeit erreichen, bzw. Färbung nach der Summe der Reisezeiten (z. B. für einen Treffpunkt). Zeitbudget in Minuten, auch für Starts mit verschiedener Bucket-Größe.
- **Hex-Raster**: Zellgröße 100 m bis 1 km; „Vereinfachen“ zeichnet auch GraphHopper-Isochronen als Hexe (ÖPNV immer). Umschalten wirkt sofort, ohne neue Abfrage.
- **POI-Suche (Overpass)**: Rechtsklick auf die Karte → Cafés, Restaurants oder Bars/Kneipen im Umkreis suchen; Treffer als Kreise (Größe je Zoomstufe), Klick zeigt Adresse, Website, Öffnungszeiten. „Gefundene Orte entfernen“ leert die Karte wieder.
- **Tooltips**: Über Isochronen, Überlappung, Systemoptimal und Einzugsgebieten zeigt die Maus Zeitintervall bzw. Reisezeiten; die Fläche unter der Maus wird umrandet.
- **Meldungen**: Hinweise und Fehler erscheinen unten über der Karte (z. B. „Isochrone wird berechnet …“ bei langsamen Anfragen, Serverfehler, „3 Cafés gefunden.“).
- **Hover & Klick-Lock**: Startpunkte auf der Karte und in der Liste beim Hover hervorheben; Klick „lockt“ einen Punkt (bleibt hervorgehoben bis Klick woanders).
- **Button „Isochronen berechnen“**: Neuberechnung mit aktuellem Startpunkt und Einstellungen; während der Berechnung Anzeige „Berechne…“ (Button deaktiviert).
- **Export**: Einzelne oder alle gespeicherten Isochronen als GeoJSON inkl. Metadaten (und Einwohnern, falls gezählt) exportieren.
- **Link teilen & Wiederherstellen**: Startpunkte und Einstellungen stehen im Link (`#v=1&…`) und im Browser; nach einem Reload oder beim Öffnen eines geteilten Links werden die Isochronen neu abgefragt. Button „Link kopieren“ neben dem Export.
- **Einwohner in Reichweite**: Schalter „In Reichweite zählen“ – Einwohner (Zensus 2022) je Zeitstufe im Tooltip, in der Liste, bei Überlappung, Systemoptimal und Einzugsgebieten sowie im Export. Gerechnet im Worker aus den Kacheln der Einwohner-Karte.
- **Adresssuche**: Geocoder zum Springen zu einer Adresse und sofortigen Isochrone um den gefundenen Punkt.

## Verwendung

1. **Startpunkt setzen**: Einmal in die Karte klicken → Isochrone wird um den Klickpunkt berechnet (Standard: 10 Min, 5‑Minuten‑Buckets; Profil gemäß CONFIG, z. B. „bike“).
2. **Einstellungen** (Panel rechts):
   - **Bucket-Größe (Min.)**: 5, 10 oder 20 – legt die Zeitstufen und die Schrittweite für das Zeitlimit fest.
   - **Zeitlimit (Min.)**: Nur Vielfache der Bucket-Größe (z. B. bei 5 Min: 5, 10, 15, …).
   - **Profil**: Fuß, Fahrrad, Auto oder ÖPNV (Transitous/Motis).
   - **Startpunkte merken**: An → weitere Klicks/Kalkulationen werden als zusätzliche Isochronen gespeichert (Liste mit S1, S2, …).
3. **Gespeicherte Startpunkte**: In der Liste pro Eintrag: Auge (Sichtbarkeit), Stift (Bearbeiten: Zeitlimit, Bucket-Größe, Profil, **Farbe**), Löschen. Klick auf Zeile oder auf den Punkt auf der Karte hebt ihn hervor (Lock).
4. **Rechtsklick-Menü** auf der Karte:
   - **Isochrone hier berechnen**: Setzt Startpunkt an die Klickposition und startet die Berechnung.
   - **OSM Objektabfrage**: Link zu Overpass Turbo o. Ä.
   - **Cafés / Restaurants / Bars-Kneipen hier suchen**: Sucht im Umkreis (600 m) und zeigt Treffer als Kreise.
   - **Gefundene Orte entfernen**: erscheint, sobald Orte auf der Karte sind.
5. **Export**: Button „Export“ lädt die aktuelle bzw. alle gespeicherten Isochronen als GeoJSON herunter.
6. **Teilen**: Der Link in der Adresszeile enthält immer den aktuellen Stand; „Link kopieren“ legt ihn in die Zwischenablage. Nicht im Link: Abfahrtszeit (ÖPNV), Auswahl und Einzelbudgets der Optimierung.

## Entwicklung

Voraussetzung: Node.js 22.12 oder neuer.

```bash
npm install      # Abhängigkeiten laut package-lock.json
npm run dev      # Dev-Server mit Hot Reload: http://localhost:5173
npm test         # Vitest: Rechenfunktionen + Durchlauf der App in jsdom
npm run lint     # ESLint
npm run build    # Produktions-Build nach dist/
npm run preview  # dist/ lokal ansehen
```

Im Dev-Server stehen die wichtigsten Objekte in der Browser-Konsole unter `miso` bereit
(z. B. `miso.State.getSavedIsochrones()`, `miso.MapView.getFeatures('iso')`); im Build gibt es keine
globalen Objekte.

Der Dev-Server leitet außerdem an Transitous weiter (mit eigenem User-Agent):

- `/transitous/…` → `https://api.transitous.org/…` (fehlendes `/api` wird ergänzt)
- `/api/…` → `https://api.transitous.org/api/…`

Standardmäßig nutzt die App Transitous direkt (`https://api.transitous.org/api/v1/one-to-all`, CORS-fähig).
Optional kann `TRANSITOUS_ONE_TO_ALL_URL` auf `/transitous/api/v1/one-to-all` gesetzt werden, wenn der
Proxy genutzt werden soll.

## Deployment (GitHub Pages)

`.github/workflows/pages.yml` baut bei jedem Push auf `main` und veröffentlicht `dist/` auf GitHub Pages.
Dafür muss unter **Settings → Pages → Source** „GitHub Actions“ eingestellt sein. „Deploy from a branch“
funktioniert nicht mehr, weil `index.html` jetzt erst durch den Build lauffähig wird.
`.github/workflows/ci.yml` prüft jeden Push und Pull Request (Lint, Tests, Build).

## Projektstruktur

```text
miso/
├── index.html              # Einstiegsseite, Kontextmenü, Meldungsfeld (#toast)
├── style.css               # Layout & Komponenten
├── package.json            # Skripte und Abhängigkeiten (Lockfile: package-lock.json)
├── vite.config.js          # Build, Dev-Server-Proxy, Vitest
├── eslint.config.js
├── README.md
├── LICENSE                 # AGPL-3.0
├── miso_logo.svg           # Logo
│
├── .github/workflows/      # CI (Lint, Tests, Build) und Deployment auf GitHub Pages
├── docs/                   # Doku
│   ├── PLAN.md             # Umbauplan (Performance, Vereinfachung)
│   └── TRANSITOUS_PROXY_TODOS.md
├── tests/                  # Vitest (Rechenfunktionen, App-Durchlauf in jsdom)
│   └── fixtures/           # Test-Archiv Einwohner (PMTiles z10–11) + Python-Skript dazu
│
└── src/
    ├── main.js             # Einstiegspunkt: CSS, Module, App-Start
    ├── app.js              # App-Start, Abläufe; render() zeichnet Isochronen + Startpunkte aus dem State
    │
    ├── core/
    │   └── config.js       # CONFIG (inkl. POPULATION_PMTILES_URL)
    │
    ├── shared/
    │   ├── core/           # state, events, utils (inkl. Meldungen), geo (Flächen, Distanzen),
    │   │                   # permalink (Zustand ↔ Link-Hash / localStorage)
    │   └── domain/         # api (GraphHopper, Transitous)
    │
    ├── services/
    │   └── export-service.js
    │
    ├── features/
    │   ├── isochrones/     # isochrone-service, isochrone-params, time-field (Zeitfeld:
    │   │                   # H3-Zellen → Sekunden), compute-tasks, compute-client (Worker oder
    │   │                   # Hauptthread), overlap-controller, time-labels;
    │   │                   # isochrone-renderer + overlap-renderer: Ergebnisse → GeoJSON-Features
    │   ├── pois/           # overpass-service, poi-renderer (Features, Popup-Inhalt)
    │   └── population/     # Einwohner in Reichweite: mvt (Vektorkacheln lesen), population
    │                       # (Kacheln laden, Summen je H3-Zelle, im Worker), population-format
    │
    ├── visualization/
    │   └── map-view.js     # Karte: feste Quellen (Isochronen, Analyse, POIs), Tooltip, Startpunkt-
    │                       # Marker, Grundkarte, Gelände, Overlays (ÖPNV, Einwohner-PMTiles)
    │
    ├── ui/
    │   ├── saved-isochrones-list.js  # Liste „Gespeicherte Startpunkte“, Edit-Modal, Farbwahl
    │   ├── config-setup-handlers.js  # Profil-Buttons, ÖPNV-Panel
    │   ├── context-menu.js           # Rechtsklick: Isochrone, OSM-Abfrage, POI-Suche
    │   └── map-layer-controls.js     # Grundkarte, Gelände, Overlays
    │
    ├── utils/
    │   ├── async-helpers.js # Async-Utilities
    │   └── geocoder.js      # Adresssuche
    │
    └── workers/
        └── compute-worker.js # alle Berechnungen im Web Worker (Modul-Worker)
```

## Technologie-Stack

- **MapLibre GL JS**: Karte; wenige feste GeoJSON-Quellen, Stil über Feature-Properties, Hover über `feature-state`
- **H3 (h3-js)**: Zeitfeld pro Isochrone, Überlappung, Systemoptimal, ÖPNV-Fußwege, Hex-Darstellung
- **GraphHopper API**: Isochrone-Endpunkt (Fuß/Fahrrad/Auto)
- **Transitous API**: one-to-all Endpunkt für ÖPNV (erreichte Haltestellen + 15 Min. Fußweg, im Worker zum Zeitfeld)
- **Overpass API**: POI-Abfragen (Cafés, Restaurants, Bars/Kneipen)
- **Vanilla JavaScript** (ES-Module), gebündelt mit **Vite**; kein Framework
- **Vitest** + **ESLint**: Tests und Lint, in GitHub Actions
- **Event-Bus**: Lose Kopplung (z. B. `ISOCHRONE_CALCULATED`, `ISOCHRONE_CALCULATING`)

## Konfiguration

Wichtige Einträge in `src/core/config.js`:

```javascript
export const CONFIG = {
  GH_ISOCHRONE_URL: "https://ghroute.vizsim.de/isochrone",  // GraphHopper Isochrone-API
  TRANSITOUS_ONE_TO_ALL_URL: "https://api.transitous.org/api/v1/one-to-all", // ÖPNV one-to-all (direkt)
  TRANSIT_PROFILE_ENABLED: true,      // ÖPNV-Profil global an/aus
  TRANSIT_PROFILE_AUTO_DISABLE_ON_GITHUB_PAGES: false, // auf *.github.io automatisch aus (optional)
  ISOCHRONE_TIME_LIMIT: 1500,       // Sekunden (wird aus UI abgeleitet)
  ISOCHRONE_BUCKET_SIZE_MIN: 5,     // 5, 10 oder 20 Minuten
  PROFILE: "bike",                  // "foot" | "bike" | "car" | "transit"
  REMEMBER_ISOCHRONE_STARTS: false, // Startpunkte merken
  OPTIMIZATION_MODE: "none",       // "none" | "overlap" | "system_optimal" | "catchments"
  ISOCHRONE_HEX_SNAP: true,         // GraphHopper als Hex-Raster zeichnen (ÖPNV immer)
  ISOCHRONE_HEX_CELL_SIZE_M: 250,   // Zellgröße: 100 / 250 / 500 / 1000 m
  ISOCHRONE_HEX_MAX_CELLS_PER_BUCKET: 12000, // darüber automatisch gröberes Raster
  OVERPASS_SERVERS: [ "https://overpass-api.de/api/", ... ], // Fallback-Liste (je Server 15 s)
  OVERLAY_OPNV_CORS_PROXY: "https://…/?url=", // ÖPNV-Kacheln (pt.facilmap.org) über diesen Proxy
  POPULATION_PMTILES_URL: "https://…/zensus.pmtiles", // Einwohner-Overlay und -Zählung; Zoombereich aus dem Archiv
  POPULATION_COUNT: false,          // Einwohner in Reichweite zählen (Schalter im Panel)
  MAP_CENTER: [52.6858, 14.10078],
  MAP_ZOOM: 13,
  // …
};
```


## Lizenz

Dieses Projekt steht unter der GNU Affero General Public License v3.0 (AGPL-3.0). Siehe [LICENSE](LICENSE).

