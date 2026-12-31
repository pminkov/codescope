import { resolve } from 'node:path';
import type { AnalysisStage, NormalizedResult, SourceSnapshot } from '../shared/analysis.js';
import type { AnalysisJob, JobDiagnostics, JobUpdate, ProjectRecord } from '../shared/project.js';
import { prepareJobHistory, pruneJobHistory } from './job-history.mjs';
import type { ProjectAnalysisStore } from './project-analysis-store.mjs';
import type { ProjectIndex } from './project-index.mjs';
import type { ProjectScanner } from './project-scanner.mjs';
import { analyzeStage, assistantName, createSnapshot, type AssistantRunner } from './runner.mjs';
import { ProjectSavedAnalyses } from './project-saved-analyses.mjs';
import { scannedClassGraph } from './class-enrichment.mjs';
import { writeJson } from './storage-format.mjs';

const ANALYSIS_MESSAGES: Record<AnalysisStage, string> = {
  'json-schemas': 'Tracing JSON outputs to their producers…',
  'disk-layout': 'Tracing writes to their storage destinations…',
  database: 'Finding databases, tables, and field definitions…',
  presentation: 'Creating slides and custom diagrams for your topic…',
  directories: 'Analyzing directory responsibilities…',
  architecture: 'Diagramming the requested architecture…',
  'architecture-drill': 'Mapping components and connections at each level…',
  'class-graph': 'Saving the classes and relationships found by Code Scan…',
  classes: 'Explaining classes and connections with AI…',
  sequence: 'Tracing interactions for the sequence diagram…',
  areas: 'Mapping responsibilities into nested areas…',
  nouns: 'Identifying nouns and their relationships…',
  endpoints: 'Finding servers and REST endpoints…',
  flow: 'Tracing the requested code flow…',
};

export interface AnalysisJobExecutorOptions {
  scanner: ProjectScanner;
  resolveAssistantRunner: () => Promise<AssistantRunner>;
  projectPath: (id: string, name: string) => string;
  updateJob: (job: AnalysisJob, changes: JobUpdate) => Promise<void>;
  loadProjectAnalyses: (
    project: ProjectRecord, signal: AbortSignal,
  ) => ReturnType<ProjectAnalysisStore['load']>;
  analysisStore: Pick<ProjectAnalysisStore, 'saveResult' | 'pruneCitations'>;
}

// Run an analysis job from source indexing through result publication.
export class AnalysisJobExecutor {
  #options: AnalysisJobExecutorOptions;

  // Use the shared scanner, assistant preference, and project persistence operations.
  constructor(options: AnalysisJobExecutorOptions) {
    this.#options = options;
  }

  // Index a project and run its analysis with cancellation and failure recovery.
  async executeJob(project: ProjectRecord, job: AnalysisJob, signal: AbortSignal) {
    const { projectPath, updateJob, resolveAssistantRunner, scanner } = this.#options;
    const directory = projectPath(project.id, `last_jobs/${job.id}`);

    try {
      const graphJob = job.kind === 'class-graph' || job.kind === 'classes';
      const historyDirectory = await prepareJobHistory(projectPath(project.id, '.'));
      await updateJob(job, {
        status: 'running',
        stage: 'indexing',
        message: graphJob ? 'Building the class graph with Code Scan…'
          : 'Indexing directories and hashing source files…',
        startedAt: new Date().toISOString(),
      });
      await writeJson(resolve(directory, 'job.json'), job);
      await pruneJobHistory(historyDirectory, job.id);

      // Check availability before indexing, except for the entirely local graph.
      const run = job.kind === 'class-graph' ? undefined : await resolveAssistantRunner();
      if (run) await updateJob(job, { assistant: assistantName(run) });
      const index = await scanner.scanForJob(
        project, job.id, signal, graphJob ? job.feature ?? '' : undefined,
      );
      signal.throwIfAborted();
      await writeJson(resolve(directory, 'index.json'), index);

      await this.#runAnalysisStage(project, job, index, directory, signal, run);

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
    project: ProjectRecord, job: AnalysisJob, index: ProjectIndex, directory: string,
    signal: AbortSignal, run?: AssistantRunner,
  ) {
    const { updateJob, loadProjectAnalyses, analysisStore } = this.#options;
    const stage = job.kind;
    const files = await loadProjectAnalyses(project, signal);
    const { understanding, citations } = files;
    const analyses = new ProjectSavedAnalyses(understanding);

    signal.throwIfAborted();
    const revision = run ? analyses.revisionForJob(job, citations) : undefined;
    let snapshot: SourceSnapshot | undefined;
    if (run) {
      const requestedScope = [
        'nouns', 'areas', 'architecture-drill', 'sequence', 'presentation', 'json-schemas',
        'disk-layout',
      ].includes(stage) ? job.feature || '' : '';
      // A saved modification can request test writes even when the original query was blank.
      const focus = stage === 'disk-layout' && revision
        ? [requestedScope, ...revision.instructions, revision.prompt].join('\n') : requestedScope;
      snapshot = await createSnapshot(project, index, directory, signal, focus, stage);
      await updateJob(job, { coverage: snapshot.coverage });
    }

    await updateJob(job, {
      stage,
      message: job.modificationPrompt ? 'Modifying the selected analysis…'
        : stage === 'architecture' && !job.feature ? 'Building the system architecture…'
          : ANALYSIS_MESSAGES[stage],
    });
    let lastProgress = 0;
    let validated: NormalizedResult;
    if (run && snapshot) {
      validated = await analyzeStage({
        run, snapshot, stage, project, index, signal, understanding, revision,
        jobDirectory: directory, feature: job.feature,

        // The next job update saves these even if validation fails or the job was cancelled.
        onCodexMetrics: (metrics) => { job.codexMetrics = metrics; },

        // Throttle progress writes and ignore messages after cancellation.
        onProgress: (message) => {
          if (Date.now() - lastProgress < 1500 || signal.aborted) return;
          lastProgress = Date.now();
          // Keep progress persistence failures from interrupting analysis.
          updateJob(job, { message }).catch(() => {});
        },
      });
    } else {
      validated = { stage: 'class-graph', value: structuredClone(scannedClassGraph(index)) };
    }

    signal.throwIfAborted();
    let captured;
    if (validated.stage === 'class-graph' || validated.stage === 'classes') {
      captured = await citations.captureClassGraph(
        validated, project.root, index, signal, snapshot,
      );
    } else {
      if (!snapshot) throw new Error('No source snapshot for this analysis.');
      captured = citations.captureAnalysisResult(validated, snapshot);
    }

    signal.throwIfAborted();
    const { added, result } = captured;
    const resultId = analyses.mergeStageResult(result, job, index, snapshot);
    await analysisStore.saveResult(project.id, files, added);
    await updateJob(job, { resultId });

    // Prune unreferenced evidence only after successfully saving the result.
    signal.throwIfAborted();
    await analysisStore.pruneCitations(project.id, files);
  }
}
