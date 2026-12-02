// ==== State-Management ====
// Nur Daten – was auf der Karte zu sehen ist, leitet App.render() daraus ab.
export const State = {
  map: null,

  // Isochronen
  lastTarget: null, // [lat, lng] des zuletzt gewählten Startpunkts (Einzelmodus)
  // Isochrone: { center, polygons (zum Zeichnen), field (Zeitfeld, H3), source (GraphHopper-Buckets
  // bzw. ÖPNV-Haltestellen), time_limit, buckets, profile }
  lastIsochroneResult: null, // Einzelmodus
  savedIsochrones: [], // „Startpunkte merken“: [{ id, color, visible, ...Isochrone }, ...]
  nextIsochroneId: 1,
  selectedIsochroneStartKey: null, // 'current' | Isochronen-ID | null = keiner ausgewählt (Klick-Lock)

  // Optimierung (Überlappung / Systemoptimal / Einzugsgebiete)
  optimizationSettings: {
    includedIsochroneIds: null, // null = alle sichtbaren einbeziehen
    linkBudgets: true, // ein Zeitbudget für alle
    globalBudgetMin: null, // Minuten; null = ganzes Zeitlimit
    budgetMinByIsochroneId: {} // { [id]: Minuten }
  },

  // POIs aus Overpass, je Typ: [{ id, lat, lng, name, tags }]
  pois: { cafe: [], restaurant: [], bar: [] },

  // Getter
  getMap() { return this.map; },
  getLastTarget() { return this.lastTarget; },
  getLastIsochroneResult() { return this.lastIsochroneResult; },
  getSavedIsochrones() { return this.savedIsochrones; },
  getSavedIsochrone(id) { return this.savedIsochrones.find(it => it.id === id) || null; },
  getNextIsochroneId() { return this.nextIsochroneId; },
  getSelectedIsochroneStartKey() { return this.selectedIsochroneStartKey; },
  getOptimizationSettings() { return this.optimizationSettings; },
  getPois() { return this.pois; },

  // Setter
  setMap(map) { this.map = map; },
  setLastTarget(target) { this.lastTarget = target; },
  setLastIsochroneResult(result) { this.lastIsochroneResult = result; },
  setSavedIsochrones(arr) { this.savedIsochrones = arr; },
  incrementNextIsochroneId() { this.nextIsochroneId++; },
  setSelectedIsochroneStartKey(key) { this.selectedIsochroneStartKey = key; },
  setOptimizationSettings(settings) { this.optimizationSettings = settings; },
  setPois(pois) { this.pois = pois; },

  clearSavedIsochrones() {
    this.savedIsochrones = [];
    this.selectedIsochroneStartKey = null;
  }
};
