# Umbauplan miso

Ersetzt `doc/refactoring-empfehlungen.md`, `doc/umsetzungsphasen.md` und `docs/OPEN_TODOS.md`.
Stand: Dezember 2026. Phase 0 und 1 sind umgesetzt (siehe unten), Phase 2–4 sind offen.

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

## Phase 2 – Module und Build (offen, klein bis mittel)

- Vite, ES-Module (`import`/`export`) statt globaler Objekte, Worker als Modul.
- Abhängigkeiten über npm (MapLibre, h3-js, pmtiles, flatpickr), Lockfile committen
  (steht aktuell in `.gitignore`).
- ESLint (`no-undef`, `no-unused-vars`), Vitest für die Rechenfunktionen, GitHub Action für Pages.
- Optional: Konfiguration in `config.defaults.js` + lokale Überschreibung.

## Phase 3 – H3-Zeitfeld im Worker (offen, mittel, größter Gewinn)

- GraphHopper: Bucket-Polygone einmal im Worker auf H3-Zellen umrechnen → Zelle → Sekunden
  (Obergrenze des kleinsten Buckets). Sekunden statt Bucket-Index: Starts mit verschiedener
  Bucket-Größe werden vergleichbar (die Einschränkung aus Phase 1 entfällt).
- ÖPNV: Haltestellen direkt ins Zeitfeld schreiben (`gridDisk` + Fußweg), statt Kreise zu puffern
  und zu vereinigen.
- Überlappung, Systemoptimal und echte Einzugsgebiete als Zellen-Operationen.
- Budget-Regler in Minuten ohne neue Abfrage; „Mehr Buckets (+1)“ wird überflüssig.
- Turf entfernen (605 KB, heute in Seite und Worker geladen). Hex-Snapping wird reine Darstellungsoption.
- Transitous nach Schema lesen: `all[].place`, `duration` in Minuten (MOTIS-Quellcode),
  `k` = Anzahl Verbindungen. JSON-Durchsuchen, Einheiten-Heuristik und URL-Kandidatenschleife entfallen;
  `transitModes` weglassen (Default = alle).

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

## Später / optional

- Einwohner in Reichweite pro Bucket (mit dem Zeitfeld fast gratis).
- Startpunkte in URL/localStorage (teilbar, überleben Reload).
- GraphHopper `/spt` (Reisezeit pro Knoten) statt `/isochrone` testen – Antwortgröße vorher messen.
- MapLibre 5 → 6 separat prüfen.
