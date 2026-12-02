// ==== POIs → Features für die Karte (Cafés, Restaurants, Bars/Kneipen) ====
// Gezeichnet als Circle-Layer (Größe je Zoomstufe im Layer-Stil), Details im Popup beim Klick.

const POI_STYLE = {
  cafe: { fill: '#d97706', label: 'Café' },
  restaurant: { fill: '#dc2626', label: 'Restaurant' },
  bar: { fill: '#2563eb', label: 'Bar/Kneipe' }
};

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

/** Nur http(s)-Links übernehmen (OSM-Tags sind Freitext). */
function safeUrl(value) {
  const s = String(value || '').trim();
  const withScheme = /^https?:\/\//i.test(s) ? s : (/^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(s) ? `https://${s}` : null);
  if (!withScheme) return null;
  try {
    const u = new URL(withScheme);
    return (u.protocol === 'http:' || u.protocol === 'https:') ? u.href : null;
  } catch (_) {
    return null;
  }
}

export const PoiRenderer = {
  /** Popup-Inhalt aus den OSM-Tags; alle Werte escaped. */
  popupHtml(place) {
    const t = place?.tags || {};
    let html = `<strong>${escapeHtml(place?.name)}</strong>`;
    if (t['addr:street'] && t['addr:housenumber']) html += `<br>${escapeHtml(t['addr:street'])} ${escapeHtml(t['addr:housenumber'])}`;
    if (t['addr:postcode'] && t['addr:city']) html += `<br>${escapeHtml(t['addr:postcode'])} ${escapeHtml(t['addr:city'])}`;
    const website = safeUrl(t.website || t['contact:website']);
    if (website) html += `<br><a href="${escapeHtml(website)}" target="_blank" rel="noopener noreferrer">Website</a>`;
    if (t.phone) html += `<br>Tel: ${escapeHtml(t.phone)}`;
    if (t.opening_hours) html += `<br>Öffnungszeiten: ${escapeHtml(t.opening_hours)}`;
    return html;
  },

  /**
   * @param {{ cafe?:Array, restaurant?:Array, bar?:Array }} poisByType
   * @returns {Object[]} Punkt-Features
   */
  toFeatures(poisByType) {
    const out = [];
    for (const [poiType, places] of Object.entries(poisByType || {})) {
      const style = POI_STYLE[poiType] || POI_STYLE.cafe;
      for (const place of places || []) {
        if (!Number.isFinite(place?.lat) || !Number.isFinite(place?.lng)) continue;
        out.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [place.lng, place.lat] },
          properties: {
            poiType,
            color: style.fill,
            tooltip: `${escapeHtml(place.name)} <span style="color:#666">(${style.label})</span>`,
            popupHtml: this.popupHtml(place)
          }
        });
      }
    }
    return out;
  },

  /** Kreis um den Suchpunkt (Polygon, 64 Ecken). */
  radiusFeature(lat, lng, radiusM, steps = 64) {
    const coords = [];
    const earth = 6371000;
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * Math.PI * 2;
      const dLat = (radiusM * Math.sin(t)) / earth;
      const dLng = (radiusM * Math.cos(t)) / (earth * Math.cos(lat * Math.PI / 180));
      coords.push([lng + (dLng * 180) / Math.PI, lat + (dLat * 180) / Math.PI]);
    }
    return { type: 'Feature', geometry: { type: 'Polygon', coordinates: [coords] }, properties: {} };
  }
};
