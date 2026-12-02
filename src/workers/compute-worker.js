// ==== Web Worker: alle Berechnungen abseits des Hauptthreads ====
// Zeitfelder (GraphHopper, ÖPNV), Hex-Polygone, Überlappung, Systemoptimal, Einwohner in Reichweite.
// Gestartet als Modul-Worker von compute-client.js; Vite bündelt ihn samt h3-js.
import { runComputeTask } from '../features/isochrones/compute-tasks.js';

self.onmessage = async (event) => {
  const { id, type, payload } = event?.data || {};
  try {
    const result = await runComputeTask(type, payload); // Einwohner-Aufträge laden Kacheln (async)
    self.postMessage({ id, ok: true, result });
  } catch (error) {
    self.postMessage({ id, ok: false, error: error?.message || String(error) });
  }
};
