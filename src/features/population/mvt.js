// ==== Minimaler Leser für Mapbox Vector Tiles (MVT, Spec 2.1) ====
// Liest aus einer Ebene nur, was für Einwohnerzahlen nötig ist: pro Fläche (oder Punkt) den Mittelpunkt
// der Umgebungsbox des ersten Rings und den Zahlenwert einer Eigenschaft.

const decoder = new TextDecoder();

class Pbf {
  constructor(bytes, start = 0, end = bytes.length) {
    this.buf = bytes;
    this.pos = start;
    this.end = end;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  varint() {
    let result = 0;
    let factor = 1;
    let b;
    do {
      if (this.pos >= this.end) throw new Error('MVT: Varint über das Ende hinaus');
      b = this.buf[this.pos++];
      result += (b & 0x7f) * factor;
      factor *= 128;
    } while (b & 0x80);
    return result;
  }

  zigzag() {
    const n = this.varint();
    return n % 2 === 1 ? -(n + 1) / 2 : n / 2;
  }

  string() {
    const len = this.varint();
    const s = decoder.decode(this.buf.subarray(this.pos, this.pos + len));
    this.pos += len;
    return s;
  }

  /** Bereich einer eingebetteten Nachricht bzw. eines gepackten Felds. */
  range() {
    const len = this.varint();
    const r = [this.pos, this.pos + len];
    this.pos += len;
    return r;
  }

  skip(wireType) {
    if (wireType === 0) this.varint();
    else if (wireType === 1) this.pos += 8;
    else if (wireType === 2) this.pos += this.varint();
    else if (wireType === 5) this.pos += 4;
    else throw new Error(`MVT: unbekannter Wire-Typ ${wireType}`);
  }
}

/** Value-Nachricht → Zahl (Text wird umgewandelt); NaN, wenn es keine Zahl ist. */
function readValue(bytes, [start, end]) {
  const p = new Pbf(bytes, start, end);
  let value = NaN;
  while (p.pos < end) {
    const tag = p.varint();
    const field = tag >> 3;
    if (field === 1) value = Number(p.string());
    else if (field === 2) { value = p.view.getFloat32(p.pos, true); p.pos += 4; }
    else if (field === 3) { value = p.view.getFloat64(p.pos, true); p.pos += 8; }
    else if (field === 4 || field === 5) value = p.varint();
    else if (field === 6) value = p.zigzag();
    else if (field === 7) value = p.varint() ? 1 : 0;
    else p.skip(tag & 7);
  }
  return value;
}

/** Mittelpunkt der Box um den ersten Ring (Fläche) bzw. den ersten Punkt; Kachelkoordinaten. */
function firstRingCenter(bytes, [start, end]) {
  const p = new Pbf(bytes, start, end);
  let x = 0;
  let y = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  while (p.pos < end) {
    const cmd = p.varint();
    const id = cmd & 7;
    const count = cmd >> 3;
    if (id === 7) break; // ClosePath: erster Ring fertig
    if (id !== 1 && id !== 2) return null;
    if (id === 1 && minX !== Infinity) break; // nächster Teil beginnt
    for (let i = 0; i < count; i++) {
      x += p.zigzag();
      y += p.zigzag();
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return minX === Infinity ? null : [(minX + maxX) / 2, (minY + maxY) / 2];
}

/**
 * Mittelpunkte und Werte aller Features einer Ebene.
 * @param {Uint8Array} bytes - unkomprimierte Kachel
 * @param {{ layer: string, property: string }} opts
 * @returns {{ extent: number, xs: number[], ys: number[], values: number[] }|null} null, wenn es die Ebene nicht gibt
 */
export function readCenters(bytes, { layer, property }) {
  const tile = new Pbf(bytes);
  while (tile.pos < tile.end) {
    const tag = tile.varint();
    if (tag >> 3 !== 3 || (tag & 7) !== 2) { tile.skip(tag & 7); continue; }
    const [ls, le] = tile.range();
    const l = new Pbf(bytes, ls, le);
    let name = null;
    let extent = 4096;
    const keys = [];
    const values = [];
    const features = [];
    while (l.pos < le) {
      const t = l.varint();
      const field = t >> 3;
      if (field === 1) name = l.string();
      else if (field === 2) features.push(l.range());
      else if (field === 3) keys.push(l.string());
      else if (field === 4) values.push(l.range());
      else if (field === 5) extent = l.varint();
      else l.skip(t & 7);
    }
    if (name !== layer) continue;
    const keyIndex = keys.indexOf(property);
    const out = { extent, xs: [], ys: [], values: [] };
    if (keyIndex < 0) return out;
    const valueCache = new Map();
    for (const [fs, fe] of features) {
      const f = new Pbf(bytes, fs, fe);
      let geometry = null;
      let value = NaN;
      while (f.pos < fe) {
        const t = f.varint();
        const field = t >> 3;
        if (field === 2) {
          const [ts, te] = f.range();
          const tags = new Pbf(bytes, ts, te);
          while (tags.pos < te) {
            const k = tags.varint();
            const v = tags.varint();
            if (k === keyIndex && values[v]) {
              if (!valueCache.has(v)) valueCache.set(v, readValue(bytes, values[v]));
              value = valueCache.get(v);
            }
          }
        } else if (field === 4) {
          geometry = f.range();
        } else {
          f.skip(t & 7);
        }
      }
      const center = geometry && Number.isFinite(value) ? firstRingCenter(bytes, geometry) : null;
      if (!center) continue;
      out.xs.push(center[0]);
      out.ys.push(center[1]);
      out.values.push(value);
    }
    return out;
  }
  return null;
}
