import type {
  AnalysisCollections, AnalysisStage, DisplayCitation, PresentedAnalysis, SnapshotCoverage,
  SourceComparison,
} from './analysis.js';
import type { CodeScanInventory, DirectoryNode } from './code-scan.js';

export type JobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
export type JobStage = AnalysisStage | 'queued' | 'indexing' | 'ready';
export type AssistantId = 'codex' | 'claude' | 'antigravity';
export type AssistantName = 'Codex' | 'Claude Code' | 'Antigravity';

export interface AssistantCheck {
  id: AssistantId;
  command: string[];
  ready: boolean;
  result: string;
}

export interface AssistantStatus {
  ready: AssistantId[];
  selected: AssistantId | null;
  message: string;
  checks: AssistantCheck[];
}

export interface StorageSettings {
  dataDirectory: string;
  totalBytes: number;
  projectBytes: number | null;
}

export interface JobPromptFile {
  stage: AnalysisStage;
  path: string;
  content: string;
  schema: { path: string; content: string } | null;
}

export interface JobPrompts {
  directory: string;
  prompts: JobPromptFile[];
}

export interface JobMessage {
  message: string;
  timestamp: string;
}

export interface CodexUsage {
  inputTokens?: number;
  cachedInputTokens?: number;
  cacheWriteInputTokens?: number;
  outputTokens?: number;
  reasoningOutputTokens?: number;
}

// Event times are millisecond offsets from CLI launch, independent of UI progress throttling.
export interface CodexMetrics {
  startedAt: string;
  durationMs: number;
  turnStartedMs?: number;
  firstCommandStartedMs?: number;
  lastCommandCompletedMs?: number;
  answerReceivedMs?: number;
  turnCompletedMs?: number;
  commandsStarted: number;
  commandsCompleted: number;
  usage?: CodexUsage;
}

export interface JobDiagnostics {
  timeoutMs: number;
  exitCode: number | null;
  exitSignal: string | null;
  lastEvent?: { type: string; itemType?: string; timestamp: string };
  commandsStarted?: number;
  commandsCompleted?: number;
  assistantError: string;
  stderr: string;
}

export interface AnalysisJob {
  id: string;
  kind: AnalysisStage;
  feature: string | null;
  status: JobStatus;
  stage: JobStage;
  message: string;
  messages?: JobMessage[];
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
  assistant?: AssistantName | null;
  codexMetrics?: CodexMetrics;
  diagnostics?: JobDiagnostics;
  coverage?: SnapshotCoverage;
  analysisId?: string;
  modificationPrompt?: string;
  resultId?: string;
}

export type JobUpdate = Partial<Omit<
  AnalysisJob, 'id' | 'kind' | 'feature' | 'createdAt' | 'updatedAt' | 'analysisId' |
  'modificationPrompt' | 'messages'
>>;

export interface ProjectRecord {
  id: string;
  name: string;
  root: string;
  createdAt?: string;
  job?: AnalysisJob | null;
}

// The API response for one project, with its metadata, job state, and optional source tree.
// The mapped type adds one array per key in AnalysisCollections, such as flows or architectures.
// Each array entry is one saved analysis result with display citations and a source comparison.
export type ProjectView = {
  [K in keyof AnalysisCollections]: PresentedAnalysis<AnalysisCollections[K][number]>[];
} & Omit<ProjectRecord, 'job'> & {
  job: AnalysisJob | null;
  description: string;
  descriptionSources: DisplayCitation[];
  appName: string;
  scope: string;
  directorySourceComparison: SourceComparison;
  directoryBuiltInPrompt?: string;
  hasDirectoryAnalysis: boolean;
  coverage: SnapshotCoverage | null;
  version?: string;
  warnings: string[];
  tree?: DirectoryNode;
  treeVersion?: string;
  codeScan?: CodeScanInventory;
  sourceVersion?: string;
  stats?: Record<keyof AnalysisCollections | 'files' | 'directories', number>;
  indexedAt?: string;
  excluded?: string;
};

export type IndexedProjectView = ProjectView & { tree: DirectoryNode; codeScan: CodeScanInventory };
