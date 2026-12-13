import type { DisplayCitation, SourceComparison } from '../shared/analysis.js';
import type { AnalysisJob, ProjectRecord, ProjectView } from '../shared/project.js';
import type { DirectoryNode } from '../shared/code-scan.js';
import type { ProjectTab } from './analysis-types.js';

// Older local registries may still have a completed index-only job.
export type BrowserJob = Omit<AnalysisJob, 'kind' | 'stage'> & {
  kind: AnalysisJob['kind'] | 'index';
  stage: AnalysisJob['stage'] | 'index';
};

export type ProjectSummary = Pick<ProjectRecord, 'id' | 'name'> & {
  root?: string;
  job?: BrowserJob | null;
};

// The static snapshot includes the same display data but omits local-only project fields.
export type BrowserProject =
  Omit<ProjectView, 'root' | 'job' | 'coverage' | 'appName' | 'warnings'> &
  ProjectSummary & Partial<Pick<ProjectView, 'coverage' | 'appName' | 'warnings'>>;

export type DirectoryProject = BrowserProject & { tree: DirectoryNode };

export type BrowserComparison = SourceComparison & { failed?: boolean };
export type BrowserCitation = Omit<DisplayCitation, 'symbol'> & { symbol?: string };
export type ProjectUrl = (tab: ProjectTab, selection?: string) => string;
export type DetailState = Map<string, boolean>;

export interface ViewActions {
  projectUrl: ProjectUrl;
  actionsBusy: boolean;
}

type ArchitectureResult = ProjectView['architectures'][number];
type FlowResult = ProjectView['flows'][number];

// Keep the fields authored by older saved diagrams and walkthroughs available to their views.
export type ArchitectureNode = ArchitectureResult['nodes'][number] & { icon?: string };
export type Architecture = Omit<ArchitectureResult, 'nodes' | 'notes'> & {
  nodes: ArchitectureNode[];
  notes: (ArchitectureResult['notes'][number] & { flow?: string; link?: string })[];
};

export type FlowStep = FlowResult['phases'][number]['steps'][number] & {
  external?: boolean;
  relatedFlow?: string;
};
export type Flow = Omit<FlowResult, 'phases'> & {
  tag?: string;
  phases: (Omit<FlowResult['phases'][number], 'steps'> & { steps: FlowStep[] })[];
};
export type AreaAnalysis = ProjectView['areaAnalyses'][number];
export type ArchitectureDrill = ProjectView['architectureDrills'][number];
export type NounAnalysis = ProjectView['nounAnalyses'][number];
export type Sequence = ProjectView['sequences'][number];
export type Endpoints = ProjectView['endpointAnalyses'][number];
export type Presentation = ProjectView['presentations'][number];
export type JsonSchemaAnalysis = ProjectView['jsonSchemaAnalyses'][number];
export type DiskLayoutAnalysis = ProjectView['diskLayoutAnalyses'][number];
export type DatabaseAnalysis = ProjectView['databaseAnalyses'][number];
export type ClassAnalysis = ProjectView['classAnalyses'][number];
export type Slide = Presentation['slides'][number];
