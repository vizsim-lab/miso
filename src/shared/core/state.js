// ==== State-Management ====
export const State = {
  // Map & Layer
  map: null,
  layerGroup: null,

  // Isochronen
  lastTarget: null, // [lat, lng] des zuletzt gewählten Startpunkts
  currentTargetMarker: null, // Startpunkt-Marker im Einzelmodus
  isochronePolygonLayers: [], // Gezeichnete Isochronen-Layer
  // Isochrone: { center, polygons (zum Zeichnen), field (Zeitfeld, H3), source (GraphHopper-Buckets
  // bzw. ÖPNV-Haltestellen), time_limit, buckets, profile }
  lastIsochroneResult: null, // Einzelmodus
  savedIsochrones: [], // „Startpunkte merken“: [{ id, color, visible, ...Isochrone }, ...]
  savedIsochroneMarkers: [], // Marker für jeden gespeicherten Startpunkt
  nextIsochroneId: 1,
  selectedIsochroneStartKey: null, // 'current' | number (Index) | null = keiner ausgewählt (Klick-Lock)

  // Optimierung (Überlappung / Systemoptimal)
  overlapPolygonLayers: [],
  optimizationSettings: {
    includedIsochroneIds: null, // null = alle sichtbaren einbeziehen
    linkBudgets: true, // ein Zeitbudget für alle
    globalBudgetMin: null, // Minuten; null = ganzes Zeitlimit
    budgetMinByIsochroneId: {} // { [id]: Minuten }
  },

  // POIs
  cafeMarkers: [],
  cafeSearchRadiusCircle: null,
  restaurantMarkers: [],
  restaurantSearchRadiusCircle: null,
  barMarkers: [],
  barSearchRadiusCircle: null,

  // Getter
  getMap() { return this.map; },
  getLayerGroup() { return this.layerGroup; },
  getLastTarget() { return this.lastTarget; },
  getCurrentTargetMarker() { return this.currentTargetMarker; },
  getIsochronePolygonLayers() { return this.isochronePolygonLayers; },
  getLastIsochroneResult() { return this.lastIsochroneResult; },
  getSavedIsochrones() { return this.savedIsochrones; },
  getSavedIsochroneMarkers() { return this.savedIsochroneMarkers; },
  getNextIsochroneId() { return this.nextIsochroneId; },
  getSelectedIsochroneStartKey() { return this.selectedIsochroneStartKey; },
  getOverlapPolygonLayers() { return this.overlapPolygonLayers; },
  getOptimizationSettings() { return this.optimizationSettings; },
  getCafeMarkers() { return this.cafeMarkers; },
  getCafeSearchRadiusCircle() { return this.cafeSearchRadiusCircle; },
  getRestaurantMarkers() { return this.restaurantMarkers; },
  getRestaurantSearchRadiusCircle() { return this.restaurantSearchRadiusCircle; },
  getBarMarkers() { return this.barMarkers; },
  getBarSearchRadiusCircle() { return this.barSearchRadiusCircle; },

  // Setter
  setMap(map) { this.map = map; },
  setLayerGroup(layerGroup) { this.layerGroup = layerGroup; },
  setLastTarget(target) { this.lastTarget = target; },
  setCurrentTargetMarker(marker) { this.currentTargetMarker = marker; },
  setIsochronePolygonLayers(layers) { this.isochronePolygonLayers = layers; },
  setLastIsochroneResult(result) { this.lastIsochroneResult = result; },
  setSavedIsochrones(arr) { this.savedIsochrones = arr; },
  setSavedIsochroneMarkers(markers) { this.savedIsochroneMarkers = markers; },
  incrementNextIsochroneId() { this.nextIsochroneId++; },
  setSelectedIsochroneStartKey(key) { this.selectedIsochroneStartKey = key; },
  setOverlapPolygonLayers(layers) { this.overlapPolygonLayers = layers; },
  setOptimizationSettings(settings) { this.optimizationSettings = settings; },
  setCafeMarkers(markers) { this.cafeMarkers = markers; },
  setCafeSearchRadiusCircle(circle) { this.cafeSearchRadiusCircle = circle; },
  setRestaurantMarkers(markers) { this.restaurantMarkers = markers; },
  setRestaurantSearchRadiusCircle(circle) { this.restaurantSearchRadiusCircle = circle; },
  setBarMarkers(markers) { this.barMarkers = markers; },
  setBarSearchRadiusCircle(circle) { this.barSearchRadiusCircle = circle; },

  // Reset
  resetIsochroneData() {
    this.isochronePolygonLayers = [];
    this.lastIsochroneResult = null;
  },
  clearSavedIsochrones() {
    this.savedIsochrones = [];
    this.savedIsochroneMarkers = [];
    this.selectedIsochroneStartKey = null;
  }
};
