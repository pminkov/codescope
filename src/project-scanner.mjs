import { fork } from 'node:child_process';

// Coordinate background scans that build a directory tree, hash file contents,
// and extract code symbols.
export class ProjectScanner {
  // Start the parser process lazily so registration and registry reads stay cheap.
  constructor(cachePathForProject) {
    this.cachePathForProject = cachePathForProject;
    this.worker = null;
    this.pending = new Map();
    this.closed = false;
  }

  // Connect one parser process and reject outstanding reads if it exits unexpectedly.
  connectWorker() {
    if (this.worker) return this.worker;
    const worker = fork(new URL('./scan-worker.mjs', import.meta.url), [], {
      execArgv: [], serialization: 'advanced',
    });
    worker.unref();
    this.worker = worker;

    // Release all readers before allowing a later request to start a replacement.
    const disconnect = () => {
      if (this.worker !== worker) return;
      this.worker = null;
      for (const scan of this.pending.values()) scan.reject(new Error('Scan worker stopped.'));
      this.pending.clear();
    };
    worker.once('error', disconnect);
    worker.once('exit', disconnect);

    // Only a final inventory or error settles a scan. Counts never start more work.
    worker.on('message', ({ key, progress, index, error }) => {
      const scan = this.pending.get(key);
      if (!scan || this.worker !== worker) return;
      if (progress) {
        scan.progress = progress;
        return;
      }
      this.pending.delete(key);
      // A warm parser alone should not keep an otherwise idle server process alive.
      if (!this.pending.size) worker.channel?.unref();
      if (error) scan.reject(Object.assign(new Error(error.message), { status: error.status }));
      else scan.resolve(index);
    });

    return worker;
  }

  // Join an active read or request a fresh inventory using the worker's symbol cache.
  scan(project, key = project.id) {
    if (this.closed) throw new Error('Scan worker is shutting down.');
    if (this.pending.has(key)) return this.pending.get(key).promise;
    const cachePath = this.cachePathForProject?.(project.id);
    const worker = this.connectWorker();
    const scan = Promise.withResolvers();
    this.pending.set(key, scan);
    worker.channel.ref();
    worker.send({ key, root: project.root, name: project.name, cachePath });
    return scan.promise;
  }

  // Give a cancellable analysis job its own scan, separate from browser readers.
  async scanForJob(project, jobId, signal) {
    signal.throwIfAborted();
    const key = `job:${jobId}`;
    // Propagate cancellation even when it arrives during directory discovery.
    const stopScan = () => this.cancel(key);
    signal.addEventListener('abort', stopScan, { once: true });
    try {
      return await this.scan(project, key);
    } finally {
      signal.removeEventListener('abort', stopScan);
    }
  }

  // Read the latest counts without joining or starting a scan.
  progress(id) {
    return this.pending.get(id)?.progress || null;
  }

  // Stop a deleted project's scan or the independent scan owned by an analysis job.
  cancel(key) {
    const scan = this.pending.get(key);
    if (!scan) return;
    if (this.worker?.connected) this.worker.send({ key, cancel: true });
    return Promise.allSettled([scan.promise]);
  }

  // Stop the parser and release its in-memory symbol cache on shutdown.
  close() {
    this.closed = true;
    this.worker?.kill();
  }
}
