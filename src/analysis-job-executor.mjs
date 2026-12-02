import { resolve } from 'node:path';
import { captureCitations, referencedCitationIds } from './citation-store.mjs';
import { prepareJobHistory, pruneJobHistory } from './job-history.mjs';
import { analyzeStage, assistantName, createSnapshot } from './runner.mjs';
import { mergeStageResult, savedAnalysisRevision } from './saved-analyses.mjs';
import { CITATIONS_SCHEMA_VERSION, writeJson } from './storage-format.mjs';

// Run an analysis job from source indexing through staged result publication.
export class AnalysisJobExecutor {
  #scanner;
  #resolveAssistantRunner;
  #persistence;

  // Use the shared scanner, assistant preference, and project persistence operations.
  constructor({ scanner, resolveAssistantRunner, persistence }) {
    this.#scanner = scanner;
    this.#resolveAssistantRunner = resolveAssistantRunner;
    this.#persistence = persistence;
  }

  // Index a project and run its analysis with cancellation and failure recovery.
  async executeJob(project, job, signal) {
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
        ['nouns', 'areas', 'sequence', 'presentation'].includes(job.kind) ? job.feature || '' : '',
      );
      await updateJob(job, { coverage: snapshot.coverage });
      await this.#runAnalysisStages(project, job, index, snapshot, directory, signal, run);

      await updateJob(job, {
        status: 'completed',
        stage: 'ready',
        message: 'Analysis is ready.',
        finishedAt: new Date().toISOString(),
      });
    } catch (error) {
      const cancelled = signal.aborted;
      await updateJob(job, {
        status: cancelled ? 'cancelled' : 'failed',
        ...(!cancelled && error.diagnostics && { diagnostics: error.diagnostics }),
        message: cancelled
          ? 'Analysis cancelled. Completed results are still available.'
          : error.message.slice(-2500),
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

  // Run requested stages in order and persist each successful result.
  async #runAnalysisStages(project, job, index, snapshot, directory, signal, run) {
    const { projectPath, updateJob, loadProjectAnalyses, saveUnderstanding } = this.#persistence;
    const stages =
      {
        directories: ['directories'], flow: ['flow'], architecture: ['architecture'],
        areas: ['areas'], nouns: ['nouns'], sequence: ['sequence'], endpoints: ['endpoints'],
        presentation: ['presentation'],
      }[job.kind] ||
      ['directories', 'architecture'];
    const { understanding, citations } = await loadProjectAnalyses(project, signal);
    const citationPath = projectPath(project.id, 'citations.json');
    const citationDocument = { schemaVersion: CITATIONS_SCHEMA_VERSION, citations };

    for (const stage of stages) {
      signal.throwIfAborted();
      await updateJob(job, {
        stage,
        message:
          job.modificationPrompt
            ? 'Modifying the selected analysis…'
            : stage === 'presentation'
              ? 'Creating slides and custom diagrams for your topic…'
              : stage === 'directories'
                ? 'Analyzing directory responsibilities…'
                : stage === 'architecture'
                  ? job.feature
                    ? 'Diagramming the requested architecture…'
                    : 'Building the system architecture…'
                  : stage === 'sequence'
                    ? 'Tracing interactions for the sequence diagram…'
                    : stage === 'areas'
                      ? 'Mapping responsibilities into nested areas…'
                      : stage === 'nouns'
                        ? 'Identifying nouns and their relationships…'
                        : stage === 'endpoints'
                          ? 'Finding servers and REST endpoints…'
                          : 'Tracing the requested code flow…',
      });
      let lastProgress = 0;
      const result = await analyzeStage({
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
          // Keep progress persistence failures from interrupting the analysis process.
          updateJob(job, { message }).catch(() => {});
        },
      });
      signal.throwIfAborted();
      // Publish evidence first so an interrupted stage can leave only unreferenced excerpts.
      const added = captureCitations(result, snapshot, citations);
      const key = mergeStageResult(understanding, result, stage, job, index, snapshot);
      if (added) await writeJson(citationPath, citationDocument);
      await saveUnderstanding(project.id, understanding);
      if (job.kind !== 'initial')
        await updateJob(job, { resultId: key });
    }

    // Only a fully successful run prunes evidence, after every stage has committed.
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
