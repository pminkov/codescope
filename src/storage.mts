import { lstat, readFile, readdir, rm } from 'node:fs/promises';
import { resolve, basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AnalysisStage, ProjectUnderstanding } from '../shared/analysis.js';
import type {
  AnalysisJob, IndexedProjectView, JobPromptFile, JobPrompts, JobUpdate, ProjectRecord, ProjectView,
  StorageSettings,
} from '../shared/project.js';
import { validateRoot, projectView, scanDirectory, fail } from './analysis.mjs';
import { AnalysisJobExecutor } from './analysis-job-executor.mjs';
import { AnalysisJobQueue } from './analysis-job-queue.mjs';
import { AssistantSelection } from './assistant-selection.mjs';
import { expandCitationReferences } from './citation-store.mjs';
import { prepareJobHistory, pruneJobHistory } from './job-history.mjs';
import { hasErrorCode } from './json-record.mjs';
import type { ProjectIndex } from './project-index.mjs';
import { ProjectScanner } from './project-scanner.mjs';
import type { AssistantRunner } from './runner.mjs';
import { DEFAULT_DATA_DIRECTORY } from './runtime-paths.mjs';
import {
  ANALYSIS_TYPES, copiedAnalysisTitle, isAnalysisKind, locateSavedAnalysis, savedAnalysisRequest,
} from './saved-analyses.mjs';
import {
  writeJson, readRegistry, readUnderstanding, readAnalysisFiles, readCitations,
  REGISTRY_SCHEMA_VERSION, UNDERSTANDING_SCHEMA_VERSION,
} from './storage-format.mjs';
import { MAX_ANALYSIS_TITLE_LENGTH, RENAMABLE_ANALYSIS_KINDS } from '../public/analysis-types.js';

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
  flows: [],
  nounAnalyses: [],
  areaAnalyses: [],
  sequences: [],
  endpointAnalyses: [],
  presentations: [],
  jsonSchemaAnalyses: [],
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

// Normalize a source directory name for use in storage paths and project URLs.
function projectIdBase(root: string) {
  return (
    basename(root)
      .normalize('NFKD')
      .replace(/\p{Mark}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 80)
      .replace(/^-+|-+$/g, '') || 'project'
  );
}

