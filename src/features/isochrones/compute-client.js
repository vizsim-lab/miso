// ==== Rechen-Client: Aufträge an den Web Worker, sonst im Hauptthread ====
// Der Worker wird beim ersten Bedarf gestartet. Lädt er nicht oder stürzt er ab, laufen dieser und
// alle weiteren Aufträge im Hauptthread (compute-tasks.js wird dann nachgeladen).

let worker = null;
let workerFailed = false;
let nextId = 1;
const pending = new Map();

function failWorker(error) {
  const open = Array.from(pending.values());
  pending.clear();
  open.forEach(p => p.reject(Object.assign(new Error(error?.message || 'Worker nicht verfügbar'), { workerFailed: true })));
  try { worker?.terminate(); } catch (_) {}
  worker = null;
  workerFailed = true;
}

function startWorker() {
  if (worker || workerFailed || typeof Worker === 'undefined') return worker;
  try {
    worker = new Worker(new URL('../../workers/compute-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (event) => {
      const data = event?.data || {};
      const p = pending.get(data.id);
      if (!p) return;
      pending.delete(data.id);
      if (data.ok) p.resolve(data.result);
      else p.reject(new Error(data.error || 'Fehler im Worker'));
    };
    worker.onerror = (event) => {
      event?.preventDefault?.();
      failWorker(event);
    };
  } catch (_) {
    worker = null;
    workerFailed = true;
  }
  return worker;
}

function postToWorker(type, payload) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, type, payload });
  });
}

async function runInMainThread(type, payload) {
  const { runComputeTask } = await import('./compute-tasks.js');
  return runComputeTask(type, payload);
}

export const ComputeClient = {
  /** Worker schon starten (z. B. während die Isochrone noch vom Server kommt). */
  warmUp() {
    startWorker();
  },

  /**
   * Führt einen Rechenauftrag aus (siehe compute-tasks.js).
   * @returns {Promise<any>}
   */
  async run(type, payload) {
    if (startWorker()) {
      try {
        return await postToWorker(type, payload);
      } catch (err) {
        if (!err?.workerFailed) throw err; // Fehler in der Berechnung selbst
      }
    }
    return runInMainThread(type, payload);
  },

  /** true, solange Aufträge im Worker laufen (für Tests/Diagnose). */
  get usesWorker() {
    return !!worker && !workerFailed;
  },

  get workerFailed() {
    return workerFailed;
  }
};
