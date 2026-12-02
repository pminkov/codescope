import { indexProject } from './analysis.mjs';
import { loadParserCache, saveParserCache } from './parser-cache.mjs';

const PROGRESS_INTERVAL_MS = 150;

// Run cancellable filesystem scans in the parser process and report over IPC.
class ScanWorker {
  #controllers = new Map();

  // Listen for scans and exit when the parent server disconnects.
  start() {
    process.on('message', this.#handleMessage.bind(this));

    // Release the parser even if the server exits during an active scan.
    process.once('disconnect', () => process.exit(0));
  }

  // Cancel an active scan or index the requested project using its parser cache.
  async #handleMessage({ key, root, name, cachePath, cancel }) {
    if (cancel) {
      this.#controllers.get(key)?.abort();
      return;
    }

    const controller = new AbortController();
    this.#controllers.set(key, controller);
    let lastReport = -Infinity;

    // Limit intermediate IPC updates while always sending the final count.
    const onProgress = (progress) => {
      const now = performance.now();
      if (now - lastReport < PROGRESS_INTERVAL_MS && progress.processed !== progress.total) return;
      lastReport = now;
      process.send({ key, progress });
    };

    try {
      const parserCache = await loadParserCache(cachePath);
      const index = await indexProject(root, name, controller.signal, { onProgress, parserCache });
      controller.signal.throwIfAborted();
      await saveParserCache(parserCache);
      controller.signal.throwIfAborted();
      process.send({ key, index });
    } catch (error) {
      process.send({ key, error: { message: error.message, status: error.status } });
    } finally {
      this.#controllers.delete(key);
    }
  }
}

new ScanWorker().start();
