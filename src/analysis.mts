import type {
  AnalysisMetadata, PresentedAnalysis, ProjectUnderstanding, SavedDirectoryAnalysis,
  SourceBaseline, SourceComparison,
} from '../shared/analysis.js';
import type { DirectoryNode } from '../shared/code-scan.js';
import type {
  AnalysisJob, IndexedProjectView, ProjectRecord, ProjectView,
} from '../shared/project.js';
import { buildCodeScan } from './code-scan.mjs';
import { ProjectCitationStore } from './citation-store.mjs';
import { EXCLUSIONS, fingerprint, flattenTree, type ProjectIndex } from './project-index.mjs';

export {
  EXCLUSIONS, fail, fingerprint, flattenTree, indexProject, isInside, readSource,
  scanDirectory, validateRoot,
} from './project-index.mjs';

// Present saved analyses with any available directory inventory and source comparison.
export function projectView(
  project: ProjectRecord, index: ProjectIndex, understanding: ProjectUnderstanding,
  job: AnalysisJob | null, citations?: ProjectCitationStore,
): IndexedProjectView;
export function projectView(
  project: ProjectRecord, index: Partial<ProjectIndex>, understanding: ProjectUnderstanding,
  job: AnalysisJob | null, citations?: ProjectCitationStore,
): ProjectView;
export function projectView(
  project: ProjectRecord, index: Partial<ProjectIndex>, understanding: ProjectUnderstanding,
  job: AnalysisJob | null, citations = new ProjectCitationStore(),
): ProjectView {
  return new ProjectViewBuilder(project, index, understanding, job, citations).build();
}

// Build the project view, which supplies the browser with project metadata, saved
// analyses, job status, and the current source tree when available.
class ProjectViewBuilder {
  #context;

  // Capture the project, saved analyses, and current scan for this view.
  constructor(
    project: ProjectRecord, index: Partial<ProjectIndex>, understanding: ProjectUnderstanding,
    job: AnalysisJob | null, citations: ProjectCitationStore,
  ) {
    this.#context = { project, index, understanding, job, citations };
  }

  // Present the saved results and add live inventory details when available.
  build(): ProjectView {
    const { project, index, understanding, job } = this.#context;
    const presentAnalysis = this.#presentAnalysis.bind(this);
    const directoryData = understanding.directoryAnalysis
      ? presentAnalysis(understanding.directoryAnalysis) : null;
    const architectures = (understanding.architectures || []).map(presentAnalysis);
    const architectureDrills = (understanding.architectureDrills || []).map(presentAnalysis);
    const classGraphs = (understanding.classGraphs || []).map(presentAnalysis);
    const classAnalyses = (understanding.classAnalyses || []).map(presentAnalysis);
    const flows = (understanding.flows || []).map(presentAnalysis);
    const areaAnalyses = (understanding.areaAnalyses || []).map(presentAnalysis);
    const nounAnalyses = (understanding.nounAnalyses || []).map(presentAnalysis);
    const sequences = (understanding.sequences || []).map(presentAnalysis);
    const endpointAnalyses = (understanding.endpointAnalyses || []).slice(-1).map(presentAnalysis);
    const presentations = (understanding.presentations || []).map(presentAnalysis);
    const jsonSchemaAnalyses = (understanding.jsonSchemaAnalyses || []).map(presentAnalysis);
    const diskLayoutAnalyses = (understanding.diskLayoutAnalyses || []).map(presentAnalysis);
    const databaseAnalyses = (understanding.databaseAnalyses || []).map(presentAnalysis);
    const saved = {
      ...project,
      description: directoryData?.summary ||
        'Browse the project’s directories and source files.',
      descriptionSources: directoryData?.sources || [],
      appName: project.name,
      scope: directoryData?.scope || `Analysis of ${project.name}.`,
      directorySourceComparison:
        directoryData?.sourceComparison || this.#compareAnalysisSource(null),
      directoryBuiltInPrompt: directoryData?.builtInPrompt,
      hasDirectoryAnalysis: Boolean(understanding.directoryAnalysis),
      flows,
      architectures,
      architectureDrills,
      classGraphs,
      classAnalyses,
      nounAnalyses,
      areaAnalyses,
      sequences,
      endpointAnalyses,
      presentations,
      jsonSchemaAnalyses,
      diskLayoutAnalyses,
      databaseAnalyses,
      job,
      coverage: job?.coverage || understanding.directoryAnalysis?.coverage || null,
      version: understanding.updatedAt || project.createdAt,
      warnings: index.warnings || index.tree?.warnings || [],
    };
    if (!index.tree) return saved;

    const tree = this.#annotateDirectoryTree(index.tree, directoryData);
    const nodes = flattenTree(tree);
    const inventory = nodes.map(
      // Preserve the open directory when only citation and file-change badges need updating.
      (node) => [node.path, node.type, 'readable' in node ? node.readable : undefined],
    );
    const treeVersion = fingerprint(JSON.stringify(inventory));
    if (!index.files) return { ...saved, tree, treeVersion };

    return {
      ...saved,
      tree,
      codeScan: buildCodeScan(tree),
      treeVersion,
      sourceVersion: fingerprint(JSON.stringify([index.files, inventory])),
      stats: {
        files: nodes.filter(
          // Count current file entries, including files added since analysis.
          (node) => node.type === 'file',
        ).length,
        directories: nodes.filter(
          // Count directories below the project root.
          (node) => node.type === 'directory' && node.path,
        ).length,
        flows: flows.length,
        architectures: architectures.length,
        architectureDrills: architectureDrills.length,
        classGraphs: classGraphs.length,
        classAnalyses: classAnalyses.length,
        nounAnalyses: nounAnalyses.length,
        areaAnalyses: areaAnalyses.length,
        sequences: sequences.length,
        endpointAnalyses: endpointAnalyses.length,
        presentations: presentations.length,
        jsonSchemaAnalyses: jsonSchemaAnalyses.length,
        diskLayoutAnalyses: diskLayoutAnalyses.length,
        databaseAnalyses: databaseAnalyses.length,
      },
      indexedAt: index.indexedAt,
      excluded: EXCLUSIONS,
    };
  }

