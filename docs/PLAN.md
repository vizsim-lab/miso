# Umbauplan miso

Ersetzt `doc/refactoring-empfehlungen.md`, `doc/umsetzungsphasen.md` und `docs/OPEN_TODOS.md`.
Stand: Dezember 2026. Phase 0–3 sind umgesetzt (siehe unten), Phase 4 ist offen.

## Leitidee

1. **Reisezeit pro H3-Zelle als Kern, nicht Polygone.** Jede Isochrone wird zu „Zelle → Sekunden“.
   Überlappung = alle Zeiten ≤ T, Systemoptimal = kleinste Summe, Einzugsgebiet = kleinste Zeit gewinnt.
   Polygone nur noch zum Zeichnen.
2. **Alles Rechnen im Worker.** Main-Thread: Oberfläche, Karte, Abfragen.
3. **MapLibre nativ:** wenige feste Sources, Styling über Feature-Properties, `setData()` statt
   einer eigenen Source mit zwei Layern pro Polygon.
4. **Ein State-Objekt + `render()`.** CONFIG bleibt reine Konfiguration. Einzelmodus = Liste mit
   genau einem Eintrag, dann gibt es nur einen Codepfad. IDs statt Indizes.
5. **ES-Module, Vite, npm mit Lockfile** statt Script-Tags in fester Reihenfolge.

## Messungen (Ausgangslage)

Synthetische Daten, Node, echter Code aus dem Repo:

| Was | Heute | Mit H3-Zeitfeld |
|---|---|---|
| ÖPNV-Isochrone (30 min, 6 Buckets, ~1.200 Haltestellen) | 8,4 s im Main-Thread (Turf 7: 10,9 s) | 47 ms (Res 9) / 225 ms (Res 10) |
| Hex-Snapping pro Isochrone (Main-Thread) | ~100 ms (250 m) / ~530 ms (100 m) | entfällt bzw. im Worker |
| Systemoptimal ohne Hex-Snapping, 3 Starts | 1,4 s, wächst exponentiell mit der Zahl der Starts | 9 ms |
| Überlappung, 3 Starts | 41 ms (Turf) | 4 ms (Zellmengen) |
| Systemoptimal zeichnen, 3 Starts | 42 Sources, 84 Layer, 132 Maus-Handler; jeder Regler-Schritt baut alles neu | 1 Source, 2 Layer |

## Phase 0 – Ballast abwerfen ✅

- Routing-Erbe entfernt (Routen, Zielpunkte, Histogramm, Colormaps, Aggregation, Verteilungen,
  Population-Sampling, Routen-Warnung) und `saved-isochrone-controller.js` (nie geladen).
- JavaScript: 11.669 → ~6.450 Zeilen (nach Phase 0), 39 → 22 Dateien. `pbf.js` entfernt, ~380 Zeilen CSS weniger.

## Phase 1 – Bugs ✅

- Einzelmodus: Startmarker verschwand nach jeder Berechnung.
- Schnelle Klicks: ältere Antwort konnte die neuere überschreiben (jetzt AbortController + Request-ID).
- Bucket-Größe 20 min wurde ignoriert bzw. im Dialog still zu 10 min.
- Gespeicherten Start verschieben nahm Profil/Zeit aus dem Panel statt aus dem Eintrag.
- Überlappung/Systemoptimal mit unterschiedlichen Bucket-Größen lieferten falsche Flächen (jetzt Hinweis).
- Löcher in Überlappungs-/Systemoptimal-Flächen wurden zugemalt.
- „Systemoptimal (Einzugsgebiete)“ beschrieb etwas anderes, als berechnet wird (Text korrigiert).
- ÖPNV: zu kurzer Nachweg nach schneller Fahrt; Fußweg-Bereich um den Start fehlte.

## Phase 2 – Module und Build ✅

- Vite 8, ES-Module statt globaler Objekte und 27 Script-Tags; Einstieg `src/main.js`.
  `dev-server.mjs` ersetzt durch den Vite-Dev-Server (gleicher Transitous-Proxy).
- Abhängigkeiten über npm mit Lockfile, exakt gepinnt. MapLibre 5.18.0 → 5.24.1
  (Sicherheits-Fix GHSA-jrc7-96c5-q579 im Attribution-Sanitizer, gleiche Hauptversion).
- Rechnen und Zeichnen getrennt: `overlap-compute.js` (rein, läuft im Worker) und
  `overlap-renderer.js` (Karte); `time-labels.js` für Bucket-Beschriftungen.
- Worker als Modul-Worker, erst beim ersten Überlappungs-/Systemoptimal-Auftrag geladen. Lädt er nicht
  oder stürzt ab, rechnet der Hauptthread und es wird kein neuer Worker versucht (vorher hingen
  spätere Aufträge an einem toten Worker).
- 49 `typeof X !== 'undefined'`-Prüfungen auf Module/Bibliotheken entfernt (mit Imports immer wahr).
- ESLint (`recommended`), Vitest: 42 Tests (Rechenfunktionen, Transitous-Helfer, Hex-Raster,
  App-Durchlauf in jsdom mit MapLibre-Stub). GitHub Actions: CI (Lint, Tests, Build) und Pages-Deploy
  (nur in öffentlichen Repos; Pages-Quelle muss „GitHub Actions“ sein).
