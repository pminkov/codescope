import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { getAnalysisEntries } from '../public/analysis-list.js';
import { getProjectTabCounts } from '../public/analysis-types.js';
import type { ArchitectureDrill, ViewActions } from '../public/browser-types.js';
import { getArchitectureDrillLevel } from '../public/hierarchy.js';
import { getJobAnalysisTargets } from '../public/job-progress.js';
import { renderArchitectureDrillView, renderNodeDetails } from '../public/views/architecture.js';
import { selectedAskContext } from '../src/ask.mjs';
import type { ProjectIndex } from '../src/project-index.mjs';
import { buildAnalysisTask, validateAnalysis } from '../src/runner.mjs';
import { createApp } from '../src/server.mjs';
import { ProjectStore } from '../src/storage.mjs';
import { citeFixtureSource, createBrowserProjectFixture } from './analysis-view-fixtures.mjs';
import { createDrillResult } from './architecture-drill-fixtures.mjs';

const SOURCE = 'export function main() { return "hello"; }\n';
const OPTIONS: ViewActions = {
  actionsBusy: false,
  // Match the static demo's hash navigation.
  projectUrl: (tab, selection) => `#/${tab}/${selection}`,
};

// Attach display citations without needing the file scanner in renderer tests.
function createSavedDrill(): ArchitectureDrill {
  const drill = createDrillResult();
  return {
    ...drill, id: 'saved', sourceComparison: { available: false, analyzedAt: null },
    sources: drill.sources.map(citeFixtureSource),
    nodes: drill.nodes.map(
      // Reverse the nodes to exercise children that appear before their parents.
      (node) => ({ ...node, sources: node.sources.map(citeFixtureSource) }),
    ).reverse(),
    edges: drill.edges.map(
      // Let each arrow open a source disclosure.
      (edge) => ({ ...edge, sources: edge.sources.map(citeFixtureSource) }),
    ),
  };
}

