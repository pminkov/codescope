import type { BrowserProject } from './browser-types.js';
import type { ProjectTab } from './analysis-types.js';

export interface AnalysisEntry {
  tab: ProjectTab;
  id: string;
  label: string;
  icon: string;
  title: string;
  description: string;
  analyzedAt?: string | null;
}

// Combine saved results using their last successful analysis time, never creation time.
export function getAnalysisEntries(project: BrowserProject) {
  const entries: AnalysisEntry[] = [];
  if (project.hasDirectoryAnalysis) {
    entries.push({
      tab: 'directories', id: '', label: 'Directories', icon: 'folder',
      title: 'Directory analysis', description: project.description,
      analyzedAt: project.directorySourceComparison?.analyzedAt,
    });
  }

  const endpoints = project.endpointAnalyses?.at(-1);
  if (endpoints) entries.push({
    tab: 'endpoints', id: '', label: 'Endpoints', icon: 'endpoints',
    title: endpoints.title, description: endpoints.description,
    analyzedAt: endpoints.sourceComparison?.analyzedAt,
  });

  for (const [collection, tab, label, icon] of [
    ['architectures', 'architecture', 'Architecture', 'architecture'],
    ['architectureDrills', 'architecture-drill', 'Architecture Drill', 'layers'],
    ['classGraphs', 'class-graph', 'Class Graph', 'classes'],
    ['classAnalyses', 'class-graph-ai', 'Class Graph AI', 'classes'],
    ['flows', 'flows', 'Code flow', 'flow'],
    ['areaAnalyses', 'areas', 'Areas', 'areas'],
    ['nounAnalyses', 'nouns', 'Nouns', 'nouns'],
    ['sequences', 'sequences', 'Sequence diagram', 'sequences'],
    ['presentations', 'presentations', 'Presentation', 'presentation'],
    ['jsonSchemaAnalyses', 'json-schemas', 'JSON Schemas', 'json-schema'],
    ['diskLayoutAnalyses', 'disk-layout', 'Disk Layout', 'disk-layout'],
    ['databaseAnalyses', 'database', 'Database', 'database'],
  ] as const) {
    for (const analysis of project[collection] || []) {
      entries.push({
        tab, id: analysis.id, label, icon,
        title: analysis.title, description: analysis.description,
        analyzedAt: analysis.sourceComparison?.analyzedAt,
      });
    }
  }

  // Keep undated legacy results visible after results with a known analysis time.
  return entries.map(
    // Retain undated entries with the same shape as dated entries.
    (entry) => {
      const timestamp = Date.parse(entry.analyzedAt ?? '');
      return Number.isFinite(timestamp) ? { ...entry, timestamp }
        : { ...entry, analyzedAt: null, timestamp: -Infinity };
    },
  ).sort(
    // Preserve collection order when results share an analysis timestamp.
    (left, right) => (right.timestamp - left.timestamp) || 0,
  );
}
