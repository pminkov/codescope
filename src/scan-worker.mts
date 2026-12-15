import type { ScanProgress } from '../shared/code-scan.js';
import { indexProject } from './project-index.mjs';
import { CodeScanCache } from './code-scan-cache.mjs';
import type { ScanRequest, ScanResponse } from './project-scanner.mjs';

const PROGRESS_INTERVAL_MS = 150;

// Run cancellable filesystem scans in the parser process and report over IPC.
class ScanWorker {
  #controllers = new Map<string, AbortController>();

  // Listen for scans and exit when the parent server disconnects.
  start() {
    process.on('message', this.#handleMessage.bind(this));

    // Release the parser even if the server exits during an active scan.
    process.once('disconnect', () => process.exit(0));
  }

  // Cancel an active scan or index the requested project using its parser cache.
  async #handleMessage(request: ScanRequest) {
    const { key } = request;
    if ('cancel' in request) {
      this.#controllers.get(key)?.abort();
      return;
    }

    const controller = new AbortController();
    this.#controllers.set(key, controller);
    let lastReport = -Infinity;

    // Limit intermediate IPC updates while always sending the final count.
    const onProgress = (progress: ScanProgress) => {
      const now = performance.now();
      if (now - lastReport < PROGRESS_INTERVAL_MS && progress.processed !== progress.total) return;
      lastReport = now;
      process.send?.({ key, progress } satisfies ScanResponse);
    };

    try {
      const { root, name, cachePath, classGraphDirectory } = request;
      const parserCache = await CodeScanCache.open(cachePath);
      const index = await indexProject(root, name, controller.signal, {
        classGraphDirectory, onProgress, parserCache,
      });
      controller.signal.throwIfAborted();
      // A scoped scan must not prune the cached outlines for the rest of the project.
      if (!classGraphDirectory) await parserCache?.save();
      controller.signal.throwIfAborted();
      process.send?.({ key, index } satisfies ScanResponse);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const status = error instanceof Error && 'status' in error && typeof error.status === 'number'
        ? error.status : undefined;
      process.send?.({ key, error: { message, status } } satisfies ScanResponse);
    } finally {
      this.#controllers.delete(key);
    }
  }
}

new ScanWorker().start();