// A deep bookmark reconstructs its trail, sibling edges and immediate navigation targets.
test('Architecture Drill isolates each diagram and links every ancestor', () => {
  const drill = createSavedDrill();
  const project = createBrowserProjectFixture({ id: 'demo', name: 'Demo' });
  project.architectureDrills = [drill];
  // Render the same level object that the browser passes to the graph router.
  const renderLevel = (id?: string) =>
    renderArchitectureDrillView(project, getArchitectureDrillLevel(drill, id), OPTIONS);

  // Keep the only hierarchy navigation inside the diagram header.
  const diagramHeader = (html: string) => {
    assert.equal(html.match(/aria-label="Architecture hierarchy"/g)?.length, 1);
    const caption = html.match(/<figcaption[^>]*>([\s\S]*?)<\/figcaption>/)?.[1] ?? '';
    assert.match(caption, /aria-label="Architecture hierarchy"/);
    assert.doesNotMatch(caption, /\d+ components?\b|Select an arrow for details|Up one level/);
    return caption;
  };

  const overview = renderLevel();
  assert.match(diagramHeader(overview), /aria-current="page">Overview/);
  assert.equal(overview.match(/id="graph-node-/g)?.length, 3);
  assert.equal(overview.match(/data-architecture-edge/g)?.length, 2);
  assert.match(overview, /href="#\/architecture-drill\/saved\/server"/);
  assert.match(overview, /Explore 2 components inside Local server/);
  assert.match(overview, /View details for Command line/);
  assert.doesNotMatch(overview, /Analysis jobs|Saves results/);
  assert.equal(renderLevel('missing'), overview);
  assert.match(
    diagramHeader(renderLevel('server')), /href="#\/architecture-drill\/saved"\s*>Overview/,
  );

  const deep = renderLevel('snapshot');
  const header = diagramHeader(deep);
  assert.match(header, /Overview[\s\S]*Local server[\s\S]*Analysis jobs[\s\S]*Worker/);
  assert.doesNotMatch(header, /diagram-legend/);
  for (const id of ['server', 'jobs', 'worker', 'snapshot'])
    assert.ok(header.includes(`href="#/architecture-drill/saved/${id}"`));
  assert.match(header, /aria-current="page"\s*>Source snapshot/);
  assert.match(deep, /Collects files for the assistant/);
  assert.match(deep, /data-citation-id="main"/);
  assert.match(deep, /data-analysis-kind="architecture-drill"/);
  assert.match(deep, /data-architecture-edge\s+data-edge="0"/);
  assert.match(deep, /Scanner → Snapshot writer/);
  assert.doesNotMatch(deep, /graph-edge-1|Requests analyses|Supplies source|Assistant runner/);
  const graph = getArchitectureDrillLevel(drill, 'snapshot');
  assert.equal(graph.edges[0].label, 'Lists files');
  assert.match(renderNodeDetails(graph, graph.nodes[0]), /data-node="scanner"/);

  const leaf = renderLevel('scanner');
  assert.match(
    diagramHeader(leaf), /href="#\/architecture-drill\/saved\/snapshot"\s*>Source snapshot/,
  );
  assert.doesNotMatch(leaf, /graph-canvas|Select an arrow/);

  drill.edges[0].inferred = true;
  assert.match(diagramHeader(renderLevel()), /Redirect or inferred connection/);
  drill.nodes[0].title = '<img src=x>';
  assert.match(renderLevel('snapshot'), /&lt;img src=x&gt;/);
  assert.doesNotMatch(renderLevel('snapshot'), /<img/);
  drill.nodes = [];
  drill.edges = [];
  assert.match(renderLevel(), /No components were identified/);
  assert.doesNotMatch(renderLevel(), /graph-canvas/);
});

// Apply the same naming guidance to whole-project and focused diagrams.
test('Architecture Drill prompts ground component names in the implementation', () => {
  for (const question of [undefined, 'Show the local server']) {
    const task = buildAnalysisTask('architecture-drill', question);
    assert.match(task, /Prefer terminology already established in the implementation/);
    assert.match(task, /conventional software architecture terms .*shared responsibility/);
    assert.match(task, /Avoid introducing new domain concepts solely to name a grouping/);
  }
});

// Check the parent tree independently from the directed graph, which may contain cycles.
test('Architecture Drill permits deep nesting and rejects ambiguous or crowded views', () => {
  const index: ProjectIndex = {
    tree: { type: 'directory', path: '', name: 'demo', children: [], fileCount: 0 },
    files: {}, warnings: [], indexedAt: '',
  };
  const snapshot = { sources: { 'src/main.ts': SOURCE }, fingerprints: {} };
  // Pass every case through schema, normalization, graph and evidence validation.
  const validate = (result: ReturnType<typeof createDrillResult>) =>
    validateAnalysis('architecture-drill', result, index, snapshot);
  const result = createDrillResult();
  result.edges.push({
    ...result.edges[0], from: 'server', to: 'browser', inferred: true, sources: [],
  });
  assert.equal(validate(result).nodes.length, result.nodes.length);
  assert.deepEqual(validate({ ...result, nodes: [], edges: [] }).nodes, []);
  const changes: ((drill: typeof result) => void)[] = [
    // Duplicate IDs would make bookmarks ambiguous.
    ({ nodes }) => { nodes[1].id = nodes[0].id; },
    // Reject orphaned components and cycles outside the root diagram.
    ({ nodes }) => { nodes[0].parentId = 'missing'; },
    // The worker is already inside the server.
    ({ nodes }) => { nodes[2].parentId = 'worker'; },
    // Connections stay on one diagram, even for two known nodes.
    ({ edges }) => { edges[0].to = 'worker'; },
    // Unknown targets and self references cannot connect siblings.
    ({ edges }) => { edges[0].to = 'missing'; },
    // A self reference would route an arrow back into the same box.
    ({ edges }) => { edges[0].to = edges[0].from; },
    // All components must cite a real source location.
    ({ nodes }) => { nodes[0].sources = []; },
    // Non-inferred connections need evidence too.
    ({ edges }) => { edges[0].sources = []; },
    // Deeply nested evidence must belong to the analyzed snapshot.
    ({ nodes }) => { nodes.at(-1)!.sources[0].line = 900; },
    // Keep both component and arrow counts small on each individual screen.
    ({ nodes }) => { for (const node of nodes) node.parentId = null; },
    // Exercise the edge limit independently of the total result size.
    ({ edges }) => { while (edges.length < 20) edges.push({ ...edges[0] }); },
  ];
  for (const change of changes) {
    const invalid = createDrillResult();
    change(invalid);
    // Check malformed responses separately to avoid masking a missed validation.
    assert.throws(() => validate(invalid));
  }
});

// Wait for the fixture's background job and its citation writes to finish.
async function waitForDrill(store: ProjectStore) {
  const deadline = Date.now() + 8000;
  while (store.analysisJobs.isRunning || store.analysisJobs.pendingCount) {
    if (Date.now() > deadline) throw new Error('Architecture Drill job timed out.');
    await delay(10);
  }
}

// Exercise the full saved-result lifecycle with a deterministic local assistant.
test('Architecture Drill supports creation, nested Ask, saved actions and recovery', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'codescope-drill-'));
  const root = join(directory, 'demo');
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'src/main.ts'), SOURCE);
  const store = new ProjectStore({
    dataDirectory: join(directory, 'data'),
    // Return a result without invoking a configured assistant.
    run: async () => createDrillResult(),
  });
  const app = createApp({ store });
  // Stop the listener and pending writes before removing the fixture.
  t.after(async () => {
    if (app.listening) {
      const closed = once(app, 'close');
      app.closeAllConnections();
      app.close();
      await closed;
    }
    await store.close();
    await rm(directory, { recursive: true, force: true });
  });
  const { id } = await store.add({ path: root });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const address = app.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  const route = `/api/projects/${id}/architecture-drill`;
  // Submit both creation and saved-result actions through the public routes.
  const post = (path: string, body: object) => fetch(base + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });

  assert.deepEqual((await store.view(id)).architectureDrills, []);
  assert.equal((await post(route, { question: 42 })).status, 400);
  assert.equal((await post(route, { question: 'x'.repeat(4001) })).status, 400);
  assert.equal((await post(route, {})).status, 202);
  await waitForDrill(store);
  const view = await store.view(id);
  assert.equal(view.job?.status, 'completed');
  const [drill] = view.architectureDrills;
  assert.equal(drill.requestedQuestion, null);
  assert.match(drill.builtInPrompt ?? '', /whole project/);
  assert.equal(view.stats?.architectureDrills, 1);
  assert.deepEqual(view.architectures, []);
  assert.deepEqual(view.areaAnalyses, []);
  assert.equal(getProjectTabCounts(view)['architecture-drill'], 1);
  assert.equal(getAnalysisEntries(view)[0].label, 'Architecture Drill');
  assert.equal(getJobAnalysisTargets(view)[0].selection, drill.id);
  assert.ok(drill.nodes.at(-1)?.sources[0].citationId);
  const page = `/projects/${id}/architecture-drill/${drill.id}/jobs`;
  assert.equal((await fetch(base + page)).status, 200);
  assert.equal((await fetch(base + '/hierarchy.js')).status, 200);
  const context = {
    view: 'architecture-drill', selection: `${drill.id}/jobs`, label: 'Jobs', excerpt: '',
  };
  const ask = selectedAskContext(view, context);
  assert.ok(ask && 'selectedComponent' in ask);
  assert.equal(ask.selectedComponent?.title, 'Analysis jobs');
  assert.deepEqual(ask.trail, ['Local server', 'Analysis jobs']);
  assert.equal(ask.edges.length, 1);
  assert.equal(ask.edges[0].label, 'Dispatches jobs');
  assert.equal(ask.nodes.length, 2);
  // Never resolve a missing box against another analysis.
  assert.throws(() => selectedAskContext(view, {
    ...context, selection: `${drill.id}/unknown`,
  }), /component no longer exists/);

  const actions = `/api/projects/${id}/analyses/architecture-drill/${drill.id}`;
  assert.equal((await post(actions + '/rename', { title: 'Drill' })).status, 200);
  assert.equal((await post(actions + '/modify', { prompt: 'Clarify the queue.' })).status, 202);
  await waitForDrill(store);
  const [revised] = (await store.view(id)).architectureDrills;
  assert.equal(revised.title, 'Drill');
  assert.deepEqual(revised.modificationPrompts, ['Clarify the queue.']);
  assert.equal((await post(route, { question: ' Jobs ' })).status, 202);
  await waitForDrill(store);
  const before = (await store.view(id)).architectureDrills;
  assert.equal(before[1].requestedQuestion, 'Jobs');

  // An invalid revision cannot replace either of the saved diagrams.
  store.run = async () => ({ ...createDrillResult(), nodes: [] });
  assert.equal((await post(actions + '/rerun', {})).status, 202);
  await waitForDrill(store);
  const after = await store.view(id);
  assert.equal(after.job?.status, 'failed');
  assert.equal(after.job.feature, null);
  assert.deepEqual(after.architectureDrills, before);
});
