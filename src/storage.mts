import { lstat, readFile, readdir, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AnalysisStage, ProjectUnderstanding } from '../shared/analysis.js';
import type {
  AnalysisJob, IndexedProjectView, JobPromptFile, JobPrompts, JobUpdate, ProjectRecord, ProjectView,
  StorageSettings,
} from '../shared/project.js';
import { projectView, scanDirectory, fail } from './analysis.mjs';
import { AnalysisJobExecutor } from './analysis-job-executor.mjs';
import { AnalysisJobQueue } from './analysis-job-queue.mjs';
import { AssistantSelection } from './assistant-selection.mjs';
import { prepareJobHistory, pruneJobHistory } from './job-history.mjs';
import { hasErrorCode } from './json-record.mjs';
import type { ProjectIndex } from './project-index.mjs';
import { ProjectRegistry } from './project-registry.mjs';
import { ProjectScanner } from './project-scanner.mjs';
import type { AssistantRunner } from './runner.mjs';
import { DEFAULT_DATA_DIRECTORY } from './runtime-paths.mjs';
import { ANALYSIS_TYPES, ProjectSavedAnalyses } from './project-saved-analyses.mjs';
import {
  writeJson, readUnderstanding, readAnalysisFiles, readCitations, UNDERSTANDING_SCHEMA_VERSION,
} from './storage-format.mjs';

export { readJson, writeJson } from './storage-format.mjs';

const ANALYSIS_JOB_KINDS = new Set<AnalysisStage>(Object.values(ANALYSIS_TYPES).map(
  // Use the worker stage shared by each analysis type and its saved results.
  ({ stage }) => stage,
));

interface StoreOptions {
  dataDirectory?: string;
  run?: AssistantRunner;
}

interface ProjectViewOptions {
  savedOnly?: boolean;
  includeTree?: boolean;
}

// Recognize supported analysis stages from request or persisted job data.
function isAnalysisStage(kind: unknown): kind is AnalysisStage {
  return typeof kind === 'string' && (ANALYSIS_JOB_KINDS as ReadonlySet<string>).has(kind);
}

// Create empty analysis collections for a project.
const createEmptyUnderstanding = (): ProjectUnderstanding => ({
  schemaVersion: UNDERSTANDING_SCHEMA_VERSION,
  directoryAnalysis: null,
  architectures: [],
  classAnalyses: [],
  flows: [],
  nounAnalyses: [],
  areaAnalyses: [],
  sequences: [],
  endpointAnalyses: [],
  presentations: [],
  jsonSchemaAnalyses: [],
  diskLayoutAnalyses: [],
  databaseAnalyses: [],
});

// Recognize jobs that are queued or currently running.
const isJobActive = (job?: AnalysisJob | null) => job && ['queued', 'running'].includes(job.status);

