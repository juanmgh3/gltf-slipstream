// Comlink handle over the optimizer worker — the island's only entry to the core.
// The `new URL(..., import.meta.url)` form is Vite's worker-bundling contract
// (astro.config pins `worker.format: 'es'`); the type-only import keeps the worker
// module out of the main bundle. `terminate` is how a run is cancelled: the
// worker dies mid-run and the island creates a fresh one on the next call.

import * as Comlink from 'comlink';
import type { OptimizerWorkerApi } from '../worker/optimizer.worker';

export interface OptimizerClient {
  api: Comlink.Remote<OptimizerWorkerApi>;
  terminate: () => void;
}

export function createOptimizerClient(): OptimizerClient {
  const worker = new Worker(new URL('../worker/optimizer.worker.ts', import.meta.url), {
    type: 'module',
  });
  return { api: Comlink.wrap<OptimizerWorkerApi>(worker), terminate: () => worker.terminate() };
}
