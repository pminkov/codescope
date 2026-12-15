import { fork, type ChildProcess } from 'node:child_process';
import type { ScanProgress } from '../shared/code-scan.js';
import type { ProjectIndex } from './project-index.mjs';

type ScanProject = { id: string; root: string; name: string };
type PendingScan = PromiseWithResolvers<ProjectIndex> & { progress?: ScanProgress };

export type ScanRequest = { key: string } & (
  { root: string; name: string; cachePath?: string; classGraphDirectory?: string } |
  { cancel: true }
);

export type ScanResponse = { key: string } & (
  { progress: ScanProgress } | { index: ProjectIndex } |
  { error: { message: string; status?: number } }
);

// Coordinate background scans that build a directory tree, hash file contents,
// and extract code symbols.
export class ProjectScanner {
  #cachePathForProject?: (projectId: string) => string;
  #worker: ChildProcess | null = null;
  #pending = new Map<string, PendingScan>();
  #closed = false;

  // Accept the cache location independently of the project registry.
  constructor(cachePathForProject?: (projectId: string) => string) {
    this.#cachePathForProject = cachePathForProject;
  }

  // Connect one parser process and reject outstanding reads if it exits unexpectedly.
  #connectWorker() {
    if (this.#worker) return this.#worker;
    const worker = fork(new URL('./scan-worker.mjs', import.meta.url), [], {
      execArgv: [], serialization: 'advanced',
    });
    worker.unref();
    this.#worker = worker;

    // Release all readers before allowing a later request to start a replacement.
    const disconnect = () => {
      if (this.#worker !== worker) return;
      this.#worker = null;
      for (const scan of this.#pending.values()) scan.reject(new Error('Scan worker stopped.'));
      this.#pending.clear();
    };
    worker.once('error', disconnect);
    worker.once('exit', disconnect);

    // Only a final inventory or error settles a scan. Counts never start more work.
    worker.on('message', (message: ScanResponse) => {
      const scan = this.#pending.get(message.key);
      if (!scan || this.#worker !== worker) return;
      if ('progress' in message) {
        scan.progress = message.progress;
        return;
      }
      this.#pending.delete(message.key);
      // A warm parser alone should not keep an otherwise idle server process alive.
      if (!this.#pending.size) worker.channel?.unref();
      if ('error' in message) {
        const { message: reason, status } = message.error;
        scan.reject(Object.assign(new Error(reason), { status }));
      } else scan.resolve(message.index);
    });

    return worker;
  }

  // Join an active read or request a fresh inventory using the worker's symbol cache.
  scan(project: ScanProject, key = project.id, classGraphDirectory?: string) {
    if (this.#closed) throw new Error('Scan worker is shutting down.');
    const pending = this.#pending.get(key);
    if (pending) return pending.promise;

    const cachePath = this.#cachePathForProject?.(project.id);
    const worker = this.#connectWorker();
    const scan = Promise.withResolvers<ProjectIndex>();
    this.#pending.set(key, scan);
    worker.channel?.ref();
    worker.send({
      key, root: project.root, name: project.name, cachePath, classGraphDirectory,
    } satisfies ScanRequest);
    return scan.promise;
  }

  // Give a cancellable analysis job its own scan, separate from browser readers.
  async scanForJob(
    project: ScanProject, jobId: string, signal: AbortSignal, classGraphDirectory?: string,
  ) {
    signal.throwIfAborted();
    const key = `job:${jobId}`;
    // Propagate cancellation even when it arrives during directory discovery.
    const stopScan = () => this.cancel(key);
    signal.addEventListener('abort', stopScan, { once: true });
    try {
      return await this.scan(project, key, classGraphDirectory);
    } finally {
      signal.removeEventListener('abort', stopScan);
    }
  }

  // Read the latest counts without joining or starting a scan.
  progress(id: string): ScanProgress | null {
    return this.#pending.get(id)?.progress || null;
  }

  // Stop a deleted project's scan or the independent scan owned by an analysis job.
  cancel(key: string) {
    const scan = this.#pending.get(key);
    if (!scan) return;
    if (this.#worker?.connected) this.#worker.send({ key, cancel: true } satisfies ScanRequest);
    return Promise.allSettled([scan.promise]);
  }

  // Stop the parser and release its in-memory symbol cache on shutdown.
  close() {
    this.#closed = true;
    this.#worker?.kill();
  }
}
