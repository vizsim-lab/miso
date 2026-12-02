// ==== Web Worker: alle Berechnungen abseits des Hauptthreads ====
// Zeitfelder (GraphHopper, ÖPNV), Hex-Polygone, Überlappung, Systemoptimal.
// Gestartet als Modul-Worker von compute-client.js; Vite bündelt ihn samt h3-js.
import { runComputeTask } from '../features/isochrones/compute-tasks.js';

self.onmessage = (event) => {
  const { id, type, payload } = event?.data || {};
  try {
    self.postMessage({ id, ok: true, result: runComputeTask(type, payload) });
  } catch (error) {
    self.postMessage({ id, ok: false, error: error?.message || String(error) });
  }
};
