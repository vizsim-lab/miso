# Umbauplan miso

Ersetzt `doc/refactoring-empfehlungen.md`, `doc/umsetzungsphasen.md` und `docs/OPEN_TODOS.md`.
Stand: Dezember 2026. Phase 0–5 sind umgesetzt (siehe unten).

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

## Phase 4 – Rendering und State ✅

- `map-view.js` statt Leaflet-Nachbau (`map-renderer.js`, `visualization.js`): vier feste GeoJSON-Quellen
  (Isochronen, Analyse, POIs, Suchradius) mit acht Layern. Farbe, Deckkraft, Reihenfolge (`sortKey`)
  und Tooltip stehen in den Feature-Properties; die Renderer bauen nur noch Features.
  Isochronen und Analyse liegen per `beforeId` unter den Beschriftungen, POIs darüber.
  Ein Tooltip-Popup für alle Flächen (oberste Ebene, innerster Bucket), Umrandung über `feature-state`.
- `App.render()` zeichnet Isochronen und Startpunkte aus dem State – Einzelmodus (Schlüssel `'current'`)
  und „Startpunkte merken“ (Schlüssel = ID) über denselben Weg. Ersetzt die sieben Varianten
  (anhängen, ersetzen, Farbe, Sichtbarkeit, entfernen, alles neu, Einzelmodus). Liste, Bearbeiten,
  Ziehen, Auswahl und Optimierung arbeiten mit IDs statt Indizes. Marker werden nach Schlüssel
  abgeglichen (bleiben beim Neuzeichnen erhalten).
- Analyse: eine Quelle, Ergebnis bleibt stehen, bis das neue da ist (kein Flackern beim Regler).
  Cache-Schlüssel = Identität der Zeitfelder (statt Versionszähler pro Start).
- POIs als Circle-Layer (Größe je Zoom), Klick öffnet ein Popup. Overpass: eine Abfrage
  `nwr[…](around…); out center tags;`, 15 s pro Server, Abbruch bei neuer Suche. Treffer werden
  gesammelt (ohne Dubletten); neu: „Gefundene Orte entfernen“ im Kontextmenü.
- ÖPNV-Overlay: `transformRequest` hängt die pt.facilmap.org-Kachel-URL an den vorhandenen
  Cloudflare-Proxy (`?url=`) – `opnv://`-Protokoll samt Drossel und Kachel-Cache entfällt, eine Änderung
  am Worker war nicht nötig. Ohne eigenen Proxy (corsproxy.io) gibt es keine Drossel mehr.
- Einwohner-PMTiles ohne eigenes `minzoom`/`maxzoom`: der Zoombereich kommt aus dem Archiv, darüber
  vergrößert MapLibre selbst. `console.error`-Filter, `errorOnMissingTile` und `jumpTo`-Trick entfallen.
  Geprüft mit einem Test-Archiv (z10–11) bei z14: Flächen werden gezeichnet, zwei Range-Anfragen.
- Meldungen unten über der Karte (`#toast`) statt `alert()`/Konsole: „Isochrone wird berechnet …“
  (erst nach 300 ms), Serverfehler mit lesbarem Text (GraphHopper-`message` statt rohem JSON),
  POI-Ergebnisse.
- `window`-Brücke ersetzt: `map-layer-controls.js` ruft `MapView` direkt auf und überträgt den
  UI-Zustand einmal bei `MAP_STYLE_READY`. Kontextmenü in eigenem Modul (`ui/context-menu.js`).
- Behoben: Klick auf einen Startpunkt legte zusätzlich einen neuen Startpunkt an und hob die Auswahl
  wieder auf (der Klick lief zur Karte durch; in Chrome nachgestellt).
- Grundkarten-Raster (OSM, Satellit) liegen jetzt unter Isochronen und Beschriftungen. Bei OSM werden
  die Vektor-Beschriftungen ausgeblendet (das Raster hat eigene), beim Satellitenbild bleiben sie
  sichtbar (vorher verdeckt).