- Seite lädt 1,76 MB JS (464 KB gzip) in 4 Dateien vom eigenen Host statt 2,09 MB (558 KB gzip)
  in 27 Dateien von drei Hosts. Worker: 216 KB (68 KB gzip), nur bei Bedarf.
- Nicht umgesetzt: `config.defaults.js` + lokale Überschreibung (weiter optional).

## Phase 3 – H3-Zeitfeld im Worker ✅

- `time-field.js`: Jede Isochrone wird zu „Zelle → Sekunden“ (Obergrenze bis zur Zellmitte).
  GraphHopper: kleinster Bucket, in dem die Zellmitte liegt – mit eigenem Polyfill (Kanten nach
  Breitenstreifen indiziert), weil `h3.polygonToCells` bei Polygonen mit Tausenden Punkten Sekunden
  braucht. ÖPNV: von jeder Haltestelle `gridDisk` + Fußweg (nach Fahrt max. 15 min, ohne Fahrt 15 min ab
  Start); die Zelle einer Haltestelle zählt immer. Mehr als `ISOCHRONE_HEX_MAX_CELLS_PER_BUCKET` Zellen →
  automatisch gröber.
- Überlappung (langsamster Start ≤ Schwelle), Systemoptimal (Bucket-Kombination, Summe der
  Bucket-Mitten) und neu **Einzugsgebiete** (schnellster Start, Gleichstand grau) als Zellen-Operationen.
  Felder verschiedener Auflösung werden auf die gröbere umgerechnet.
- Alles Rechnen im Worker (`compute-worker.js`, startet mit der ersten Anfrage); fällt er aus, rechnet
  der Hauptthread (`compute-tasks.js` wird dann nachgeladen).
- Zeitbudgets in Minuten statt Bucket-Index; Starts mit verschiedener Bucket-Größe sind vergleichbar,
  der Hinweis „Unterschiedliche Bucket-Größen“ entfällt.
- „Mehr Buckets (+1)“ bleibt (anders als geplant): Über das abgefragte Zeitlimit hinaus geht es nur mit
  neuer Abfrage. Jeder Start bekommt einen Bucket seiner eigenen Größe dazu.
- Hex-Raster ist reine Darstellung: Umschalten und Zellgröße wirken sofort auf alle Isochronen, ohne
  neue Abfrage (Quelle – GraphHopper-Buckets bzw. Haltestellen – wird pro Isochrone gespeichert).
- Turf entfernt (Flächen über `geo.js`). Transitous nach Schema: eine URL, `all[].place`,
  `duration` in Minuten, `k`; ohne JSON-Durchsuchen, Einheiten-Heuristik, URL-Schleife und `transitModes`.
- Gemessen in Chrome (synthetische Daten, Antworten sofort): ÖPNV 30 min / 1.200 Haltestellen
  5,9 s → 0,35 s, Auto 60 min (12 Buckets, Hex) 3,8 s → 0,5 s, Systemoptimal 3 Starts ohne Hex
  1,5 s → 0,07 s. Hauptthread vorher bis 5,8 s blockiert, jetzt keine Long Tasks.
  Startseite lädt 1,21 MB JS (327 KB gzip) statt 1,76 MB; Worker 191 KB.

## Phase 4 – Rendering und State (offen, mittel)

- Feste Sources für Isochronen, Analyse und POIs; Farbe/Bucket als Properties; Hover über
  `feature-state`; ein wiederverwendetes Popup; Layer per `beforeId` unter die Beschriftung.
- Leaflet-Nachbau in `map-renderer.js` (MLLayerGroup/MLMarker/MLGeoLayer) und die sechs fast gleichen
  „Neu zeichnen“-Varianten in `app.js` durch ein `render(state)` ersetzen. IDs statt Indizes.
- POIs als Circle-Layer mit zoomabhängiger Größe statt DOM-Marker. Overpass mit
  `nwr[…](around…); out center tags;` (kein Zusammensetzen von Wegen/Relationen), Timeout + Abbruch.
- ÖPNV-Overlay: Cloudflare-Worker reicht `/{z}/{x}/{y}.png` direkt durch → `opnv://`-Protokoll entfällt.
- Einwohner-PMTiles mit Archiv-maxzoom → MapLibre overzoomt selbst; `console.error`-Filter und
  `jumpTo`-Trick entfallen.
- Meldungen sichtbar machen (heute nur Konsole bzw. `alert()`).
- `window`-Brücke zwischen `map-layer-controls.js` und `map-renderer.js` (`window._applyMapLayerState`,
  `_applyTerrainFromCheckbox`, `_setOverlayVisibility`, `_ensureBasemapOverlayLayers`) durch Imports ersetzen.
- `MLGeoLayer` wartet per `isStyleLoaded()`-Retry (60 ms) – viele Flächen erscheinen nacheinander;
  entfällt mit festen Sources.

## Später / optional

- Einwohner in Reichweite pro Bucket (mit dem Zeitfeld fast gratis).
- Overlap/Systemoptimal als Zellen zeichnen (eine Source, Farbe per Property) statt vieler Polygone – Teil von Phase 4.
- Startpunkte in URL/localStorage (teilbar, überleben Reload).
- GraphHopper `/spt` (Reisezeit pro Knoten) statt `/isochrone` testen – Antwortgröße vorher messen.
- MapLibre 5 → 6 separat prüfen.
