import { randomUUID } from 'node:crypto';
import { fail } from './analysis.mjs';
import { expandCitationReferences } from './citation-store.mjs';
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
};

// Locate a saved result without treating a missing selection as a different analysis.
export function locateSavedAnalysis(understanding, kind, id) {
  if (kind === 'directories')
    return id === 'directories' && understanding.directoryAnalysis
      ? { analysis: understanding.directoryAnalysis } : null;
  const entries = understanding[ANALYSIS_TYPES[kind].collection] || [];
  const index = entries.findIndex(
    // Stable result IDs identify both authored and generated analyses.
    (entry) => entry.id === id,
  );

  return index < 0 ? null : { analysis: entries[index], entries, index };
}

// Recover the original question, including older results without request metadata.
export function savedAnalysisRequest(kind, analysis) {
  if (['directories', 'endpoints'].includes(kind) ||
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
export function savedAnalysisRevision(understanding, stage, job, citations) {
  if (!job.analysisId || ['directories', 'endpoints'].includes(stage)) return undefined;
  const kind = Object.keys(ANALYSIS_TYPES).find(
    // Resolve the selected result collection from its worker stage.
    (entry) => ANALYSIS_TYPES[entry].stage === stage,
  );
  const target = locateSavedAnalysis(understanding, kind, job.analysisId);
  if (!target) throw fail('The selected analysis no longer exists.', 404);
  const { baseline, coverage, builtInPrompt, modificationPrompts = [], ...content } =
    target.analysis;
  if (!job.modificationPrompt && !modificationPrompts.length) return undefined;

  return {
    analysis: expandCitationReferences(content, citations, baseline?.files),
    instructions: modificationPrompts,
    prompt: job.modificationPrompt || null,
  };
}

// Give repeated copies recognizable names while keeping every result's ID independent.
export function copiedAnalysisTitle(entries, title) {
  const base = String(title).replace(/ \(copy(?: \d+)?\)$/, '');
  const titles = new Set(entries.map(
    // Consider existing names only in the selected analysis type.
    (entry) => entry.title,
  ));
  let name = `${base} (copy)`;
  let number = 1;
  while (titles.has(name)) name = `${base} (copy ${++number})`;

  return name;
}

// Save each result with its own complete source baseline and coverage.
export function mergeStageResult(understanding, result, stage, job, index, snapshot) {
  const timestamp = new Date().toISOString();
  const { nextPrompts, ...content } = result;
  const analysis = {
    ...content,
    baseline: {
      files: { ...index.files, ...snapshot.fingerprints },
      analyzedAt: timestamp,
    },
    coverage: snapshot.coverage,
  };
  let key = stage;

  // Freeze the built-in wording at creation, even if a future release changes its instructions.
  if (!job.feature && !job.analysisId) analysis.builtInPrompt = buildAnalysisTask(stage);
  if (stage === 'endpoints') {
    const previous = understanding.endpointAnalyses?.at(-1);
    if (previous) analysis.builtInPrompt = previous.builtInPrompt;
    key = previous?.id || 'endpoints';
    // Rediscovery replaces the project-wide inventory only after validation succeeds.
    understanding.endpointAnalyses = [{
      ...analysis, id: key, createdAt: previous?.createdAt || timestamp,
    }];
  } else if (job.analysisId && stage !== 'directories') {
    const kind = Object.keys(ANALYSIS_TYPES).find(
      // Map the single rerun stage back to its saved result collection.
      (entry) => ANALYSIS_TYPES[entry].stage === stage,
    );
    const target = locateSavedAnalysis(understanding, kind, job.analysisId);
    if (!target) throw fail('The analysis being rerun no longer exists.', 404);
    key = target.analysis.id;
    target.entries[target.index] = { ...target.analysis, ...analysis, id: key };
    if (job.modificationPrompt)
      target.entries[target.index].modificationPrompts = [
        ...(target.analysis.modificationPrompts || []), job.modificationPrompt,
      ];
  } else if (stage === 'directories') {
    if (understanding.directoryAnalysis)
      analysis.builtInPrompt = understanding.directoryAnalysis.builtInPrompt;
    understanding.directoryAnalysis = analysis;
  } else if (stage === 'architecture') {
    const focused = job.kind === 'architecture';
    key = focused ? randomUUID() : 'overview';
    const graph = {
      ...analysis,
      id: key,
      requestedQuestion: focused ? job.feature : null,
      createdAt: timestamp,
    };
    const graphs = understanding.architectures ||= [];
    if (focused) graphs.push(graph);
    else understanding.architectures = [graph, ...graphs.filter(
      // Retrying initial analysis replaces only the first, overall diagram.
      (entry) => entry.id !== 'overview',
    )];
  } else if (stage === 'presentation') {
    key = randomUUID();
    (understanding.presentations ||= []).push({
      ...analysis,
      id: key,
      requestedTopic: job.feature,
      createdAt: timestamp,
    });
  } else if (stage === 'sequence') {
    key = randomUUID();
    (understanding.sequences ||= []).push({
      ...analysis,
      id: key,
      requestedQuestion: job.feature,
      createdAt: timestamp,
    });
  } else if (['nouns', 'areas'].includes(stage)) {
    key = randomUUID();
    const collection = stage === 'areas' ? 'areaAnalyses' : 'nounAnalyses';
    (understanding[collection] ||= []).push({
      ...analysis,
      id: key,
      requestedScope: job.feature,
      createdAt: timestamp,
    });
  } else {
    key = randomUUID();
    (understanding.flows ||= []).push({ id: key, ...analysis, requestedFeature: job.feature });
  }
  understanding.nextPrompts = Object.fromEntries(Object.entries(nextPrompts).map(
    // Store suggestions once at project level rather than inside every saved analysis.
    ([kind, prompt]) => [kind, prompt.trim()],
  ));
  understanding.updatedAt = timestamp;

  return key;
}
