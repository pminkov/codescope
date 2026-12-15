import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { AnalysisStage } from '../shared/analysis.js';
import type {
  AnalysisJob, JobPromptFile, JobPrompts, JobUpdate, ProjectRecord,
} from '../shared/project.js';
import { AnalysisJobExecutor, type AnalysisJobExecutorOptions } from './analysis-job-executor.mjs';
import { AnalysisJobQueue } from './analysis-job-queue.mjs';
import { prepareJobHistory, pruneJobHistory } from './job-history.mjs';
import { hasErrorCode } from './json-record.mjs';
import { fail } from './project-index.mjs';
import { ANALYSIS_TYPES } from './project-saved-analyses.mjs';
import { writeJson } from './storage-format.mjs';

const ANALYSIS_JOB_KINDS = new Set<AnalysisStage>(Object.values(ANALYSIS_TYPES).map(
  // Use the worker stage shared by each analysis type and its saved results.
  ({ stage }) => stage,
));
const JOB_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;
const MAX_JOB_MESSAGES = 4;
const MAX_REQUEST_LENGTH = 4000;

const REQUIRED_REQUEST_ERRORS: Partial<Record<AnalysisStage, string>> = {
  flow: 'Describe a code flow in 1–4,000 characters.',
  sequence: 'Describe a sequence in 1–4,000 characters.',
  presentation: 'Enter a presentation topic in 1–4,000 characters.',
  'json-schemas': 'Enter a JSON Schema query in 1–4,000 characters.',
};

const UNSCOPED_DISCOVERY_LABELS: Partial<Record<AnalysisStage, string>> = {
  endpoints: 'Endpoints',
  database: 'Database',
};

interface AnalysisJobServiceOptions extends Omit<AnalysisJobExecutorOptions, 'updateJob'> {
  saveRegistry: () => Promise<void>;
}

// Recognize supported analysis stages from incoming requests.
export function isAnalysisStage(kind: unknown): kind is AnalysisStage {
  return typeof kind === 'string' && (ANALYSIS_JOB_KINDS as ReadonlySet<string>).has(kind);
}

// Recognize jobs that are queued or currently running.
export function isJobActive(job?: AnalysisJob | null): boolean {
  return job?.status === 'queued' || job?.status === 'running';
}

// Validate the request text for the selected analysis stage.
function validateAnalysisRequest(kind: AnalysisStage, feature: unknown) {
  if (kind === 'class-graph' || kind === 'classes') {
    if (feature === undefined || feature === '') return;
    if (typeof feature !== 'string' || feature.length > MAX_REQUEST_LENGTH ||
      feature.includes('\0') || feature.split('/').some(
        // Check path segments literally before the worker verifies directory eligibility.
        (part) => !part || part === '.' || part === '..',
      )) throw fail('Choose a project-relative directory.');
    return feature;
  }

  const invalidText = typeof feature !== 'string' || feature.length > MAX_REQUEST_LENGTH;
  const requiredError = REQUIRED_REQUEST_ERRORS[kind];
  if (requiredError && (invalidText || !feature.trim())) throw fail(requiredError);

  if ((kind === 'architecture' || kind === 'architecture-drill') &&
      feature !== undefined && invalidText)
    throw fail('Enter an architecture question of up to 4,000 characters, or leave it blank.');

  if ((kind === 'nouns' || kind === 'areas') && feature !== undefined && invalidText)
    throw fail(`Describe the ${kind} scope in 4,000 characters or fewer, or leave it blank.`);

  if (kind === 'disk-layout' && feature !== undefined && feature !== null && invalidText)
    throw fail('Enter a Disk Layout query of up to 4,000 characters, or leave it blank.');

  const discovery = UNSCOPED_DISCOVERY_LABELS[kind];
  if (discovery && feature !== undefined)
    throw fail(`${discovery} discovery covers the entire project and does not accept a scope.`);

  return typeof feature === 'string' ? feature : undefined;
}

