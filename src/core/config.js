// ==== Konfiguration ====
export const CONFIG = {
  DEFAULT_ISOCHRONE_COLOR: '#3388ff', // Standardfarbe Isochrone/Catchment (in JS referenzieren; CSS/HTML ggf. manuell abgleichen)
  // Overpass API: Reihenfolge = Fallback bei Fehlern (erster nicht erreichbar → nächster)
  OVERPASS_SERVERS: [
    "https://overpass-api.de/api/",
    "https://overpass.kumi.systems/api/",
    "https://maps.mail.ru/osm/tools/overpass/api/",
    "https://overpass.openstreetmap.ru/api/"
  ],
  GH_ISOCHRONE_URL: "https://ghroute.vizsim.de/isochrone",
  TRANSITOUS_ONE_TO_ALL_URL: "https://api.transitous.org/api/v1/one-to-all",
  TRANSITOUS_WALK_SPEED_MPS: 1.4, // Gehgeschwindigkeit für den Fußweg ab Haltestelle (m/s)
  TRANSITOUS_MAX_PRE_POST_WALK_SEC: 900, // Fußweg vor/nach der Fahrt max. 15 Min. (Sekunden); geht auch als maxPreTransitTime an Transitous
  TRANSITOUS_MAX_TRANSFERS: 14,
  // ÖPNV-Profil ein-/ausschalten (z. B. für statisches Hosting wie GitHub Pages)
  TRANSIT_PROFILE_ENABLED: true,
  // Optionaler Guard: auf *.github.io standardmäßig ausblenden/deaktivieren
  TRANSIT_PROFILE_AUTO_DISABLE_ON_GITHUB_PAGES: false,
  ISOCHRONE_TIME_LIMIT: 1500, // Sekunden (wird aus Zeitlimit Min. abgeleitet)
  ISOCHRONE_BUCKET_SIZE_MIN: 5, // Bucket-Größe in Minuten (z. B. 5 → 0–5, 5–10, …); Zeitlimit nur in diesem Schritt wählbar
  ISOCHRONE_BUCKETS: 0, // wird berechnet: Zeitlimit / Bucket-Größe
  // Jede Isochrone wird zum Zeitfeld auf einem H3-Hex-Raster (Grundlage für Überlappung/Systemoptimal).
  ISOCHRONE_HEX_SNAP: true, // GraphHopper-Isochronen als Hex-Raster zeichnen (ÖPNV immer)
  ISOCHRONE_HEX_CELL_SIZE_M: 250, // Zellgröße (Detailgrad): 100/250/500/1000
  ISOCHRONE_HEX_MAX_CELLS_PER_BUCKET: 12000, // mehr Zellen → automatisch gröberes Raster
  PROFILE: "bike", // anpassen (z.B. "foot", "bike", "cargo_bike"...)
  MAP_CENTER: [52.6858, 14.10078], // [lat, lon]
  MAP_ZOOM: 13,
  REMEMBER_ISOCHRONE_STARTS: false, // Startpunkte (Isochronen) merken
  // Optimierung: 'none' | 'overlap' (von allen in gleicher Zeit) | 'system_optimal' (geringste Summe der Reisezeiten)
  // | 'catchments' (jede Fläche gehört dem schnellsten Start)
  OPTIMIZATION_MODE: 'none',
  // Einwohner (PMTiles): Overlay „Einwohner“
  POPULATION_PMTILES_URL: "https://tiles.vizsim.de/file/unfallkarte-data/Zensus2022_100m_poly_GER_wPLZ_wRS_ew_10.pmtiles", // leer = deaktiviert

  POPULATION_PROPERTY: "Einwohner", // Attributname für Einwohnerzahl im PMTiles-Layer
  POPULATION_LAYER_NAME: "rasters-polys", // Layer-Name im PMTiles (leer = erster Layer mit Features)
  POPULATION_LAYER_VISIBLE: false, // Overlay beim Start an (wenn true); sonst nur Overlay-Kachel „Einwohner“
  POPULATION_COUNT: false, // Einwohner in Reichweite zählen (Schalter im Panel; lädt Kacheln aus POPULATION_PMTILES_URL)

  // Overlay ÖPNV (Raster). pt.facilmap.org sendet keine CORS-Header.
  // OVERLAY_OPNV_TILE_URL: Leer = Tiles über CORS-Proxy (rate-limitiert). Sonst direkte/Proxy-URL mit {z}/{x}/{y}.
  OVERLAY_OPNV_TILE_URL: "",
  // Optional: eigener CORS-Proxy (wird nur genutzt wenn OVERLAY_OPNV_TILE_URL leer ist). Format: "https://proxy.de/?url=" – es wird encodeURIComponent(Tile-URL) angehängt. Leer = corsproxy.io (stark rate-limitiert).
  OVERLAY_OPNV_CORS_PROXY: "https://miso-cors-proxy.sims-com.workers.dev/?url="
};

/**
 * Prüft ob der "Startpunkte merken" Modus für Isochronen aktiv ist
 * @returns {boolean}
 */
export function isRememberIsochroneStarts() {
  return CONFIG.REMEMBER_ISOCHRONE_STARTS === true;
}

/**
 * Prüft, ob die App auf GitHub Pages läuft.
 * @returns {boolean}
 */
function isGitHubPagesHost() {
  const host = (typeof window !== 'undefined' && window.location && window.location.hostname)
    ? window.location.hostname
    : '';
  return /\.github\.io$/i.test(host);
}

/**
 * Prüft, ob das ÖPNV-Profil (Transitous) aktiv sein soll.
 * @returns {boolean}
 */
export function isTransitProfileEnabled() {
  if (CONFIG.TRANSIT_PROFILE_ENABLED === false) return false;
  if (CONFIG.TRANSIT_PROFILE_AUTO_DISABLE_ON_GITHUB_PAGES === true && isGitHubPagesHost()) return false;
  return true;
}
