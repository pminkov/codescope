import type { GeneratedAnalysis } from '../shared/analysis.js';

// Provide five levels with distinct arrows and more than one explorable branch.
export function createDrillResult(): GeneratedAnalysis<'architecture-drill'> {
  const source = { path: 'src/main.ts', line: 1, symbol: 'main' };
  const boxes = [
    ['browser', null, 'Web interface', 'Client', 'Shows saved results and starts new analyses.'],
    ['cli', null, 'Command line', 'Client', 'Submits requests from the terminal.'],
    ['server', null, 'Local server', 'Service', 'Runs analyses and stores their results.'],
    ['router', 'browser', 'Navigation', 'Module', 'Matches a URL to a saved result.'],
    ['views', 'browser', 'Views', 'Module', 'Render the selected result.'],
    ['jobs', 'server', 'Analysis jobs', 'Service', 'Queues and executes analysis requests.'],
    ['store', 'server', 'Project store', 'Storage', 'Persists projects and saved analyses.'],
    ['queue', 'jobs', 'Job queue', 'Scheduler', 'Schedules one analysis at a time.'],
    ['worker', 'jobs', 'Worker', 'Process', 'Runs the assistant against a source snapshot.'],
    ['snapshot', 'worker', 'Source snapshot', 'Module', 'Collects files for the assistant.'],
    ['runner', 'worker', 'Assistant runner', 'Module', 'Starts the assistant process.'],
    ['scanner', 'snapshot', 'Scanner', 'Module', 'Finds readable files.'],
    ['copy', 'snapshot', 'Snapshot writer', 'Module', 'Copies selected files.'],
  ] as const;
  const arrows = [
    ['browser', 'server', 'Requests analyses'],
    ['cli', 'server', 'Submits commands'],
    ['router', 'views', 'Selects a view'],
    ['jobs', 'store', 'Saves results'],
    ['queue', 'worker', 'Dispatches jobs'],
    ['snapshot', 'runner', 'Supplies source'],
    ['scanner', 'copy', 'Lists files'],
  ] as const;

  return {
    title: 'Analysis system', description: 'Two clients share a local analysis server.',
    scope: 'Analysis requests from submission to storage.', sources: [source],
    nodes: boxes.map(
      // Keep evidence independent so one malformed component can be tested in isolation.
      ([id, parentId, title, kind, description]) => ({
        id, parentId, title, kind, description, sources: [{ ...source }],
      }),
    ),
    edges: arrows.map(
      // Vary the descriptions so resolving a local index against the entire drill is detectable.
      ([from, to, label]) => ({
        from, to, label, kind: 'uses', description: `The ${from} component uses ${to}.`,
        inferred: false, sources: [{ ...source }],
      }),
    ),
  };
}
