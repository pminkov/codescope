import { resolve } from 'node:path';
import type { AnalysisStage, SourceSnapshot } from '../shared/analysis.js';
import type { AnalysisJob, JobDiagnostics, ProjectRecord } from '../shared/project.js';
import { captureAnalysisResult, referencedCitationIds } from './citation-store.mjs';
import { prepareJobHistory, pruneJobHistory } from './job-history.mjs';
import type { ProjectIndex } from './project-index.mjs';
import type { ProjectScanner } from './project-scanner.mjs';
import { analyzeStage, assistantName, createSnapshot, type AssistantRunner } from './runner.mjs';
import { mergeStageResult, savedAnalysisRevision } from './saved-analyses.mjs';
import { CITATIONS_SCHEMA_VERSION, writeJson } from './storage-format.mjs';
import type { ProjectStore } from './storage.mjs';

const ANALYSIS_MESSAGES: Record<AnalysisStage, string> = {
  'json-schemas': 'Tracing JSON outputs to their producers…',
  presentation: 'Creating slides and custom diagrams for your topic…',
  directories: 'Analyzing directory responsibilities…',
  architecture: 'Diagramming the requested architecture…',
  sequence: 'Tracing interactions for the sequence diagram…',
  areas: 'Mapping responsibilities into nested areas…',
  nouns: 'Identifying nouns and their relationships…',
  endpoints: 'Finding servers and REST endpoints…',
  flow: 'Tracing the requested code flow…',
};

type JobPersistence = Pick<ProjectStore, 'updateJob' | 'loadProjectAnalyses' | 'saveUnderstanding'> &
  { projectPath: ProjectStore['path'] };

interface ExecutorOptions {
  scanner: ProjectScanner;
  resolveAssistantRunner: () => Promise<AssistantRunner>;
  persistence: JobPersistence;
}

// Run an analysis job from source indexing through result publication.
export class AnalysisJobExecutor {
  #scanner;
  #resolveAssistantRunner;
  #persistence;

  // Use the shared scanner, assistant preference, and project persistence operations.
  constructor({ scanner, resolveAssistantRunner, persistence }: ExecutorOptions) {
    this.#scanner = scanner;
    this.#resolveAssistantRunner = resolveAssistantRunner;
    this.#persistence = persistence;
  }

  // Index a project and run its analysis with cancellation and failure recovery.
  async executeJob(project: ProjectRecord, job: AnalysisJob, signal: AbortSignal) {
    const { projectPath, updateJob } = this.#persistence;
    const directory = projectPath(project.id, `last_jobs/${job.id}`);

    try {
      const historyDirectory = await prepareJobHistory(projectPath(project.id, '.'));
      await updateJob(job, {
        status: 'running',
        stage: 'indexing',
        message: 'Indexing directories and hashing source files…',
        startedAt: new Date().toISOString(),
      });
      await writeJson(resolve(directory, 'job.json'), job);
      await pruneJobHistory(historyDirectory, job.id);
      // A missing assistant still leaves a dated job record that can be retried.
      const run = await this.#resolveAssistantRunner();
      await updateJob(job, { assistant: assistantName(run) });
      const index = await this.#scanner.scanForJob(project, job.id, signal);
      signal.throwIfAborted();
      await writeJson(resolve(directory, 'index.json'), index);
      const snapshot = await createSnapshot(
        project,
        index,
        directory,
        signal,
        ['nouns', 'areas', 'sequence', 'presentation', 'json-schemas'].includes(job.kind)
          ? job.feature || '' : '',
      );
      await updateJob(job, { coverage: snapshot.coverage });
      await this.#runAnalysisStage(project, job, index, snapshot, directory, signal, run);

      await updateJob(job, {
        status: 'completed',
        stage: 'ready',
        message: 'Analysis is ready.',
        finishedAt: new Date().toISOString(),
      });
    } catch (error) {
      const cancelled = signal.aborted;
      const diagnostics = error instanceof Error && 'diagnostics' in error
        ? error.diagnostics as JobDiagnostics : undefined;
      const reason = error instanceof Error ? error.message : String(error);
      await updateJob(job, {
        status: cancelled ? 'cancelled' : 'failed',
        ...(!cancelled && diagnostics && { diagnostics }),
        message: cancelled
          ? 'Analysis cancelled. Completed results are still available.'
          : reason.slice(-2500),
        finishedAt: new Date().toISOString(),
      }).catch(
        // Preserve the original job failure if its status cannot be saved.
        () => {},
      );
    } finally {
      await writeJson(resolve(directory, 'job.json'), job).catch(
        // Report debug storage failures without replacing the analysis outcome.
        (error) => console.error('Could not save debugging job metadata:', error),
      );
    }
  }

  // Run the requested analysis and persist its result and citations.
  async #runAnalysisStage(
    project: ProjectRecord, job: AnalysisJob, index: ProjectIndex, snapshot: SourceSnapshot,
    directory: string, signal: AbortSignal, run: AssistantRunner,
  ) {
    const { projectPath, updateJob, loadProjectAnalyses, saveUnderstanding } = this.#persistence;
    const stage = job.kind;
    const { understanding, citations } = await loadProjectAnalyses(project, signal);
    const citationPath = projectPath(project.id, 'citations.json');
    const citationDocument = { schemaVersion: CITATIONS_SCHEMA_VERSION, citations };

    signal.throwIfAborted();
    await updateJob(job, {
      stage,
      message: job.modificationPrompt ? 'Modifying the selected analysis…'
        : stage === 'architecture' && !job.feature ? 'Building the system architecture…'
          : ANALYSIS_MESSAGES[stage],
    });
    let lastProgress = 0;
    const validated = await analyzeStage({
      stage,
      project,
      index,
      snapshot,
      jobDirectory: directory,
      feature: job.feature,
      understanding,
      revision: savedAnalysisRevision(understanding, stage, job, citations),
      signal,
      run,

      // Throttle progress writes and ignore messages after cancellation.
      onProgress: (message) => {
        if (Date.now() - lastProgress < 1500 || signal.aborted) return;
        lastProgress = Date.now();
        // Keep progress persistence failures from interrupting analysis.
        updateJob(job, { message }).catch(() => {});
      },
    });
    signal.throwIfAborted();
    // Publish evidence first so an interrupted save can leave only unreferenced excerpts.
    const { added, result } = captureAnalysisResult(validated, snapshot, citations);
    const resultId = mergeStageResult(understanding, result, job, index, snapshot);
    if (added) await writeJson(citationPath, citationDocument);
    await saveUnderstanding(project.id, understanding);
    await updateJob(job, { resultId });

    // Prune unreferenced evidence only after successfully saving the result.
    signal.throwIfAborted();
    const retained = referencedCitationIds(understanding);
    let removed = false;
    for (const id of Object.keys(citations)) {
      if (retained.has(id)) continue;
      delete citations[id];
      removed = true;
    }
    if (removed) await writeJson(citationPath, citationDocument);
  }
}