// Keep the latest distinct progress updates with their recorded timestamps.
function recordJobMessage(job: AnalysisJob, message: string, timestamp = new Date().toISOString()) {
  const messages = job.messages ?? [];
  if (messages.at(-1)?.message !== message) messages.push({ message, timestamp });
  job.message = message;
  job.messages = messages.slice(-MAX_JOB_MESSAGES);
}

// Persist job state and coordinate submission, cancellation, and restart recovery.
export class AnalysisJobService {
  #saveRegistry: () => Promise<void>;
  #projectPath: AnalysisJobExecutorOptions['projectPath'];
  readonly queue: AnalysisJobQueue;

  // Connect one executor and queue to project storage and assistant selection.
  constructor({ saveRegistry, ...executorOptions }: AnalysisJobServiceOptions) {
    this.#saveRegistry = saveRegistry;
    this.#projectPath = executorOptions.projectPath;
    const executor = new AnalysisJobExecutor({
      ...executorOptions,
      updateJob: this.updateJob.bind(this),
    });
    this.queue = new AnalysisJobQueue(executor.executeJob.bind(executor));
  }

  // Mark abandoned jobs interrupted and reconcile their on-disk history.
  async recover(projects: readonly ProjectRecord[]) {
    let recoveredJob = false;

    for (const project of projects) {
      const job = project.job;
      if (job && isJobActive(job)) {
        recoveredJob = true;
        job.status = 'interrupted';
        recordJobMessage(job, 'The server restarted before analysis finished. Retry when ready.');
        job.finishedAt = new Date().toISOString();
      }

      const directory = await prepareJobHistory(this.#projectPath(project.id, '.'));
      if (job?.startedAt && JOB_ID_PATTERN.test(job.id))
        await writeJson(resolve(directory, job.id, 'job.json'), job);
      await pruneJobHistory(directory, job?.id);
    }

    if (recoveredJob) await this.#saveRegistry();
  }

  // Validate an incoming request before reserving a spot in the queue.
  enqueue(project: ProjectRecord, kind: AnalysisStage, input?: unknown) {
    const feature = validateAnalysisRequest(kind, input);
    return this.queueJob(project, kind, feature);
  }

  // Record a new job and reserve its queue position, optionally replacing a saved result.
  async queueJob(
    project: ProjectRecord, kind: AnalysisStage, feature?: string | null, analysisId?: string,
    modificationPrompt?: string,
  ) {
    const job: AnalysisJob = {
      id: randomUUID(),
      kind,
      feature: kind === 'class-graph' || kind === 'classes' ? feature || null
        : ['directories', 'endpoints', 'database'].includes(kind) ? null : feature?.trim() || null,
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
    this.queue.enqueue(project, job);
    await this.#saveRegistry();
    this.queue.startNextJob();

    return structuredClone(job);
  }

  // Persist a job status or progress update with its new timestamp.
  async updateJob(job: AnalysisJob, changes: JobUpdate) {
    const updatedAt = new Date().toISOString();
    if (typeof changes.message === 'string') recordJobMessage(job, changes.message, updatedAt);
    Object.assign(job, changes, { updatedAt });
    await this.#saveRegistry();
  }

  // Signal a running worker or mark a queued job cancelled before dispatch.
  async cancel(project: ProjectRecord) {
    const job = project.job;
    if (!job || !isJobActive(job)) throw fail('There is no active analysis to cancel.', 409);

    if (this.queue.abortRunningJob(job.id)) {
      await this.updateJob(job, { message: 'Stopping the analysis worker…' });
    } else {
      await this.updateJob(job, {
        status: 'cancelled',
        message: 'Queued analysis cancelled.',
        finishedAt: new Date().toISOString(),
      });
    }

    return structuredClone(job);
  }

  // Read saved prompts and output schemas using only known stage filenames.
  async jobPrompts(project: ProjectRecord, jobId: string): Promise<JobPrompts> {
    if (!JOB_ID_PATTERN.test(jobId)) throw fail('Invalid job ID.');
    const directory = this.#projectPath(project.id, `last_jobs/${jobId}`);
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
}
