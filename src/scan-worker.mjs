import { indexProject } from './analysis.mjs';
import { loadParserCache, saveParserCache } from './parser-cache.mjs';

const PROGRESS_INTERVAL_MS = 150;
const controllers = new Map();

// Run filesystem scans independently while retaining parsed symbols across requests.
process.on('message', async ({ key, root, name, cachePath, cancel }) => {
  if (cancel) {
    controllers.get(key)?.abort();
    return;
  }
  const controller = new AbortController();
  controllers.set(key, controller);
  let lastReport = -Infinity;

  // Bound IPC traffic even when thousands of small files finish in quick succession.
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
    controllers.delete(key);
  }
});

// Release the parser if its server exits before an active scan finishes.
process.once('disconnect', () => process.exit(0));