// Allocate a readable ID without colliding with registered or on-disk names.
function allocateProjectId(root: string, usedNames: ReadonlySet<string>) {
  const base = projectIdBase(root);
  let id = base;
  let suffix = 0;

  while (usedNames.has(id.toLowerCase()))
    id = `${base}-${String(++suffix).padStart(2, '0')}`;

  return id;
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
  directory: string;
  run?: AssistantRunner;
  projects: ProjectRecord[];
  closed: boolean;
  writes: Promise<void>;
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
    this.projects = [];
    this.closed = false;
    this.writes = Promise.resolve();
    this.edits = new Map();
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
    this.initializing = this.initialize();
  }

  // Report assistant readiness and the current selection to Settings.
  async assistantStatus() {
    return this.#assistantSelection.getAssistantStatus();
  }

  // Report the storage location and current byte counts for Settings.
  async storageSettings(projectId: string | null): Promise<StorageSettings> {
    await this.initializing;
    const hasProject = this.projects.some(
      // A stale project selection still gets the total for the data folder.
      (project) => project.id === projectId,
    );
    const projectDirectory = projectId && hasProject ? this.path(projectId, '.') : null;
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
  async initialize() {
    this.projects = await readRegistry(resolve(this.directory, 'projects.json'), []);
    let recoveredJob = false;

    for (const project of this.projects) {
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

    if (recoveredJob) await this.saveRegistry();
  }

  // Collect names that are already owned by projects or existing storage entries.
  async usedProjectNames() {
    let entries: string[] = [];

    try {
      entries = await readdir(resolve(this.directory, 'projects'));
    } catch (error) {
      if (!hasErrorCode(error, 'ENOENT')) throw error;
    }

    const registeredNames = this.projects.map(
      // Include registrations whose first job has not created a directory yet.
      (project) => project.id,
    );

    return new Set(
      [...entries, ...registeredNames].map(
        // Avoid case-only collisions on case-insensitive filesystems.
        (name) => name.toLowerCase(),
      ),
    );
  }

  // Serialize registry writes so concurrent updates preserve their order.
  saveRegistry() {
    this.writes = this.writes
      .catch(
        // Allow later writes to proceed after an earlier write failed.
        () => {},
      )
      .then(
        // Write the latest project registry after preceding writes finish.
        () => writeJson(resolve(this.directory, 'projects.json'), {
          schemaVersion: REGISTRY_SCHEMA_VERSION, projects: this.projects,
        }),
      );
    return this.writes;
  }

  // Save project metadata before the analysis collections.
  saveUnderstanding(id: string, understanding: ProjectUnderstanding) {
    const { schemaVersion, updatedAt = null, nextPrompts = {}, ...analyses } = understanding;

    return writeJson(this.path(id, 'understanding.json'), {
      schemaVersion, updatedAt, nextPrompts, ...analyses,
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
    if (!this.projects.includes(project)) throw fail('Project not found.', 404);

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
    return structuredClone(this.projects);
  }

  // Find a registered project or report that it is missing.
  async get(id: string) {
    await this.initializing;
    const project = this.projects.find(
      // Match a registered project by its stable identifier.
      (entry) => entry.id === id,
    );
    if (!project) throw fail('Project not found.', 404);

    return project;
  }

  // Validate a display name while excluding the project being renamed.
  validateProjectName(name: unknown, projectId?: string) {
    if (typeof name !== 'string' || !name.trim())
      throw fail('Enter a project name.');
    const trimmed = name.trim();
    if (trimmed.length > 100)
      throw fail('Project names must be 100 characters or fewer.');
    if (
      this.projects.some(
        // Display-name uniqueness is independent of stable directory-based IDs.
        (entry) => entry.id !== projectId &&
          entry.name.trim().toLowerCase() === trimmed.toLowerCase(),
      )
    )
      throw fail(
        'A project with this name is already in your project picker. Choose a different name.',
        409,
      );

    return trimmed;
  }

  // Change only the display name, preserving the source root and saved analyses.
  async renameProject(id: string, name: unknown) {
    const project = await this.get(id);
    if (this.closed) throw fail('CodeScope is shutting down. Try again after restarting.', 503);
    if (this.edits.has(id)) throw fail('A project change is being saved. Try again shortly.', 409);

    // Reserve the name synchronously so concurrent additions and renames see it.
    project.name = this.validateProjectName(name, id);
    await this.saveRegistry();

    return structuredClone(project);
  }

  // Register a local directory with empty analysis collections.
  async add({ path, name }: { path?: unknown; name?: unknown }) {
    await this.initializing;
    const root = await validateRoot(path);
    if (
      this.projects.some(
        // Reject a directory that is already registered.
        (project) => project.root === root,
      )
    )
      throw fail('This directory is already in your project picker.', 409);
    if (name !== undefined && (typeof name !== 'string' || name.trim().length > 100))
      throw fail('Project names must be 100 characters or fewer.');
    const usedNames = await this.usedProjectNames();
    // Include projects registered while the filesystem names were being read.
    for (const project of this.projects) usedNames.add(project.id.toLowerCase());
    const project: ProjectRecord = {
      id: allocateProjectId(root, usedNames),
      name: this.validateProjectName(name?.trim() || basename(root)),
      root,
      createdAt: new Date().toISOString(),
    };
    // Registration is synchronous after canonical-path validation, so duplicate adds cannot race.
    if (
      this.projects.some(
        // Recheck duplicates after asynchronous path validation completes.
        (entry) => entry.root === root,
      )
    )
      throw fail('This directory is already in your project picker.', 409);
    this.projects.push(project);
    await this.saveUnderstanding(project.id, createEmptyUnderstanding());
    await this.saveRegistry();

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
    if (!this.projects.includes(project)) throw fail('Project not found.', 404);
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
    if (citationId === null || !Object.hasOwn(citations, citationId))
      throw fail('Saved citation not found.', 404);

    return citations[citationId];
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
      deck: expandCitationReferences(exportDeck, citations, baseline?.files),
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
        this.projects = this.projects.filter(
          // Preserve every other project's registration.
          (entry) => entry !== project,
        );
        await this.saveRegistry();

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
    if (kind === 'presentation' &&
      (typeof feature !== 'string' || !feature.trim() || feature.length > 4000))
      throw fail('Enter a presentation topic in 1–4,000 characters.');
    if (kind === 'json-schemas' &&
      (typeof feature !== 'string' || !feature.trim() || feature.length > 4000))
      throw fail('Enter a JSON Schema query in 1–4,000 characters.');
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
      feature: !['directories', 'endpoints'].includes(kind)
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
    await this.saveRegistry();
    this.analysisJobs.startNextJob();

    return structuredClone(job);
  }

  // Apply one saved-result action under the project's edit lock.
  async changeAnalysis(id: string, kind: string, analysisId: string, action: string, input: unknown) {
    const project = await this.get(id);
    if (!isAnalysisKind(kind) ||
        !['rerun', 'modify', 'duplicate', 'rename', 'delete'].includes(action))
      throw fail('Unknown analysis action.');
    if (kind === 'endpoints' && ['modify', 'duplicate'].includes(action))
      throw fail('Endpoints discovery can only be rerun or deleted.');
    const text = typeof input === 'string' ? input.trim() : '';
    if (action === 'modify') {
      if (kind === 'directories') throw fail('Directory analysis cannot be modified with a prompt.');
      if (!text || typeof input !== 'string' || input.length > 4000)
        throw fail('Describe the modification in 1–4,000 characters.');
    }
    if (action === 'rename') {
      if (!RENAMABLE_ANALYSIS_KINDS.has(kind)) throw fail('This analysis cannot be renamed.');
      if (!text || text.length > MAX_ANALYSIS_TITLE_LENGTH || /[\r\n]/.test(text))
        throw fail(
          `Enter a single-line analysis title up to ${MAX_ANALYSIS_TITLE_LENGTH} characters.`,
        );
    }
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
        const target = locateSavedAnalysis(understanding, kind, analysisId);
        if (!target) throw fail('Analysis not found.', 404);
        if (['rerun', 'modify'].includes(action))
          return this.queueAnalysisJob(
            project, ANALYSIS_TYPES[kind].stage, savedAnalysisRequest(kind, target.analysis),
            analysisId, action === 'modify' ? text : undefined,
          );

        let resultId = analysisId;
        if (action === 'rename') {
          const currentTitle = 'title' in target.analysis ? target.analysis.title : undefined;
          if (text === (target.analysis.customTitle ?? currentTitle))
            return { kind, analysisId };
          // Older results can still rely on the generated title as their original request.
          target.analysis.customTitle = text;
        } else if (action === 'duplicate') {
          if (!target.entries) throw fail('The directories analysis cannot be duplicated.');
          const title = copiedAnalysisTitle(target.entries, target.analysis);
          const copy = {
            ...structuredClone(target.analysis),
            id: randomUUID(),
            ...(target.analysis.customTitle ? { customTitle: title } : { title }),
            createdAt: new Date().toISOString(),
          };
          target.entries.splice(target.index + 1, 0, copy);
          resultId = copy.id;
        } else if (kind === 'directories') understanding.directoryAnalysis = null;
        else if (kind === 'endpoints') understanding.endpointAnalyses = [];
        else target.entries?.splice(target.index, 1);

        understanding.updatedAt = new Date().toISOString();
        await this.saveUnderstanding(id, understanding);

        return { kind, analysisId: resultId };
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
  async deleteArchitectureNode(id: string, diagramId: string, nodeId: string) {
    const project = await this.get(id);
    if (this.closed) throw fail('CodeScope is shutting down. Try again after restarting.', 503);
    if (isJobActive(project.job))
      throw fail('Wait for the current analysis to finish before editing this diagram.', 409);
    if (this.edits.has(id)) throw fail('A diagram edit is being saved. Try again shortly.', 409);
    const edit = (
      // Load and atomically save the selected diagram's node deletion.
      async () => {
        const understanding = await readUnderstanding(
          this.path(id, 'understanding.json'),
          createEmptyUnderstanding(),
        );
        const graph = (understanding.architectures || []).find(
          // Find the saved diagram by its stable ID.
          (entry) => entry.id === diagramId,
        );
        if (!graph) throw fail('Architecture diagram not found.', 404);
        if (
          !graph.nodes.some(
            // Confirm that the selected diagram still contains the node.
            (node) => node.id === nodeId,
          )
        )
          throw fail('Diagram node not found.', 404);
        const edges = graph.edges.filter(
          // Keep connections that do not touch the deleted node.
          (edge) => edge.from !== nodeId && edge.to !== nodeId,
        );
        const deletedConnections = graph.edges.length - edges.length;
        graph.nodes = graph.nodes.filter(
          // Keep all diagram nodes except the selected one.
          (node) => node.id !== nodeId,
        );
        graph.edges = edges;
        understanding.updatedAt = new Date().toISOString();
        await this.saveUnderstanding(id, understanding);

        return { deletedNodeId: nodeId, deletedConnections };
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
    await this.saveRegistry();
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
    await this.writes;
  }
}
