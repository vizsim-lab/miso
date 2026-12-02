// ==== Web Worker: Überlappung + Systemoptimal abseits des Hauptthreads ====
// Wird als Modul-Worker gestartet (overlap-controller.js); Vite bündelt ihn samt Turf/H3.
import { OverlapCompute } from '../features/isochrones/overlap-compute.js';

self.onmessage = (event) => {
  const msg = event?.data || {};
  const id = msg.id;
  const type = msg.type;
  const payload = msg.payload || {};
  try {
    let result = null;
    if (type === 'overlap') {
      result = OverlapCompute.computeOverlapPerBucket(payload.savedIsochrones || []);
    } else if (type === 'system_optimal') {
      result = OverlapCompute.computeSystemOptimalCatchments(payload.savedIsochrones || [], {
        maxBucketByIndex: payload.maxBucketByIndex || null
      });
    } else {
      throw new Error(`Unknown worker task type: ${type}`);
    }
    self.postMessage({ id, ok: true, result });
  } catch (error) {
    self.postMessage({ id, ok: false, error: error?.message || String(error) });
  }
};
