// ==== Zeit-Labels für Buckets ====
// Reine Funktion ohne Karte/DOM, damit sie auch im Web Worker läuft.

/**
 * Berechnet die Anzeige-Zeit für einen Bucket (in Minuten).
 * @param {number} bucket - Index 0..buckets-1
 * @param {number} timeLimit - Zeitlimit in Sekunden
 * @param {number} buckets - Anzahl Buckets
 * @returns {string} - z.B. "0–2 min"
 */
export function getTimeBucketLabel(bucket, timeLimit, buckets) {
  const step = timeLimit / buckets;
  const minSec = bucket * step;
  const maxSec = (bucket + 1) * step;
  const minMin = Math.round(minSec / 60);
  const maxMin = Math.round(maxSec / 60);
  return `${minMin}–${maxMin} min`;
}
