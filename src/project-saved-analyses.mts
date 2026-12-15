import { randomUUID } from 'node:crypto';
import type {
  AnalysisMetadata, AnalysisRevision, AnalysisStage, CapturedResult,
  ProjectUnderstanding, SavedDirectoryAnalysis, SavedResult, SourceSnapshot,
} from '../shared/analysis.js';
import type { AnalysisJob } from '../shared/project.js';
import { MAX_ANALYSIS_TITLE_LENGTH, RENAMABLE_ANALYSIS_KINDS } from '../public/analysis-types.js';
import type { ProjectCitationStore } from './citation-store.mjs';
import { hasOwnKey } from './json-record.mjs';
import { fail, type ProjectIndex } from './project-index.mjs';
import { buildAnalysisTask } from './runner.mjs';

export const ANALYSIS_TYPES = {
  directories: { collection: null, stage: 'directories', request: null },
  architecture: { collection: 'architectures', stage: 'architecture', request: 'requestedQuestion' },
  'architecture-drill': {
    collection: 'architectureDrills', stage: 'architecture-drill', request: 'requestedQuestion',
  },
  'class-graph': { collection: 'classGraphs', stage: 'class-graph', request: null },
  'class-graph-ai': { collection: 'classAnalyses', stage: 'classes', request: null },
  flows: { collection: 'flows', stage: 'flow', request: 'requestedFeature' },
  nouns: { collection: 'nounAnalyses', stage: 'nouns', request: 'requestedScope' },
  areas: { collection: 'areaAnalyses', stage: 'areas', request: 'requestedScope' },
  sequences: { collection: 'sequences', stage: 'sequence', request: 'requestedQuestion' },
  endpoints: { collection: 'endpointAnalyses', stage: 'endpoints', request: null },
  presentations: { collection: 'presentations', stage: 'presentation', request: 'requestedTopic' },
  'json-schemas': {
    collection: 'jsonSchemaAnalyses', stage: 'json-schemas', request: 'requestedQuestion',
  },
  'disk-layout': {
    collection: 'diskLayoutAnalyses', stage: 'disk-layout', request: 'requestedQuestion',
  },
  database: { collection: 'databaseAnalyses', stage: 'database', request: null },
} as const;

export type AnalysisKind = keyof typeof ANALYSIS_TYPES;
type CollectionAnalysisKind = Exclude<AnalysisKind, 'directories'>;
const ANALYSIS_ACTIONS = ['rerun', 'modify', 'duplicate', 'rename', 'delete'] as const;
type AnalysisEdit = Exclude<(typeof ANALYSIS_ACTIONS)[number], 'rerun' | 'modify'>;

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

// Recover the original question, including older results without request metadata.
function originalAnalysisRequest(
  kind: AnalysisKind, analysis: SavedResult | SavedDirectoryAnalysis,
) {
  const field = ANALYSIS_TYPES[kind].request;
  if (!field || !('id' in analysis) ||
    ['nouns', 'areas'].includes(kind) && !analysis.requestedScope)
    return null;
  if (['disk-layout', 'architecture-drill'].includes(kind) && !analysis.requestedQuestion)
    return null;
  if (kind === 'architecture' && (analysis.id === 'overview' || analysis.requestedQuestion === null))
    return null;
  const request = analysis[field] || analysis.title;
  if (typeof request !== 'string' || !request.trim() || request.length > 4000)
    throw fail('This saved analysis does not have a valid request to rerun.');

  return request.trim();
}