  // Expand a saved result's citations and compare its source baseline with the current index.
  #presentAnalysis<T extends AnalysisMetadata>(analysis: T): PresentedAnalysis<T> {
    const { index, citations } = this.#context;
    const { baseline, coverage, customTitle, ...content } = analysis;
    const staleCitations = new Set<string>();
    const expanded = citations.expandReferences(
      content, baseline?.files, index.files, staleCitations,
    );
    const sourceComparison = this.#compareAnalysisSource(baseline);
    if (staleCitations.size) sourceComparison.staleCitations = [...staleCitations];
    if (customTitle) Object.assign(expanded, { title: customTitle });

    return Object.assign(expanded, { sourceComparison });
  }

  // Overlay saved descriptions on a copy of the live directory tree.
  #annotateDirectoryTree(
    indexedTree: DirectoryNode, directoryData: PresentedAnalysis<SavedDirectoryAnalysis> | null,
  ) {
    const tree = structuredClone(indexedTree);
    const directoryDescriptions = new Map((directoryData?.directories || []).map(
      // Index directory explanations by their project-relative path.
      (node) => [node.path, node],
    ));
    const fileDescriptions = new Map((directoryData?.files || []).map(
      // Index file explanations by their project-relative path.
      (node) => [node.path, node],
    ));

    for (const node of flattenTree(tree)) {
      if (node.type === 'directory' && directoryDescriptions.has(node.path))
        Object.assign(node, directoryDescriptions.get(node.path));
      else if (node.type === 'file' && fileDescriptions.has(node.path))
        Object.assign(node, fileDescriptions.get(node.path));
    }

    return tree;
  }

  // Compare the saved file hashes for one analysis against the current index.
  #compareAnalysisSource(baseline?: SourceBaseline | null): SourceComparison {
    const currentHashes = this.#context.index.files;
    const analyzedAt = baseline?.analyzedAt || null;
    if (!currentHashes) return {
      pending: Boolean(baseline), available: false, analyzedAt,
    };

    const available = Boolean(baseline);
    const previousHashes = baseline?.files || {};
    const changedFiles = [];
    const unknownFiles = [];
    const fileChanges: NonNullable<SourceComparison['fileChanges']> = {};

    for (const [path, hash] of Object.entries(previousHashes)) {
      if (!Object.hasOwn(currentHashes, path)) fileChanges[path] = 'removed';
      else if (currentHashes[path] === null) fileChanges[path] = 'unreadable';
      else if (hash === null) unknownFiles.push(path);
      else if (currentHashes[path] !== hash) fileChanges[path] = 'modified';
      if (fileChanges[path]) changedFiles.push(path);
    }

    const newFiles = available ? Object.keys(currentHashes).filter(
      // Changes outside a directory-scoped graph do not affect its freshness.
      (path) => (!baseline?.directory || path.startsWith(`${baseline.directory}/`)) &&
        !Object.hasOwn(previousHashes, path),
    ).sort() : [];
    for (const path of newFiles) fileChanges[path] = 'added';

    return {
      available,
      analyzedAt,
      current: available && !changedFiles.length && !newFiles.length && !unknownFiles.length,
      changedFiles: changedFiles.sort(),
      newFiles,
      unknownFiles,
      fileChanges,
    };
  }
}
