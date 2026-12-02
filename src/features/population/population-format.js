// ==== Einwohnerzahlen anzeigen ====
// Gerundet, weil die Zuordnung Rasterzelle → Hex-Zelle am Rand ungenau ist: unter 1.000 auf 10, sonst auf 100.

export function roundPopulation(n) {
  if (!Number.isFinite(n)) return null;
  return n < 1000 ? Math.round(n / 10) * 10 : Math.round(n / 100) * 100;
}

/** z. B. „≈ 12.300“; leer, wenn keine Zahl. */
export function formatPopulation(n) {
  const r = roundPopulation(n);
  return r == null ? '' : `≈ ${r.toLocaleString('de-DE')}`;
}

/** Tooltip-Zeile, z. B. „<br>Einwohner bis 15 min: ≈ 12.300“; leer ohne Zahl. */
export function populationLine(n, label = 'Einwohner') {
  const text = formatPopulation(n);
  return text ? `<br><span class="tooltip-population">${label}: ${text}</span>` : '';
}
