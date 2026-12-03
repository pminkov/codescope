import { randomUUID } from 'node:crypto';
import type {
  AnalysisMetadata, AnalysisRevision, AnalysisStage, CapturedResult, CitationStore, NextPrompts,
  ProjectUnderstanding, SavedDirectoryAnalysis, SavedResult, SourceSnapshot,
} from '../shared/analysis.js';
import type { AnalysisJob } from '../shared/project.js';
import { fail, type ProjectIndex } from './project-index.mjs';
import { expandCitationReferences } from './citation-store.mjs';
import { hasOwnKey } from './json-record.mjs';
import { buildAnalysisTask } from './runner.mjs';

export const ANALYSIS_TYPES = {
  directories: { collection: null, stage: 'directories', request: null },
  architecture: { collection: 'architectures', stage: 'architecture', request: 'requestedQuestion' },
  flows: { collection: 'flows', stage: 'flow', request: 'requestedFeature' },
  nouns: { collection: 'nounAnalyses', stage: 'nouns', request: 'requestedScope' },
  areas: { collection: 'areaAnalyses', stage: 'areas', request: 'requestedScope' },
  sequences: { collection: 'sequences', stage: 'sequence', request: 'requestedQuestion' },
  endpoints: { collection: 'endpointAnalyses', stage: 'endpoints', request: null },
  presentations: { collection: 'presentations', stage: 'presentation', request: 'requestedTopic' },
  'json-schemas': {
    collection: 'jsonSchemaAnalyses', stage: 'json-schemas', request: 'requestedQuestion',
  },
} as const;

export type AnalysisKind = keyof typeof ANALYSIS_TYPES;
type CollectionAnalysisKind = Exclude<AnalysisKind, 'directories'>;

// Match URL analysis kinds against their configured actions and result collections.
export function isAnalysisKind(kind: string): kind is AnalysisKind {
  return hasOwnKey(ANALYSIS_TYPES, kind);
}

const COLLECTION_KINDS = (Object.keys(ANALYSIS_TYPES) as AnalysisKind[]).filter(
  // Directory analysis is a single record rather than a collection.
  (kind) => kind !== 'directories',
);

// Resolve the saved collection for a job's worker stage.
function collectionKind(stage: AnalysisStage): CollectionAnalysisKind | undefined {
  return COLLECTION_KINDS.find(
    // A collection always uses the same stage for new and replacement results.
    (kind) => ANALYSIS_TYPES[kind].stage === stage,
  );
}

// Locate a saved result without treating a missing selection as a different analysis.
export function locateSavedAnalysis(
  understanding: ProjectUnderstanding, kind: AnalysisKind, id: string,
) {
  if (kind === 'directories')
    return id === 'directories' && understanding.directoryAnalysis
      ? { analysis: understanding.directoryAnalysis } : null;
  const entries: SavedResult[] = understanding[ANALYSIS_TYPES[kind].collection] || [];
  const index = entries.findIndex(
    // Stable result IDs identify both authored and generated analyses.
    (entry) => entry.id === id,
  );

  return index < 0 ? null : { analysis: entries[index], entries, index };
}

// Recover the original question, including older results without request metadata.
export function savedAnalysisRequest(kind: AnalysisKind, analysis: SavedResult | SavedDirectoryAnalysis) {
  if (kind === 'directories' || kind === 'endpoints' || !('id' in analysis) ||
    ['nouns', 'areas'].includes(kind) && !analysis.requestedScope)
    return null;
  if (kind === 'architecture' && (analysis.id === 'overview' || analysis.requestedQuestion === null))
    return null;
  const request = analysis[ANALYSIS_TYPES[kind].request] || analysis.title;
  if (typeof request !== 'string' || !request.trim() || request.length > 4000)
    throw fail('This saved analysis does not have a valid request to rerun.');

  return request.trim();
}

// Build revision context without exposing the saved source inventory to the model.
export function savedAnalysisRevision(
  understanding: ProjectUnderstanding, stage: AnalysisStage, job: AnalysisJob,
  citations: CitationStore,
): AnalysisRevision | undefined {
  if (!job.analysisId || stage === 'endpoints') return undefined;
  const kind = collectionKind(stage);
  if (!kind) return undefined;
  const target = locateSavedAnalysis(understanding, kind, job.analysisId);
  if (!target) throw fail('The selected analysis no longer exists.', 404);
  const { baseline, coverage, builtInPrompt, customTitle, modificationPrompts = [], ...content } =
    target.analysis;
  if (!job.modificationPrompt && !modificationPrompts.length) return undefined;

  return {
    analysis: expandCitationReferences(content, citations, baseline?.files),
    instructions: modificationPrompts,
    prompt: job.modificationPrompt || null,
  };
}