// Give repeated copies recognizable names while keeping every result's ID independent.
function copiedAnalysisTitle(entries: SavedResult[], analysis: SavedResult) {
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

// Manage the saved results in one loaded project document.
export class ProjectSavedAnalyses {
  #understanding: ProjectUnderstanding;

  // Bind operations to the document loaded for this request or job.
  constructor(understanding: ProjectUnderstanding) {
    this.#understanding = understanding;
  }

  // Validate the action and its text before the store takes an edit lock.
  static validateAction(kind: string, action: string, input: unknown) {
    const validAction = ANALYSIS_ACTIONS.find(
      // Keep the validated action typed for the store's dispatch.
      (candidate) => candidate === action,
    );
    if (!isAnalysisKind(kind) || !validAction) throw fail('Unknown analysis action.');
    if (kind === 'endpoints' && validAction === 'duplicate')
      throw fail('The endpoint inventory cannot be duplicated.');
    if ((kind === 'class-graph' || kind === 'class-graph-ai') &&
      (validAction === 'rerun' || validAction === 'modify'))
      throw fail('Create a new analysis to refresh the class graph.');

    const text = typeof input === 'string' ? input.trim() : '';
    if (validAction === 'modify') {
      if (kind === 'directories')
        throw fail('Directory analysis cannot be modified with a prompt.');
      if (!text || typeof input !== 'string' || input.length > 4000)
        throw fail('Describe the modification in 1–4,000 characters.');
    }
    if (validAction === 'rename') {
      if (!RENAMABLE_ANALYSIS_KINDS.has(kind)) throw fail('This analysis cannot be renamed.');
      if (!text || text.length > MAX_ANALYSIS_TITLE_LENGTH || /[\r\n]/.test(text))
        throw fail(
          `Enter a single-line analysis title up to ${MAX_ANALYSIS_TITLE_LENGTH} characters.`,
        );
    }

    return { kind, action: validAction, text };
  }

  // Resolve the stage and original request for a saved result's rerun or modification.
  requestForRerun(kind: AnalysisKind, analysisId: string) {
    const target = this.#locateAnalysis(kind, analysisId);
    if (!target) throw fail('Analysis not found.', 404);

    return {
      stage: ANALYSIS_TYPES[kind].stage,
      feature: originalAnalysisRequest(kind, target.analysis),
    };
  }

  // Rename, copy, or remove a selected result and report whether the document needs saving.
  applyEdit(kind: AnalysisKind, analysisId: string, action: AnalysisEdit, text: string) {
    const target = this.#locateAnalysis(kind, analysisId);
    if (!target) throw fail('Analysis not found.', 404);

    let resultId = analysisId;
    if (action === 'rename') {
      const currentTitle = 'title' in target.analysis ? target.analysis.title : undefined;
      if (text === (target.analysis.customTitle ?? currentTitle))
        return { analysisId, changed: false };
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
    } else if (kind === 'directories') {
      this.#understanding.directoryAnalysis = null;
    } else if (kind === 'endpoints') {
      this.#understanding.endpointAnalyses = [];
    } else {
      target.entries?.splice(target.index, 1);
    }

    this.#understanding.updatedAt = new Date().toISOString();
    return { analysisId: resultId, changed: true };
  }

  // Remove one diagram node and its incident edges from the saved result.
  deleteArchitectureNode(diagramId: string, nodeId: string) {
    const diagrams = this.#understanding.architectures || [];
    const graph = diagrams.find(
      // Target the selected diagram by its stable ID.
      (entry) => entry.id === diagramId,
    );
    if (!graph) throw fail('Architecture diagram not found.', 404);
    if (!graph.nodes.some(
      // Confirm the node exists before making any change.
      (node) => node.id === nodeId,
    )) throw fail('Diagram node not found.', 404);

    const edges = graph.edges.filter(
      // Keep connections that do not touch the deleted node.
      (edge) => edge.from !== nodeId && edge.to !== nodeId,
    );
    const deletedConnections = graph.edges.length - edges.length;
    graph.nodes = graph.nodes.filter(
      // Keep all other nodes in the diagram.
      (node) => node.id !== nodeId,
    );
    graph.edges = edges;
    this.#understanding.updatedAt = new Date().toISOString();

    return { deletedNodeId: nodeId, deletedConnections };
  }

  // Edit the saved diagram by its unique ID, leaving the scanned catalog untouched.
  editClassDiagram(analysisId: string, action: unknown, targetId: unknown) {
    const catalogs = [
      ...this.#understanding.classGraphs ?? [], ...this.#understanding.classAnalyses ?? [],
    ];
    const analysis = catalogs.find(
      // Pins and hidden links are private to a single saved result.
      (entry) => entry.id === analysisId,
    );
    if (!analysis) throw fail('Class graph not found.', 404);

    if (action === 'reset') {
      delete analysis.diagram;
    } else if (action === 'pin' || action === 'remove-class' || action === 'remove-relationship') {
      const entries = action === 'remove-relationship' ? analysis.relationships : analysis.classes;
      if (typeof targetId !== 'string' || !entries.some(
        // Reject references to classes or relationships outside this catalog.
        (entry) => entry.id === targetId,
      )) throw fail('Diagram item not found.', 404);

      const diagram = (analysis.diagram ??= {
        expandedClassIds: [], hiddenClassIds: [], hiddenRelationshipIds: [],
      });
      if (action === 'pin') {
        if (!diagram.expandedClassIds.includes(targetId)) diagram.expandedClassIds.push(targetId);
        // Re-pinning an explicitly selected class restores it to the diagram.
        diagram.hiddenClassIds = diagram.hiddenClassIds.filter((id) => id !== targetId);
      } else {
        const hidden = action === 'remove-class' ? diagram.hiddenClassIds
          : diagram.hiddenRelationshipIds;
        if (!hidden.includes(targetId)) hidden.push(targetId);
      }
    } else throw fail('Unknown class diagram action.');

    this.#understanding.updatedAt = new Date().toISOString();
    return analysis.diagram ?? null;
  }

  // Build revision context without exposing the saved source inventory to the model.
  revisionForJob(job: AnalysisJob, citations: ProjectCitationStore): AnalysisRevision | undefined {
    // Rediscovery from the New analysis view also revises the saved endpoint inventory.
    const analysisId = job.analysisId ?? (job.kind === 'endpoints'
      ? this.#understanding.endpointAnalyses?.at(-1)?.id : undefined);
    if (!analysisId) return undefined;
    const kind = collectionKind(job.kind);
    if (!kind) return undefined;
    const target = this.#locateAnalysis(kind, analysisId);
    if (!target) throw fail('The selected analysis no longer exists.', 404);
    const { baseline, coverage, builtInPrompt, customTitle, modificationPrompts = [], ...content } =
      target.analysis;
    if (!job.modificationPrompt && !modificationPrompts.length) return undefined;

    return {
      analysis: citations.expandReferences(content, baseline?.files),
      instructions: modificationPrompts,
      prompt: job.modificationPrompt || null,
    };
  }

  // Merge a generated result with its own complete source baseline and coverage.
  mergeStageResult(
    result: CapturedResult, job: AnalysisJob, index: ProjectIndex, snapshot?: SourceSnapshot,
  ) {
    const understanding = this.#understanding;
    const { stage, value } = result;
    const timestamp = new Date().toISOString();
    const metadata: AnalysisMetadata = {
      baseline: {
        files: { ...index.files, ...snapshot?.fingerprints },
        analyzedAt: timestamp,
        ...(index.tree.path && { directory: index.tree.path }),
      },
      coverage: snapshot?.coverage,
    };
    let key: string = stage;

    // Freeze the built-in wording at creation, even if a future release changes its instructions.
    if (stage !== 'class-graph' && !job.analysisId && (!job.feature || stage === 'classes'))
      metadata.builtInPrompt = buildAnalysisTask(stage, job.feature);
    if (stage === 'endpoints') {
      const previous = understanding.endpointAnalyses?.at(-1);
      if (previous) metadata.builtInPrompt = previous.builtInPrompt;
      const prompts = previous?.modificationPrompts;
      if (job.modificationPrompt)
        metadata.modificationPrompts = [...(prompts ?? []), job.modificationPrompt];
      else if (prompts)
        metadata.modificationPrompts = prompts;

      key = previous?.id || 'endpoints';
      // Publish one project-wide inventory after the discovery or revision passes validation.
      understanding.endpointAnalyses = [{
        ...value, ...metadata,
        id: key, createdAt: previous?.createdAt || timestamp,
      }];
    } else if (job.analysisId && stage !== 'directories') {
      const kind = collectionKind(stage);
      const target = kind && this.#locateAnalysis(kind, job.analysisId);
      if (!target?.entries) throw fail('The analysis being rerun no longer exists.', 404);
      key = target.analysis.id;
      // The stage chooses both the collection and the schema for the replacement payload.
      target.entries[target.index] = Object.assign(
        {}, target.analysis, value, metadata, { id: key },
      );
      if (job.modificationPrompt)
        target.entries[target.index].modificationPrompts = [
          ...(target.analysis.modificationPrompts || []), job.modificationPrompt,
        ];
    } else if (stage === 'directories') {
      if (understanding.directoryAnalysis)
        metadata.builtInPrompt = understanding.directoryAnalysis.builtInPrompt;
      understanding.directoryAnalysis = { ...value, ...metadata };
    } else if (stage === 'architecture') {
      key = randomUUID();
      (understanding.architectures ||= []).push({
        ...value, ...metadata,
        id: key,
        requestedQuestion: job.feature,
        createdAt: timestamp,
      });
    } else if (stage === 'architecture-drill') {
      key = randomUUID();
      (understanding.architectureDrills ||= []).push({
        ...value, ...metadata, id: key, requestedQuestion: job.feature, createdAt: timestamp,
      });
    } else if (stage === 'classes' || stage === 'class-graph') {
      key = randomUUID();
      const collection = stage === 'classes' ? 'classAnalyses' : 'classGraphs';
      const entries = understanding[collection] ??= [];
      const name = job.feature || 'Entire codebase';
      const titles = new Set(entries.map(
        // Repeated scans of the same scope need distinct labels in the sidebar.
        (entry) => entry.customTitle ?? entry.title,
      ));
      let title = name;
      let sequence = 1;
      while (titles.has(title)) title = `${name} (${++sequence})`;

      entries.push({
        ...value, ...metadata, title, id: key, createdAt: timestamp,
        scope: (job.feature ? `Directory ${job.feature} and its subdirectories. `
          : 'Entire codebase. ') + value.scope,
      });
    } else if (stage === 'presentation') {
      key = randomUUID();
      (understanding.presentations ||= []).push({
        ...value, ...metadata,
        id: key,
        requestedTopic: job.feature,
        createdAt: timestamp,
      });
    } else if (stage === 'json-schemas') {
      key = randomUUID();
      (understanding.jsonSchemaAnalyses ||= []).push({
        ...value, ...metadata,
        id: key,
        requestedQuestion: job.feature,
        createdAt: timestamp,
      });
    } else if (stage === 'disk-layout') {
      key = randomUUID();
      (understanding.diskLayoutAnalyses ||= []).push({
        ...value, ...metadata,
        id: key,
        requestedQuestion: job.feature,
        createdAt: timestamp,
      });
    } else if (stage === 'database') {
      key = randomUUID();
      (understanding.databaseAnalyses ||= []).push({
        ...value, ...metadata, id: key, createdAt: timestamp,
      });
    } else if (stage === 'sequence') {
      key = randomUUID();
      (understanding.sequences ||= []).push({
        ...value, ...metadata,
        id: key,
        requestedQuestion: job.feature,
        createdAt: timestamp,
      });
    } else if (stage === 'areas') {
      key = randomUUID();
      (understanding.areaAnalyses ||= []).push({
        ...value, ...metadata,
        id: key,
        requestedScope: job.feature,
        createdAt: timestamp,
      });
    } else if (stage === 'nouns') {
      key = randomUUID();
      (understanding.nounAnalyses ||= []).push({
        ...value, ...metadata,
        id: key,
        requestedScope: job.feature,
        createdAt: timestamp,
      });
    } else {
      key = randomUUID();
      (understanding.flows ||= []).push({
        id: key, ...value, ...metadata, requestedFeature: job.feature,
      });
    }
    understanding.updatedAt = timestamp;

    return key;
  }

  // Locate the selected result and its collection entry when it has one.
  #locateAnalysis(kind: AnalysisKind, id: string) {
    const understanding = this.#understanding;
    if (kind === 'directories')
      return id === 'directories' && understanding.directoryAnalysis
        ? { analysis: understanding.directoryAnalysis } : null;
    const entries: SavedResult[] = understanding[ANALYSIS_TYPES[kind].collection] || [];
    // Endpoint actions target the same single inventory shown in the project view.
    const index = kind === 'endpoints' ? entries.length - 1 : entries.findIndex(
      // Stable result IDs identify both authored and generated analyses.
      (entry) => entry.id === id,
    );

    const analysis = entries[index];
    return analysis?.id === id ? { analysis, entries, index } : null;
  }
}