- Gemessen in Chrome (SwiftShader, synthetische Antworten), 5 Starts à 60 min / 12 Buckets, Hex 250 m,
  Zeit bis die Karte fertig gezeichnet ist:

  | Schritt | Phase 3 | Phase 4 |
  |---|---|---|
  | 5. Start dazu | 1,2 s | 0,8 s |
  | Überlappung an | 9,4 s | 0,6 s |
  | Zeitbudget-Regler (30 min) | 3,9 s | 0,5 s |
  | Systemoptimal | > 20 s | 0,5 s |
  | Einzugsgebiete | 14,3 s | 0,4 s |
  | Start ausblenden | 10,4 s | 1,2 s |
  | Hex-Zellgröße 500 m | 9,3 s | 0,6 s |
  | Layer / Quellen | wachsen bis 50 / 28 | immer 14 / 10 |

  Die verbleibenden Long Tasks entstehen beim Zeichnen im Software-Renderer: mit ausgeblendeten
  Daten-Layern gibt es keine. JS: 6.210 → 4.564 Zeilen; App-Bundle 115 → 83 KB (32 → 26 KB gzip).
- Nicht umgesetzt: Einzelmodus als Liste mit genau einem Eintrag im State (`lastIsochroneResult` bleibt);
  gezeichnet wird trotzdem über denselben Weg.

## Phase 5 – Teilen und Einwohner ✅

- **Zustand als Link und im Browser** (`permalink.js`): Startpunkte (Ort, Profil, Zeitlimit, Buckets,
  Farbe, sichtbar), Modus, Panel-Werte, Hex-Raster, Optimierung samt globalem Budget und der
  Einwohner-Schalter stehen lesbar im Hash, z. B.
  `#v=1&m=1&p=bike&t=30&b=5&hex=1&cell=250&o=overlap&ob=20&s=52.52,13.38,bike,30,6,ef4444;…`.
  Geschrieben per `replaceState` (keine Verlaufseinträge) und nach `localStorage`; der Ausgangszustand
  erzeugt keinen Hash. Beim Laden hat der Link Vorrang vor dem Browser; die Isochronen werden neu
  abgefragt (3 parallel), danach zoomt die Karte darauf. Ein anderer Link im selben Tab lädt die Seite neu.
  Button „Link kopieren“. Nicht im Link: ÖPNV-Abfahrtszeit, Auswahl/Einzelbudgets der Optimierung.
- **Einwohner in Reichweite**: Schalter im Panel (nur mit `POPULATION_PMTILES_URL`). Der Worker lädt die
  Kacheln der Einwohner-Karte für die Box der Isochrone (feinste Zoomstufe des Archivs, gröber ab
  64 Kacheln), liest sie mit einem kleinen MVT-Leser (`mvt.js`, keine neue Abhängigkeit) und ordnet jede
  Rasterzelle über ihren Mittelpunkt einer H3-Zelle zu; Features aus dem Randpuffer der Nachbarkachel
  zählen nicht doppelt. Summen je Bucket (kumuliert) aus dem Zeitfeld; Überlappung, Systemoptimal und
  Einzugsgebiete bekommen die Einwohner ihrer Zellen. Anzeige gerundet (unter 1.000 auf 10, sonst auf
  100) in Tooltip und Liste, ungerundet im Export. Kacheln und Zellsummen bleiben im Worker gespeichert.
- Geprüft mit einem Test-Archiv (z10–11, Zellen über Kachelgrenzen hinweg): Gesamtsumme exakt, Summen je
  Zeitschwelle innerhalb 1 % der direkten Rechnung aus der Zellliste; im Chrome im Worker, Link → Reload →
  anderer Link, „Link kopieren“. Gegen das echte Zensus-Archiv nicht geprüft (von hier nicht erreichbar).
- Worker 192 → 216 KB (PMTiles-Leser + MVT), App-Bundle 83 → 91 KB.

## Später / optional

- GraphHopper `/spt` (Reisezeit pro Knoten) statt `/isochrone` testen – Antwortgröße vorher messen
  (Server von der Entwicklungsumgebung aus nicht erreichbar).
- MapLibre 5 → 6 (eigener PR): Code-Änderungen klein (benannte Importe, `setWorkerUrl` für Vite,
  Hinweis ohne WebGL2), alle Tests und Chrome-Prüfungen grün, Zeiten gleich bis etwas besser.
  Nachteil: MapLibre lädt seinen Worker jetzt als eigene Datei (557 KB, 159 KB gzip) statt eingebettet –
  insgesamt ~180 KB gzip mehr (273 → 456 KB), parallel geladen und gecacht.
- Einwohner: Zahlen am echten Archiv gegen amtliche Werte stichprobenartig prüfen.