// Give repeated copies recognizable names while keeping every result's ID independent.
export function copiedAnalysisTitle(entries: SavedResult[], analysis: SavedResult) {
  const base = String(analysis.customTitle ?? analysis.title).replace(/ \(copy(?: \d+)?\)$/, '');
  const titles = new Set(entries.map(
    // Compare visible titles in the selected analysis type.
    (entry) => entry.customTitle ?? entry.title,
  ));
  let name = `${base} (copy)`;
  let number = 1;
  while (titles.has(name)) name = `${base} (copy ${++number})`;

  return name;
}

// Keep suggestions at project level while retaining the result's stage-specific fields.
function analysisContent<T extends { nextPrompts: NextPrompts }>(value: T): Omit<T, 'nextPrompts'> {
  const { nextPrompts, ...content } = value;
  return content;
}

// Save each result with its own complete source baseline and coverage.
export function mergeStageResult(
  understanding: ProjectUnderstanding, result: CapturedResult, job: AnalysisJob,
  index: ProjectIndex, snapshot: SourceSnapshot,
) {
  const { stage, value } = result;
  const timestamp = new Date().toISOString();
  const metadata: AnalysisMetadata = {
    baseline: {
      files: { ...index.files, ...snapshot.fingerprints },
      analyzedAt: timestamp,
    },
    coverage: snapshot.coverage,
  };
  let key: string = stage;

  // Freeze the built-in wording at creation, even if a future release changes its instructions.
  if (!job.feature && !job.analysisId) metadata.builtInPrompt = buildAnalysisTask(stage);
  if (stage === 'endpoints') {
    const previous = understanding.endpointAnalyses?.at(-1);
    if (previous) metadata.builtInPrompt = previous.builtInPrompt;
    key = previous?.id || 'endpoints';
    // Rediscovery replaces the project-wide inventory only after validation succeeds.
    understanding.endpointAnalyses = [{
      ...analysisContent(value), ...metadata, id: key, createdAt: previous?.createdAt || timestamp,
    }];
  } else if (job.analysisId && stage !== 'directories') {
    const kind = collectionKind(stage);
    const target = kind && locateSavedAnalysis(understanding, kind, job.analysisId);
    if (!target?.entries) throw fail('The analysis being rerun no longer exists.', 404);
    key = target.analysis.id;
    // The stage chooses both the collection and the schema for the replacement payload.
    target.entries[target.index] = Object.assign(
      {}, target.analysis, analysisContent(value), metadata, { id: key },
    );
    if (job.modificationPrompt)
      target.entries[target.index].modificationPrompts = [
        ...(target.analysis.modificationPrompts || []), job.modificationPrompt,
      ];
  } else if (stage === 'directories') {
    if (understanding.directoryAnalysis)
      metadata.builtInPrompt = understanding.directoryAnalysis.builtInPrompt;
    understanding.directoryAnalysis = { ...analysisContent(value), ...metadata };
  } else if (stage === 'architecture') {
    key = randomUUID();
    (understanding.architectures ||= []).push({
      ...analysisContent(value), ...metadata,
      id: key,
      requestedQuestion: job.feature,
      createdAt: timestamp,
    });
  } else if (stage === 'presentation') {
    key = randomUUID();
    (understanding.presentations ||= []).push({
      ...analysisContent(value), ...metadata,
      id: key,
      requestedTopic: job.feature,
      createdAt: timestamp,
    });
  } else if (stage === 'json-schemas') {
    key = randomUUID();
    (understanding.jsonSchemaAnalyses ||= []).push({
      ...analysisContent(value), ...metadata,
      id: key,
      requestedQuestion: job.feature,
      createdAt: timestamp,
    });
  } else if (stage === 'sequence') {
    key = randomUUID();
    (understanding.sequences ||= []).push({
      ...analysisContent(value), ...metadata,
      id: key,
      requestedQuestion: job.feature,
      createdAt: timestamp,
    });
  } else if (stage === 'areas') {
    key = randomUUID();
    (understanding.areaAnalyses ||= []).push({
      ...analysisContent(value), ...metadata,
      id: key,
      requestedScope: job.feature,
      createdAt: timestamp,
    });
  } else if (stage === 'nouns') {
    key = randomUUID();
    (understanding.nounAnalyses ||= []).push({
      ...analysisContent(value), ...metadata,
      id: key,
      requestedScope: job.feature,
      createdAt: timestamp,
    });
  } else {
    key = randomUUID();
    (understanding.flows ||= []).push({
      id: key, ...analysisContent(value), ...metadata, requestedFeature: job.feature,
    });
  }
  understanding.nextPrompts = Object.fromEntries(Object.entries(value.nextPrompts).map(
    // Store suggestions once at project level rather than inside every saved analysis.
    ([kind, prompt]) => [kind, prompt.trim()],
  ));
  understanding.updatedAt = timestamp;

  return key;
}
