import type { SCHEMAS, SchemaValue } from '../src/schemas.mjs';

export type AnalysisStage = keyof typeof SCHEMAS;
export type GeneratedAnalysis<K extends AnalysisStage> = SchemaValue<(typeof SCHEMAS)[K]>;
export type NextPrompts = Partial<GeneratedAnalysis<'directories'>['nextPrompts']>;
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

export interface CitationExcerpt extends Omit<SourceLocation, 'hash'> {
  excerptStartLine: number;
  hasMoreAfter: boolean;
  lines: string[];
}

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
      K extends 'nextPrompts' ? T[K] :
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
}

export interface SnapshotCoverage {
  included: number;
  total: number;
  bytes: number;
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

type AnalysisContent<K extends AnalysisStage, Evidence> =
  WithEvidence<Omit<GeneratedAnalysis<K>, 'nextPrompts'>, Evidence>;

export type SavedDirectoryAnalysis = AnalysisContent<'directories', CitationReference> &
  AnalysisMetadata & { scope?: string; stack?: unknown };

export interface ClassDiagramState {
  expandedClassIds: string[];
  hiddenClassIds: string[];
  hiddenRelationshipIds: string[];
}

export type ClassDiagramAction = 'pin' | 'remove-class' | 'remove-relationship' | 'reset';

export interface AnalysisCollections {
  architectures: SavedAnalysis<'architecture'>[];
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

export type SavedAnalysis<K extends Exclude<AnalysisStage, 'directories'>> =
  AnalysisContent<K, CitationReference> & AnalysisMetadata & { id: string } &
  (K extends 'classes' ? { diagram?: ClassDiagramState } : object);

export type SavedResult = AnalysisCollections[keyof AnalysisCollections][number];

export interface ProjectUnderstanding extends Partial<AnalysisCollections> {
  schemaVersion: number;
  updatedAt?: string | null;
  nextPrompts?: NextPrompts;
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