// Keep the four latest distinct progress updates with their recorded timestamps.
function recordJobMessage(job: AnalysisJob, message: string, timestamp = new Date().toISOString()) {
  const messages = job.messages ?? [];
  if (messages.at(-1)?.message !== message) messages.push({ message, timestamp });
  job.message = message;
  job.messages = messages.slice(-4);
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
  #assistantSelection: AssistantSelection;
  #registry: ProjectRegistry;
  directory: string;
  run?: AssistantRunner;
  closed: boolean;
  edits: Map<string, Promise<unknown>>;
  scanner: ProjectScanner;
  analysisJobs: AnalysisJobQueue;
  initializing: Promise<void>;

  // Initialize storage paths, background services, and asynchronous registry loading.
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
    this.scanner = new ProjectScanner(
      // Store derived outlines with their project so deletion also releases the cache.
      (id) => this.path(id, '.parser-cache.json'),
    );
    const jobExecutor = new AnalysisJobExecutor({
      scanner: this.scanner,
      resolveAssistantRunner: this.resolveAssistantRunner.bind(this),
      persistence: {
        projectPath: this.path.bind(this),
        updateJob: this.updateJob.bind(this),
        loadProjectAnalyses: this.loadProjectAnalyses.bind(this),
        saveUnderstanding: this.saveUnderstanding.bind(this),
      },
    });
    this.analysisJobs = new AnalysisJobQueue(jobExecutor.executeJob.bind(jobExecutor));
    this.initializing = this.#initialize();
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
    let recoveredJob = false;

    for (const project of projects) {
      if (project.job && isJobActive(project.job)) {
        recoveredJob = true;
        project.job.status = 'interrupted';
        recordJobMessage(project.job, 'The server restarted before analysis finished. Retry when ready.');
        project.job.finishedAt = new Date().toISOString();
      }

      const directory = await prepareJobHistory(this.path(project.id, '.'));
      if (project.job?.startedAt && /^[a-zA-Z0-9_-]+$/.test(project.job.id))
        await writeJson(resolve(directory, project.job.id, 'job.json'), project.job);
      await pruneJobHistory(directory, project.job?.id);
    }

    if (recoveredJob) await this.#registry.save();
  }

  // Save project metadata before the analysis collections.
  saveUnderstanding(id: string, understanding: ProjectUnderstanding) {
    const { schemaVersion, updatedAt = null, ...analyses } = understanding;

    return writeJson(this.path(id, 'understanding.json'), {
      schemaVersion, updatedAt, ...analyses,
    });
  }

  // Load saved analyses and persist upgrades before the app or worker uses them.
  async loadProjectAnalyses(project: ProjectRecord, signal?: AbortSignal) {
    const { id } = project;
    const directory = this.path(id, '.');
    const files = await readAnalysisFiles(directory, createEmptyUnderstanding());
    if (!files.migrated) return files;

    while (this.edits.has(id)) {
      // A deletion waits for the worker to exit after cancelling it.
      signal?.throwIfAborted();
      await Promise.allSettled([this.edits.get(id)]);
    }
    signal?.throwIfAborted();
    if (this.closed) throw fail('CodeScope is shutting down. Try again after restarting.', 503);
    if (!this.#registry.contains(project)) throw fail('Project not found.', 404);

    const migration = (
      // Re-read under the edit lock in case another request already saved newer data.
      async () => {
        const latest = await readAnalysisFiles(directory, createEmptyUnderstanding());
        if (latest.migrated) await this.saveUnderstanding(id, latest.understanding);
        return latest;
      }
    )();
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
    if (this.closed) throw fail('CodeScope is shutting down. Try again after restarting.', 503);
    if (this.edits.has(id)) throw fail('A project change is being saved. Try again shortly.', 409);

    return this.#registry.rename(project, name);
  }

  // Register a local directory with empty analysis collections.
  async add({ path, name }: { path?: unknown; name?: unknown }) {
    await this.initializing;
    const project = await this.#registry.register({ path, name });
    await this.saveUnderstanding(project.id, createEmptyUnderstanding());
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
    const { understanding, citations } = await this.loadProjectAnalyses(project);

    return projectView(project, index, understanding, project.job || null, citations);
  }

  // Serve a captured excerpt even when its source file has moved or been removed.
  async citation(id: string, citationId: string | null) {
    await this.get(id);
    const citations = await readCitations(this.path(id, '.'));
    const excerpt = citationId === null ? undefined : citations.get(citationId);
    if (excerpt === undefined) throw fail('Saved citation not found.', 404);

    return excerpt;
  }

  // Export the saved deck with original citations, excluding private source baselines.
  async presentation(id: string, deckId: string) {
    const project = await this.get(id);
    const { understanding, citations } = await readAnalysisFiles(this.path(id, '.'), {});
    const deck = understanding.presentations?.find(
      // Downloads always target the explicitly requested saved result.
      (entry) => entry.id === deckId,
    );
    if (!deck) throw fail('Presentation not found.', 404);
    const { baseline, coverage, customTitle, ...content } = deck;
    const exportDeck = { ...content, title: customTitle ?? content.title };

    return {
      projectName: project.name,
      deck: citations.expandReferences(exportDeck, baseline?.files),
    };
  }

  // Read saved prompts and output schemas using only known stage filenames.
  async jobPrompts(id: string, jobId: string): Promise<JobPrompts> {
    const project = await this.get(id);
    if (!/^[a-zA-Z0-9_-]+$/.test(jobId)) throw fail('Invalid job ID.');
    const directory = this.path(id, `last_jobs/${jobId}`);
    const prompts: JobPromptFile[] = [];

    try {
      const files = await readdir(directory);
      for (const stage of ANALYSIS_JOB_KINDS) {
        const filename = `${stage}.prompt.txt`;
        if (!files.includes(filename)) continue;
        const path = resolve(directory, filename);
        const schemaFilename = `${stage}.schema.json`;
        const schemaPath = resolve(directory, schemaFilename);
        prompts.push({
          stage, path, content: await readFile(path, 'utf8'),
          schema: files.includes(schemaFilename)
            ? { path: schemaPath, content: await readFile(schemaPath, 'utf8') } : null,
        });
      }
    } catch (error) {
      // Queued jobs have no working files until the worker starts them.
      if (!hasErrorCode(error, 'ENOENT')) throw error;
      if (project.job?.id !== jobId) throw fail('Saved job prompts are no longer available.', 404);
    }

    return { directory, prompts };
  }

  // Stop project work before removing its saved data and registry entry.
  async deleteProject(id: string) {
    const project = await this.get(id);
    if (this.closed) throw fail('CodeScope is shutting down. Try again after restarting.', 503);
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

  // Validate and persist a new job before adding it to the worker queue.
  async enqueue(id: string, kind: unknown, feature?: unknown) {
    const project = await this.get(id);
    if (!isAnalysisStage(kind)) throw fail('Unknown analysis job kind.');
    if (this.edits.has(id)) throw fail('A diagram edit is being saved. Try again shortly.', 409);
    if (isJobActive(project.job))
      throw fail('This project already has an analysis job. Wait for it or cancel it first.', 409);
    if (this.closed) throw fail('CodeScope is shutting down. Try again after restarting.', 503);
    if (
      kind === 'flow' &&
      (typeof feature !== 'string' || !feature.trim() || feature.length > 4000)
    )
      throw fail('Describe a code flow in 1–4,000 characters.');
    if (
      kind === 'architecture' &&
      (typeof feature !== 'string' || !feature.trim() || feature.length > 4000)
    )
      throw fail('Ask an architecture question in 1–4,000 characters.');
    if (
      kind === 'sequence' &&
      (typeof feature !== 'string' || !feature.trim() || feature.length > 4000)
    )
      throw fail('Describe a sequence in 1–4,000 characters.');
    if (
      ['nouns', 'areas'].includes(kind) &&
      feature !== undefined &&
      (typeof feature !== 'string' || feature.length > 4000)
    )
      throw fail(`Describe the ${kind} scope in 4,000 characters or fewer, or leave it blank.`);
    if (kind === 'endpoints' && feature !== undefined)
      throw fail('Endpoints discovery covers the entire project and does not accept a scope.');
    if (kind === 'classes' && feature !== undefined)
      throw fail('Classes discovery covers the entire project and does not accept a scope.');
    if (kind === 'presentation' &&
      (typeof feature !== 'string' || !feature.trim() || feature.length > 4000))
      throw fail('Enter a presentation topic in 1–4,000 characters.');
    if (kind === 'json-schemas' &&
      (typeof feature !== 'string' || !feature.trim() || feature.length > 4000))
      throw fail('Enter a JSON Schema query in 1–4,000 characters.');
    if (kind === 'disk-layout' && feature !== undefined && feature !== null &&
      (typeof feature !== 'string' || feature.length > 4000))
      throw fail('Enter a Disk Layout query of up to 4,000 characters, or leave it blank.');
    if (kind === 'database' && feature !== undefined)
      throw fail('Database discovery covers the entire project and does not accept a scope.');

    return this.queueAnalysisJob(project, kind, typeof feature === 'string' ? feature : undefined);
  }

  // Persist a validated job before dispatch, optionally replacing one saved result.
  async queueAnalysisJob(
    project: ProjectRecord, kind: AnalysisStage, feature?: string | null, analysisId?: string,
    modificationPrompt?: string,
  ) {
    if (this.closed) throw fail('CodeScope is shutting down. Try again after restarting.', 503);
    const job: AnalysisJob = {
      id: randomUUID(),
      kind,
      feature: !['directories', 'endpoints', 'database'].includes(kind)
        ? feature?.trim() || null : null,
      status: 'queued',
      stage: 'queued',
      message: 'Waiting for the analysis worker…',
      messages: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ...(analysisId ? { analysisId } : {}),
      ...(modificationPrompt ? { modificationPrompt } : {}),
    };
    recordJobMessage(job, job.message, job.createdAt);
    project.job = job;
    this.analysisJobs.enqueue(project, job);
    await this.#registry.save();
    this.analysisJobs.startNextJob();

    return structuredClone(job);
  }

  // Apply one saved-result action under the project's edit lock.
  async changeAnalysis(id: string, kind: string, analysisId: string, action: string, input: unknown) {
    const project = await this.get(id);
    const { kind: analysisKind, action: analysisAction, text } =
      ProjectSavedAnalyses.validateAction(kind, action, input);
    if (this.closed) throw fail('CodeScope is shutting down. Try again after restarting.', 503);
    if (isJobActive(project.job))
      throw fail('Wait for the current analysis to finish or cancel it first.', 409);
    if (this.edits.has(id)) throw fail('A project change is being saved. Try again shortly.', 409);
    const operation = (
      // Read and modify only the selected result while excluding competing writers.
      async () => {
        const understanding = await readUnderstanding(
          this.path(id, 'understanding.json'), createEmptyUnderstanding(),
        );
        const analyses = new ProjectSavedAnalyses(understanding);
        if (analysisAction === 'rerun' || analysisAction === 'modify') {
          const { stage, feature } = analyses.requestForRerun(analysisKind, analysisId);
          return this.queueAnalysisJob(
            project, stage, feature, analysisId, analysisAction === 'modify' ? text : undefined,
          );
        }

        const { analysisId: resultId, changed } =
          analyses.applyEdit(analysisKind, analysisId, analysisAction, text);
        if (changed) await this.saveUnderstanding(id, understanding);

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
      // Apply the individual edit against the latest saved diagram state.
      (analyses) => analyses.editClassDiagram(analysisId, action, targetId),
    );
  }

  // Load and atomically save a diagram edit while excluding other project writers.
  async #editDiagram<T>(id: string, change: (analyses: ProjectSavedAnalyses) => T) {
    const project = await this.get(id);
    if (this.closed) throw fail('CodeScope is shutting down. Try again after restarting.', 503);
    if (isJobActive(project.job))
      throw fail('Wait for the current analysis to finish before editing this diagram.', 409);
    if (this.edits.has(id)) throw fail('A diagram edit is being saved. Try again shortly.', 409);
    const edit = (
      // Read the current document after the writer checks and save the change atomically.
      async () => {
        const understanding = await readUnderstanding(
          this.path(id, 'understanding.json'),
          createEmptyUnderstanding(),
        );
        const analyses = new ProjectSavedAnalyses(understanding);
        const result = change(analyses);
        await this.saveUnderstanding(id, understanding);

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
  async updateJob(job: AnalysisJob, changes: JobUpdate) {
    const updatedAt = new Date().toISOString();
    if (typeof changes.message === 'string') recordJobMessage(job, changes.message, updatedAt);
    Object.assign(job, changes, { updatedAt });
    await this.#registry.save();
  }

  // Cancel the running worker or mark a queued job cancelled.
  async cancel(id: string) {
    const project = await this.get(id);
    if (this.edits.has(id)) throw fail('A project change is being saved. Try again shortly.', 409);
    const job = project.job;
    if (!job || !isJobActive(job)) throw fail('There is no active analysis to cancel.', 409);
    if (this.analysisJobs.abortRunningJob(job.id)) {
      await this.updateJob(job, { message: 'Stopping the analysis worker…' });
    } else
      await this.updateJob(job, {
        status: 'cancelled',
        message: 'Queued analysis cancelled.',
        finishedAt: new Date().toISOString(),
      });

    return structuredClone(job);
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
