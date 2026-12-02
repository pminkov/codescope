// Run one analysis job at a time and manage its cancellation and completion.
export class AnalysisJobQueue {
  #pending = [];
  #running = null;
  #closed = false;
  #executeJob;

  // Accept the store's analysis executor independently of its persistence details.
  constructor(executeJob) {
    this.#executeJob = executeJob;
  }

  // Count pending entries before the dispatcher skips cancelled jobs.
  get pendingCount() {
    return this.#pending.length;
  }

  // Report whether a job still owns the worker slot, including during cleanup.
  get isRunning() {
    return this.#running !== null;
  }

  // Reserve a queue position while the caller saves the new job to the registry.
  enqueue(project, job) {
    this.#pending.push({ project, job });
  }

  // Start the next eligible job when the worker is idle.
  startNextJob() {
    if (this.#running || this.#closed) return;
    let next;

    while ((next = this.#pending.shift())) {
      if (next.job.status === 'queued') break;
    }

    if (!next) return;
    const controller = new AbortController();
    const promise = this.#executeJob(next.project, next.job, controller.signal).finally(
      // Release the worker slot after execution and cleanup finish.
      () => {
        this.#running = null;
        this.startNextJob();
      },
    );
    this.#running = { ...next, controller, promise };
  }

  // Signal cancellation for the matching running job and return its completion promise.
  abortRunningJob(jobId) {
    if (this.#running?.job.id === jobId) return this.#abortActiveJob();
  }

  // Drop a project's queued work and return any running job's completion before deletion.
  removeProjectJobs(projectId) {
    this.#pending = this.#pending.filter(
      // Keep jobs for projects that are still registered.
      (entry) => entry.project.id !== projectId,
    );
    if (this.#running?.project.id === projectId) return this.#abortActiveJob();
  }

  // Stop dispatching and return the active job's completion, if any.
  close() {
    this.#closed = true;
    return this.#abortActiveJob();
  }

  // Abort active work and give callers the promise that includes its cleanup.
  #abortActiveJob() {
    const running = this.#running;
    if (!running) return;

    running.controller.abort();
    return running.promise;
  }
}
