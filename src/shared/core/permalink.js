// ==== Zustand als Link (URL-Hash) und im Browser (localStorage) ====
// Gespeichert werden nur Eingaben (Startpunkte mit Profil, Zeitlimit, Buckets, Farbe, Sichtbarkeit sowie
// Panel- und Optimierungs-Einstellungen); die Isochronen werden beim Laden neu abgefragt.
//
// Format (Hash, ohne Prozent-Kodierung lesbar):
//   v=1&m=1&p=bike&t=30&b=5&hex=1&cell=250&o=overlap&ob=20&s=52.52,13.4,bike,30,6,3388ff;52.5,13.43,foot,20,4,ef4444,0
//   m = „Startpunkte merken“, p/t/b = Panel (Profil, Zeitlimit min, Bucket-Größe min), hex/cell = Hex-Raster,
//   o/ob = Optimierung und Zeitbudget (min), pop=1 = Einwohner zählen,
//   s = Startpunkte: lat,lng,Profil,Minuten,Buckets[,Farbe[,0 = ausgeblendet]]

export const STORAGE_KEY = 'miso:state';
export const MAX_STARTS = 30;

const VERSION = '1';
const PROFILE_RE = /^[a-z][a-z0-9_]{1,23}$/;
const COLOR_RE = /^[0-9a-f]{6}$/i;
const OPT_MODES = ['none', 'overlap', 'system_optimal', 'catchments'];
const CELL_SIZES = [100, 250, 500, 1000];

const coord = (v) => String(Number(Number(v).toFixed(5)));
const intIn = (v, min, max) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
};

function encodeStart(s) {
  const parts = [coord(s.lat), coord(s.lng), s.profile, Math.round(s.timeMin), Math.round(s.buckets)];
  const color = String(s.color || '').replace(/^#/, '').toLowerCase();
  if (color || s.visible === false) parts.push(COLOR_RE.test(color) ? color : '');
  if (s.visible === false) parts.push('0');
  return parts.join(',');
}

function decodeStart(text) {
  const [lat, lng, profile, timeMin, buckets, color = '', flag = ''] = String(text).split(',');
  const s = {
    lat: Number(lat),
    lng: Number(lng),
    profile: PROFILE_RE.test(profile || '') ? profile : null,
    timeMin: intIn(timeMin, 1, 180),
    buckets: intIn(buckets, 1, 60),
    color: COLOR_RE.test(color) ? `#${color.toLowerCase()}` : null,
    visible: flag !== '0'
  };
  const ok = Number.isFinite(s.lat) && Math.abs(s.lat) <= 90 && Number.isFinite(s.lng) && Math.abs(s.lng) <= 180
    && lat !== '' && lng !== '' && s.profile && s.timeMin && s.buckets;
  return ok ? s : null;
}

export const Permalink = {
  /**
   * @param {{ remember:boolean, profile:string, timeMin:number, bucketMin:number, hex:boolean, cellM:number,
   *   optMode:string, optBudgetMin:number|null, starts:Array }} snap
   * @returns {string} Hash ohne „#“
   */
  encode(snap) {
    const params = [['v', VERSION]];
    if (snap.remember) params.push(['m', '1']);
    params.push(['p', snap.profile], ['t', Math.round(snap.timeMin)], ['b', Math.round(snap.bucketMin)],
      ['hex', snap.hex ? '1' : '0'], ['cell', Math.round(snap.cellM)]);
    if (snap.optMode && snap.optMode !== 'none') {
      params.push(['o', snap.optMode]);
      if (snap.optBudgetMin != null) params.push(['ob', Math.round(snap.optBudgetMin)]);
    }
    if (snap.population) params.push(['pop', '1']);
    const starts = (snap.starts || []).slice(0, MAX_STARTS).map(encodeStart);
    if (starts.length) params.push(['s', starts.join(';')]);
    return params.map(([k, v]) => `${k}=${v}`).join('&');
  },

  /**
   * Liest einen Hash (mit oder ohne „#“). Ungültige Einzelwerte fallen auf null/Standard zurück,
   * ungültige Startpunkte werden übersprungen. Ohne „v=1“ → null.
   */
  decode(text) {
    const params = new URLSearchParams(String(text || '').replace(/^#/, ''));
    if (params.get('v') !== VERSION) return null;
    const optMode = OPT_MODES.includes(params.get('o')) ? params.get('o') : 'none';
    const cell = intIn(params.get('cell'), 1, 10000);
    return {
      remember: params.get('m') === '1',
      profile: PROFILE_RE.test(params.get('p') || '') ? params.get('p') : null,
      timeMin: intIn(params.get('t'), 1, 180),
      bucketMin: intIn(params.get('b'), 1, 60),
      hex: params.has('hex') ? params.get('hex') !== '0' : null,
      cellM: CELL_SIZES.includes(cell) ? cell : null,
      optMode,
      optBudgetMin: optMode !== 'none' ? intIn(params.get('ob'), 1, 180) : null,
      population: params.get('pop') === '1',
      starts: (params.get('s') || '').split(';').filter(Boolean).slice(0, MAX_STARTS).map(decodeStart).filter(Boolean)
    };
  },

  /** Gespeicherten Zustand finden: erst der Link, dann der Browser-Speicher. */
  read({ hash = '', storage = null } = {}) {
    const fromLink = this.decode(hash);
    if (fromLink) return { snapshot: fromLink, source: 'link' };
    let stored = null;
    try { stored = storage?.getItem(STORAGE_KEY) ?? null; } catch (_) { /* Speicher gesperrt */ }
    const fromStorage = stored ? this.decode(stored) : null;
    return fromStorage ? { snapshot: fromStorage, source: 'storage' } : null;
  },

  /** Zustand in Link und Browser-Speicher schreiben; leer = beides entfernen. */
  write(encoded, { location: loc = globalThis.location, history: hist = globalThis.history, storage = null } = {}) {
    try {
      if (encoded) storage?.setItem(STORAGE_KEY, encoded);
      else storage?.removeItem(STORAGE_KEY);
    } catch (_) { /* Speicher voll oder gesperrt */ }
    if (!loc || !hist) return;
    const base = loc.pathname + loc.search;
    const next = encoded ? `${base}#${encoded}` : base;
    if (next !== base + loc.hash) hist.replaceState(hist.state, '', next);
  }
};
