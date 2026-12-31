import type { RESULT_SCHEMAS, SchemaValue } from '../src/schemas.mjs';

export type AnalysisStage = keyof typeof RESULT_SCHEMAS;
export type GeneratedAnalysis<K extends AnalysisStage> = SchemaValue<(typeof RESULT_SCHEMAS)[K]>;
export type FileHashes = Record<string, string | null>;

export interface SourceLocation {
  path: string;
  line: number;
  endLine?: number;
  symbol: string;
  hash?: string | null;
}

export interface CitationReference {
  citationId: string;
  symbol?: string;
}

export interface SourceExcerpt {
  excerptStartLine: number;
  hasMoreAfter: boolean;
  lines: string[];
  method?: { className: string; name: string };
}

export type CitationExcerpt = Omit<SourceLocation, 'hash'> & SourceExcerpt;

export type CitationEntries = Record<string, CitationExcerpt>;

export interface DisplayCitation extends SourceLocation {
  citationId: string;
  stale?: boolean;
}

// Embedded source fields keep their shape as citations move from a result into storage and back.
export type WithEvidence<T, Evidence> =
  T extends readonly (infer Item)[] ? WithEvidence<Item, Evidence>[] :
  T extends object ? {
    [K in keyof T]: K extends 'sources' | 'calls' ? Evidence[] :
      K extends 'source' ? Evidence | Extract<T[K], null> :
      WithEvidence<T[K], Evidence>;
  } & ('sources' extends keyof T ? object : { sources?: Evidence[] }) : T;

export type NormalizedResult = {
  [K in AnalysisStage]: { stage: K; value: WithEvidence<GeneratedAnalysis<K>, SourceLocation> };
}[AnalysisStage];

export type CapturedResult = {
  [K in AnalysisStage]: { stage: K; value: WithEvidence<GeneratedAnalysis<K>, CitationReference> };
}[AnalysisStage];

export interface SourceBaseline {
  analyzedAt?: string;
  files?: FileHashes;
  directory?: string;
}

export interface SnapshotCoverage {
  included: number;
  total: number;
  bytes: number;
  excludedTestFiles?: number;
  limited: boolean;
}

export interface SourceSnapshot {
  root: string;
  sources: Record<string, string>;
  fingerprints: Record<string, string>;
  coverage: SnapshotCoverage;
}

export interface AnalysisMetadata {
  baseline?: SourceBaseline;
  coverage?: SnapshotCoverage;
  builtInPrompt?: string;
  customTitle?: string;
  modificationPrompts?: string[];
  createdAt?: string;
  requestedFeature?: string | null;
  requestedQuestion?: string | null;
  requestedScope?: string | null;
  requestedTopic?: string | null;
}

export type SavedDirectoryAnalysis =
  WithEvidence<GeneratedAnalysis<'directories'>, CitationReference> &
  AnalysisMetadata & { scope?: string; stack?: unknown };

export interface ClassDiagramState {
  expandedClassIds: string[];
  hiddenClassIds: string[];
  hiddenRelationshipIds: string[];
}

export type ClassDiagramAction = 'pin' | 'remove-class' | 'remove-relationship' | 'reset';

export interface AnalysisCollections {
  architectures: SavedAnalysis<'architecture'>[];
  architectureDrills: SavedAnalysis<'architecture-drill'>[];
  classGraphs: SavedAnalysis<'class-graph'>[];
  classAnalyses: SavedAnalysis<'classes'>[];
  flows: SavedAnalysis<'flow'>[];
  nounAnalyses: SavedAnalysis<'nouns'>[];
  areaAnalyses: SavedAnalysis<'areas'>[];
  sequences: SavedAnalysis<'sequence'>[];
  endpointAnalyses: SavedAnalysis<'endpoints'>[];
  presentations: SavedAnalysis<'presentation'>[];
  jsonSchemaAnalyses: SavedAnalysis<'json-schemas'>[];
  diskLayoutAnalyses: SavedAnalysis<'disk-layout'>[];
  databaseAnalyses: SavedAnalysis<'database'>[];
}

type CapturedArchitecture = WithEvidence<GeneratedAnalysis<'architecture'>, CitationReference>;

// Older saved graphs can omit the description required for newly generated edges.
type SavedArchitecture = Omit<CapturedArchitecture, 'edges'> & {
  edges: (Omit<CapturedArchitecture['edges'][number], 'description'> & {
    description?: string | null;
  })[];
};

export type SavedAnalysis<K extends Exclude<AnalysisStage, 'directories'>> =
  (K extends 'architecture' ? SavedArchitecture : WithEvidence<GeneratedAnalysis<K>,
    CitationReference>) & AnalysisMetadata & { id: string } &
  (K extends 'classes' | 'class-graph' ? { diagram?: ClassDiagramState } : object);

export type SavedResult = AnalysisCollections[keyof AnalysisCollections][number];

export interface ProjectUnderstanding extends Partial<AnalysisCollections> {
  schemaVersion: number;
  updatedAt?: string | null;
  directoryAnalysis?: SavedDirectoryAnalysis | null;
}

export interface SourceComparison {
  available: boolean;
  analyzedAt: string | null;
  pending?: boolean;
  current?: boolean;
  changedFiles?: string[];
  newFiles?: string[];
  unknownFiles?: string[];
  fileChanges?: Record<string, 'added' | 'removed' | 'unreadable' | 'modified'>;
  staleCitations?: string[];
}

export type PresentedAnalysis<T> = WithEvidence<
  Omit<T, 'baseline' | 'coverage' | 'customTitle'>, DisplayCitation
> & { sourceComparison: SourceComparison };

export interface AnalysisRevision {
  analysis: WithEvidence<object, DisplayCitation>;
  instructions: string[];
  prompt: string | null;
}
