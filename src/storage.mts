import { lstat, readdir, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import type {
  AnalysisJob, IndexedProjectView, JobPrompts, JobUpdate, ProjectRecord, ProjectView,
  StorageSettings,
} from '../shared/project.js';
import { projectView, scanDirectory, fail } from './analysis.mjs';
import { AnalysisJobService, isAnalysisStage, isJobActive } from './analysis-job-service.mjs';
import { AssistantSelection } from './assistant-selection.mjs';
import { hasErrorCode } from './json-record.mjs';
import { ProjectAnalysisStore } from './project-analysis-store.mjs';
import type { ProjectIndex } from './project-index.mjs';
import { ProjectRegistry } from './project-registry.mjs';
import { ProjectScanner } from './project-scanner.mjs';
import type { AssistantRunner } from './runner.mjs';
import { DEFAULT_DATA_DIRECTORY } from './runtime-paths.mjs';
import { ProjectSavedAnalyses } from './project-saved-analyses.mjs';

export { readJson, writeJson } from './storage-format.mjs';

interface StoreOptions {
  dataDirectory?: string;
  run?: AssistantRunner;
}

interface ProjectViewOptions {
  savedOnly?: boolean;
  includeTree?: boolean;
}

// Measure all stored files and capture the selected project's subtotal in the same walk.
async function measureStorageBytes(directory: string, projectDirectory: string | null) {
  let projectBytes = projectDirectory === null ? null : 0;

  // Sum regular file sizes without following symbolic links out of the data folder.
  async function countDirectoryBytes(path: string): Promise<number> {
    let names;
    try {
      names = await readdir(path);
    } catch (error) {
      if (hasErrorCode(error, 'ENOENT')) return 0;
      throw error;
    }

    let bytes = 0;
    for (const name of names) {
      const entry = resolve(path, name);
      try {
        const info = await lstat(entry);
        if (info.isDirectory()) bytes += await countDirectoryBytes(entry);
        else if (info.isFile()) bytes += info.size;
      } catch (error) {
        // Analysis jobs can move or prune files while Settings is loading.
        if (!hasErrorCode(error, 'ENOENT')) throw error;
      }
    }

    if (path === projectDirectory) projectBytes = bytes;
    return bytes;
  }

  const totalBytes = await countDirectoryBytes(directory);
  return { totalBytes, projectBytes };
}

// Coordinate registered projects, saved analyses, background jobs, and serialized edits.
export class ProjectStore {
  #analysisStore: ProjectAnalysisStore;
  #assistantSelection: AssistantSelection;
  #initialization?: Promise<void>;
  #jobService: AnalysisJobService;
  #registry: ProjectRegistry;
  directory: string;
  run?: AssistantRunner;
  closed: boolean;
  edits: Map<string, Promise<unknown>>;
  scanner: ProjectScanner;

  // Connect storage paths and background services without touching the registry yet.
  constructor({
    dataDirectory = process.env.CODESCOPE_DATA_DIR || DEFAULT_DATA_DIRECTORY,
    run,
  }: StoreOptions = {}) {
    this.directory = resolve(dataDirectory);
    this.run = run;
    this.closed = false;
    this.edits = new Map();
    this.#registry = new ProjectRegistry(this.directory);
    this.#assistantSelection = new AssistantSelection(this.directory);
    this.#analysisStore = new ProjectAnalysisStore(
      // Use the same validated project directory for results and their citations.
      (id) => this.path(id, '.'),
    );
    this.scanner = new ProjectScanner(
      // Store derived outlines with their project so deletion also releases the cache.
      (id) => this.path(id, '.parser-cache.json'),
    );
    this.#jobService = new AnalysisJobService({
      scanner: this.scanner,
      resolveAssistantRunner: this.resolveAssistantRunner.bind(this),
      projectPath: this.path.bind(this),
      loadProjectAnalyses: this.#loadProjectAnalyses.bind(this),
      analysisStore: this.#analysisStore,
      saveRegistry: this.#registry.save.bind(this.#registry),
    });
  }

  // Share one recovery pass, starting only once the listener or a store caller needs it.
  get initializing() {
    return this.#initialization ??= this.#initialize();
  }

  // Expose the dispatcher for callers that track job execution and cleanup.
  get analysisJobs() {
    return this.#jobService.queue;
  }

  // Report assistant readiness and the current selection to Settings.
  async assistantStatus() {
    return this.#assistantSelection.getAssistantStatus();
  }

  // Report the storage location and current byte counts for Settings.
  async storageSettings(projectId: string | null): Promise<StorageSettings> {
    await this.initializing;
    // A stale project selection still gets the total for the data folder.
    const project = projectId ? this.#registry.find(projectId) : undefined;
    const projectDirectory = project ? this.path(project.id, '.') : null;
    const usage = await measureStorageBytes(this.directory, projectDirectory);
    return { dataDirectory: this.directory, ...usage };
  }

  // Persist an explicit choice shared by all projects and chats.
  async selectAssistant(id: unknown) {
    return this.#assistantSelection.selectAssistant(
      id,
      // Honor overrides of the store's status check.
      () => this.assistantStatus(),
    );
  }

  // Dispatch analyses and Ask through the same resolved preference.
  async resolveAssistantRunner() {
    return this.#assistantSelection.resolveRunner(
      this.run,
      // Check readiness only when the runner is selected from the available CLIs.
      () => this.assistantStatus(),
    );
  }

  // Resolve a project-owned storage path after validating its identifier.
  path(id: string, name: string) {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw fail('Invalid saved project ID.');
    return resolve(this.directory, 'projects', id, name);
  }

  // Load the registry and interrupt abandoned jobs.
  async #initialize() {
    const projects = await this.#registry.load();
    await this.#jobService.recover(projects);
  }

  // Reject new writes once shutdown begins.
  #assertOpen() {
    if (this.closed) throw fail('CodeScope is shutting down. Try again after restarting.', 503);
  }

  // Load saved analyses and persist upgrades before the app or worker uses them.
  async #loadProjectAnalyses(project: ProjectRecord, signal?: AbortSignal) {
    const { id } = project;
    const files = await this.#analysisStore.load(id);
    if (!files.migrated) return files;

    while (this.edits.has(id)) {
      // A deletion waits for the worker to exit after cancelling it.
      signal?.throwIfAborted();
      await Promise.allSettled([this.edits.get(id)]);
    }
    signal?.throwIfAborted();
    this.#assertOpen();
    if (!this.#registry.contains(project)) throw fail('Project not found.', 404);

    const migration = this.#analysisStore.migrate(id);
    this.edits.set(id, migration);
    try {
      return await migration;
    } finally {
      this.edits.delete(id);
    }
  }

  // Return a copy of the initialized project registry.
  async list() {
    await this.initializing;
    return this.#registry.list();
  }

  // Find a registered project or report that it is missing.
  async get(id: string) {
    await this.initializing;
    const project = this.#registry.find(id);
    if (!project) throw fail('Project not found.', 404);

    return project;
  }

  // Change only the display name, preserving the source root and saved analyses.
  async renameProject(id: string, name: unknown) {
    const project = await this.get(id);
    this.#assertOpen();
    if (this.edits.has(id)) throw fail('A project change is being saved. Try again shortly.', 409);

    return this.#registry.rename(project, name);
  }

  // Register a local directory with empty analysis collections.
  async add({ path, name }: { path?: unknown; name?: unknown }) {
    await this.initializing;
    const project = await this.#registry.register({ path, name });
    await this.#analysisStore.initialize(project.id);
    await this.#registry.save();

    return structuredClone(project);
  }

  // Serve saved content first or compare it against the current working tree on demand.
  async view(id: string): Promise<IndexedProjectView>;
  async view(id: string, options: ProjectViewOptions): Promise<ProjectView>;
  async view(
    id: string, { savedOnly = false, includeTree = true }: ProjectViewOptions = {},
  ): Promise<ProjectView> {
    const project = await this.get(id);
    // A reader arriving during deletion must not restart the scan being drained.
    while (this.edits.has(id)) await Promise.allSettled([this.edits.get(id)]);
    if (!this.#registry.contains(project)) throw fail('Project not found.', 404);
    let index: Partial<ProjectIndex> = {};
    if (!savedOnly) {
      const scan = await this.scanner.scan(project);
      index = includeTree ? scan : { files: scan.files, warnings: scan.warnings };
    } else if (includeTree) {
      // The directory browser needs names before it needs hashes or parsed symbols.
      index.tree = await scanDirectory(project.root, { name: project.name });
    }
    const { understanding, citations } = await this.#loadProjectAnalyses(project);

    return projectView(project, index, understanding, project.job || null, citations);
  }

  // Serve a captured excerpt even when its source file has moved or been removed.
  async citation(id: string, citationId: string | null) {
    await this.get(id);
    return this.#analysisStore.getCitation(id, citationId);
  }

  // Export the saved deck with original citations, excluding private source baselines.
  async presentation(id: string, deckId: string) {
    const project = await this.get(id);
    return this.#analysisStore.getPresentation(project, deckId);
  }

  // Read saved prompts and output schemas using only known stage filenames.
  async jobPrompts(id: string, jobId: string): Promise<JobPrompts> {
    const project = await this.get(id);
    return this.#jobService.jobPrompts(project, jobId);
  }

  // Stop project work before removing its saved data and registry entry.
  async deleteProject(id: string) {
    const project = await this.get(id);
    this.#assertOpen();
    if (this.edits.has(id)) throw fail('A project change is being saved. Try again shortly.', 409);
    const removal = (
      // Drain writers before deleting storage so cancelled jobs cannot recreate it.
      async () => {
        const stoppedJob = this.analysisJobs.removeProjectJobs(id);
        if (stoppedJob) await stoppedJob;

        await this.scanner.cancel(id);
        await rm(this.path(id, '.'), { recursive: true, force: true });
        await this.#registry.remove(project);

        return { deletedProjectId: id };
      }
    )();
    this.edits.set(id, removal);

    try {
      return await removal;
    } finally {
      this.edits.delete(id);
    }
  }

  // Check project availability before handing a new request to the job service.
  async enqueue(id: string, kind: unknown, feature?: unknown) {
    const project = await this.get(id);
    if (!isAnalysisStage(kind)) throw fail('Unknown analysis job kind.');
    if (this.edits.has(id)) throw fail('A diagram edit is being saved. Try again shortly.', 409);
    if (isJobActive(project.job))
      throw fail('This project already has an analysis job. Wait for it or cancel it first.', 409);
    this.#assertOpen();

    return this.#jobService.enqueue(project, kind, feature);
  }

  // Apply one saved-result action under the project's edit lock.
  async changeAnalysis(
    id: string, kind: string, analysisId: string, action: string, input: unknown,
  ) {
    const project = await this.get(id);
    const { kind: analysisKind, action: analysisAction, text } =
      ProjectSavedAnalyses.validateAction(kind, action, input);
    this.#assertOpen();
    if (isJobActive(project.job))
      throw fail('Wait for the current analysis to finish or cancel it first.', 409);
    if (this.edits.has(id)) throw fail('A project change is being saved. Try again shortly.', 409);
    const operation = (
      // Read and modify only the selected result while excluding competing writers.
      async () => {
        const understanding = await this.#analysisStore.loadUnderstanding(id);
        const analyses = new ProjectSavedAnalyses(understanding);
        if (analysisAction === 'rerun' || analysisAction === 'modify') {
          const { stage, feature } = analyses.requestForRerun(analysisKind, analysisId);
          this.#assertOpen();
          return this.#jobService.queueJob(
            project, stage, feature, analysisId, analysisAction === 'modify' ? text : undefined,
          );
        }

        const { analysisId: resultId, changed } =
          analyses.applyEdit(analysisKind, analysisId, analysisAction, text);
        if (changed) await this.#analysisStore.saveUnderstanding(id, understanding);

        return { kind: analysisKind, analysisId: resultId };
      }
    )();
    this.edits.set(id, operation);

    try {
      return await operation;
    } finally {
      this.edits.delete(id);
    }
  }

  // Remove a diagram node and its connections under a per-project edit lock.
  deleteArchitectureNode(id: string, diagramId: string, nodeId: string) {
    return this.#editDiagram(id,
      // Apply the node deletion to the loaded document.
      (analyses) => analyses.deleteArchitectureNode(diagramId, nodeId),
    );
  }

  // Save a pin, removal, or reset for one classes analysis.
  editClassDiagram(id: string, analysisId: string, action: unknown, targetId: unknown) {
    return this.#editDiagram(id,
      // Both class graph types use the same saved diagram operations.
      (analyses) => analyses.editClassDiagram(analysisId, action, targetId),
    );
  }

  // Load and atomically save a diagram edit while excluding other project writers.
  async #editDiagram<T>(
    id: string, change: (analyses: ProjectSavedAnalyses) => T,
  ) {
    const project = await this.get(id);
    this.#assertOpen();
    if (isJobActive(project.job))
      throw fail('Wait for the current analysis to finish before editing this diagram.', 409);
    if (this.edits.has(id)) throw fail('A diagram edit is being saved. Try again shortly.', 409);
    const edit = (
      // Read the current document after the writer checks and save the change atomically.
      async () => {
        const understanding = await this.#analysisStore.loadUnderstanding(id);
        const analyses = new ProjectSavedAnalyses(understanding);
        const result = change(analyses);
        await this.#analysisStore.saveUnderstanding(id, understanding);

        return result;
      }
    )();
    this.edits.set(id, edit);

    try {
      return await edit;
    } finally {
      this.edits.delete(id);
    }
  }

  // Persist job changes with a new update timestamp.
  updateJob(job: AnalysisJob, changes: JobUpdate) {
    return this.#jobService.updateJob(job, changes);
  }

  // Cancel the running worker or mark a queued job cancelled.
  async cancel(id: string) {
    const project = await this.get(id);
    if (this.edits.has(id)) throw fail('A project change is being saved. Try again shortly.', 409);
    return this.#jobService.cancel(project);
  }

  // Stop accepting work and wait for active jobs, edits, and writes.
  async close() {
    this.closed = true;
    const stoppedJob = this.analysisJobs.close();
    if (stoppedJob) await stoppedJob;

    this.scanner.close();
    await Promise.allSettled(this.edits.values());
    await this.#registry.flush();
  }
}
