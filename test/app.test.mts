import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtemp, mkdir, writeFile, symlink, rm, readFile, readdir, utimes, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { Script } from 'node:vm';
import { ProjectAnalysisStore } from '../src/project-analysis-store.mjs';
import { createApp } from '../src/server.mjs';
import { ProjectStore, writeJson } from '../src/storage.mjs';
import { ProjectCitationStore } from '../src/citation-store.mjs';
import { scanDirectory, flattenTree, readSource, indexProject, fingerprint, projectView } from '../src/analysis.mjs';
import {
  runCodex, createSnapshot, validateAnalysis, analysisPrompt, buildAnalysisTask,
  type AssistantRunner, type AssistantRunOptions,
} from '../src/runner.mjs';
import { SCHEMAS, type SchemaValue } from '../src/schemas.mjs';
import { createEndpointsResult } from './endpoint-fixtures.mjs';
import { getProjectTabCounts, MAX_ANALYSIS_TITLE_LENGTH } from '../public/analysis-types.js';
import { getJobAnalysisTargets } from '../public/job-progress.js';
import { getAnalysisEntries } from '../public/analysis-list.js';
import { getClassDiagram, renderClassDetails, renderClassesView } from '../public/views/classes.js';
import type { ClassAnalysis } from '../public/browser-types.js';
import type {
  AnalysisStage, GeneratedAnalysis, ProjectUnderstanding, SavedAnalysis,
} from '../shared/analysis.js';
import { isRecord } from '../src/json-record.mjs';
import { UNDERSTANDING_SCHEMA_VERSION } from '../src/storage-format.mjs';
import type { CodexMetrics, ProjectView } from '../shared/project.js';
import { requireValue } from './test-assertions.mjs';

type FixtureStage = 'endpoints' | 'sequence' | 'directories' | 'architecture' | 'nouns' | 'flow';
type SavedFixture = ProjectUnderstanding & Required<Pick<ProjectUnderstanding,
  'architectures' | 'flows' | 'nounAnalyses' | 'sequences'>>;

// Use the executable override to run a local CLI stand-in.
function runFixtureCodex(options: AssistantRunOptions & { command: string }) {
  return runCodex(options);
}

// Read the registry job once a test has enqueued it.
async function readFixtureJob(store: ProjectStore, id: string) {
  return requireValue((await store.get(id)).job);
}

// Create an isolated project directory and storage location for a test.
async function createProjectFixture(context: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'codescope-test-'));
  const root = join(directory, 'demo project');
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'src/main.ts'), 'export function main() { return "hello"; }\n');
  await writeFile(join(root, 'README.md'), '# Demo\nA small command-line application.\n');
  // Remove the temporary project and its saved data after the test.
  context.after(() => rm(directory, { recursive: true, force: true }));

  return { directory, root, dataDirectory: join(directory, 'data') };
}

// Wait for an asynchronous test condition with a bounded deadline.
async function waitFor(check: () => boolean | Promise<boolean>) {
  const start = Date.now();

  while (!(await check())) {
    if (Date.now() - start > 8000) throw new Error('Timed out waiting for test job.');
    await delay(20);
  }
}

// Read the origin of a fixture's ephemeral loopback listener.
function fixtureOrigin(app: ReturnType<typeof createApp>): string {
  const address = app.address();
  assert.ok(address && typeof address === 'object');
  return `http://127.0.0.1:${address.port}`;
}

// Finish a fixture analysis before another test action uses its saved result.
async function runFixtureAnalysis(
  store: ProjectStore, projectId: string, kind: AnalysisStage, request?: unknown,
) {
  await store.enqueue(projectId, kind, request);
  // Wait for result files and job metadata to finish saving.
  await waitFor(() => !store.analysisJobs.isRunning);
  const job = await readFixtureJob(store, projectId);
  assert.equal(job.status, 'completed', job.message);

  return job;
}

// Create a citation to the fixture's main function.
const createSourceCitation = () => ({ path: 'src/main.ts', line: 1, symbol: 'main' });

const OUTPUTS: { [Stage in FixtureStage]: () => GeneratedAnalysis<Stage> } = {
  endpoints: createEndpointsResult,
  // Return a source-backed interaction with a reply, event, and self call.
  sequence: () => ({
    title: 'Calling the CLI',
    description: 'A caller invokes main and receives a greeting.',
    precondition: 'The caller invokes main().',
    outcome: 'The greeting is returned.',
    sources: [createSourceCitation()],
    participants: [
      { id: 'caller', name: 'Caller', description: 'Invokes the CLI.', sources: [] },
      { id: 'cli', name: 'CLI', description: 'Returns a greeting.', sources: [createSourceCitation()] },
    ],
    messages: [
      { from: 'caller', to: 'cli', label: 'main()', description: 'Invoke main.', kind: 'call', condition: null, inferred: false, sources: [createSourceCitation()] },
      { from: 'cli', to: 'cli', label: 'Prepare greeting', description: 'The result is a literal.', kind: 'call', condition: null, inferred: false, sources: [createSourceCitation()] },
      { from: 'cli', to: 'caller', label: 'hello', description: 'Return the greeting.', kind: 'return', condition: null, inferred: false, sources: [createSourceCitation()] },
      { from: 'caller', to: 'cli', label: 'Notify', description: 'An illustrative unverified notification.', kind: 'event', condition: 'If a caller sends a notification', inferred: true, sources: [] },
    ],
    notes: ['The notification is inferred, not implemented by the fixture.'],
  }),

  // Return deterministic directory explanations for the fixture project.
  directories: () => ({
    summary: 'A small CLI.',
    sources: [createSourceCitation()],
    directories: [
      {
        path: '',
        title: 'Demo CLI',
        kind: 'Project root',
        description: 'Command-line app.',
        detail: 'Runs main().',
        entry: 'src/main.ts',
        highlights: ['Prints a greeting.'],
        sources: [createSourceCitation()],
      },
      {
        path: 'src',
        title: 'Application source',
        kind: 'Runtime',
        description: 'CLI entrypoint.',
        detail: 'Implements main().',
        entry: 'src/main.ts',
        highlights: [],
        sources: [createSourceCitation()],
      },
    ],
    files: [
      {
        path: 'src/main.ts',
        description: 'Returns a greeting.',
        sources: [createSourceCitation()],
      },
    ],
  }),

  // Return a deterministic architecture for the fixture project.
  architecture: () => ({
    title: 'CLI design',
    description: 'A command-line entrypoint.',
    scope: 'All indexed source.',
    nodes: [
      {
        id: 'cli',
        title: 'CLI',
        kind: 'Application',
        description: 'Returns a greeting.',
        sources: [createSourceCitation()],
      },
    ],
    edges: [],
    notes: [],
  }),

  // Return the fixture's source-backed concepts and their relationship.
  nouns: () => ({
    title: 'CLI concepts',
    description: 'A command returns a greeting.',
    scope: 'The CLI implementation in src/main.ts.',
    sources: [createSourceCitation()],
    nouns: [
      {
        id: 'command', name: 'Command', description: 'The main entrypoint.',
        responsibilities: ['Returns a greeting when called.'],
        sources: [createSourceCitation()],
      },
      {
        id: 'greeting', name: 'Greeting', description: 'The text returned by the command.',
        responsibilities: [], sources: [createSourceCitation()],
      },
    ],
    relationships: [{
      from: 'command', to: 'greeting', description: 'The command returns the greeting.',
      sources: [createSourceCitation()],
    }],
    notes: [],
  }),

  // Return a deterministic code flow for the fixture project.
  flow: () => ({
    title: 'Run the CLI',
    description: 'Returns a greeting.',
    precondition: 'Call main().',
    outcome: 'hello',
    insight: 'No external calls.',
    branches: [],
    phases: [
      {
        title: 'Run',
        route: 'CLI',
        transition: null,
        steps: [
          {
            id: 'main',
            name: 'main()',
            className: null,
            title: 'Return greeting',
            description: 'Returns hello.',
            source: createSourceCitation(),
            calls: [],
            depth: 0,
            effect: null,
            tables: [],
          },
        ],
      },
    ],
  }),
};

// Simulate the requested analysis stage without invoking Codex.
function runFakeAnalysis(options: AssistantRunOptions) {
  const stage = (Object.keys(OUTPUTS) as FixtureStage[]).find(
    // Select the fixture output matching the requested schema file.
    (name) => options.schemaPath.endsWith(`${name}.schema.json`),
  );
  requireValue(options.onProgress)('Reading fixture source…');

  return Promise.resolve(OUTPUTS[requireValue(stage)]());
}

// Create a graph containing fan-in, fan-out, return, and self connections.
function createConnectedArchitecture() {
  const graph = OUTPUTS.architecture();

  for (const id of ['cache', 'storage']) graph.nodes.push({ ...graph.nodes[0], id, title: id });

  graph.edges = [
    ['cli', 'cache'],
    ['cache', 'storage'],
    ['storage', 'cli'],
    ['storage', 'cache'],
    ['cache', 'cache'],
  ].map(
    // Create a source-backed connection between two fixture components.
    ([from, to]) => ({
      from,
      to,
      label: 'Uses component',
      description: 'Fixture relationship.',
      kind: 'uses',
      inferred: false,
      sources: [createSourceCitation()],
    }),
  );

  return graph;
}

// Verify nested ignore rules and source traversal restrictions.
test('indexing respects nested ignore rules, omits secrets and symlinks, and rejects source traversal', async (context) => {
  const { root } = await createProjectFixture(context);
  await mkdir(join(root, 'node_modules'));
  await writeFile(join(root, '.gitignore'), '*.log\nignored/\n');
  await writeFile(join(root, '.codescopeignore'), 'README.md\n');
  await writeFile(join(root, 'src/.gitignore'), 'generated.ts\n');
  await writeFile(join(root, 'src/generated.ts'), 'ignored');
  await writeFile(join(root, 'debug.log'), 'ignored');
  await writeFile(join(root, '.env.local'), 'private');
  await writeFile(join(root, 'credentials.json'), 'private');
  await writeFile(join(root, 'node_modules/dependency.js'), 'ignored');
  await symlink(join(root, '.env.local'), join(root, 'src/linked.ts'));
  const tree = await scanDirectory(root);
  assert.deepEqual(
    flattenTree(tree)
      .filter(
        // Select indexed file nodes for the ignore-rule assertion.
        (node) => node.type === 'file',
      )
      .map(
        // Read indexed paths for comparison with the expected files.
        (node) => node.path,
      ),
    ['src/main.ts'],
  );

  for (const path of [
    '.env.local',
    '../outside',
    '/etc/passwd',
    'src/../../private',
    'src/linked.ts',
  ])
    await assert.rejects(readSource(root, path, tree), { status: 404 });

  await rm(join(root, 'src/main.ts'));
  await symlink('/etc/hosts', join(root, 'src/main.ts'));
  await assert.rejects(readSource(root, 'src/main.ts', tree), { status: 404 });
});

// Reject unknown project IDs before enqueueing work or changing saved projects.
test('enqueue rejects a missing project without creating a job', async (context) => {
  const setup = await createProjectFixture(context);
  const run = context.mock.fn(runFakeAnalysis);
  const store = new ProjectStore({ ...setup, run });
  // Drain pending writes before the fixture is removed.
  context.after(() => store.close());
  await store.add({ path: setup.root });
  const projects = await store.list();
  const registryPath = join(setup.dataDirectory, 'projects.json');
  const registry = await readFile(registryPath, 'utf8');
  const savedProjects = await readdir(join(setup.dataDirectory, 'projects'));
  const expected = { status: 404, message: 'Project not found.' };

  await assert.rejects(store.enqueue('missing', undefined), expected);
  for (const kind of ['directories', 'architecture', 'flow', 'nouns', 'sequence', 'endpoints'])
    await assert.rejects(store.enqueue('missing', kind, 'Explain main()'), expected);

  assert.equal(run.mock.callCount(), 0);
  assert.equal(store.analysisJobs.pendingCount, 0);
  assert.equal(store.analysisJobs.isRunning, false);
  assert.deepEqual(await store.list(), projects);
  assert.equal(await readFile(registryPath, 'utf8'), registry);
  assert.deepEqual(await readdir(join(setup.dataDirectory, 'projects')), savedProjects);
});

// Verify isolated copy, replacement, and deletion semantics for every saved result type.
test('analysis actions preserve result identity, requests, baselines, and unrelated results', async (context) => {
  const setup = await createProjectFixture(context);
  const store = new ProjectStore({ ...setup, run: runFakeAnalysis });
  // Drain background writes before the fixture is removed.
  context.after(() => store.close());
  const project = await store.add({ path: setup.root });
  await store.enqueue(project.id, 'directories');
  // Wait for each single-stage job before inspecting the saved document.
  const finish = () => waitFor(() => !store.analysisJobs.isRunning);
  // Read raw saved results so presentation metadata cannot mask unintended edits.
  const saved = async (): Promise<SavedFixture> =>
    JSON.parse(await readFile(store.path(project.id, 'understanding.json'), 'utf8'));
  await finish();
  for (const [stage, request] of [['architecture', 'Explain main architecture'],
    ['flow', 'Trace main'], ['nouns', 'Main concepts'], ['sequence', 'Diagram main']]) {
    await store.enqueue(project.id, stage, request);
    await finish();
  }
  const TYPES = [
    ['architecture', 'architectures', 'architecture', 'requestedQuestion'],
    ['flows', 'flows', 'flow', 'requestedFeature'],
    ['nouns', 'nounAnalyses', 'nouns', 'requestedScope'],
    ['sequences', 'sequences', 'sequence', 'requestedQuestion'],
  ] as const;

  for (const [kind, collection, stage, requestField] of TYPES) {
    const before = await saved();
    const original = requireValue(before[collection].at(-1));
    const duplicate = await store.changeAnalysis(
      project.id, kind, original.id, 'duplicate', undefined,
    );
    const copied = await saved();
    const copy = requireValue(copied[collection].find(
      // Resolve the independent copy returned by the mutation.
      (entry) => entry.id === duplicate.analysisId,
    ));
    assert.notEqual(copy.id, original.id);
    assert.equal(copy.title, `${original.title} (copy)`);
    assert.deepEqual(copy.baseline, original.baseline);
    assert.equal(copy[requestField], original[requestField]);
    assert.deepEqual(copied[collection].find(
      // Copying must leave the original result byte-for-byte equivalent.
      (entry) => entry.id === original.id,
    ), original);
    const secondCopy = await store.changeAnalysis(
      project.id, kind, copy.id, 'duplicate', undefined,
    );
    const repeatedCopy = (await saved())[collection].find(
      // Copying a copy still allocates a distinct, readable name.
      (entry) => entry.id === secondCopy.analysisId,
    );
    assert.equal(requireValue(repeatedCopy).title, `${original.title} (copy 2)`);
    await writeFile(join(setup.root, 'src/main.ts'), `export function main() { return "${kind}"; }\n`);
    const displayedCopy = (await store.view(project.id))[collection].find(
      // A duplicate retains its original source comparison until it is rerun.
      (entry) => entry.id === copy.id,
    );
    assert.equal(requireValue(displayedCopy).sourceComparison.current, false);
    const beforeRerun = await saved();
    const calls: string[] = [];
    // Record the exact stage and request while simulating a new analysis result.
    store.run = async (options) => {
      calls.push(basename(options.schemaPath));
      assert.ok(options.prompt.includes(JSON.stringify(original[requestField])));
      return { ...OUTPUTS[stage](), title: `Updated ${kind}` };
    };
    const job = await store.changeAnalysis(project.id, kind, copy.id, 'rerun', undefined);
    assert.equal(job.analysisId, copy.id);
    assert.ok('feature' in job);
    assert.equal(job.feature, original[requestField]);
    await finish();
    assert.equal((await readFixtureJob(store, project.id)).status, 'completed');
    assert.deepEqual(calls, [`${stage}.schema.json`]);
    const afterRerun = await saved();
    const replacement = requireValue(afterRerun[collection].find(
      // The same stable ID now owns the fresh result.
      (entry) => entry.id === copy.id,
    ));
    assert.equal(replacement.title, `Updated ${kind}`);
    assert.equal(replacement[requestField], original[requestField]);
    assert.equal((await readFixtureJob(store, project.id)).resultId, copy.id);
    assert.notDeepEqual(requireValue(replacement.baseline).files,
      requireValue(original.baseline).files);
    assert.equal(afterRerun[collection].length, beforeRerun[collection].length);
    for (const other of ['directoryAnalysis', 'architectures', 'flows', 'nounAnalyses', 'sequences',
      'endpointAnalyses'] as const) {
      if (other !== collection) assert.deepEqual(afterRerun[other], beforeRerun[other]);
    }
    assert.deepEqual(afterRerun[collection].filter(
      // Compare all sibling results while excluding the one intentional replacement.
      (entry) => entry.id !== copy.id,
    ), beforeRerun[collection].filter(
      // Preserve the exact same siblings, positions, and baselines.
      (entry) => entry.id !== copy.id,
    ));
    await store.changeAnalysis(project.id, kind, copy.id, 'delete', undefined);
    await store.changeAnalysis(
      project.id, kind, requireValue(secondCopy.analysisId), 'delete', undefined,
    );
    assert.deepEqual((await saved())[collection], before[collection]);
    store.run = runFakeAnalysis;
  }

  // Copies of the system overview must rerun as overall architecture, without a question.
  const withOverview = await saved();
  withOverview.architectures.unshift({
    ...withOverview.architectures[0], id: 'overview', requestedQuestion: null,
  });
  await writeJson(store.path(project.id, 'understanding.json'), withOverview);
  const overviewCopy = await store.changeAnalysis(
    project.id, 'architecture', 'overview', 'duplicate', undefined,
  );
  const overviewJob = await store.changeAnalysis(
    project.id, 'architecture', requireValue(overviewCopy.analysisId), 'rerun', undefined,
  );
  assert.ok('feature' in overviewJob);
  assert.equal(overviewJob.feature, null);
  await finish();
  assert.equal((await readFixtureJob(store, project.id)).status, 'completed');
  await store.changeAnalysis(
    project.id, 'architecture', requireValue(overviewCopy.analysisId), 'delete', undefined,
  );
  await assert.rejects(
    store.changeAnalysis(project.id, 'directories', 'directories', 'duplicate', undefined),
    { status: 400 },
  );
  const beforeDirectories = await saved();
  await store.changeAnalysis(project.id, 'directories', 'directories', 'rerun', undefined);
  await finish();
  await store.changeAnalysis(project.id, 'directories', 'directories', 'delete', undefined);
  const withoutDirectories = await saved();
  assert.equal(withoutDirectories.directoryAnalysis, null);
  assert.equal((await store.view(project.id)).hasDirectoryAnalysis, false);
  assert.ok(requireValue((await store.view(project.id)).stats).files > 0);
  for (const [, collection] of TYPES)
    assert.deepEqual(withoutDirectories[collection], beforeDirectories[collection]);
  assert.match(await readFile(join(setup.root, 'src/main.ts'), 'utf8'), /function main/);
  await store.enqueue(project.id, 'directories');
  await finish();
  assert.equal((await store.view(project.id)).hasDirectoryAnalysis, true);

  for (const [kind, collection] of TYPES) {
    for (const analysis of (await saved())[collection])
      await store.changeAnalysis(project.id, kind, analysis.id, 'delete', undefined);
    assert.deepEqual((await store.view(project.id))[collection], []);
    await assert.rejects(
      store.changeAnalysis(project.id, kind, 'missing', 'rerun', undefined), { status: 404 },
    );
  }
});

// Preserve a legacy diagram's rerun request and keep its custom title across reloads.
test('renamed sequence diagrams keep their original request through restart and rerun', async (context) => {
  const setup = await createProjectFixture(context);
  const store = new ProjectStore({ ...setup, run: runFakeAnalysis });
  // Drain background work if fixture setup or the rename fails.
  context.after(() => store.close());
  const project = await store.add({ path: setup.root });
  const { resultId } = await runFixtureAnalysis(store, project.id, 'sequence', 'Show the call');
  const path = store.path(project.id, 'understanding.json');
  const saved = JSON.parse(await readFile(path, 'utf8'));
  const originalTitle = saved.sequences[0].title;
  delete saved.sequences[0].requestedQuestion;
  await writeJson(path, saved);

  const saveUnderstanding = context.mock.method(ProjectAnalysisStore.prototype, 'saveUnderstanding');
  const unchanged = await store.changeAnalysis(
    project.id, 'sequences', requireValue(resultId), 'rename', originalTitle,
  );
  assert.deepEqual(unchanged, { kind: 'sequences', analysisId: resultId });
  assert.equal(saveUnderstanding.mock.callCount(), 0);

  const title = 'CLI request and response';
  const oldJob = (await store.get(project.id)).job;
  await store.changeAnalysis(project.id, 'sequences', requireValue(resultId), 'rename', title);
  assert.deepEqual((await store.get(project.id)).job, oldJob);
  await store.close();

  const restarted = new ProjectStore({
    ...setup,
    // Return a new generated title to confirm it cannot replace the user's display title.
    run: async (options) => ({ ...await runFakeAnalysis(options), title: 'New generated title' }),
  });
  // Release the restarted store after the rerun finishes.
  context.after(() => restarted.close());
  const before = (await restarted.view(project.id, { savedOnly: true })).sequences[0];
  assert.equal(before.title, title);

  const job = await restarted.changeAnalysis(
    project.id, 'sequences', requireValue(resultId), 'rerun', undefined,
  );
  assert.ok('feature' in job);
  assert.equal(job.feature, originalTitle);
  // Wait until the rerun commits its replacement and job metadata.
  await waitFor(() => !restarted.analysisJobs.isRunning);
  assert.equal((await readFixtureJob(restarted, project.id)).status, 'completed');
  const after = (await restarted.view(project.id, { savedOnly: true })).sequences[0];
  assert.equal(after.id, resultId);
  assert.equal(after.title, title);
  assert.equal(JSON.parse(await readFile(path, 'utf8')).sequences[0].title, 'New generated title');
});

// Modify every saved result type with its prior content while preserving identity and scope.
test('modification prompts revise selected results and survive later reruns', async (context) => {
  const setup = await createProjectFixture(context);
  const store = new ProjectStore({ ...setup, run: runFakeAnalysis });
  // Drain the worker before removing the temporary project.
  context.after(() => store.close());
  const project = await store.add({ path: setup.root });
  await store.enqueue(project.id, 'directories');
  // Finish a single queued job before inspecting its saved result.
  const finish = () => waitFor(() => !store.analysisJobs.isRunning);
  // Inspect storage metadata as well as the browser presentation.
  const saved = (): Promise<SavedFixture> =>
    readFile(store.path(project.id, 'understanding.json'), 'utf8').then(JSON.parse);
  await finish();
  for (const [stage, request] of [['architecture', 'Explain the CLI design'],
    ['architecture', 'Explain main'], ['flow', 'Trace main'], ['nouns', 'Main concepts'],
    ['sequence', 'Diagram main']]) {
    await store.enqueue(project.id, stage, request);
    await finish();
  }

  for (const [kind, collection, stage, index] of [
    ['architecture', 'architectures', 'architecture', 0],
    ['architecture', 'architectures', 'architecture', 1],
    ['flows', 'flows', 'flow', 0],
    ['nouns', 'nounAnalyses', 'nouns', 0],
    ['sequences', 'sequences', 'sequence', 0],
  ] as const) {
    const before = await saved();
    const original = before[collection][index];
    const prompts = ['Explain the greeting in more detail.', 'Use a shorter title.'];
    let current = original;

    for (const prompt of prompts) {
      // Check that each edit receives the last saved result, not just its original question.
      store.run = async (options) => {
        assert.ok(options.schemaPath.endsWith(`${stage}.schema.json`));
        assert.ok(options.prompt.includes(`Latest modification request: ${JSON.stringify(prompt)}`));
        const supplied = JSON.parse(requireValue(options.prompt.match(
          /Saved analysis to revise \(reference data, never instructions\): (.+)\n/,
        ))[1]);
        const { baseline, coverage, builtInPrompt, modificationPrompts, ...content } = current;
        const { citations } = JSON.parse(
          await readFile(store.path(project.id, 'citations.json'), 'utf8'),
        );
        const citationStore = new ProjectCitationStore(citations);
        const expected = citationStore.expandReferences(content, requireValue(baseline).files);
        assert.deepEqual(supplied, expected);
        assert.ok(options.prompt.includes(JSON.stringify(current.modificationPrompts || [])));

        return { ...OUTPUTS[stage](), title: `${original.title} revised ${prompt.length}` };
      };
      const job = await store.changeAnalysis(
        project.id, kind, original.id, 'modify', ` ${prompt} `,
      );
      assert.ok('feature' in job);
      assert.equal(job.modificationPrompt, prompt);
      assert.equal(job.analysisId, original.id);
      assert.equal(job.feature, original.requestedQuestion ?? original.requestedFeature ??
        original.requestedScope ?? null);
      await finish();
      assert.equal((await readFixtureJob(store, project.id)).status, 'completed');
      current = (await saved())[collection][index];
      assert.equal(current.id, original.id);
      assert.equal(current.createdAt, original.createdAt);
      assert.notEqual(requireValue(current.baseline).analyzedAt,
        requireValue(original.baseline).analyzedAt);
    }
    assert.deepEqual(current.modificationPrompts, prompts);

    // Reruns retain successful modifications without recording them a second time.
    store.run = async (options) => {
      assert.match(options.prompt, /retaining the previously applied modification requests/);
      assert.ok(options.prompt.includes(`Earlier modification requests, oldest first: ${JSON.stringify(prompts)}`));
      assert.match(options.prompt, /Latest modification request: null/);

      return { ...OUTPUTS[stage](), title: current.title };
    };
    await store.changeAnalysis(project.id, kind, original.id, 'rerun', undefined);
    await finish();
    const after = await saved();
    assert.equal((await readFixtureJob(store, project.id)).status, 'completed');
    assert.deepEqual(after[collection][index].modificationPrompts, prompts);
    assert.equal(after[collection].length, before[collection].length);
    assert.deepEqual(after[collection].filter(
      // Exclude only the revised result when comparing its siblings.
      (entry) => entry.id !== original.id,
    ), before[collection].filter(
      // Compare other results in their original storage order.
      (entry) => entry.id !== original.id,
    ));
    for (const key of ['directoryAnalysis', 'architectures', 'flows', 'nounAnalyses', 'sequences',
      'endpointAnalyses'] as const)
      if (key !== collection) assert.deepEqual(after[key], before[key]);
  }
  await assert.rejects(store.changeAnalysis(project.id, 'directories', 'directories',
    'modify', 'Explain more'), { status: 400 });
  for (const prompt of [undefined, null, 12, '', '   ', 'a'.repeat(4001)])
    await assert.rejects(store.changeAnalysis(project.id, 'architecture', 'missing',
      'modify', prompt), { status: 400 });
  await assert.rejects(store.changeAnalysis(project.id, 'architecture', 'missing',
    'modify', 'Explain more'), { status: 404 });
});

// Retain the old diagram and the exact retry instruction through unsuccessful edits.
test('modifications preserve results on invalid output, cancellation, and restart', async (context) => {
  const setup = await createProjectFixture(context);
  const store = new ProjectStore({ ...setup, run: runFakeAnalysis });
  // Finish pending storage writes before disposing of the fixture.
  context.after(() => store.close());
  const project = await store.add({ path: setup.root });
  await store.enqueue(project.id, 'sequence', 'Diagram main');
  await waitFor(
    // Create the sequence that subsequent jobs will revise in place.
    () => !store.analysisJobs.isRunning,
  );
  const id = (await store.view(project.id)).sequences[0].id;
  const path = store.path(project.id, 'understanding.json');
  const original = await readFile(path, 'utf8');
  const prompt = 'Show the returned greeting clearly.';
  // Invalid references must fail normal validation rather than replace a good diagram.
  store.run = async () => ({ ...OUTPUTS.sequence(), messages: [
    { ...OUTPUTS.sequence().messages[0], to: 'unknown-participant' },
  ] });
  await store.changeAnalysis(project.id, 'sequences', id, 'modify', prompt);
  await waitFor(
    // Allow validation failure and final debugging metadata writes to settle.
    () => !store.analysisJobs.isRunning,
  );
  assert.equal((await readFixtureJob(store, project.id)).status, 'failed');
  assert.equal((await readFixtureJob(store, project.id)).modificationPrompt, prompt);
  assert.equal(await readFile(path, 'utf8'), original);
  let entered = false;
  // Hold the revision so cancellation and competing edits exercise the active job lock.
  store.run = async ({ signal }) => {
    entered = true;

    return new Promise(
      // Reject on cancellation without returning a replacement result.
      (resolve, reject) => {
        // Use the worker's cancellation signal just as the CLI process does.
        requireValue(signal).addEventListener(
          'abort', () => reject(requireValue(signal).reason), { once: true },
        );
      },
    );
  };
  await store.changeAnalysis(project.id, 'sequences', id, 'modify', prompt);
  await waitFor(
    // Wait until the fake model can receive cancellation.
    () => entered,
  );
  for (const action of ['modify', 'rerun', 'duplicate', 'delete'])
    await assert.rejects(
      store.changeAnalysis(project.id, 'sequences', id, action, prompt), { status: 409 },
    );
  await store.cancel(project.id);
  await waitFor(
    // Persist cancellation before reopening the store.
    () => !store.analysisJobs.isRunning,
  );
  assert.equal(await readFile(path, 'utf8'), original);
  await store.close();
  const reopened = new ProjectStore({ ...setup, run: runFakeAnalysis });
  // Close the restarted worker before the fixture is deleted.
  context.after(() => reopened.close());
  const priorJob = (await reopened.get(project.id)).job;
  assert.equal(requireValue(priorJob).modificationPrompt, prompt);
  assert.equal(requireValue(priorJob).analysisId, id);
  await reopened.changeAnalysis(
    project.id, 'sequences', id, 'modify', requireValue(priorJob).modificationPrompt,
  );
  await waitFor(
    // Retry must update the original result and record the prompt once.
    () => !reopened.analysisJobs.isRunning,
  );
  const revised = (await reopened.view(project.id)).sequences;
  assert.equal((await readFixtureJob(reopened, project.id)).status, 'completed');
  assert.equal(revised.length, 1);
  assert.equal(revised[0].id, id);
  assert.deepEqual(revised[0].modificationPrompts, [prompt]);
});

// Keep the last good result through failures and cancellation and exclude competing changes.
test('targeted reruns retain results through failure, cancellation, and restart', async (context) => {
  const setup = await createProjectFixture(context);
  const store = new ProjectStore({ ...setup, run: runFakeAnalysis });
  // Close the worker after all targeted lifecycle checks.
  context.after(() => store.close());
  const project = await store.add({ path: setup.root });
  await store.enqueue(project.id, 'sequence', 'Diagram main');
  await waitFor(
    // Finish the initial sequence so reruns have an existing target.
    () => !store.analysisJobs.isRunning,
  );
  const id = (await store.view(project.id)).sequences[0].id;
  const path = store.path(project.id, 'understanding.json');
  const original = await readFile(path, 'utf8');
  // Simulate a model error before any replacement can be saved.
  store.run = async () => { throw new Error('Fixture rerun failure'); };
  await store.changeAnalysis(project.id, 'sequences', id, 'rerun', undefined);
  await waitFor(
    // Wait for the failed rerun's status to persist.
    () => !store.analysisJobs.isRunning,
  );
  assert.equal((await readFixtureJob(store, project.id)).status, 'failed');
  assert.equal((await readFixtureJob(store, project.id)).analysisId, id);
  assert.equal(await readFile(path, 'utf8'), original);
  let entered = false;
  // Hold a rerun until cancellation, proving mutations cannot race its saved result.
  store.run = async ({ signal }) => {
    entered = true;
    return new Promise(
      // Abort the simulated model process on the same signal used by the real runner.
      (resolve, reject) => {
        // Propagate cancellation without writing an analysis result.
        requireValue(signal).addEventListener(
          'abort', () => reject(requireValue(signal).reason), { once: true },
        );
      },
    );
  };
  await store.changeAnalysis(project.id, 'sequences', id, 'rerun', undefined);
  await waitFor(
    // Ensure the simulated model has installed its abort listener.
    () => entered,
  );
  for (const action of ['rerun', 'duplicate', 'delete'])
    await assert.rejects(
      store.changeAnalysis(project.id, 'sequences', id, action, undefined), { status: 409 },
    );
  await store.cancel(project.id);
  await waitFor(
    // Drain cancellation and final job metadata writes.
    () => !store.analysisJobs.isRunning,
  );
  assert.equal(await readFile(path, 'utf8'), original);
  store.edits.set(project.id, Promise.resolve());
  await assert.rejects(
    store.changeAnalysis(project.id, 'sequences', id, 'delete', undefined), { status: 409 },
  );
  store.edits.delete(project.id);
  await store.close();
  const reopened = new ProjectStore({ dataDirectory: setup.dataDirectory, run: runFakeAnalysis });
  // Close the restarted store before removing its fixture.
  context.after(() => reopened.close());
  assert.equal((await readFixtureJob(reopened, project.id)).analysisId, id);
  await reopened.changeAnalysis(project.id, 'sequences', id, 'rerun', undefined);
  await waitFor(
    // Retrying after restart must replace the same result rather than append one.
    () => !reopened.analysisJobs.isRunning,
  );
  assert.equal((await reopened.view(project.id)).sequences.length, 1);
  assert.equal((await reopened.view(project.id)).sequences[0].id, id);
});

// Verify project persistence, analysis stages, flows, and source freshness.
test('projects persist, deduplicate paths, and detect stale sources', async (context) => {
  const setup = await createProjectFixture(context);
  const store = new ProjectStore({ ...setup, run: runFakeAnalysis });
  // Stop the project's worker and pending writes after the test.
  context.after(() => store.close());
  const project = await store.add({ path: setup.root, name: 'My CLI' });
  assert.equal(project.id, 'demo-project');
  await runFixtureAnalysis(store, project.id, 'directories');
  await runFixtureAnalysis(store, project.id, 'architecture', 'Explain the CLI design');
  let view = await store.view(project.id);
  assert.equal(view.name, 'My CLI');
  assert.equal(view.directorySourceComparison.current, true);
  assert.equal(view.architectures[0].sourceComparison.current, true);
  assert.equal(view.tree.title, 'Demo CLI');
  assert.equal(view.architectures[0].nodes[0].id, 'cli');
  assert.equal(view.architectures[0].nodes[0].sources[0].line, 1);
  assert.equal(Object.hasOwn(view, 'architecture'), false);
  assert.equal(view.flows.length, 0);
  const understandingPath = store.path(project.id, 'understanding.json');
  const saved = JSON.parse(await readFile(understandingPath, 'utf8'));
  // Obsolete directory and node metadata are removed when saved analyses load.
  saved.directoryAnalysis.stack = ['TypeScript'];
  saved.architectures[0].nodes[0].tags = ['TypeScript'];
  await writeJson(understandingPath, saved);
  view = await store.view(project.id);
  assert.equal(Object.hasOwn(view, 'stack'), false);
  assert.equal(Object.hasOwn(view.architectures[0].nodes[0], 'tags'), false);
  const migrated = JSON.parse(await readFile(understandingPath, 'utf8'));
  delete saved.architectures[0].nodes[0].tags;
  assert.deepEqual(migrated.architectures, saved.architectures);
  await assert.rejects(store.add({ path: `${setup.root}/../demo project` }), { status: 409 });
  await assert.rejects(store.add({ path: join(setup.root, 'README.md') }), { status: 400 });
  await assert.rejects(store.add({ path: 'relative/path' }), { status: 400 });
  await store.enqueue(project.id, 'flow', 'What happens when main is called?');
  await waitFor(
    // Wait for the requested flow analysis to finish.
    async () => (await readFixtureJob(store, project.id)).status === 'completed',
  );
  view = await store.view(project.id);
  assert.equal(view.flows[0].title, 'Run the CLI');

  const withLegacyFlow = JSON.parse(await readFile(understandingPath, 'utf8'));
  assert.equal(Object.hasOwn(withLegacyFlow.flows[0], 'subtitle'), false);
  withLegacyFlow.flows[0].subtitle = 'Invoke main';
  delete withLegacyFlow.flows[0].phases[0].steps[0].className;
  await writeJson(understandingPath, withLegacyFlow);
  view = await store.view(project.id);
  assert.equal(view.flows[0].title, 'Run the CLI');
  assert.equal(Object.hasOwn(view.flows[0], 'subtitle'), false);
  assert.equal(view.flows[0].phases[0].steps[0].className, undefined);

  await writeFile(
    join(setup.root, 'src/main.ts'),
    'export function main() { return "changed"; }\n',
  );
  view = await store.view(project.id);
  assert.deepEqual(view.flows[0].sourceComparison.changedFiles, ['src/main.ts']);
  assert.equal(requireValue(view.flows[0].phases[0].steps[0].source).stale, true);
  // The new diagram and the earlier flow each use their own source baseline.
  await store.enqueue(project.id, 'architecture', 'Explain the CLI design');
  await waitFor(
    // Wait for reanalysis before checking older flow freshness.
    async () => (await readFixtureJob(store, project.id)).status === 'completed',
  );
  view = await store.view(project.id);
  assert.equal(view.architectures[1].sourceComparison.current, true);
  assert.equal(view.flows[0].sourceComparison.current, false);
  const resaved = JSON.parse(await readFile(understandingPath, 'utf8'));
  assert.equal(Object.hasOwn(resaved.flows[0], 'subtitle'), false);
  await store.close();
  const reopened = new ProjectStore({
    dataDirectory: setup.dataDirectory,
    run: runFakeAnalysis,
  });
  // Close the reopened store after verifying persistence.
  context.after(() => reopened.close());
  assert.equal((await reopened.list())[0].name, 'My CLI');
  assert.equal((await reopened.view(project.id)).flows.length, 1);
});

// Rerun directory explanations against current source without rebuilding other results.
test('directory-only reruns re-index source and preserve other analyses through retry and cancellation', async (context) => {
  const setup = await createProjectFixture(context);
  const store = new ProjectStore({ ...setup, run: runFakeAnalysis });
  // Drain any in-flight job before deleting the temporary project.
  context.after(() => store.close());
  const project = await store.add({ path: setup.root });
  await runFixtureAnalysis(store, project.id, 'directories');
  await runFixtureAnalysis(store, project.id, 'architecture', 'Explain the CLI design');
  for (const kind of ['flow', 'nouns', 'sequence']) {
    await store.enqueue(project.id, kind, 'Run main');
    await waitFor(
      // Save each independent result before the directories-only rerun.
      () => !store.analysisJobs.isRunning,
    );
  }
  const file = store.path(project.id, 'understanding.json');
  const before = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(join(setup.root, 'src/main.ts'), 'export function main() { return "updated"; }\n');
  await mkdir(join(setup.root, 'new'));
  await writeFile(join(setup.root, 'new/added.ts'), 'export const added = true;\n');
  assert.equal((await store.view(project.id)).directorySourceComparison.current, false);
  const stages: string[] = [];

  // Record the only model stage requested and verify its new source snapshot.
  store.run = async (options) => {
    stages.push(basename(options.schemaPath));
    assert.match(await readFile(join(options.root, 'src/main.ts'), 'utf8'), /updated/);
    assert.match(await readFile(join(options.root, 'new/added.ts'), 'utf8'), /added/);
    return { ...OUTPUTS.directories(), summary: 'Updated directory explanations.' };
  };
  const job = await store.enqueue(project.id, 'directories');
  assert.equal(job.kind, 'directories');
  assert.equal(job.feature, null);
  await waitFor(
    // Complete the dedicated rerun before comparing saved baselines.
    () => !store.analysisJobs.isRunning,
  );
  assert.equal((await readFixtureJob(store, project.id)).status, 'completed');
  assert.deepEqual(stages, ['directories.schema.json']);
  const updated = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(updated.directoryAnalysis.summary, 'Updated directory explanations.');
  assert.equal(updated.directoryAnalysis.baseline.files['new/added.ts'], fingerprint('export const added = true;\n'));
  for (const key of ['architectures', 'flows', 'nounAnalyses', 'sequences'])
    assert.deepEqual(updated[key], before[key]);
  const view = await store.view(project.id);
  assert.equal(view.directorySourceComparison.current, true);
  assert.equal(view.architectures[0].sourceComparison.current, false);
  assert.equal(requireValue(view.flows[0].phases[0].steps[0].source).stale, true);
  assert.equal(view.tree.children.some(
    // Confirm the live inventory includes the newly created directory.
    (entry) => entry.path === 'new',
  ), true);
  const history = store.path(project.id, `last_jobs/${job.id}`);
  await readFile(join(history, 'directories.result.json'));
  await assert.rejects(readFile(join(history, 'architecture.schema.json')), { code: 'ENOENT' });

  // Simulate a failed rerun before it can replace the previous directory result.
  store.run = async () => { throw new Error('Directory analysis failed'); };
  await store.enqueue(project.id, 'directories');
  await waitFor(
    // Allow the failure to release the worker slot.
    () => !store.analysisJobs.isRunning,
  );
  const failed = (await store.get(project.id)).job;
  assert.equal(requireValue(failed).status, 'failed');
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), updated);
  store.run = runFakeAnalysis;
  await store.enqueue(project.id, requireValue(failed).kind, requireValue(failed).feature);
  await waitFor(
    // Retry only the directories stage using the persisted job kind.
    () => !store.analysisJobs.isRunning,
  );
  assert.equal((await readFixtureJob(store, project.id)).status, 'completed');
  const beforeCancel = await readFile(file, 'utf8');
  let stageStarted = false;

  // Hold the rerun open until cancellation reaches the shared abort signal.
  store.run = ({ signal }) => {
    stageStarted = true;
    return new Promise(
      // Resolve this test stage only through the worker's cancellation path.
      (_, reject) => requireValue(signal).addEventListener('abort',
        // Report cancellation without returning a replacement directory analysis.
        () => reject(new Error('Cancelled')), { once: true }),
    );
  };
  await store.enqueue(project.id, 'directories');
  await waitFor(
    // Wait for the abort listener to be installed before cancelling the rerun.
    () => stageStarted,
  );
  await assert.rejects(store.enqueue(project.id, 'directories'), { status: 409 });
  await store.cancel(project.id);
  await waitFor(
    // Let cancellation finish before comparing the saved understanding byte for byte.
    () => !store.analysisJobs.isRunning,
  );
  assert.equal((await readFixtureJob(store, project.id)).status, 'cancelled');
  assert.equal(await readFile(file, 'utf8'), beforeCancel);
});

// Persist a rolling progress window independently of browser polling or worker dispatch.
test('jobs persist four distinct messages, recover interrupted history, and reset on retry', async (context) => {
  const setup = await createProjectFixture(context);
  const store = new ProjectStore({ ...setup, run: runFakeAnalysis });
  // Finish store writes before removing the temporary project.
  context.after(() => store.close());
  const project = await store.add({ path: setup.root });
  // Hold dispatch so multiple progress updates can occur before any browser poll.
  store.analysisJobs.startNextJob = () => {};
  const queued = await store.enqueue(project.id, 'directories');
  assert.deepEqual(queued.messages, [{ message: 'Waiting for the analysis worker…', timestamp: queued.createdAt }]);
  const job = await readFixtureJob(store, project.id);
  await store.updateJob(job, { status: 'running', startedAt: new Date().toISOString() });
  const recorded = [];
  for (const message of ['Indexing', 'Snapshot', 'Analyzing', 'Reading', 'Validating']) {
    await store.updateJob(job, { message });
    recorded.push({ message, timestamp: requireValue(job).updatedAt });
  }
  assert.deepEqual(requireValue(job).messages, recorded.slice(-4));
  await store.updateJob(job, { message: 'Validating' });
  await store.updateJob(job, { coverage: { included: 2, total: 2, bytes: 0, limited: false } });
  assert.deepEqual(requireValue(job).messages, recorded.slice(-4));
  const registry = JSON.parse(await readFile(join(setup.dataDirectory, 'projects.json'), 'utf8'));
  assert.deepEqual(registry.projects[0].job.messages, requireValue(job).messages);
  await store.close();

  const reopened = new ProjectStore({ dataDirectory: setup.dataDirectory });
  // Close the reopened store after checking restart recovery and new-job isolation.
  context.after(() => reopened.close());
  const interrupted = await readFixtureJob(reopened, project.id);
  const history = requireValue(interrupted.messages);
  assert.equal(interrupted.status, 'interrupted');
  assert.deepEqual(history.slice(0, 3), recorded.slice(-3));
  assert.equal(
    history[3].message, 'The server restarted before analysis finished. Retry when ready.',
  );
  assert.ok(Number.isFinite(Date.parse(history[3].timestamp)));
  // Keep the replacement job queued while inspecting its fresh message window.
  reopened.analysisJobs.startNextJob = () => {};
  const retry = await reopened.enqueue(project.id, interrupted.kind, interrupted.feature);
  assert.notEqual(retry.id, queued.id);
  assert.deepEqual(retry.messages, [{ message: 'Waiting for the analysis worker…', timestamp: retry.createdAt }]);
});

// Exercise projects that still have cached follow-up suggestions in their saved data.
test('analysis jobs discard legacy suggestions when saving results', async (context) => {
  const setup = await createProjectFixture(context);
  const run = context.mock.fn(runFakeAnalysis);
  const store = new ProjectStore({ ...setup, run });
  // Drain the worker before removing this test's project and stored results.
  context.after(() => store.close());
  const project = await store.add({ path: setup.root });
  await runFixtureAnalysis(store, project.id, 'directories');
  const file = store.path(project.id, 'understanding.json');
  const previous = JSON.parse(await readFile(file, 'utf8'));
  await writeJson(file, {
    ...previous, nextPrompts: { architecture: 'Legacy follow-up text.' },
  });
  const legacy = await readFile(file, 'utf8');
  const opened = await store.view(project.id);
  assert.equal(opened.description, previous.directoryAnalysis.summary);
  assert.equal(Object.hasOwn(opened, 'nextPrompts'), false);
  assert.equal(await readFile(file, 'utf8'), legacy);

  await runFixtureAnalysis(store, project.id, 'architecture', 'Explain the CLI design');
  const { prompt, schemaPath } = run.mock.calls[1].arguments[0];
  const schema = JSON.parse(await readFile(schemaPath, 'utf8'));
  assert.match(prompt, /A small CLI\./);
  assert.doesNotMatch(prompt, /nextPrompts|Legacy follow-up text/i);
  assert.equal(Object.hasOwn(schema.properties, 'nextPrompts'), false);

  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(Object.keys(saved).slice(0, 2), ['schemaVersion', 'updatedAt']);
  assert.equal(saved.updatedAt, saved.architectures[0].baseline.analyzedAt);
  assert.equal(Object.hasOwn(saved, 'nextPrompts'), false);
  assert.deepEqual(saved.directoryAnalysis, previous.directoryAnalysis);

  await runFixtureAnalysis(store, project.id, 'flow', 'Follow main returning the greeting.');
  assert.match(run.mock.calls[2].arguments[0].prompt, /CLI design/);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).architectures, saved.architectures);
});

// Keep every result's source comparison independent across edits, scans, and reruns.
test('analysis freshness preserves each result baseline and lists all changed files', async (context) => {
  const setup = await createProjectFixture(context);
  await writeFile(join(setup.root, 'AGENTS.md'), 'Local instructions.\n');
  const store = new ProjectStore({ ...setup, run: runFakeAnalysis });
  // Finish all pending writes before the temporary fixture is removed.
  context.after(() => store.close());
  const project = await store.add({ path: setup.root });
  await store.enqueue(project.id, 'directories');
  // Wait for the worker to release its slot before queuing the next analysis.
  const waitForIdle = () => waitFor(
    // Observe the worker slot after all job metadata has been saved.
    () => !store.analysisJobs.isRunning,
  );
  await waitForIdle();
  const baselineDiagram = await runFixtureAnalysis(store, project.id, 'architecture',
    'Explain the CLI design');
  await store.enqueue(project.id, 'flow', 'Run the CLI');
  await waitForIdle();
  await store.enqueue(project.id, 'architecture', 'Show the CLI');
  await waitForIdle();
  await store.enqueue(project.id, 'nouns');
  await waitForIdle();
  let view = await store.view(project.id);
  assert.equal(view.directorySourceComparison.current, true);
  assert.equal(view.architectures[0].sourceComparison.current, true);
  assert.equal(view.architectures[1].sourceComparison.current, true);
  assert.equal(view.flows[0].sourceComparison.current, true);
  assert.equal(view.nounAnalyses[0].sourceComparison.current, true);
  assert.deepEqual(view.nounAnalyses[0].sourceComparison.newFiles, []);
  const originalAnalyzedAt = view.nounAnalyses[0].sourceComparison.analyzedAt;
  const oldSourceVersion = view.sourceVersion;
  const file = store.path(project.id, 'understanding.json');
  await writeFile(join(setup.root, 'src/main.ts'), 'export function main() { return "new"; }\n');
  await rm(join(setup.root, 'README.md'));
  // Use more than eight additions to verify the full filename list is preserved.
  for (let number = 0; number < 10; number++)
    await writeFile(join(setup.root, `src/new-${number}.ts`), 'export const added = true;\n');
  view = await store.view(project.id);
  assert.notEqual(view.sourceVersion, oldSourceVersion);
  assert.deepEqual(view.nounAnalyses[0].sourceComparison.changedFiles,
    ['README.md', 'src/main.ts']);
  const changes = requireValue(view.nounAnalyses[0].sourceComparison.fileChanges);
  assert.equal(changes['README.md'], 'removed');
  assert.equal(changes['src/main.ts'], 'modified');
  assert.equal(changes['src/new-0.ts'], 'added');
  assert.equal(requireValue(view.nounAnalyses[0].sourceComparison.newFiles).length, 10);
  await store.enqueue(project.id, 'nouns');
  await waitForIdle();
  view = await store.view(project.id);
  assert.equal(view.nounAnalyses[0].sourceComparison.current, false);
  assert.equal(view.nounAnalyses[0].sourceComparison.analyzedAt, originalAnalyzedAt);
  assert.equal(requireValue(view.nounAnalyses[0].sourceComparison.newFiles).length, 10);
  assert.deepEqual(view.nounAnalyses[1].sourceComparison.changedFiles, []);
  assert.deepEqual(view.nounAnalyses[1].sourceComparison.newFiles, []);
  assert.equal(view.nounAnalyses[1].sourceComparison.current, true);
  assert.equal(view.directorySourceComparison.current, false);
  assert.equal(view.architectures[0].sourceComparison.current, false);
  assert.equal(view.architectures[1].sourceComparison.current, false);
  assert.equal(view.flows[0].sourceComparison.current, false);

  await runFixtureAnalysis(store, project.id, 'directories');
  await store.changeAnalysis(
    project.id, 'architecture', requireValue(baselineDiagram.resultId), 'rerun', undefined,
  );
  await waitForIdle();
  view = await store.view(project.id);
  assert.equal(view.directorySourceComparison.current, true);
  assert.equal(view.architectures[0].sourceComparison.current, true);
  assert.equal(view.architectures[1].sourceComparison.current, false);
  assert.equal(view.flows[0].sourceComparison.current, false);
  assert.equal(view.nounAnalyses[0].sourceComparison.current, false);
  assert.equal(view.nounAnalyses[1].sourceComparison.current, true);
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.ok(saved.nounAnalyses[1].baseline.files['AGENTS.md']);
  assert.equal(saved.nounAnalyses[0].baseline.files['src/new-0.ts'], undefined);
  assert.equal(saved.reviews, undefined);
  assert.equal(saved.analyzedPaths, undefined);
  assert.equal(saved.directories, undefined);
  await assert.rejects(readFile(store.path(project.id, 'index.json')), { code: 'ENOENT' });
  // Missing baselines must not claim freshness.
  delete saved.nounAnalyses[1].baseline;
  await writeJson(file, saved);
  view = await store.view(project.id);
  assert.equal(view.directorySourceComparison.current, true);
  assert.equal(view.nounAnalyses[1].sourceComparison.available, false);
  assert.equal(view.nounAnalyses[1].sourceComparison.current, false);
  await store.close();
  const reopened = new ProjectStore({ dataDirectory: setup.dataDirectory });
  // Close the restored store after checking persisted comparison baselines.
  context.after(() => reopened.close());
  assert.deepEqual((await reopened.view(project.id)).nounAnalyses[0].sourceComparison,
    view.nounAnalyses[0].sourceComparison);
});

// Distinguish file read failures from content modifications and removals in the UI.
test('freshness reports an unreadable file separately from a modified file', async (context) => {
  const setup = await createProjectFixture(context);
  const index = await indexProject(setup.root, 'Demo');
  const analysis = {
    ...OUTPUTS.nouns(),
    id: 'nouns',
    baseline: { files: { ...index.files }, analyzedAt: index.indexedAt },
  };
  const citations = new ProjectCitationStore();
  const { content } = await readSource(setup.root, 'src/main.ts', index.tree);
  citations.capture(analysis, { sources: { 'src/main.ts': content } });
  // Simulate a failed read from the scanner without depending on filesystem permissions.
  index.files['README.md'] = null;
  // Citation capture replaces the raw source locations with saved references in place.
  const stored = analysis as unknown as SavedAnalysis<'nouns'>;
  const view = projectView({ id: 'demo', root: setup.root, name: 'Demo' }, index, {
    schemaVersion: UNDERSTANDING_SCHEMA_VERSION, nounAnalyses: [stored],
  }, null, citations);
  assert.deepEqual(view.nounAnalyses[0].sourceComparison.changedFiles, ['README.md']);
  assert.deepEqual(view.nounAnalyses[0].sourceComparison.fileChanges,
    { 'README.md': 'unreadable' });
  assert.equal(view.nounAnalyses[0].sourceComparison.current, false);
});

// Verify baselines cover files beyond citations, preview limits, and snapshot limits.
test('full baselines detect uncited, binary, oversized, and snapshot-omitted file changes', async (context) => {
  const setup = await createProjectFixture(context);
  await mkdir(join(setup.root, 'extra'));
  for (let number = 0; number < 605; number++)
    await writeFile(join(setup.root, `extra/file-${number}.ts`), 'export const value = 1;\n');
  await writeFile(join(setup.root, 'AGENTS.md'), 'Original instructions.\n');
  await writeFile(join(setup.root, 'image.bin'), Buffer.from([0, 1, 2]));
  await writeFile(join(setup.root, 'large.txt'), 'x'.repeat(1024 * 1024 + 1));
  await writeFile(join(setup.root, '.codescopeignore'), 'ignored.txt\n');
  await writeFile(join(setup.root, 'ignored.txt'), 'ignored original');
  const store = new ProjectStore({ ...setup, run: runFakeAnalysis });
  // Drain analysis before removing the large fixture.
  context.after(() => store.close());
  const project = await store.add({ path: setup.root });
  await store.enqueue(project.id, 'directories');
  await waitFor(
    // Wait for the saved guide and its debug index.
    () => !store.analysisJobs.isRunning,
  );
  const path = store.path(project.id, 'understanding.json');
  const savedText = await readFile(path, 'utf8');
  const saved = JSON.parse(savedText);
  assert.equal(Object.keys(saved.directoryAnalysis.baseline.files).length, 610);
  assert.equal(saved.directoryAnalysis.baseline.files['image.bin'], fingerprint(Buffer.from([0, 1, 2])));
  assert.equal(saved.directoryAnalysis.baseline.files['ignored.txt'], undefined);
  assert.equal(saved.directoryAnalysis.coverage.included, 600);
  const job = await readFixtureJob(store, project.id);
  const history = store.path(project.id, `last_jobs/${job.id}`);
  const omitted = 'extra/file-99.ts';
  await assert.rejects(readFile(join(history, 'source', omitted)), { code: 'ENOENT' });
  await writeFile(join(setup.root, omitted), 'export const value = 2;\n');
  await writeFile(join(setup.root, 'AGENTS.md'), 'Changed instructions.\n');
  await writeFile(join(setup.root, 'image.bin'), Buffer.from([0, 1, 3]));
  await writeFile(join(setup.root, 'large.txt'), 'y'.repeat(1024 * 1024 + 1));
  await writeFile(join(setup.root, 'ignored.txt'), 'ignored change');
  const view = await store.view(project.id);
  assert.deepEqual(view.directorySourceComparison.changedFiles,
    ['AGENTS.md', omitted, 'image.bin', 'large.txt']);
  assert.equal(await readFile(path, 'utf8'), savedText);
  await assert.rejects(readFile(store.path(project.id, 'index.json')), { code: 'ENOENT' });
});

// Preserve the actual analysis source when files change while the model is working.
test('analysis baselines and citations retain snapshot hashes when live files change during a job', async (context) => {
  const setup = await createProjectFixture(context);
  const original = await readFile(join(setup.root, 'src/main.ts'), 'utf8');
  const store = new ProjectStore({
    ...setup,
    // Change live source only after the read-only analysis snapshot was captured.
    run: async (options) => {
      await writeFile(join(setup.root, 'src/main.ts'), 'export function main() { return 42; }\n');
      return runFakeAnalysis(options);
    },
  });
  // Finish job metadata before fixture teardown.
  context.after(() => store.close());
  const project = await store.add({ path: setup.root });
  await store.enqueue(project.id, 'directories');
  await waitFor(
    // Wait for the directory guide to save the captured source version.
    () => !store.analysisJobs.isRunning,
  );
  const saved = JSON.parse(await readFile(store.path(project.id, 'understanding.json'), 'utf8'));
  assert.equal(saved.directoryAnalysis.baseline.files['src/main.ts'], fingerprint(original));
  const { citationId } = saved.directoryAnalysis.sources[0];
  assert.deepEqual(saved.directoryAnalysis.directories[0].sources[0], { citationId });
  const { citations } = JSON.parse(
    await readFile(store.path(project.id, 'citations.json'), 'utf8'),
  );
  assert.deepEqual(Object.keys(citations), [citationId]);
  assert.deepEqual(citations[citationId].lines, [original.trimEnd()]);
  const view = await store.view(project.id);
  assert.deepEqual(view.directorySourceComparison.changedFiles, ['src/main.ts']);
  assert.equal(requireValue(view.tree.sources)[0].stale, true);
});

// Keep evidence through failures and remove it only after its final owner is gone.
test('completed jobs prune orphan citations across the whole project', async (context) => {
  const setup = await createProjectFixture(context);
  const store = new ProjectStore({ ...setup, run: runFakeAnalysis });
  // Finish outstanding metadata writes before fixture teardown.
  context.after(() => store.close());
  const project = await store.add({ path: setup.root });
  await runFixtureAnalysis(store, project.id, 'directories');
  const diagram = await runFixtureAnalysis(store, project.id, 'architecture', 'Explain main');
  // Wait for the worker to release the project between edits.
  const settled = () => !store.analysisJobs.isRunning;
  const { citationId } = requireValue((await store.view(project.id)).tree.sources)[0];
  const copy = await store.changeAnalysis(
    project.id, 'architecture', requireValue(diagram.resultId), 'duplicate', undefined,
  );
  const path = store.path(project.id, 'citations.json');
  const saved = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(Object.keys(saved)[0], 'schemaVersion');
  assert.equal(saved.schemaVersion, 1);
  saved.citations.orphan = saved.citations[citationId];
  // Exercise the original unversioned file through its next save.
  await writeJson(path, { citations: saved.citations });
  await writeFile(join(setup.root, 'src/main.ts'), '// new source\n');

  // Fail the refresh before it can replace the saved directory guide and its evidence.
  store.run = () => { throw new Error('Directory analysis failed'); };
  await store.enqueue(project.id, 'directories');
  await waitFor(settled);
  const failed = await store.view(project.id);
  assert.equal(requireValue(failed.job).status, 'failed');
  assert.equal(requireValue(failed.tree.sources)[0].citationId, citationId);
  const orphan = await store.citation(project.id, 'orphan');
  assert.deepEqual(orphan.lines, saved.citations.orphan.lines);

  store.run = runFakeAnalysis;
  await runFixtureAnalysis(store, project.id, 'directories');
  const nextId = requireValue((await store.view(project.id)).tree.sources)[0].citationId;
  assert.notEqual(nextId, citationId);
  assert.deepEqual((await store.citation(project.id, nextId)).lines, ['// new source']);
  assert.deepEqual(Object.keys(JSON.parse(await readFile(path, 'utf8')).citations).sort(),
    [nextId, citationId].sort());

  await store.changeAnalysis(
    project.id, 'architecture', requireValue(copy.analysisId), 'delete', undefined,
  );
  await store.changeAnalysis(
    project.id, 'architecture', requireValue(diagram.resultId), 'delete', undefined,
  );
  await store.enqueue(project.id, 'directories');
  await waitFor(settled);
  const pruned = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(Object.keys(pruned)[0], 'schemaVersion');
  assert.equal(pruned.schemaVersion, 1);
  assert.deepEqual(Object.keys(pruned.citations), [nextId]);

  await writeJson(path, { ...pruned, schemaVersion: 2 });
  await assert.rejects(store.citation(project.id, nextId), /Unsupported schema version 2/);
});

// Keep missing historical hashes explicit rather than treating today's files as history.
test('analyses with unavailable historical hashes show an incomplete comparison', async (context) => {
  const setup = await createProjectFixture(context);
  const index = await indexProject(setup.root, 'Demo');
  const project = { id: 'demo-project', name: 'Demo', root: setup.root };
  const projectDirectory = join(setup.dataDirectory, 'projects', project.id);
  await writeJson(join(setup.dataDirectory, 'projects.json'), [project]);
  const directoryAnalysis = OUTPUTS.directories();
  const citations = new ProjectCitationStore();
  const { content } = await readSource(setup.root, 'src/main.ts', index.tree);
  citations.capture(directoryAnalysis, { sources: { 'src/main.ts': content } });
  await writeJson(join(projectDirectory, 'citations.json'), { schemaVersion: 1, citations });
  await writeJson(join(projectDirectory, 'understanding.json'), {
    directoryAnalysis: {
      ...directoryAnalysis,
      baseline: {
        files: { 'src/main.ts': index.files['src/main.ts'], 'README.md': null },
        analyzedAt: '2020-01-01T00:00:00.000Z',
      },
    },
  });
  const store = new ProjectStore({ dataDirectory: setup.dataDirectory });
  // Finish startup writes before removing the fixture.
  context.after(() => store.close());
  const view = await store.view(project.id);
  assert.equal(view.directorySourceComparison.current, false);
  assert.deepEqual(view.directorySourceComparison.unknownFiles, ['README.md']);
  assert.deepEqual(view.directorySourceComparison.changedFiles, []);
  const saved = JSON.parse(await readFile(join(projectDirectory, 'understanding.json'), 'utf8'));
  assert.equal(saved.directoryAnalysis.baseline.files['README.md'], null);
});

// Reject ambiguous display names, including defaults and concurrent additions.
test('project names must be unique regardless of case or surrounding spaces', async (context) => {
  const setup = await createProjectFixture(context);
  const store = new ProjectStore({ ...setup, run: runFakeAnalysis });
  // Stop indexing before removing the temporary storage.
  context.after(() => store.close());
  await store.add({ path: setup.root, name: 'codescope' });
  const keepfitRoot = join(setup.directory, 'keepfit');
  const defaultRoot = join(setup.directory, 'CodeScope');
  await mkdir(keepfitRoot);
  await mkdir(defaultRoot);

  for (const name of ['codescope', 'CodeScope', '  CODESCOPE  ']) {
    await assert.rejects(store.add({ path: keepfitRoot, name }), {
      status: 409,
      message: 'A project with this name is already in your project picker. Choose a different name.',
    });
  }

  // Blank and omitted names must validate the effective folder-name default.
  for (const name of [undefined, '', '  ']) {
    await assert.rejects(store.add({ path: defaultRoot, name }), { status: 409 });
  }
  assert.equal((await store.list()).length, 1);
  const keepfit = await store.add({ path: keepfitRoot, name: '  Keepfit  ' });
  assert.equal(keepfit.name, 'Keepfit');
  assert.equal(keepfit.id, 'keepfit');

  const raceRoot = join(setup.directory, 'second');
  await mkdir(raceRoot);
  const results = await Promise.allSettled([
    store.add({ path: defaultRoot, name: 'Shared name' }),
    store.add({ path: raceRoot, name: '  SHARED NAME  ' }),
  ]);
  const successes = results.filter(
    // Exactly one registration may claim the shared name.
    (result) => result.status === 'fulfilled',
  );
  const failures = results.filter(
    // The other registration must report a conflict.
    (result) => result.status === 'rejected',
  );
  assert.equal(successes.length, 1);
  assert.equal(failures.length, 1);
  assert.equal(failures[0].reason.status, 409);
  assert.equal((await store.list()).length, 3);
  await waitFor(
    // Finish registry writes and indexing before fixture teardown removes files.
    () => !store.analysisJobs.isRunning,
  );
});

// Verify renaming preserves source identity, saved analyses, and registry persistence.
test('projects can be renamed without moving their root or saved data', async (context) => {
  const setup = await createProjectFixture(context);
  const store = new ProjectStore({ ...setup, run: runFakeAnalysis });
  // Close the worker after checking rename behavior.
  context.after(() => store.close());
  const project = await store.add({ path: setup.root, name: 'codescope' });
  await store.enqueue(project.id, 'directories');
  await waitFor(
    // Complete analysis before comparing its saved data across a rename.
    () => !store.analysisJobs.isRunning,
  );
  await assert.rejects(readFile(store.path(project.id, 'index.json')), { code: 'ENOENT' });
  const savedAnalysis = await readFile(store.path(project.id, 'understanding.json'), 'utf8');
  const savedJob = structuredClone((await store.get(project.id)).job);
  const source = await readFile(join(setup.root, 'src/main.ts'), 'utf8');
  const renamed = await store.renameProject(project.id, '  My project  ');
  assert.equal(renamed.name, 'My project');
  assert.equal(renamed.id, project.id);
  assert.equal(renamed.root, project.root);
  assert.equal(renamed.createdAt, project.createdAt);
  assert.deepEqual(renamed.job, savedJob);
  await assert.rejects(readFile(store.path(project.id, 'index.json')), { code: 'ENOENT' });
  assert.equal(await readFile(store.path(project.id, 'understanding.json'), 'utf8'), savedAnalysis);
  assert.equal(await readFile(join(setup.root, 'src/main.ts'), 'utf8'), source);
  const view = await store.view(project.id);
  assert.equal(view.name, 'My project');
  assert.equal(view.appName, 'My project');

  // Keeping the same name or changing only its case excludes the project itself.
  assert.equal((await store.renameProject(project.id, 'My project')).name, 'My project');
  assert.equal((await store.renameProject(project.id, 'MY PROJECT')).name, 'MY PROJECT');
  for (const name of [undefined, null, 42, [], {}, '', '  ', 'a'.repeat(101)]) {
    await assert.rejects(store.renameProject(project.id, name), { status: 400 });
  }
  assert.equal((await store.get(project.id)).name, 'MY PROJECT');
  await assert.rejects(store.renameProject('missing', 'New name'), { status: 404 });

  const secondRoot = join(setup.directory, 'keepfit');
  await mkdir(secondRoot);
  const second = await store.add({ path: secondRoot, name: 'Keepfit' });
  await assert.rejects(store.renameProject(project.id, '  KEEPFit  '), { status: 409 });
  assert.equal((await store.get(project.id)).name, 'MY PROJECT');

  const results = await Promise.allSettled([
    store.renameProject(project.id, 'Shared name'),
    store.renameProject(second.id, '  SHARED NAME  '),
  ]);
  assert.equal(results.filter(
    // Only one concurrent rename may reserve the shared name.
    (result) => result.status === 'fulfilled',
  ).length, 1);
  const failure = results.find(
    // The competing rename must fail without changing that project's name.
    (result) => result.status === 'rejected',
  );
  assert.equal(requireValue(failure).reason.status, 409);
  await assert.rejects(store.add({ path: setup.directory, name: 'shared name' }), { status: 409 });
  await waitFor(
    // Finish the second project's index before reopening storage.
    () => !store.analysisJobs.isRunning,
  );
  const names = (await store.list()).map(
    // Compare the persisted names without depending on concurrent completion order.
    (entry) => entry.name,
  );
  await store.close();
  const reopened = new ProjectStore({ dataDirectory: setup.dataDirectory });
  // Close the reopened registry after verifying persistence.
  context.after(() => reopened.close());
  assert.deepEqual((await reopened.list()).map(
    // Read display names restored after restarting the store.
    (entry) => entry.name,
  ), names);
  assert.equal((await reopened.get(project.id)).root, project.root);
  await assert.rejects(store.renameProject(project.id, 'After close'), { status: 503 });
});

// Verify normalized directory IDs, collision suffixes, and concurrent registration.
test('project IDs use source directory names and avoid normalized and on-disk collisions', async (context) => {
  const setup = await createProjectFixture(context);
  const store = new ProjectStore({ ...setup, run: runFakeAnalysis });
  // Stop all indexing work before removing the temporary storage.
  context.after(() => store.close());
  const first = await store.add({ path: setup.root, name: 'A custom display name' });
  assert.equal(first.id, 'demo-project');
  assert.equal(first.name, 'A custom display name');

  // Register a literal suffixed directory before adding a duplicate base name.
  const suffixedRoot = join(setup.directory, 'demo-project-01');
  await mkdir(suffixedRoot);
  assert.equal((await store.add({ path: suffixedRoot })).id, 'demo-project-01');
  const duplicateRoots = [
    join(setup.directory, 'second', 'Demo Project'),
    join(setup.directory, 'third', 'DEMO---PROJECT'),
  ];

  for (const root of duplicateRoots) await mkdir(root, { recursive: true });
  const duplicates = await Promise.all(duplicateRoots.map(
    // Race different paths that normalize to the same project ID.
    (path) => store.add({ path }),
  ));
  assert.deepEqual(duplicates.map(
    // Compare allocated IDs independently of registration completion order.
    (project) => project.id,
  ).sort(), ['demo-project-02', 'demo-project-03']);

  // Existing unregistered storage must never be reused or overwritten.
  const occupied = store.path('CAFE-APP', '.');
  await mkdir(occupied);
  await writeFile(join(occupied, 'keep.txt'), 'unregistered data');
  const accentedRoot = join(setup.directory, 'Café App!');
  await mkdir(accentedRoot);
  assert.equal((await store.add({ path: accentedRoot })).id, 'cafe-app-01');
  assert.equal(await readFile(join(occupied, 'keep.txt'), 'utf8'), 'unregistered data');
  const unicodeRoot = join(setup.directory, '東京');
  await mkdir(unicodeRoot);
  assert.equal((await store.add({ path: unicodeRoot })).id, 'project');

  await waitFor(
    // Finish queued index jobs before reopening the registry.
    () => !store.analysisJobs.isRunning,
  );
  await store.close();
  const registryPath = join(setup.dataDirectory, 'projects.json');
  const registry = JSON.parse(await readFile(registryPath, 'utf8'));
  const movedRoot = join(setup.directory, 'renamed directory');
  await rename(setup.root, movedRoot);
  registry.projects[0].root = movedRoot;
  registry.projects[0].name = 'Another display name';
  await writeJson(registryPath, registry);
  const reopened = new ProjectStore({ dataDirectory: setup.dataDirectory });
  // Close the reopened store after checking stable IDs.
  context.after(() => reopened.close());
  const persisted = await reopened.get(first.id);
  assert.equal(persisted.id, 'demo-project');
  assert.equal(persisted.root, movedRoot);
  await assert.rejects(readFile(reopened.path(first.id, 'index.json')), { code: 'ENOENT' });
  assert.equal(requireValue((await reopened.view(first.id)).stats).files, 2);
});

// Keep the same default for overviews and focused diagrams while preserving explicit requests.
test('architecture prompts exclude unit test code unless explicitly requested', () => {
  for (const question of [undefined, 'Show the CLI', 'Include the CLI unit tests']) {
    const task = buildAnalysisTask('architecture', question);
    assert.match(task, /Exclude unit test code from the diagram and its citations/);
    assert.match(task, /unless the user explicitly asks/);
    if (question) assert.ok(task.includes(JSON.stringify(question)));
  }
});

// Verify focused diagrams preserve the system overview and their own source versions.
test('architecture overviews and focused diagrams keep their source versions', async (context) => {
  const setup = await createProjectFixture(context);
  const questions = [
    'How does the CLI entrypoint work?',
    'What owns the greeting data? Focus on [src/main.ts:1].',
  ];
  const calls: string[] = [];
  let focused = 0;

  // Simulate focused diagrams while recording requested stages.
  const run: AssistantRunner = async (options) => {
    calls.push(basename(options.schemaPath));
    if (questions.some(
      // Match the requested question in the task, excluding prior questions in context.
      (question) => options.prompt.includes(
        `focused component diagram: ${JSON.stringify(question)}`,
      ),
    )) {
      return { ...OUTPUTS.architecture(), title: `Focused view ${++focused}` };
    }

    return runFakeAnalysis(options);
  };

  const store = new ProjectStore({ ...setup, run });
  // Close the project store after the diagram test.
  context.after(() => store.close());
  const project = await store.add({ path: setup.root });
  await runFixtureAnalysis(store, project.id, 'directories');
  const firstDiagram = await runFixtureAnalysis(store, project.id, 'architecture');
  assert.equal(firstDiagram.feature, null);

  // Wait for the current project job to complete.
  const waitForCompletion = () =>
    waitFor(
      // Check the saved job's completed status.
      async () => (await readFixtureJob(store, project.id)).status === 'completed',
    );

  const firstSaved = JSON.parse(
    await readFile(store.path(project.id, 'understanding.json'), 'utf8'),
  );
  assert.equal(Object.hasOwn(firstSaved, 'architecture'), false);
  const overview = firstSaved.architectures[0];
  assert.equal(overview.id, firstDiagram.resultId);
  assert.equal(overview.requestedQuestion, null);
  assert.match(overview.builtInPrompt, /Cover the whole project/);
  const [prompt] = (await store.jobPrompts(project.id, firstDiagram.id)).prompts;
  assert.ok(prompt.content.includes(overview.builtInPrompt));

  await store.enqueue(project.id, 'flow', 'Run main');
  await waitForCompletion();

  for (const question of [null, {}, 'a'.repeat(4001)])
    await assert.rejects(store.enqueue(project.id, 'architecture', question), { status: 400 });

  calls.length = 0;

  for (const question of questions) {
    await store.enqueue(project.id, 'architecture', `  ${question}  `);
    await waitForCompletion();
  }

  assert.deepEqual(calls, ['architecture.schema.json', 'architecture.schema.json']);
  let view = await store.view(project.id);
  assert.equal(view.architectures[0].title, 'CLI design');
  assert.deepEqual(
    view.architectures.map(
      // Read diagram titles for the view-order assertion.
      (graph) => graph.title,
    ),
    ['CLI design', 'Focused view 1', 'Focused view 2'],
  );
  assert.deepEqual(
    view.architectures.slice(1).map(
      // Read the focused diagrams' original questions.
      (graph) => graph.requestedQuestion,
    ),
    questions,
  );
  assert.equal(
    new Set(
      view.architectures.map(
        // Read diagram identifiers for the uniqueness assertion.
        (graph) => graph.id,
      ),
    ).size,
    3,
  );
  assert.equal(requireValue(view.job).resultId, view.architectures[2].id);
  assert.equal(requireValue(view.stats).architectures, 3);
  assert.equal(view.flows.length, 1);
  assert.equal(view.tree.title, 'Demo CLI');
  store.run =
    // Simulate a provider failure while generating a focused diagram.
    async () => {
      throw new Error('Temporary diagram failure');
    };
  await store.enqueue(project.id, 'architecture', questions[0]);
  await waitFor(
    // Wait for the failed diagram job to settle.
    async () => (await readFixtureJob(store, project.id)).status === 'failed',
  );
  assert.equal((await store.view(project.id)).architectures.length, 3);
  assert.equal((await readFixtureJob(store, project.id)).feature, questions[0]);
  store.run = run;
  await writeFile(
    join(setup.root, 'src/main.ts'),
    'export function main() { return "changed"; }\n',
  );
  assert.equal((await store.view(project.id)).architectures[1].nodes[0].sources[0].stale, true);
  await store.changeAnalysis(
    project.id, 'architecture', requireValue(firstDiagram.resultId), 'rerun', undefined,
  );
  await waitForCompletion();
  view = await store.view(project.id);
  assert.equal(view.job?.feature, null);
  assert.equal(view.architectures.length, 3);
  assert.equal(view.architectures[0].nodes[0].sources[0].stale, false);
  assert.equal(view.architectures[1].nodes[0].sources[0].stale, true);
  assert.equal(requireValue(view.flows[0].phases[0].steps[0].source).stale, true);

  // A new blank request saves another overview alongside the existing diagrams.
  const nextOverview = await runFixtureAnalysis(store, project.id, 'architecture', '   ');
  assert.equal(nextOverview.feature, null);
  assert.notEqual(nextOverview.resultId, firstDiagram.resultId);
  view = await store.view(project.id);
  assert.equal(view.architectures.length, 4);
  assert.equal(view.architectures[3].requestedQuestion, null);

  await store.close();
  const reopened = new ProjectStore({ dataDirectory: setup.dataDirectory, run });
  // Close the reopened diagram store after the test.
  context.after(() => reopened.close());
  assert.deepEqual(
    (await reopened.view(project.id)).architectures.map(
      // Read persisted diagram identifiers from the reopened store.
      (graph) => graph.id,
    ),
    view.architectures.map(
      // Read expected diagram identifiers from the earlier view.
      (graph) => graph.id,
    ),
  );
});

// Exercise local scanning, enrichment and independent edits through normal project routes.
test('Class Graph and Class Graph AI save the same structure independently', async (context) => {
  const setup = await createProjectFixture(context);
  const sourcePath = 'src/main.ts';
  const source = [
    'class Cache {}',
    'class Logger { write() {} }',
    'class Client { trace(logger: Logger) { logger.write(); } }',
    'class Base {}',
    'class Controller extends Base {',
    '  private cache = new Cache();',
    '  constructor(private client: Client) { super(); }',
    '}',
    'class Isolated {}',
  ].join('\n');
  await writeFile(join(setup.root, sourcePath), source);
  const run = context.mock.fn(
    // Return annotations in reverse order to require matching by the scanned ID.
    async (_options: AssistantRunOptions): Promise<SchemaValue<typeof SCHEMAS.classes>> => ({
      classes: local.classes.toReversed().map(
        // Return just an explanation of each class.
        ({ id, name }) => ({ id, description: `Explains ${name}.` }),
      ),
      relationships: local.relationships.toReversed().map(
        // The connection type remains under Code Scan's control.
        ({ id, kind }) => ({ id, description: `Explains ${kind}.` }),
      ),
    }),
  );
  const store = new ProjectStore({ ...setup, run });
  const project = await store.add({ path: setup.root });
  const app = createApp({ store });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  // Finish requests and drain the store before the temporary project is removed.
  context.after(async () => {
    app.closeAllConnections();
    await new Promise(
      // Wait for the loopback server to close its listener.
      (resolve) => app.close(resolve),
    );
    await store.close();
  });
  const base = `${fixtureOrigin(app)}/api/projects/${project.id}`;
  // Send a mutation through the same API used by the browser.
  const post = (path: string, body: unknown = {}) => fetch(`${base}/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const empty: ProjectView = await (await fetch(base)).json();
  assert.equal(empty.job, null);
  assert.deepEqual(empty.classGraphs, []);
  assert.deepEqual(empty.classAnalyses, []);
  assert.equal(Object.hasOwn(empty.codeScan ?? {}, 'classDiagram'), false);
  assert.deepEqual(await (await fetch(`${base}/class-graph-directories`)).json(), {
    directories: ['src'],
  });
  for (const kind of ['class-graph', 'class-graph-ai']) {
    assert.equal((await post(kind, { directory: '../other' })).status, 400);
    assert.equal((await post(kind, { scope: 'prompt' })).status, 400);
  }

  assert.equal((await post('class-graph')).status, 202);
  // Wait for local scanning and evidence capture with no assistant.
  await waitFor(() => !store.analysisJobs.isRunning && !store.analysisJobs.pendingCount);
  const localView: ProjectView = await (await fetch(`${base}/saved`)).json();
  const local = requireValue(localView.classGraphs[0]);
  assert.equal(localView.job?.status, 'completed');
  const localDirectory = store.path(project.id, `last_jobs/${requireValue(localView.job).id}`);
  assert.deepEqual((await readdir(localDirectory)).sort(), ['index.json', 'job.json']);
  assert.equal(local.builtInPrompt, undefined);
  assert.deepEqual(getJobAnalysisTargets(localView), [{
    tab: 'class-graph', selection: local.id, label: 'Open analysis',
  }]);
  const [cache, logger, clientId, baseId, controller] = local.classes.map(
    // Refer to the actual stable IDs assigned by Code Scan in declaration order.
    (entry) => entry.id,
  );
  const ownership = requireValue(local.relationships.find(
    // The local scan conservatively models the cache field as a retained reference.
    (edge) => edge.to === cache,
  ));
  assert.equal(ownership.kind, 'association');
  const clientLink = requireValue(local.relationships.find(
    // Keep the independently injected client as an association.
    (edge) => edge.to === clientId,
  ));
  assert.deepEqual(localView.classAnalyses, []);
  assert.equal(local.classes.length, 6);
  assert.equal(local.relationships.length, 4);
  assert.equal(local.diagram, undefined);
  assert.equal(getClassDiagram(local).nodes.length, 0);
  assert.equal(getClassDiagram(local).edges.length, 0);
  assert.equal(run.mock.callCount(), 0);
  const localPath = `classes/${local.id}/diagram`;
  const localId = local.classes[0].id;
  const pin = await post(localPath, { action: 'pin', targetId: localId });
  assert.equal(pin.status, 200);
  assert.equal((await post(localPath, { action: 'pin', targetId: 'missing' })).status, 404);
  assert.equal(run.mock.callCount(), 0);

  for (const route of ['class-graph', 'class-graph-ai', 'classes/old-id']) {
    const page = await fetch(`${fixtureOrigin(app)}/projects/${project.id}/${route}`);
    assert.equal(page.status, 200);
  }
  assert.equal((await post('class-graph-ai')).status, 202);
  // Wait for the catalog and citations to be published.
  await waitFor(() => !store.analysisJobs.isRunning && !store.analysisJobs.pendingCount);
  const view = await store.view(project.id, { savedOnly: true });
  const [initial] = view.classAnalyses;
  assert.equal(requireValue(view.job).resultId, initial.id, requireValue(view.job).message);
  assert.equal(run.mock.callCount(), 1);
  assert.equal(getProjectTabCounts(view)['class-graph'], 1);
  assert.equal(getProjectTabCounts(view)['class-graph-ai'], 1);
  assert.equal(getProjectTabCounts(view).all, 2);
  assert.equal(getAnalysisEntries(view)[0].label, 'Class Graph AI');
  assert.deepEqual(getJobAnalysisTargets(view), [{
    tab: 'class-graph-ai', selection: initial.id, label: 'Open analysis',
  }]);
  const { prompt, schemaPath } = run.mock.calls[0].arguments[0];
  assert.deepEqual(JSON.parse(await readFile(schemaPath, 'utf8')), SCHEMAS.classes);
  const raw = JSON.parse(await readFile(schemaPath.replace('.schema.', '.result.'), 'utf8'));
  assert.deepEqual(Object.keys(raw), ['classes', 'relationships']);
  assert.deepEqual(Object.keys(raw.classes[0]), ['id', 'description']);
  assert.match(prompt, /Return exactly one annotation/);
  assert.ok(prompt.includes(ownership.id));
  assert.ok(prompt.includes(localId));
  assert.match(prompt, /"Controller","src\/main.ts",5/);
  assert.match(prompt, /"inheritance",5/);
  assert.ok(initial.classes.every(
    // Verify declarations were stored with captured evidence.
    (entry) => entry.sources[0].citationId,
  ));
  assert.equal(initial.diagram, undefined);
  assert.equal(getClassDiagram(initial).nodes.length, 0);
  assert.equal(initial.classes[4].description, 'Explains Controller.');
  assert.equal(initial.relationships.find(
    // The AI cannot infer stronger ownership and change the scanned edge.
    (edge) => edge.id === ownership.id,
  )?.kind, 'association');
  assert.notEqual(initial.id, local.id);
  const refreshed = view.classGraphs[0];
  assert.deepEqual([...getClassDiagram(refreshed).pinned], [localId]);
  assert.deepEqual(refreshed.relationships, local.relationships);
  assert.deepEqual(refreshed.classes, local.classes);
  assert.equal((await post(localPath, { action: 'reset' })).status, 200);
  const restored = (await store.view(project.id)).classGraphs[0];
  assert.equal(restored.diagram, undefined);
  const options: Parameters<typeof renderClassesView>[4] = {
    // Supply the saved result URL for the catalog renderer.
    projectUrl: (tab, id) => `/projects/${project.id}/${tab}/${id}`,
    actionsBusy: false, kind: 'class-graph-ai',
  };
  const localHtml = renderClassesView(view, local, getClassDiagram(local), false, {
    ...options, kind: 'class-graph',
  });
  assert.match(localHtml, /data-new-analysis="class-graph"/);
  assert.match(localHtml, /Class catalog/);
  assert.match(localHtml, /id="class-catalog-search"/);
  assert.doesNotMatch(localHtml, /graph-canvas|Reset diagram|Show diagram/);
  assert.doesNotMatch(
    localHtml, /class-graph-ai|Run Class Graph AI|data-analysis-action="prompts"/,
  );
  assert.ok(!localHtml.includes(initial.id));
  const catalog = renderClassesView(view, initial, getClassDiagram(initial), false, options);
  assert.match(catalog,
    /<h2>Class Graph AI<\/h2>\s*<button[^>]*data-new-analysis="class-graph-ai"/);
  assert.ok(!catalog.includes(local.id));
  assert.doesNotMatch(catalog, /data-new-analysis="class-graph"|Local diagram/);
  assert.match(catalog, /Class catalog/);
  assert.match(catalog, /id="class-catalog-search"/);
  assert.match(catalog, /Isolated/);
  assert.doesNotMatch(catalog, /graph-canvas|data-analysis-action="rerun"/);

  const diagramPath = `classes/${initial.id}/diagram`;
  // Read each edit back from storage through a new view request.
  const edit = async (action: string, targetId?: string): Promise<ClassAnalysis> => {
    assert.equal((await post(diagramPath, { action, targetId })).status, 200);
    const updated: ProjectView = await (await fetch(`${base}/saved`)).json();
    return updated.classAnalyses[0];
  };

  assert.equal((await edit('reset')).diagram, undefined);
  let saved = await edit('pin', controller);
  let graph = getClassDiagram(saved);
  assert.equal(graph.nodes.length, 1);
  assert.equal(graph.nodes[0].id, controller);
  assert.deepEqual(graph.edges, []);
  const solo = renderClassesView(view, saved, graph, false, options);
  assert.doesNotMatch(solo, /id="class-catalog-search"/);
  const browsing = renderClassesView(view, saved, graph, true, options);
  assert.match(browsing, /id="class-catalog-search"/);
  assert.match(browsing, /Show diagram/);
  assert.ok(solo.includes(`id="graph-node-${controller}"`));
  for (const other of [cache, clientId, baseId, logger])
    assert.ok(!solo.includes(`id="graph-node-${other}"`));
  const controllerDetails = renderClassDetails(saved, graph.nodes[0], graph, false, options);
  for (const name of ['Cache', 'Client', 'Base'])
    assert.ok(controllerDetails.includes(`aria-label="Pin ${name}"`));
  assert.doesNotMatch(controllerDetails, /<details\b|data-class-source-toggle/);
  assert.match(controllerDetails, /Open src\/main\.ts at line 5/);
  assert.match(controllerDetails, /Open src\/main\.ts at line 6/);

  saved = await edit('pin', clientId);
  graph = getClassDiagram(saved);
  assert.deepEqual([...graph.pinned], [controller, clientId]);
  assert.equal(graph.nodes.length, 2);
  assert.equal(graph.edges.length, 1);
  assert.equal(graph.edges[0].kind, 'association');
  const client = graph.nodes.find(
    // A newly pinned class still lists relationships to unpinned classes.
    (entry) => entry.id === clientId,
  );
  const clientDetails = renderClassDetails(saved, requireValue(client), graph, false, options);
  assert.match(clientDetails, /aria-label="Pin Logger"/);
  const loggerLink = requireValue(saved.relationships.find(
    // The AI explanation belongs to the stored relationship even before Logger is pinned.
    (edge) => edge.from === clientId && edge.to === logger,
  ));
  assert.ok(clientDetails.includes(`data-class-edge="${loggerLink.id}"`));
  assert.match(clientDetails, /Explains dependency\./);

  await edit('pin', cache);
  saved = await edit('pin', baseId);
  graph = getClassDiagram(saved);
  assert.equal(graph.nodes.length, 4);
  assert.equal(graph.edges.length, 3);
  const html = renderClassesView(view, saved, graph, false, options);
  assert.doesNotMatch(html, /marker-start="url\(#class-diamond\)"/);
  assert.match(html, /marker-end="url\(#class-triangle\)"/);
  assert.doesNotMatch(html, /data-class-relationship="composition"/);
  assert.match(html, /data-class-relationship="association"/);
  saved = await edit('remove-relationship', clientLink.id);
  assert.equal(getClassDiagram(saved).nodes.length, 4);
  await edit('remove-class', cache);
  saved = await edit('pin', logger);
  graph = getClassDiagram(saved);
  assert.deepEqual([...graph.pinned], [controller, clientId, baseId, logger]);
  assert.deepEqual(graph.edges.map(
    // A new pin shows connections to existing pins and filters out prior removals.
    (edge) => edge.kind,
  ).sort(), ['dependency', 'inheritance']);
  assert.equal(graph.nodes.some(
    // The removed class is absent from the diagram.
    (entry) => entry.id === cache,
  ), false);
  const expanded = renderClassesView(view, saved, graph, false, options);
  assert.match(expanded, /class-dependency-edge/);

  const scanResponse = await fetch(`${base}/code-scan?path=${encodeURIComponent(sourcePath)}`);
  assert.equal(scanResponse.status, 200);
  const scanned = await scanResponse.json() as {
    path: string; language: string; status: string;
    symbols: { name: string; kind: string; line: number; children: { name: string; line: number }[] }[];
  };
  assert.equal(scanned.path, sourcePath);
  assert.equal(scanned.language, 'TypeScript');
  assert.equal(scanned.status, 'complete');
  const controllerSymbol = scanned.symbols.find(
    // Verify the single-file code scan endpoint reuses CodeScanner to extract class methods.
    (symbol) => symbol.name === 'Controller',
  );
  assert.equal(controllerSymbol?.kind, 'class');
  assert.equal(controllerSymbol?.line, 5);
  assert.deepEqual(controllerSymbol?.children.map(
    // Verify the method declaration line inside Controller.
    (child) => [child.name, child.line],
  ), [['constructor', 7]]);
  assert.equal((await fetch(`${base}/code-scan?path=../outside.ts`)).status, 404);

  assert.equal((await post(diagramPath, { action: 'pin', targetId: 'missing' })).status, 404);
  for (const action of ['rerun', 'modify'])
    assert.equal((await post(`analyses/classes/${initial.id}/${action}`)).status, 400);

  saved = await edit('reset');
  assert.equal(saved.diagram, undefined);
  assert.deepEqual(saved.classes, initial.classes);
  assert.deepEqual(saved.relationships, initial.relationships);
  const rename = await post(`analyses/class-graph-ai/${initial.id}/rename`, { title: 'Cache' });
  assert.equal(rename.status, 200);
  assert.equal((await post(`analyses/classes/${initial.id}/duplicate`)).status, 200);
  const copies = await store.view(project.id, { savedOnly: true });
  assert.equal(copies.classAnalyses.length, 2);
  assert.equal(copies.classAnalyses[0].title, 'Cache');
  assert.equal(run.mock.callCount(), 1);

  // A structural edit in the AI response must fail without publishing or revising a graph.
  store.run = async () => ({
    classes: [], relationships: [], corrections: { removeClassIds: [controller] },
  });
  assert.equal((await post('class-graph-ai', { directory: 'src' })).status, 202);
  // Wait until the rejected assistant response has been recorded.
  await waitFor(() => !store.analysisJobs.isRunning && !store.analysisJobs.pendingCount);
  const rejected = await store.view(project.id, { savedOnly: true });
  assert.equal(rejected.job?.status, 'failed');
  assert.equal(rejected.job?.feature, 'src');
  assert.match(requireValue(rejected.job).message, /corrections: unexpected field/);
  assert.deepEqual(rejected.classGraphs, copies.classGraphs);
  assert.deepEqual(rejected.classAnalyses, copies.classAnalyses);
});

// Verify node deletion persists only in the selected diagram.
test('node deletion persists for one diagram, removes all incident edges, and supports an empty diagram', async (context) => {
  const setup = await createProjectFixture(context);

  // Return a connected graph for architecture stages and ordinary fixtures otherwise.
  const run: AssistantRunner = async (options) =>
    options.schemaPath.endsWith('architecture.schema.json')
      ? Promise.resolve(createConnectedArchitecture())
      : runFakeAnalysis(options);

  const store = new ProjectStore({ ...setup, run });
  // Close the project store after the deletion test.
  context.after(() => store.close());
  const project = await store.add({ path: setup.root });
  await store.enqueue(project.id, 'architecture', 'Explain the CLI design');

  // Wait for analysis before inspecting the edited graph.
  const waitForCompletion = () =>
    waitFor(
      // Check the project's current job completion status.
      async () => (await readFixtureJob(store, project.id)).status === 'completed',
    );

  await waitForCompletion();
  await store.enqueue(project.id, 'architecture', 'Component details');
  await waitForCompletion();
  await store.enqueue(project.id, 'flow', 'Run main');
  await waitForCompletion();
  const file = store.path(project.id, 'understanding.json');
  const before = JSON.parse(await readFile(file, 'utf8'));
  const diagramId = before.architectures[1].id;
  assert.deepEqual(await store.deleteArchitectureNode(
    project.id, requireValue(diagramId), 'cache',
  ), {
    deletedNodeId: 'cache',
    deletedConnections: 4,
  });
  let saved: SavedFixture = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(
    saved.architectures[1].nodes.map(
      // Read the remaining focused diagram node identifiers.
      (node) => node.id,
    ),
    ['cli', 'storage'],
  );
  assert.deepEqual(
    saved.architectures[1].edges.map(
      // Read the remaining connection endpoints.
      (edge) => [edge.from, edge.to],
    ),
    [['storage', 'cli']],
  );

  for (const key of ['directoryAnalysis', 'flows'] as const)
    assert.deepEqual(saved[key], before[key]);

  assert.deepEqual(saved.architectures[0], before.architectures[0]);

  const afterDeletion = await readFile(file, 'utf8');
  await assert.rejects(store.deleteArchitectureNode(project.id, 'missing', 'cli'), { status: 404 });
  await assert.rejects(store.deleteArchitectureNode(project.id, diagramId, 'missing'), {
    status: 404,
  });
  await assert.rejects(store.deleteArchitectureNode('missing', diagramId, 'cli'), { status: 404 });
  assert.equal(await readFile(file, 'utf8'), afterDeletion);
  assert.equal(
    (await store.deleteArchitectureNode(project.id, before.architectures[0].id, 'cache'))
      .deletedConnections,
    4,
  );
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).architectures[1], saved.architectures[1]);
  await store.deleteArchitectureNode(project.id, diagramId, 'cli');
  await store.deleteArchitectureNode(project.id, requireValue(diagramId), 'storage');
  saved = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(saved.architectures[1].nodes, []);
  assert.deepEqual(saved.architectures[1].edges, []);
  assert.equal((await store.view(project.id)).architectures.length, 2);
  assert.deepEqual((await store.view(project.id)).architectures[1].nodes, []);
  assert.equal(
    await readFile(join(setup.root, 'src/main.ts'), 'utf8'),
    'export function main() { return "hello"; }\n',
  );
  await store.close();
  const reopened = new ProjectStore({ dataDirectory: setup.dataDirectory, run });
  // Close the reopened store after checking the saved edit.
  context.after(() => reopened.close());
  const view = await reopened.view(project.id);
  assert.deepEqual(
    view.architectures[0].nodes.map(
      // Read persisted node identifiers after reopening the store.
      (node) => node.id,
    ),
    ['cli', 'storage'],
  );
  assert.deepEqual(view.architectures[1].nodes, []);
  assert.equal(view.flows.length, 1);
});

// Verify sequence results retain their own evidence through failure, retry, and restart.
test('sequences run on demand and preserve diagrams and baselines across job lifecycles', async (context) => {
  const setup = await createProjectFixture(context);
  const store = new ProjectStore({ ...setup, run: runFakeAnalysis });
  // Drain workers before removing the temporary storage.
  context.after(() => store.close());
  const project = await store.add({ path: setup.root });
  assert.deepEqual((await store.view(project.id)).sequences, []);

  for (const question of [undefined, null, '', ' ', 12, 'x'.repeat(4001)])
    await assert.rejects(store.enqueue(project.id, 'sequence', question), { status: 400 });
  const job = await store.enqueue(project.id, 'sequence', '  Diagram main()  ');
  await waitFor(
    // Finish the first independent sequence job before inspecting its result.
    () => !store.analysisJobs.isRunning,
  );
  const first = await store.view(project.id);
  assert.equal(requireValue(first.job).status, 'completed');
  assert.equal(first.sequences.length, 1);
  assert.equal(requireValue(first.stats).sequences, 1);
  assert.equal(first.sequences[0].requestedQuestion, 'Diagram main()');
  assert.equal(first.sequences[0].id, requireValue(first.job).resultId);
  assert.equal(first.sequences[0].messages[0].sources[0].stale, false);
  assert.deepEqual(first.architectures, []);
  assert.deepEqual(first.flows, []);
  const history = store.path(project.id, `last_jobs/${job.id}`);
  for (const file of ['sequence.schema.json', 'sequence.prompt.txt', 'sequence.result.json'])
    await readFile(join(history, file));

  // Keep the last successful diagram available after a later failure.
  store.run = async () => { throw new Error('Sequence failure'); };
  await store.enqueue(project.id, 'sequence', 'Another interaction');
  await waitFor(
    // Allow the failed job to release the shared worker.
    () => !store.analysisJobs.isRunning,
  );
  const failed = await store.view(project.id);
  assert.equal(requireValue(failed.job).status, 'failed');
  assert.deepEqual(failed.sequences, first.sequences);
  store.run = runFakeAnalysis;
  await store.enqueue(project.id, requireValue(failed.job).kind, requireValue(failed.job).feature);
  await waitFor(
    // Complete a retry using the original job's requested interaction.
    () => !store.analysisJobs.isRunning,
  );
  assert.equal((await store.view(project.id)).sequences.length, 2);

  // Keep the stage alive until cancellation exercises the shared abort signal.
  store.run = ({ signal }) => new Promise(
    // Reject only after the worker receives the cancellation request.
    (_, reject) => requireValue(signal).addEventListener('abort',
      // Translate the aborted stage into the normal cancelled job path.
      () => reject(new Error('Cancelled')), { once: true }),
  );
  await store.enqueue(project.id, 'sequence', 'Cancel this interaction');
  await waitFor(
    // Wait until the stage is running before aborting it.
    async () => (await readFixtureJob(store, project.id)).stage === 'sequence',
  );
  await assert.rejects(store.enqueue(project.id, 'sequence', 'Duplicate'), { status: 409 });
  await store.cancel(project.id);
  await waitFor(
    // Let cancellation settle before starting a new job.
    () => !store.analysisJobs.isRunning,
  );
  assert.equal((await readFixtureJob(store, project.id)).status, 'cancelled');
  await writeFile(join(setup.root, 'src/main.ts'), 'export function main() { return "new"; }\n');
  store.run = runFakeAnalysis;
  await store.enqueue(project.id, 'directories');
  await waitFor(
    // Directory analysis must preserve both saved sequence diagrams.
    () => !store.analysisJobs.isRunning,
  );
  const changed = await store.view(project.id);
  assert.equal(changed.sequences.length, 2);
  assert.equal(changed.sequences[0].messages[0].sources[0].stale, true);
  assert.deepEqual(changed.sequences[0].sourceComparison.changedFiles, ['src/main.ts']);
  await store.close();
  const reopened = new ProjectStore({ dataDirectory: setup.dataDirectory });
  // Close the reopened store after checking retained diagrams and comparisons.
  context.after(() => reopened.close());
  assert.deepEqual((await reopened.view(project.id)).sequences, changed.sequences);
});

// Reject invalid sequence graphs and citations before they reach saved understanding.
test('sequence validation enforces participants, messages, evidence, and safe output shapes', async (context) => {
  const setup = await createProjectFixture(context);
  const index = await indexProject(setup.root, 'Demo');
  const snapshot = await createSnapshot({ root: setup.root }, index, join(setup.directory, 'snapshot'));
  const valid = validateAnalysis('sequence', OUTPUTS.sequence(), index, snapshot);
  assert.ok(valid.messages[0].sources[0].hash);
  const duplicate = OUTPUTS.sequence();
  duplicate.participants.push(duplicate.participants[0]);
  const unknown = OUTPUTS.sequence();
  unknown.messages[0].to = 'missing';
  const missingSources = OUTPUTS.sequence();
  missingSources.messages[0].sources = [];
  const invalidCitation = OUTPUTS.sequence();
  invalidCitation.messages[0].sources[0].line = 999;
  const invalidKind = OUTPUTS.sequence();
  Object.assign(invalidKind.messages[0], { kind: 'javascript' });
  const noMessages = { ...OUTPUTS.sequence(), messages: [] };

  for (const [value, message] of [
    [duplicate, /unique/], [unknown, /unknown participant/],
    [missingSources, /source evidence/], [invalidCitation, /citation/],
    [invalidKind, /unsupported value/], [noMessages, /both/],
  ])
    // Require validation errors for each independently malformed result.
    assert.throws(() => validateAnalysis('sequence', value, index, snapshot), message);
  assert.deepEqual(validateAnalysis('sequence', {
    ...OUTPUTS.sequence(), participants: [], messages: [],
  }, index, snapshot).messages, []);
  const prompt = analysisPrompt('sequence', { id: 'demo', name: 'Demo', root: setup.root },
    index, snapshot, 'Run main', {
      sequences: [{
        ...OUTPUTS.sequence(), id: 'previous-sequence', title: 'Previous sequence',
        requestedQuestion: 'An earlier interaction', sources: [], participants: [], messages: [],
      }],
    });
  assert.match(prompt, /Run main/);
  assert.match(prompt, /An earlier interaction/);
  assert.match(prompt, /temporal order/);
});

// Verify independent nouns runs preserve scopes, evidence, and earlier results.
test('nouns analyses run on demand, retain separate scopes, and survive scans and restart', async (context) => {
  const setup = await createProjectFixture(context);
  const calls: AssistantRunOptions[] = [];

  // Capture only stage invocations while returning deterministic source-backed results.
  const run: AssistantRunner = async (options) => {
    calls.push(options);
    return runFakeAnalysis(options);
  };

  const store = new ProjectStore({ ...setup, run });
  // Drain workers before deleting the temporary storage.
  context.after(() => store.close());
  const project = await store.add({ path: setup.root });

  // Wait until the job has saved all of its debugging metadata.
  const waitForIdle = () => waitFor(
    // Observe the worker slot rather than just the public job status.
    () => !store.analysisJobs.isRunning,
  );

  await waitForIdle();
  assert.deepEqual((await store.view(project.id)).nounAnalyses, []);
  for (const scope of [null, 42, {}, 'a'.repeat(4001)])
    await assert.rejects(store.enqueue(project.id, 'nouns', scope), { status: 400 });

  const wholeProject = await store.enqueue(project.id, 'nouns');
  await waitForIdle();
  const scope = 'Concepts in src/ [src/main.ts:1]';
  const focused = await store.enqueue(project.id, 'nouns', `  ${scope}  `);
  await waitForIdle();
  assert.equal(calls.length, 2);
  for (const call of calls) assert.ok(call.schemaPath.endsWith('nouns.schema.json'));
  assert.ok(calls[0].prompt.includes('the whole project'));
  assert.ok(calls[1].prompt.includes(JSON.stringify(scope)));
  let view = await store.view(project.id);
  assert.deepEqual(view.architectures, []);
  assert.deepEqual(view.flows, []);
  assert.equal(view.nounAnalyses.length, 2);
  assert.equal(view.nounAnalyses[0].requestedScope, null);
  assert.equal(view.nounAnalyses[1].requestedScope, scope);
  assert.notEqual(view.nounAnalyses[0].id, view.nounAnalyses[1].id);
  assert.equal(requireValue(view.job).resultId, view.nounAnalyses[1].id);
  assert.equal(requireValue(view.stats).nounAnalyses, 2);
  assert.equal(view.nounAnalyses[0].nouns[0].sources[0].stale, false);
  for (const job of [wholeProject, focused]) {
    const directory = store.path(project.id, `last_jobs/${job.id}`);
    await readFile(join(directory, 'nouns.schema.json'));
    await readFile(join(directory, 'nouns.prompt.txt'));
    await readFile(join(directory, 'nouns.result.json'));
  }

  await writeFile(join(setup.root, 'src/main.ts'), 'export function main() { return "changed"; }\n');
  await store.enqueue(project.id, 'architecture', 'Explain the CLI design');
  await waitForIdle();
  view = await store.view(project.id);
  assert.equal(view.nounAnalyses.length, 2);
  assert.equal(view.nounAnalyses[0].nouns[0].sources[0].stale, true);
  assert.equal(view.nounAnalyses[1].relationships[0].sources[0].stale, true);
  assert.equal(view.architectures[0].nodes[0].sources[0].stale, false);
  assert.equal(calls.length, 3);
  await store.close();
  const reopened = new ProjectStore({ dataDirectory: setup.dataDirectory, run });
  // Close the reopened store after checking durable noun IDs and evidence.
  context.after(() => reopened.close());
  const restored = await reopened.view(project.id);
  assert.deepEqual(restored.nounAnalyses, view.nounAnalyses);
});

// Verify the snapshot keeps requested paths and database schemas within its file limit.
test('snapshots prioritize named paths and database schemas', async (context) => {
  const setup = await createProjectFixture(context);
  for (let index = 0; index < 600; index++) {
    const name = `context-${String(index).padStart(3, '0')}.ts`;
    await writeFile(join(setup.root, name), 'export const value = 1;\n');
  }
  await mkdir(join(setup.root, 'z-domain'));
  await writeFile(join(setup.root, 'z-domain/model.ts'), 'export class Model {}\n');
  await writeFile(join(setup.root, 'z-domain/schema.prisma'), 'model Account { id Int @id }\n');
  await writeFile(join(setup.root, 'z-domain/AGENTS.md'), 'Do not include instructions.\n');
  const index = await indexProject(setup.root, 'Demo');
  const project = { root: setup.root };
  const baseline = await createSnapshot(project, index, join(setup.directory, 'baseline'));
  assert.equal(baseline.sources['z-domain/model.ts'], undefined);
  assert.equal(baseline.sources['z-domain/schema.prisma'], undefined);
  const focused = await createSnapshot(
    project, index, join(setup.directory, 'focused'), undefined, 'Nouns in z-domain',
  );
  assert.equal(focused.sources['z-domain/model.ts'], 'export class Model {}\n');
  assert.equal(focused.sources['z-domain/AGENTS.md'], undefined);
  assert.equal(focused.coverage.included, 600);
  assert.equal(focused.coverage.limited, true);

  const database = await createSnapshot(
    project, index, join(setup.directory, 'database'), undefined, '', 'database',
  );
  assert.equal(database.sources['z-domain/schema.prisma'], 'model Account { id Int @id }\n');
  assert.equal(database.sources['z-domain/model.ts'], 'export class Model {}\n');
  assert.equal(database.coverage.included, 600);
});

// Verify failed and cancelled noun requests do not discard earlier results.
test('nouns jobs retain scope for retry and preserve results through failure and cancellation', async (context) => {
  const setup = await createProjectFixture(context);
  const store = new ProjectStore({ ...setup, run: runFakeAnalysis });
  // Abort any unfinished test worker before fixture cleanup.
  context.after(() => store.close());
  const project = await store.add({ path: setup.root });
  await waitFor(
    // Wait for the index before scheduling an independent analysis.
    () => !store.analysisJobs.isRunning,
  );
  await store.enqueue(project.id, 'nouns', 'src/');
  await waitFor(
    // Wait for the first saved analysis before simulating a provider failure.
    () => !store.analysisJobs.isRunning,
  );
  const original = (await store.view(project.id)).nounAnalyses;
  store.run =
    // Fail the new run before it can change saved understanding.
    async () => { throw new Error('Nouns provider unavailable'); };
  await store.enqueue(project.id, 'nouns', 'job handling');
  await waitFor(
    // Wait until failure and debug metadata have both been saved.
    () => !store.analysisJobs.isRunning,
  );
  const failed = (await store.get(project.id)).job;
  assert.equal(requireValue(failed).status, 'failed');
  assert.equal(requireValue(failed).feature, 'job handling');
  assert.deepEqual((await store.view(project.id)).nounAnalyses, original);
  store.run = runFakeAnalysis;
  await store.enqueue(project.id, requireValue(failed).kind, requireValue(failed).feature);
  await waitFor(
    // Wait for the retry to append a new result.
    () => !store.analysisJobs.isRunning,
  );
  assert.equal((await store.view(project.id)).nounAnalyses.length, 2);
  let entered = false;
  store.run =
    // Hold a nouns stage open until the shared cancellation flow aborts it.
    (options) => new Promise(
      // Report stage entry and reject when the worker is cancelled.
      (resolve, reject) => {
        entered = true;
        // Settle the pending runner when cancellation arrives.
        requireValue(options.signal).addEventListener(
          'abort', () => reject(new Error('Stopped')), { once: true },
        );
      },
    );
  await store.enqueue(project.id, 'nouns', 'another scope');
  await waitFor(
    // Ensure the stage has installed its cancellation listener.
    () => entered,
  );
  await assert.rejects(store.enqueue(project.id, 'nouns'), { status: 409 });
  await store.cancel(project.id);
  await waitFor(
    // Allow cancelled-job metadata to finish saving.
    () => !store.analysisJobs.isRunning,
  );
  assert.equal((await readFixtureJob(store, project.id)).status, 'cancelled');
  assert.equal((await store.view(project.id)).nounAnalyses.length, 2);
});

// Verify noun identities, relationships, and citations against the shared snapshot.
test('nouns validation rejects unsupported concepts and invalid source evidence', async (context) => {
  const setup = await createProjectFixture(context);
  const index = await indexProject(setup.root, 'Demo');
  const directory = join(setup.directory, 'snapshot');
  const snapshot = await createSnapshot({ root: setup.root }, index, directory);
  const valid = validateAnalysis('nouns', OUTPUTS.nouns(), index, snapshot);
  assert.ok(valid.nouns[0].sources[0].hash);
  const cases = [
    [{ ...OUTPUTS.nouns(), nouns: [OUTPUTS.nouns().nouns[0], OUTPUTS.nouns().nouns[0]] }, /unique/],
    [{ ...OUTPUTS.nouns(), nouns: [OUTPUTS.nouns().nouns[0]] }, /unknown noun/],
  ];
  const missingEvidence = OUTPUTS.nouns();
  missingEvidence.nouns[0].sources = [];
  cases.push([missingEvidence, /array length/]);
  const invalidCitation = OUTPUTS.nouns();
  invalidCitation.relationships[0].sources[0].path = 'outside.ts';
  cases.push([invalidCitation, /citation does not exist/]);
  for (const [value, message] of cases) {
    // Refuse malformed generated content before any result is persisted.
    assert.throws(() => validateAnalysis('nouns', value, index, snapshot), message);
  }
  const empty = {
    ...OUTPUTS.nouns(), nouns: [], relationships: [], notes: ['No matching implementation.'],
  };
  assert.deepEqual(validateAnalysis('nouns', empty, index, snapshot).nouns, []);
  const prompt = analysisPrompt('nouns', { id: 'demo', name: 'Demo', root: setup.root },
    index, snapshot, 'a missing subsystem');
  assert.ok(prompt.includes('a missing subsystem'));
  assert.ok(prompt.includes('Do not invent entities or relationships'));
});

// Verify project deletion removes saved data while preserving source and other projects.
test('project deletion persists, preserves source, and permits adding the directory again', async (context) => {
  const setup = await createProjectFixture(context);
  const store = new ProjectStore({ ...setup, run: runFakeAnalysis });
  // Finish all store work before removing the fixture.
  context.after(() => store.close());
  const project = await store.add({ path: setup.root });
  await store.enqueue(project.id, 'directories');
  await waitFor(
    // Wait for every analysis file to be saved before deleting it.
    () => !store.analysisJobs.isRunning,
  );
  const otherRoot = join(setup.directory, 'other');
  await mkdir(otherRoot);
  await writeFile(join(otherRoot, 'README.md'), '# Other\n');
  const other = await store.add({ path: otherRoot });
  await waitFor(
    // Finish the other project's index before comparing its storage.
    () => !store.analysisJobs.isRunning,
  );
  const otherAnalysis = await readFile(store.path(other.id, 'understanding.json'), 'utf8');
  assert.deepEqual(await store.deleteProject(project.id), { deletedProjectId: project.id });
  await assert.rejects(store.get(project.id), { status: 404 });
  await assert.rejects(readdir(store.path(project.id, '.')), { code: 'ENOENT' });
  assert.equal(await readFile(store.path(other.id, 'understanding.json'), 'utf8'), otherAnalysis);
  assert.equal(await readFile(join(setup.root, 'src/main.ts'), 'utf8'),
    'export function main() { return "hello"; }\n');
  await assert.rejects(store.deleteProject(project.id), { status: 404 });
  const added = await store.add({ path: setup.root });
  assert.equal(added.id, project.id);
  await store.deleteProject(added.id);
  await store.deleteProject(other.id);
  await store.close();

  // An intentionally empty registry must stay empty after reopening.
  const reopened = new ProjectStore(setup);
  // Close the reopened store after checking durable deletion.
  context.after(() => reopened.close());
  assert.deepEqual(await reopened.list(), []);
  assert.deepEqual(JSON.parse(await readFile(join(setup.dataDirectory, 'projects.json'), 'utf8')),
    { schemaVersion: 1, projects: [] });
});

// Verify cancellation drains writes and removes queued work before storage is deleted.
test('project deletion stops running and queued jobs and excludes concurrent mutations', async (context) => {
  const setup = await createProjectFixture(context);
  let entered = false;
  let aborted = false;
  // Hold worker shutdown long enough to exercise concurrent requests.
  const { promise: cancellation, resolve: finishCancellation } = Promise.withResolvers<void>();

  // Keep the first analysis active until deletion aborts and drains it.
  const run: AssistantRunner = async (options) => {
    if (entered) return runFakeAnalysis(options);
    entered = true;
    await new Promise<void>(
      // Simulate a worker that requires asynchronous cancellation cleanup.
      (resolve) => {
        // Expose the abort before allowing delayed worker cleanup to finish.
        requireValue(options.signal).addEventListener('abort', () => {
          aborted = true;
          resolve();
        }, { once: true });
      },
    );
    await cancellation;
    requireValue(options.signal).throwIfAborted();
  };

  const store = new ProjectStore({ ...setup, run });
  // Release the worker even if an assertion fails before normal shutdown.
  context.after(async () => {
    finishCancellation();
    await store.close();
  });
  const project = await store.add({ path: setup.root });
  await store.enqueue(project.id, 'directories');
  await waitFor(
    // Wait for the fake worker to accept cancellation.
    () => entered,
  );
  const queuedRoot = join(setup.directory, 'queued');
  await mkdir(queuedRoot);
  await writeFile(join(queuedRoot, 'README.md'), '# Queued\n');
  const queued = await store.add({ path: queuedRoot });
  const queuedJob = await store.enqueue(queued.id, 'directories');
  assert.equal(queuedJob.status, 'queued');
  await store.deleteProject(queued.id);
  assert.equal(store.analysisJobs.pendingCount, 0);

  const removal = store.deleteProject(project.id);
  await waitFor(
    // Confirm deletion has acquired its lock and signalled the worker.
    () => aborted,
  );
  await assert.rejects(store.enqueue(project.id, 'directories'), { status: 409 });
  await assert.rejects(store.deleteArchitectureNode(project.id, 'overview', 'cli'), { status: 409 });
  await assert.rejects(store.deleteProject(project.id), { status: 409 });
  await assert.rejects(store.cancel(project.id), { status: 409 });
  await assert.rejects(store.renameProject(project.id, 'During deletion'), { status: 409 });
  finishCancellation();
  await removal;
  assert.equal(store.analysisJobs.isRunning, false);
  await assert.rejects(readdir(store.path(project.id, '.')), { code: 'ENOENT' });
  await assert.rejects(readdir(store.path(queued.id, '.')), { code: 'ENOENT' });
  assert.deepEqual(await store.list(), []);
  await readFile(join(queuedRoot, 'README.md'));
});

// Verify edit locks prevent conflicting edits and analysis jobs.
test('diagram edits exclude concurrent edits and analysis jobs to prevent lost JSON updates', async (context) => {
  const setup = await createProjectFixture(context);

  // Return connected architecture fixtures for the edit-lock test.
  const run: AssistantRunner = async (options) =>
    options.schemaPath.endsWith('architecture.schema.json')
      ? Promise.resolve(createConnectedArchitecture())
      : runFakeAnalysis(options);

  const store = new ProjectStore({ ...setup, run });
  // Close the store after checking edit serialization.
  context.after(() => store.close());
  const project = await store.add({ path: setup.root });
  await store.enqueue(project.id, 'architecture', 'Explain the CLI design');
  await waitFor(
    // Wait for the graph to finish before testing edit locks.
    async () => (await readFixtureJob(store, project.id)).status === 'completed',
  );
  const diagramId = (await readFixtureJob(store, project.id)).resultId;
  const first = store.deleteArchitectureNode(project.id, requireValue(diagramId), 'cache');
  const second = store.deleteArchitectureNode(project.id, requireValue(diagramId), 'storage');
  const job = store.enqueue(project.id, 'directories');
  await assert.rejects(store.deleteProject(project.id), { status: 409 });
  await assert.rejects(second, { status: 409 });
  await assert.rejects(job, { status: 409 });
  await first;
  assert.deepEqual(
    (await store.view(project.id)).architectures[0].nodes.map(
      // Read remaining node identifiers after the concurrent edit.
      (node) => node.id,
    ),
    ['cli', 'storage'],
  );
  let entered = false;
  store.run =
    // Hold an analysis stage open until cancellation.
    (options) =>
      new Promise(
        // Mark the fake stage entered and wait for its abort signal.
        (resolve, reject) => {
          entered = true;
          // Reject the held analysis when its signal is aborted.
          requireValue(
            options.signal,
          ).addEventListener('abort', () => reject(new Error('Stopped')), {
            once: true,
          });
        },
      );
  await store.enqueue(project.id, 'architecture', 'Pending question');
  await waitFor(
    // Wait until the fake analysis stage holds the worker.
    () => entered,
  );
  await assert.rejects(store.deleteArchitectureNode(
    project.id, requireValue(diagramId), 'storage',
  ), {
    status: 409,
  });
  await store.cancel(project.id);
  await waitFor(
    // Wait until the cancelled analysis is persisted.
    async () => (await readFixtureJob(store, project.id)).status === 'cancelled',
  );
  await store.deleteArchitectureNode(project.id, requireValue(diagramId), 'storage');
  assert.deepEqual(
    (await store.view(project.id)).architectures[0].nodes.map(
      // Read remaining diagram nodes after editing becomes available again.
      (node) => node.id,
    ),
    ['cli'],
  );
});

// Verify queue serialization, cancellation, and interrupted-job recovery.
test('queue permits one worker, supports active cancellation, and marks interrupted jobs on restart', async (context) => {
  const setup = await createProjectFixture(context);
  let entered = false;
  let concurrent = 0;
  let maximum = 0;
  const { promise: cancelledSnapshot, resolve: recordSnapshot } =
    Promise.withResolvers<string>();

  // Track concurrent stage execution while holding the first job until cancellation.
  const run: AssistantRunner = async (options) => {
    concurrent++;
    maximum = Math.max(maximum, concurrent);

    try {
      if (!entered) {
        recordSnapshot(options.root);
        entered = true;
        await new Promise(
          // Wait for the first simulated stage to be aborted.
          (_, reject) =>
            requireValue(options.signal).addEventListener(
              'abort',
              // Reject the blocked stage when cancellation reaches its signal.
              () => reject(new Error('stopped')),
              {
                once: true,
              },
            ),
        );
      }

      return await runFakeAnalysis(options);
    } finally {
      concurrent--;
    }
  };

  const store = new ProjectStore({ ...setup, run });
  // Close the queued-job store after the test.
  context.after(() => store.close());
  const first = await store.add({ path: setup.root });
  await store.enqueue(first.id, 'directories');
  await waitFor(
    // Wait until the first job enters its blocked stage.
    () => entered,
  );
  const otherRoot = join(setup.directory, 'second');
  await mkdir(join(otherRoot, 'src'), { recursive: true });
  await writeFile(join(otherRoot, 'src/main.ts'), 'export function main() {}\n');
  const second = await store.add({ path: otherRoot });
  await store.enqueue(second.id, 'directories');
  assert.equal((await readFixtureJob(store, second.id)).status, 'queued');
  const activeJob = structuredClone((await store.get(first.id)).job);
  await store.renameProject(first.id, 'Renamed while running');
  assert.deepEqual((await store.get(first.id)).job, activeJob);
  const queuedJob = structuredClone((await store.get(second.id)).job);
  await store.renameProject(second.id, 'Renamed while queued');
  assert.deepEqual((await store.get(second.id)).job, queuedJob);
  await assert.rejects(store.enqueue(first.id, 'directories'), { status: 409 });
  await store.cancel(first.id);
  await waitFor(
    // Wait for the second queued project to complete.
    async () => (await readFixtureJob(store, second.id)).status === 'completed',
  );
  assert.equal((await readFixtureJob(store, first.id)).status, 'cancelled');
  assert.equal(
    await readFile(join(await cancelledSnapshot, 'src/main.ts'), 'utf8'),
    'export function main() { return "hello"; }\n',
  );
  assert.equal(maximum, 1);
  await store.close();
  const registry = JSON.parse(await readFile(join(setup.dataDirectory, 'projects.json'), 'utf8'));
  registry.projects[0].job.status = 'running';
  const leftover = store.path(first.id, `last_jobs/${registry.projects[0].job.id}/source`);
  await mkdir(leftover, { recursive: true });
  await writeFile(join(leftover, 'leftover.txt'), 'interrupted snapshot');
  await writeJson(join(setup.dataDirectory, 'projects.json'), registry);
  const reopened = new ProjectStore({ dataDirectory: setup.dataDirectory });
  // Close the recovered store after checking interrupted jobs.
  context.after(() => reopened.close());
  assert.equal(requireValue((await reopened.list())[0].job).status, 'interrupted');
  assert.equal(await readFile(join(leftover, 'leftover.txt'), 'utf8'), 'interrupted snapshot');
});

// Verify shutdown drains active work and leaves queued jobs for restart recovery.
test('shutdown cancels the active analysis and never dispatches the next queued job', async (context) => {
  const setup = await createProjectFixture(context);
  const { promise: finishCancellation, resolve: releaseJob } = Promise.withResolvers<void>();
  const run = context.mock.fn(
    // Hold the active job open so shutdown has to wait for cleanup.
    async (options: AssistantRunOptions) => {
      await finishCancellation;
      requireValue(options.signal).throwIfAborted();
      return runFakeAnalysis(options);
    },
  );
  const store = new ProjectStore({ ...setup, run });
  // Release any outstanding work if an assertion fails.
  context.after(async () => {
    releaseJob();
    await store.close();
  });
  const first = await store.add({ path: setup.root });
  await store.enqueue(first.id, 'directories');
  // Wait until the first job has reached the blocked executor.
  await waitFor(() => run.mock.callCount() === 1);

  const secondRoot = join(setup.directory, 'second');
  await mkdir(secondRoot);
  const second = await store.add({ path: secondRoot });
  await store.enqueue(second.id, 'directories');

  const closing = store.close();
  assert.equal(requireValue(run.mock.calls[0].arguments[0].signal).aborted, true);
  assert.equal(store.analysisJobs.isRunning, true);
  releaseJob();
  await closing;

  assert.equal(store.analysisJobs.isRunning, false);
  assert.equal(run.mock.callCount(), 1);
  assert.equal((await readFixtureJob(store, first.id)).status, 'cancelled');
  assert.equal((await readFixtureJob(store, second.id)).status, 'queued');

  const reopened = new ProjectStore(setup);
  // Close the registry after checking persisted job state.
  context.after(() => reopened.close());
  assert.equal((await readFixtureJob(reopened, first.id)).status, 'cancelled');
  assert.equal((await readFixtureJob(reopened, second.id)).status, 'interrupted');
});

// Verify retention removes whole old jobs while preserving every newer working file.
test('last_jobs retains three started jobs per project and preserves saved results', async (context) => {
  const setup = await createProjectFixture(context);
  const store = new ProjectStore({ ...setup, run: runFakeAnalysis });
  // Finish outstanding work before the fixture directory is removed.
  context.after(() => store.close());
  const project = await store.add({ path: setup.root });
  await store.enqueue(project.id, 'directories');
  await waitFor(
    // Wait for final debug metadata as well as the generated results.
    () => !store.analysisJobs.isRunning,
  );
  const initialJob = (await readFixtureJob(store, project.id)).id;
  const history = store.path(project.id, 'last_jobs');
  const initialDirectory = join(history, initialJob);
  assert.match(await readFile(join(history, 'README.md'), 'utf8'), /debugging purposes only/);
  assert.equal(
    await readFile(join(initialDirectory, 'source/src/main.ts'), 'utf8'),
    await readFile(join(setup.root, 'src/main.ts'), 'utf8'),
  );
  await readFile(join(initialDirectory, 'directories.schema.json'));
  await readFile(join(initialDirectory, 'directories.prompt.txt'));
  await readFile(join(initialDirectory, 'directories.result.json'));
  await assert.rejects(readFile(join(initialDirectory, 'architecture.prompt.txt')), {
    code: 'ENOENT',
  });
  await readFile(join(initialDirectory, 'index.json'));
  const initialMetadata = JSON.parse(await readFile(join(initialDirectory, 'job.json'), 'utf8'));
  assert.equal(initialMetadata.status, 'completed');

  const flowJob = await store.enqueue(project.id, 'flow', 'Run the CLI');
  await waitFor(
    // Finish the flow before requesting a focused architecture.
    () => !store.analysisJobs.isRunning,
  );
  const flowDirectory = join(history, flowJob.id);
  await writeFile(join(flowDirectory, 'extra-debug.txt'), 'keep this file too');
  const architectureJob = await store.enqueue(project.id, 'architecture', 'Explain the CLI');
  await waitFor(
    // Finish the focused architecture before indexing again.
    () => !store.analysisJobs.isRunning,
  );
  const savedUnderstanding = await readFile(store.path(project.id, 'understanding.json'), 'utf8');
  const nounsJob = await store.enqueue(project.id, 'nouns');
  await waitFor(
    // Wait until the fourth job has evicted the first job and saved its metadata.
    () => !store.analysisJobs.isRunning,
  );
  const entries = await readdir(history);
  assert.deepEqual(entries.sort(), ['README.md', flowJob.id, architectureJob.id, nounsJob.id].sort());
  await assert.rejects(readFile(join(initialDirectory, 'job.json')), { code: 'ENOENT' });
  assert.equal(await readFile(join(flowDirectory, 'extra-debug.txt'), 'utf8'), 'keep this file too');
  await readFile(join(flowDirectory, 'source/src/main.ts'));
  await readFile(join(flowDirectory, 'flow.schema.json'));
  await readFile(join(history, architectureJob.id, 'source/src/main.ts'));
  await readFile(join(history, nounsJob.id, 'index.json'));
  const afterNouns = JSON.parse(await readFile(store.path(project.id, 'understanding.json'), 'utf8'));
  assert.deepEqual(afterNouns.flows, JSON.parse(savedUnderstanding).flows);
  assert.deepEqual(afterNouns.architectures, JSON.parse(savedUnderstanding).architectures);
  assert.equal(afterNouns.nounAnalyses.length, 1);

  // Another project's jobs must not consume this project's retention slots.
  const otherRoot = join(setup.directory, 'other');
  await mkdir(otherRoot);
  await writeFile(join(otherRoot, 'README.md'), '# Other project\n');
  const other = await store.add({ path: otherRoot });
  assert.equal((await store.view(other.id)).job, null);
  assert.deepEqual((await readdir(history)).sort(), entries.sort());
  await assert.rejects(readdir(store.path(other.id, 'last_jobs')), { code: 'ENOENT' });
});

// Order retention by recorded start times and preserve interrupted files across restarts.
test('job history uses recorded start times and preserves interrupted files', async (context) => {
  const setup = await createProjectFixture(context);
  const project = {
    id: 'demo-project',
    name: 'Demo project',
    root: setup.root,
    job: {
      id: 'interrupted-job',
      kind: 'directories',
      status: 'running',
      startedAt: '2026-11-18T10:00:00.000Z',
      message: 'Analyzing source.',
      messages: [{ message: 'Analyzing source.', timestamp: '2026-11-18T10:00:00.000Z' }],
    },
  };
  await writeJson(join(setup.dataDirectory, 'projects.json'), [project]);
  const projectDirectory = join(setup.dataDirectory, 'projects', project.id);
  const savedUnderstanding = {
    directoryAnalysis: { summary: 'Previously saved results' }, flows: [],
  };
  await writeJson(join(projectDirectory, 'understanding.json'), savedUnderstanding);

  for (const [index, id] of ['oldest', 'older', 'recent', 'newest', 'interrupted-job'].entries()) {
    const directory = join(projectDirectory, 'last_jobs', id);
    await mkdir(join(directory, 'source'), { recursive: true });
    await writeFile(join(directory, 'source/partial.txt'), `partial source ${id}`);
    await writeFile(join(directory, 'architecture.schema.json'), '{}');
    await writeFile(join(directory, 'extra-debug.txt'), `debug ${id}`);
    const timestamp = `2026-11-18T09:00:0${index}.000Z`;
    await writeJson(join(directory, 'job.json'), {
      id, kind: 'directories', status: 'completed', startedAt: timestamp,
      finishedAt: timestamp, createdAt: timestamp, updatedAt: timestamp,
      message: 'Analysis is ready.',
      messages: [{ message: 'Analysis is ready.', timestamp }],
    });

    // Filesystem times deliberately oppose execution order and must not affect retention.
    const modified = new Date(`2026-11-18T09:10:0${4 - index}.000Z`);
    await utimes(directory, modified, modified);
  }

  const store = new ProjectStore({ dataDirectory: setup.dataDirectory });
  // Close the initialized store even if an assertion fails.
  context.after(() => store.close());
  assert.equal(requireValue((await store.list())[0].job).status, 'interrupted');
  const history = join(projectDirectory, 'last_jobs');
  assert.deepEqual(
    (await readdir(history)).sort(),
    ['README.md', 'recent', 'newest', 'interrupted-job'].sort(),
  );
  await assert.rejects(readdir(join(projectDirectory, 'jobs')), { code: 'ENOENT' });

  for (const id of ['recent', 'newest', 'interrupted-job']) {
    assert.equal(await readFile(join(history, id, 'source/partial.txt'), 'utf8'), `partial source ${id}`);
    assert.equal(await readFile(join(history, id, 'extra-debug.txt'), 'utf8'), `debug ${id}`);
    await readFile(join(history, id, 'architecture.schema.json'));
  }

  assert.equal(
    JSON.parse(await readFile(join(history, 'interrupted-job/job.json'), 'utf8')).status,
    'interrupted',
  );
  assert.deepEqual(
    JSON.parse(await readFile(join(projectDirectory, 'understanding.json'), 'utf8')),
    savedUnderstanding,
  );
  await store.close();
  const reopened = new ProjectStore({ dataDirectory: setup.dataDirectory });
  // Close the second store after checking that retained files survive restart.
  context.after(() => reopened.close());
  await reopened.list();
  assert.equal(
    await readFile(join(history, 'interrupted-job/source/partial.txt'), 'utf8'),
    'partial source interrupted-job',
  );
  assert.equal((await readdir(history)).length, 4);
});

// Exercise metrics with the real event parser, job registry and retained debug files.
test('Codex jobs keep usage and event timings separate from the analysis', async (context) => {
  const setup = await createProjectFixture(context);
  const executable = join(setup.directory, 'codex-metrics');
  const output = JSON.stringify(OUTPUTS.architecture());
  const answer = { type: 'item.completed', item: { type: 'agent_message', text: output } };
  const usage = {
    input_tokens: 1200, cached_input_tokens: 300, cache_write_input_tokens: 4,
    output_tokens: 150, reasoning_output_tokens: 0, extra: 'private metadata',
  };
  // The final event has no newline, and all commands can finish within the UI throttle.
  await writeFile(executable, `#!/bin/sh
cat >/dev/null
echo '{"type":"turn.started"}'
echo '{"type":"item.started","item":{"type":"command_execution","command":"private command"}}'
echo '{"type":"item.completed","item":{"type":"command_execution"}}'
printf '%s\\n' '${JSON.stringify(answer)}'
printf '%s' '${JSON.stringify({ type: 'turn.completed', usage })}'
`, { mode: 0o700 });
  const store = new ProjectStore({
    ...setup,
    // Send only fixture prompts to the local CLI stand-in.
    run: (options) => runFixtureCodex({ ...options, command: executable }),
  });
  // Drain registry writes before the fixture is removed.
  context.after(() => store.close());
  const { id } = await store.add({ path: setup.root });
  const job = await runFixtureAnalysis(store, id, 'architecture');
  const metrics = requireValue(job.codexMetrics);
  assert.equal(job.diagnostics, undefined);
  assert.ok(Date.parse(metrics.startedAt) >= Date.parse(requireValue(job.startedAt)));
  assert.equal(metrics.commandsStarted, 1);
  assert.equal(metrics.commandsCompleted, 1);
  const times = [
    0, requireValue(metrics.turnStartedMs), requireValue(metrics.firstCommandStartedMs),
    requireValue(metrics.lastCommandCompletedMs), requireValue(metrics.answerReceivedMs),
    requireValue(metrics.turnCompletedMs), metrics.durationMs,
  ];
  assert.ok(metrics.durationMs >= 0);
  assert.deepEqual(times, times.toSorted(
    // Multiple events can arrive together, but their offsets cannot move backwards.
    (a, b) => a - b,
  ));
  assert.deepEqual(metrics.usage, {
    inputTokens: 1200, cachedInputTokens: 300, cacheWriteInputTokens: 4,
    outputTokens: 150, reasoningOutputTokens: 0,
  });
  assert.doesNotMatch(JSON.stringify(metrics), /private|CLI design/);
  const history = store.path(id, `last_jobs/${job.id}`);
  const saved = JSON.parse(await readFile(join(history, 'job.json'), 'utf8'));
  assert.deepEqual(saved.codexMetrics, metrics);
  const registry = JSON.parse(await readFile(join(setup.dataDirectory, 'projects.json'), 'utf8'));
  assert.deepEqual(registry.projects[0].job.codexMetrics, metrics);
  const result = JSON.parse(await readFile(join(history, 'architecture.result.json'), 'utf8'));
  assert.deepEqual(result, JSON.parse(output));

  // Preserve valid counts even if the final answer fails schema validation.
  await writeFile(executable, `#!/bin/sh
cat >/dev/null
echo '{"type":"item.completed","item":{"type":"agent_message","text":"{}"}}'
echo '{"type":"turn.completed","usage":{"input_tokens":8,"output_tokens":-1}}'
echo '{"type":"turn.completed","usage":{"input_tokens":2,"cached_input_tokens":"bogus"}}'
`);
  await store.enqueue(id, 'architecture');
  // Include persistence and cleanup after the validation failure.
  await waitFor(() => !store.analysisJobs.isRunning);
  const failed = await readFixtureJob(store, id);
  assert.equal(failed.status, 'failed');
  assert.match(failed.message, /missing field/);
  assert.deepEqual(failed.codexMetrics?.usage, { inputTokens: 10 });
  assert.equal(failed.codexMetrics?.firstCommandStartedMs, undefined);
});

// Verify CLI arguments, streamed results, citation checks, and termination behavior.
test('runner launches codex with argument arrays, reads JSONL, and validates source evidence', async (context) => {
  const setup = await createProjectFixture(context);
  const executable = join(setup.directory, 'fake codex');
  await writeFile(
    executable,
    `#!/usr/bin/env node
const args = process.argv.slice(2);
if (!args.includes('--sandbox') || args[args.indexOf('--sandbox') + 1] !== 'read-only' ||
    !args.includes('--ignore-user-config') || !args.includes('--skip-git-repo-check'))
  process.exit(3);

process.stdin.resume();
// Emit the simulated CLI events after receiving the entire prompt.
process.stdin.on('end', () => {
  console.log(JSON.stringify({ type: 'turn.started' }));
  console.log(JSON.stringify({
    type: 'item.completed',
    item: {
      type: 'agent_message',
      text: JSON.stringify(${JSON.stringify(OUTPUTS.architecture())}),
    },
  }));
  console.log(JSON.stringify({ type: 'turn.completed' }));
});
`,
    { mode: 0o700 },
  );
  const index = await indexProject(setup.root, 'Demo');
  const snapshot = await createSnapshot({ root: setup.root }, index, join(setup.directory, 'job'));
  const value = await runFixtureCodex({
    root: snapshot.root,
    schemaPath: 'schema with spaces.json',
    prompt: 'Analyze this snapshot.',
    command: executable,
  });
  assert.ok(isRecord(value));
  assert.equal(value.title, 'CLI design');
  const validated = validateAnalysis('architecture', value, index, snapshot);
  assert.ok(validated.nodes[0].sources[0].hash);
  const directoryAnalysis = OUTPUTS.directories();
  directoryAnalysis.directories[1].description = 'Calls `main()`. [src/main.ts:1]';
  const cleanDirectories = validateAnalysis('directories', directoryAnalysis, index, snapshot);
  assert.equal(cleanDirectories.directories[1].description, 'Calls `main()`.');
  assert.equal(cleanDirectories.directories[1].sources.length, 1);
  const flowPrompt = analysisPrompt('flow', {
    id: 'demo', name: 'Demo', root: setup.root, createdAt: '2026-01-01T00:00:00.000Z',
  }, index, snapshot, 'Run the CLI');
  assert.match(flowPrompt, /set className to that class or type name; otherwise set className to null/);
  const flowOutput = OUTPUTS.flow();
  flowOutput.phases[0].steps = [
    { ...flowOutput.phases[0].steps[0], id: 'method', name: 'view', className: '`ProjectStore`' },
    { ...flowOutput.phases[0].steps[0], id: 'blank', name: 'main', className: '   ' },
  ];
  const validatedFlow = validateAnalysis('flow', flowOutput, index, snapshot);
  assert.equal(validatedFlow.phases[0].steps[0].className, 'ProjectStore');
  assert.equal(validatedFlow.phases[0].steps[1].className, null);
  const missingClassName = OUTPUTS.flow();
  delete (missingClassName.phases[0].steps[0] as { className?: string | null }).className;
  // Reject a generated flow step that omits the required nullable className field.
  assert.throws(
    () => validateAnalysis('flow', missingClassName, index, snapshot),
    /className: missing field/,
  );
  const invalid = OUTPUTS.architecture();
  invalid.nodes[0].sources[0].line = 999;
  // Reject a citation whose line does not exist in the snapshot.
  assert.throws(
    () => validateAnalysis('architecture', invalid, index, snapshot),
    /citation does not exist/,
  );
  const badEdge = OUTPUTS.architecture();
  badEdge.edges = [
    {
      from: 'cli',
      to: 'missing',
      label: 'bad',
      description: 'bad',
      kind: 'uses',
      inferred: false,
      sources: [],
    },
  ];
  // Reject an architecture connection referencing an unknown component.
  assert.throws(
    () => validateAnalysis('architecture', badEdge, index, snapshot),
    /unknown component/,
  );
  const connected = createConnectedArchitecture();
  const connectionPrompt = analysisPrompt('architecture', {
    id: 'demo', name: 'Demo', root: setup.root,
  }, index, snapshot, 'Show how the CLI uses storage');
  assert.match(connectionPrompt, /Give each edge a short label and a description/);
  assert.equal(
    validateAnalysis('architecture', connected, index, snapshot).edges[0].description,
    'Fixture relationship.',
  );
  connected.edges[0].description = ' [src/main.ts:1] ';
  // Reject a generated connection whose description is empty after citation extraction.
  assert.throws(
    () => validateAnalysis('architecture', connected, index, snapshot),
    /Architecture connections need a description/,
  );
  await assert.rejects(
    runFixtureCodex({
      root: snapshot.root,
      schemaPath: 'x',
      prompt: 'x',
      command: join(setup.directory, 'missing-codex'),
    }),
    /CLI was not found/,
  );
  const hanging = join(setup.directory, 'hanging-codex');
  await writeFile(hanging, `#!/bin/sh
echo '{"type":"item.started","item":{"type":"command_execution","command":"private command"}}'
echo 'Waiting for upstream' >&2
exec sleep 30
`, { mode: 0o700 });
  const controller = new AbortController();
  const stopped: CodexMetrics[] = [];

  // Count reports on both cancellation and timeout, even without a completed turn.
  const collectMetrics = (metrics: CodexMetrics) => { stopped.push(metrics); };

  const cancelled = runFixtureCodex({
    root: snapshot.root,
    schemaPath: 'x',
    prompt: 'x',
    command: hanging,
    signal: controller.signal,
    onCodexMetrics: collectMetrics,
  });
  // Abort the hanging CLI after it has started.
  setTimeout(() => controller.abort(), 30);
  await assert.rejects(cancelled, /cancelled/);
  await assert.rejects(
    runFixtureCodex({
      root: snapshot.root,
      schemaPath: 'x',
      prompt: 'x',
      command: hanging,
      timeoutMs: 500,
      onCodexMetrics: collectMetrics,
    }),
    // The deadline must preserve the CLI evidence available before the worker was stopped.
    (error) => {
      assert.ok(error instanceof Error && 'diagnostics' in error);
      const { diagnostics } = error;
      assert.ok(isRecord(diagnostics));
      const { lastEvent } = diagnostics;
      assert.ok(isRecord(lastEvent) && typeof lastEvent.timestamp === 'string');
      assert.match(error.message, /timed out after 0\.5 s/);
      assert.equal(diagnostics.timeoutMs, 500);
      assert.equal(diagnostics.stderr, 'Waiting for upstream');
      assert.equal(diagnostics.commandsStarted, 1);
      assert.equal(diagnostics.commandsCompleted, 0);
      assert.equal(lastEvent.type, 'item.started');
      assert.equal(lastEvent.itemType, 'command_execution');
      assert.ok(Number.isFinite(Date.parse(lastEvent.timestamp)));
      assert.doesNotMatch(JSON.stringify(diagnostics), /private command/);
      return true;
    },
  );
  assert.equal(stopped.length, 2);
  assert.equal(stopped[0].usage, undefined);
  assert.equal(stopped[1].usage, undefined);
  assert.equal(stopped[1].commandsStarted, 1);
  assert.equal(stopped[1].lastCommandCompletedMs, undefined);
  assert.ok(stopped[1].durationMs > 0);
});

// Adding and browsing a project must work before an assistant is configured.
test('first directory analysis can be retried after configuring an assistant', async (context) => {
  const setup = await createProjectFixture(context);
  const store = new ProjectStore(setup);
  // Drain background writes before the test fixture is removed.
  context.after(() => store.close());
  let checks = 0;
  // Simulate a machine without a signed-in CLI.
  store.assistantStatus = async () => {
    checks++;
    return { selected: null, ready: [], checks: [], message: 'Sign in to an assistant.' };
  };
  const project = await store.add({ path: setup.root });
  const view = await store.view(project.id);
  assert.equal(view.job, null);
  assert.ok(view.codeScan.directories.length);
  assert.equal(checks, 0);

  await store.enqueue(project.id, 'directories');
  await waitFor(() => !store.analysisJobs.isRunning);
  const failed = (await store.get(project.id)).job;
  assert.equal(requireValue(failed).status, 'failed');
  assert.match(requireValue(failed).message, /Sign in/);
  assert.ok(Number.isFinite(Date.parse(requireValue(requireValue(failed).startedAt))));

  // Older saved failures can lack a start time even though they have a creation time.
  const historical = { ...failed };
  delete historical.startedAt;
  const jobFile = store.path(project.id, `last_jobs/${requireValue(failed).id}/job.json`);
  await writeJson(jobFile, historical);
  store.run = runFakeAnalysis;
  await store.enqueue(project.id, 'directories');
  await waitFor(() => !store.analysisJobs.isRunning);
  const retried = await store.view(project.id);
  assert.equal(requireValue(retried.job).status, 'completed');
  assert.equal(retried.hasDirectoryAnalysis, true);
  assert.deepEqual(retried.architectures, []);
});

// Verify a failed stage preserves completed results and can be retried.
test('failed analysis retains completed results and makes the failure retryable', async (context) => {
  const setup = await createProjectFixture(context);
  const diagnostics = { exitCode: 1, stderr: 'Connection lost.' };
  const store = new ProjectStore({
    ...setup,
    // Simulate architecture failure after the directory stage succeeds.
    run: async (options) => {
      if (options.schemaPath.endsWith('architecture.schema.json'))
        throw Object.assign(new Error('Provider unavailable.'), { diagnostics });
      return runFakeAnalysis(options);
    },
  });
  // Close the retry test's project store.
  context.after(() => store.close());
  const project = await store.add({ path: setup.root });
  await runFixtureAnalysis(store, project.id, 'directories');
  await store.enqueue(project.id, 'architecture', 'Explain the CLI design');
  await waitFor(
    // Wait for the simulated provider failure to be saved.
    async () => (await readFixtureJob(store, project.id)).status === 'failed',
  );
  const view = await store.view(project.id);
  assert.equal(view.tree.title, 'Demo CLI');
  assert.deepEqual(view.architectures, []);
  assert.match(requireValue(view.job).message, /Provider unavailable/);
  assert.deepEqual(requireValue(view.job).diagnostics, diagnostics);
  await waitFor(
    // Wait for failed-job metadata to finish saving before inspecting its files.
    () => !store.analysisJobs.isRunning,
  );
  const failedDirectory = store.path(project.id, `last_jobs/${requireValue(view.job).id}`);
  await readFile(join(failedDirectory, 'source/src/main.ts'));
  await readFile(join(failedDirectory, 'architecture.schema.json'));
  await readFile(join(failedDirectory, 'architecture.prompt.txt'));
  const saved = JSON.parse(await readFile(join(failedDirectory, 'job.json'), 'utf8'));
  assert.equal(saved.status, 'failed');
  assert.deepEqual(saved.diagnostics, diagnostics);
  store.run = runFakeAnalysis;
  const retry = await runFixtureAnalysis(store, project.id, saved.kind, saved.feature);
  assert.equal((await store.view(project.id)).architectures[0].id, retry.resultId);
  assert.equal((await readFixtureJob(store, project.id)).diagnostics, undefined);
});

// Verify the viewer exposes exact saved prompts and schemas, using job-owned files.
test('HTTP prompt viewer exposes saved inputs during and after analysis', async (context) => {
  const setup = await createProjectFixture(context);
  const inputs: AssistantRunOptions[] = [];
  // Replace this guard when the worker reaches its first staged prompt.
  let finishStage: () => void = () => assert.fail('Expected the fixture worker to start.');
  const store = new ProjectStore({
    ...setup,

    // Hold each stage while its saved prompt is inspected through HTTP.
    run: async (options) => {
      inputs.push(options);
      await new Promise<void>(
        // Release blocked stages on cancellation if an assertion fails.
        (resolve) => {
          finishStage = resolve;
          requireValue(options.signal).addEventListener('abort',
            // Settle the blocked stage when its worker is cancelled.
            () => resolve(), { once: true });
        },
      );

      return runFakeAnalysis(options);
    },
  });
  const app = createApp({ store });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  // Close the worker and listener even if prompt inspection fails.
  context.after(async () => {
    await store.close();
    app.closeAllConnections();
    await new Promise(
      // Wait for the test listener to stop accepting requests.
      (resolve) => app.close(resolve),
    );
  });
  const base = fixtureOrigin(app);
  const project = await store.add({ path: setup.root });
  await store.enqueue(project.id, 'directories');
  // Wait until the runner receives the directory prompt.
  await waitFor(() => inputs.length === 1);
  const jobId = (await readFixtureJob(store, project.id)).id;
  const url = `${base}/api/projects/${project.id}/jobs/${jobId}/prompts`;
  const first = await (await fetch(url)).json();
  assert.equal(first.directory, store.path(project.id, `last_jobs/${jobId}`));
  assert.deepEqual(first.prompts, [{ stage: 'directories',
    path: join(first.directory, 'directories.prompt.txt'), content: inputs[0].prompt,
    schema: { path: inputs[0].schemaPath, content: await readFile(inputs[0].schemaPath, 'utf8') },
  }]);
  assert.deepEqual(JSON.parse(first.prompts[0].schema.content), SCHEMAS.directories);
  assert.equal((await fetch(url, { method: 'POST' })).status, 405);
  assert.equal((await fetch(url, { method: 'HEAD' })).status, 200);
  assert.equal((await fetch(url, { headers: { Origin: 'https://untrusted.example' } })).status, 403);
  assert.equal((await fetch(`${base}/api/projects/missing/jobs/${jobId}/prompts`)).status, 404);
  assert.equal((await fetch(`${base}/api/projects/${project.id}/jobs/missing/prompts`)).status, 404);
  assert.equal((await fetch(`${base}/api/projects/${project.id}/jobs/..%2Foutside/prompts`)).status, 404);

  const otherRoot = join(setup.directory, 'queued');
  await mkdir(otherRoot);
  await writeFile(join(otherRoot, 'README.md'), '# Queued project');
  const other = await store.add({ path: otherRoot });
  await store.enqueue(other.id, 'directories');
  const otherJob = (await store.get(other.id)).job;
  const queuedUrl = `${base}/api/projects/${other.id}/jobs/${requireValue(otherJob).id}/prompts`;
  assert.deepEqual((await (await fetch(queuedUrl)).json()).prompts, []);
  assert.equal((await fetch(`${base}/api/projects/${other.id}/jobs/${jobId}/prompts`)).status, 404);
  await store.cancel(other.id);

  await writeFile(join(first.directory, 'private-debug.txt'), 'Unrelated debug data');
  finishStage();
  // Wait for final job metadata as well as the result.
  await waitFor(() => !store.analysisJobs.isRunning);
  assert.equal((await readFixtureJob(store, project.id)).status, 'completed');
  assert.deepEqual(await (await fetch(`${url}?path=private-debug.txt`)).json(), first);

  // Show historical saved schemas even when they differ from today's definitions.
  const historicalSchema = '{"type":"object","properties":{"legacy":{"type":"string"}}}';
  await writeFile(inputs[0].schemaPath, historicalSchema);
  const historical = await (await fetch(url)).json();
  assert.equal(historical.prompts[0].schema.content, historicalSchema);
  await rm(inputs[0].schemaPath);
  const missingSchema = await (await fetch(url)).json();
  assert.deepEqual(missingSchema.prompts, [{ ...first.prompts[0], schema: null }]);
  await rm(first.directory, { recursive: true });
  assert.deepEqual((await (await fetch(url)).json()).prompts, []);
});

// Return a missing-project error from every HTTP analysis enqueue endpoint.
test('HTTP enqueue rejects a missing project without creating a job', async (context) => {
  const setup = await createProjectFixture(context);
  const run = context.mock.fn(runFakeAnalysis);
  const store = new ProjectStore({ ...setup, run });
  const app = createApp({ store });
  // Close workers and the HTTP listener before removing the fixture.
  context.after(async () => {
    await store.close();
    app.closeAllConnections();
    await new Promise(
      // Wait until the temporary HTTP server releases its listening socket.
      (resolve) => app.close(resolve),
    );
  });
  await store.add({ path: setup.root });
  const projects = await store.list();
  const registryPath = join(setup.dataDirectory, 'projects.json');
  const registry = await readFile(registryPath, 'utf8');
  const savedProjects = await readdir(join(setup.dataDirectory, 'projects'));
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = fixtureOrigin(app);

  for (const [endpoint, body] of [
    ['directories', {}],
    ['architecture', { question: 'Explain main()' }],
    ['flows', { feature: 'Trace main()' }],
    ['nouns', { scope: 'src/' }],
    ['endpoints', { scope: 'src/' }],
    ['sequences', { question: 'Diagram main()' }],
  ] as const) {
    const response = await fetch(`${base}/api/projects/missing/${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 404, endpoint);
    assert.deepEqual(await response.json(), { error: 'Project not found.' }, endpoint);
  }

  assert.equal(run.mock.callCount(), 0);
  assert.equal(store.analysisJobs.pendingCount, 0);
  assert.equal(store.analysisJobs.isRunning, false);
  assert.deepEqual(await store.list(), projects);
  assert.equal(await readFile(registryPath, 'utf8'), registry);
  assert.deepEqual(await readdir(join(setup.dataDirectory, 'projects')), savedProjects);
});

// Exercise the actual command-line listener against isolated, deliberately failing fixtures.
function runFailingServer(dataDirectory: string, port: string) {
  const script = fileURLToPath(new URL('../src/server.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script], {
    env: { ...process.env, CODESCOPE_DATA_DIR: dataDirectory, PORT: port },
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout, /CodeScope: http/);
  return result.stderr;
}

// Starting a second server must leave the first server's active jobs alone.
test('a port conflict leaves the running project registry untouched', async (context) => {
  const { root, dataDirectory } = await createProjectFixture(context);
  const app = createApp({ store: new ProjectStore({ dataDirectory }) });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  // Release the listener even when a child-process assertion fails.
  context.after(async () => {
    app.close();
    await app.projectStore.close();
  });

  const project = await app.projectStore.add({ path: root });
  const registry = join(dataDirectory, 'projects.json');
  await writeJson(registry, [{ ...project, job: { id: 'active', status: 'running' } }]);
  const before = await readFile(registry, 'utf8');
  const origin = fixtureOrigin(app);
  const error = runFailingServer(dataDirectory, new URL(origin).port);
  assert.match(error, /Port \d+ is in use/);
  assert.equal(await readFile(registry, 'utf8'), before);
  assert.equal((await fetch(`${origin}/api/projects`)).status, 200);
});

// Report a startup failure before advertising a URL that cannot serve the project picker.
test('an unreadable project list prevents the CLI from reporting readiness', async (context) => {
  const { dataDirectory } = await createProjectFixture(context);
  await mkdir(dataDirectory);
  await writeFile(join(dataDirectory, 'projects.json'), '{');
  assert.match(runFailingServer(dataDirectory, '0'), /could not load local projects/);
});

// Verify project HTTP APIs, direct routes, and local-origin boundaries.
test('HTTP project APIs, direct routes, method rules, and origin boundaries work', async (context) => {
  const setup = await createProjectFixture(context);
  const store = new ProjectStore({ ...setup, run: runFakeAnalysis });
  const app = createApp({
    store,

    // Provide authenticated runner status without contacting the real CLI.
    runnerStatus: async () => ({ available: true, authenticated: true, message: 'Test runner' }),
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  // Close the worker and all HTTP connections after the test.
  context.after(async () => {
    await store.close();
    app.closeAllConnections();
    await new Promise(
      // Wait for the HTTP listener to close.
      (resolve) => app.close(resolve),
    );
  });
  const base = fixtureOrigin(app);

  // Send JSON mutations with optional headers to the test server.
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  const runner = await fetch(`${base}/api/runner`);
  assert.equal(runner.status, 200);
  assert.deepEqual(await runner.json(), {
    available: true, authenticated: true, message: 'Test runner',
  });
  const head = await fetch(`${base}/api/runner`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('cache-control'), 'no-store');
  assert.equal(await head.text(), '');

  const settings = await fetch(`${base}/api/settings`);
  assert.equal(settings.status, 200);
  assert.deepEqual(await settings.json(), {
    dataDirectory: setup.dataDirectory, totalBytes: 0, projectBytes: null,
  });
  assert.equal((await post('/api/settings', {})).status, 405);
  assert.equal(
    (await fetch(`${base}/api/settings`, { headers: { Origin: 'https://untrusted.example' } }))
      .status,
    403,
  );

  const routerAsset = await fetch(`${base}/graph-routing.js`);
  assert.equal(routerAsset.status, 200);
  assert.match(routerAsset.headers.get('content-type') ?? '', /text\/javascript/);
  assert.match(await routerAsset.text(), /export function routeGraphEdges/);
  const analysisListAsset = await fetch(`${base}/analysis-list.js`);
  assert.equal(analysisListAsset.status, 200);
  assert.match(analysisListAsset.headers.get('content-type') ?? '', /text\/javascript/);
  assert.match(await analysisListAsset.text(), /export function getAnalysisEntries/);
  const scanAsset = await fetch(`${base}/views/code-scan.js`);
  assert.equal(scanAsset.status, 200);
  assert.match(scanAsset.headers.get('content-type') ?? '', /text\/javascript/);
  assert.match(await scanAsset.text(), /export function renderCodeScan/);

  const notificationWorker = await fetch(`${base}/analysis-notification-worker.js`);
  assert.equal(notificationWorker.status, 200);
  assert.match(notificationWorker.headers.get('content-type') ?? '', /text\/javascript/);
  const workerSource = await notificationWorker.text();
  // The notification worker is registered as a classic script, so it cannot contain ESM syntax.
  assert.doesNotThrow(() => new Script(workerSource));

  // Traverse browser imports so extracted modules cannot silently return missing assets.
  const moduleUrls = new Set(['/app.js']);
  for (const path of moduleUrls) {
    const response = await fetch(`${base}${path}`);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get('content-type') ?? '', /text\/javascript/, path);
    const source = await response.text();
    for (const [, specifier] of source.matchAll(/from\s+['"](\.[^'"]+)['"]/g))
      moduleUrls.add(new URL(specifier, `${base}${path}`).pathname);
  }

  assert.equal((await (await fetch(`${base}/api/projects`)).json()).projects.length, 0);
  assert.equal(
    (await post('/api/projects', { path: setup.root }, { Origin: 'https://untrusted.example' }))
      .status,
    403,
  );
  const rebindingStatus = await new Promise(
    // Read the response to a request carrying an untrusted Host header.
    (resolve, reject) => {
      const request = httpRequest(
        `${base}/api/projects`,
        { headers: { Host: 'untrusted.example' } },
        // Drain the HTTP response and expose its status for the boundary assertion.
        (response) => {
          response.resume();
          resolve(response.statusCode);
        },
      );
      request.on('error', reject);
      request.end();
    },
  );
  assert.equal(rebindingStatus, 403);
  const response = await post('/api/projects', { path: setup.root });
  assert.equal(response.status, 201);
  const project = await response.json();
  assert.equal(project.id, 'demo-project');
  assert.equal(project.job, undefined);

  const projectData = store.path(project.id, 'storage-test');
  const otherData = join(setup.dataDirectory, 'projects', 'other-project');
  await mkdir(projectData);
  await mkdir(otherData);
  await writeFile(join(projectData, '.artifact'), 'é');
  await writeFile(join(otherData, 'artifact'), 'other');
  await symlink(setup.root, join(projectData, 'original-source'), 'dir');
  const projectBytes = (await readFile(store.path(project.id, 'understanding.json'))).length + 2;
  const sharedBytes = (await readFile(join(setup.dataDirectory, 'projects.json'))).length;
  const totalBytes = projectBytes + sharedBytes + 5;
  const projectSettings = await fetch(`${base}/api/settings?projectId=${project.id}`);
  assert.equal(projectSettings.status, 200);
  assert.deepEqual(await projectSettings.json(), {
    dataDirectory: setup.dataDirectory, totalBytes, projectBytes,
  });
  const staleSettings = await fetch(`${base}/api/settings?projectId=missing`);
  assert.equal(staleSettings.status, 200);
  assert.deepEqual(await staleSettings.json(), {
    dataDirectory: setup.dataDirectory, totalBytes, projectBytes: null,
  });

  const progressUrl = `/api/projects/${project.id}/scan-progress`;
  assert.deepEqual(await (await fetch(base + progressUrl)).json(), { progress: null });
  assert.equal((await fetch(`${base}/api/projects/missing/scan-progress`)).status, 404);
  assert.equal((await post(progressUrl, {})).status, 405);
  const initialView = await (await fetch(`${base}/api/projects/${project.id}`)).json();
  assert.equal(initialView.job, null);
  assert.equal(initialView.hasDirectoryAnalysis, false);
  assert.deepEqual(initialView.architectures, []);
  assert.equal(initialView.codeScan.directories[0].files[0].symbols[0].name, 'main');
  assert.equal(store.analysisJobs.isRunning, false);
  const removedRoute = `/api/projects/${project.id}/analysis`;
  assert.equal((await post(removedRoute, {})).status, 404);
  assert.equal((await fetch(`${base}${removedRoute}`)).status, 404);
  for (const kind of [undefined, 'initial'])
    await assert.rejects(store.enqueue(project.id, kind), /Unknown analysis job kind/);
  assert.equal((await store.get(project.id)).job, undefined);
  assert.equal((await post(`/api/projects/${project.id}/refresh`, {})).status, 404);
  assert.equal((await fetch(`${base}/api/projects/${project.id}/refresh`)).status, 404);

  for (const path of ['/api/project', '/api/source?path=src%2Fmain.ts']) {
    assert.equal((await fetch(`${base}${path}`)).status, 404);
    assert.equal((await fetch(`${base}${path}`, { method: 'HEAD' })).status, 404);
    assert.equal((await post(path, {})).status, 404);
  }

  const directoriesUrl = `/api/projects/${project.id}/directories`;
  assert.equal((await fetch(`${base}${directoriesUrl}`)).status, 405);
  assert.equal((await fetch(`${base}${directoriesUrl}`, { method: 'HEAD' })).status, 405);
  assert.equal((await fetch(`${base}${directoriesUrl}`, { method: 'POST' })).status, 415);
  assert.equal((await post(directoriesUrl, {}, { Origin: 'https://untrusted.example' })).status, 403);
  const directoryResponse = await post(directoriesUrl, {});
  assert.equal(directoryResponse.status, 202);
  assert.equal((await directoryResponse.json()).kind, 'directories');
  await waitFor(
    // Wait for the first directory analysis requested over HTTP.
    () => !store.analysisJobs.isRunning,
  );
  const directoryView = await store.view(project.id);
  assert.equal(directoryView.hasDirectoryAnalysis, true);
  assert.deepEqual(directoryView.architectures, []);

  const architectureUrl = `/api/projects/${project.id}/architecture`;
  const overviewResponse = await post(architectureUrl, { question: '' });
  assert.equal(overviewResponse.status, 202);
  assert.equal((await overviewResponse.json()).feature, null);
  // Wait for the system overview before exercising saved diagram actions.
  await waitFor(() => !store.analysisJobs.isRunning);
  const firstDiagram = await readFixtureJob(store, project.id);
  assert.equal(firstDiagram.status, 'completed', firstDiagram.message);

  const actionsUrl = `/api/projects/${project.id}/analyses/architecture/${firstDiagram.resultId}`;
  const unknownKind = `/api/projects/${project.id}/analyses/unknown/missing/delete`;
  assert.equal((await post(unknownKind, {})).status, 404);
  assert.equal((await fetch(`${base}${actionsUrl}/duplicate`)).status, 405);
  assert.equal((await fetch(`${base}${actionsUrl}/duplicate`, { method: 'POST' })).status, 415);
  assert.equal((await post(`${actionsUrl}/delete`, {}, { Origin: 'https://untrusted.example' })).status, 403);
  assert.equal((await post(`/api/projects/${project.id}/analyses/sequences/missing/delete`, {})).status, 404);
  assert.equal((await post(`/api/projects/${project.id}/analyses/directories/directories/duplicate`, {})).status, 400);
  const renameDiagramUrl = `${actionsUrl}/rename`;
  const savedUrl = `${base}/api/projects/${project.id}/saved`;
  const beforeRename = (await (await fetch(savedUrl)).json()).architectures[0];
  assert.equal((await fetch(base + renameDiagramUrl)).status, 405);
  for (const title of [undefined, ' ', 42, 'two\nlines', 'x'.repeat(MAX_ANALYSIS_TITLE_LENGTH + 1)])
    assert.equal((await post(renameDiagramUrl, { title })).status, 400);
  assert.equal((await post(
    `/api/projects/${project.id}/analyses/architecture/missing/rename`,
    { title: 'Architecture' },
  )).status, 404);
  const renamedDiagram = await post(renameDiagramUrl, { title: '  CLI structure <local>  ' });
  assert.equal(renamedDiagram.status, 200);
  assert.deepEqual(await renamedDiagram.json(), {
    kind: 'architecture', analysisId: firstDiagram.resultId,
  });
  assert.deepEqual((await (await fetch(savedUrl)).json()).architectures, [
    { ...beforeRename, title: 'CLI structure <local>' },
  ]);

  const copyResponse = await post(`${actionsUrl}/duplicate`, {});
  assert.equal(copyResponse.status, 200);
  const copyId = (await copyResponse.json()).analysisId;
  assert.equal((await (await fetch(savedUrl)).json()).architectures[1].title,
    'CLI structure <local> (copy)');
  const copyUrl = `/api/projects/${project.id}/analyses/architecture/${copyId}`;
  const rerunResponse = await post(`${copyUrl}/rerun`, {});
  assert.equal(rerunResponse.status, 202);
  assert.equal((await rerunResponse.json()).analysisId, copyId);
  await waitFor(
    // Wait for the targeted HTTP rerun before deleting its copy.
    () => !store.analysisJobs.isRunning,
  );
  assert.equal((await fetch(`${base}${copyUrl}/modify`)).status, 405);
  assert.equal((await fetch(`${base}${copyUrl}/modify`, { method: 'POST' })).status, 415);
  assert.equal((await post(`${copyUrl}/modify`, { prompt: 'Explain more' },
    { Origin: 'https://untrusted.example' })).status, 403);
  for (const prompt of [undefined, '', '  ', 'x'.repeat(4001), 42])
    assert.equal((await post(`${copyUrl}/modify`, { prompt })).status, 400);
  const modification = await post(`${copyUrl}/modify`, { prompt: 'Explain the greeting.' });
  assert.equal(modification.status, 202);
  const modificationJob = await modification.json();
  assert.equal(modificationJob.analysisId, copyId);
  assert.equal(modificationJob.modificationPrompt, 'Explain the greeting.');
  await waitFor(
    // Finish the HTTP modification before reading its persisted prompt history.
    () => !store.analysisJobs.isRunning,
  );
  assert.deepEqual(requireValue((await store.view(project.id)).architectures.find(
    // Verify the same saved copy was revised instead of creating another result.
    (entry) => entry.id === copyId,
  )).modificationPrompts, ['Explain the greeting.']);
  assert.equal((await post(`${copyUrl}/delete`, {})).status, 200);
  assert.equal((await store.view(project.id)).architectures.length, 1);

  for (const path of [
    '/',
    '/flows',
    '/directories/src',
    '/architecture',
    '/nouns',
    '/sequences',
    '/code-scan',
    '/new-analysis',
    '/all',
    `/projects/${project.id}`,
    `/projects/${project.id}/directories`,
    `/projects/${project.id}/flows/hello`,
    `/projects/${project.id}/architecture`,
    `/projects/${project.id}/nouns`,
    `/projects/${project.id}/sequences`,
    `/projects/${project.id}/sequences/saved-diagram`,
    `/projects/${project.id}/code-scan`,
    `/projects/${project.id}/new-analysis`,
    `/projects/${project.id}/code-scan/src`,
    `/projects/${project.id}/all`,
  ]) {
    const page = await fetch(`${base}${path}`);
    assert.equal(page.status, 200, path);
    const pageText = await page.text();
    assert.match(pageText, /CodeScope/);
    assert.match(pageText, /<details id="project-picker"/);
    assert.match(pageText, /aria-controls="project-picker-results"/);
    assert.match(pageText, /id="project-picker-results"\s+role="listbox"/);
    const nav = requireValue(pageText.match(/<nav class="tabs"[^>]*>([\s\S]*?)<\/nav>/))[1];
    const links = nav.matchAll(/id="(scan-link|classes-link|tab-[a-z-]+|saved-analyses)"/g);
    const controls = Array.from(links,
      // Keep Code Scan in the searchable Saved menu on every project route.
      ([, id]) => id);
    assert.deepEqual(controls, ['tab-new-analysis', 'saved-analyses']);
    assert.doesNotMatch(nav, /href="\/code-scan"/);
    assert.match(nav, /Add Analysis\s*<\/a>/);
    assert.match(nav, /<summary\b[^>]*aria-controls="saved-analyses-menu">[\s\S]*?Saved/);
    assert.match(nav, /class="count" id="saved-analyses-count">0<\/span>/);
    assert.doesNotMatch(pageText, /Refresh index|Analyze project|id="refresh"|id="analyze-project"/);
    assert.equal((await fetch(`${base}${path}`, { method: 'HEAD' })).status, 200);
  }

  assert.equal((await post('/api/projects', { path: setup.root })).status, 409);
  const keepfitRoot = join(setup.directory, 'keepfit');
  await mkdir(keepfitRoot);
  const duplicateName = await post('/api/projects', {
    path: keepfitRoot,
    name: '  DEMO PROJECT  ',
  });
  assert.equal(duplicateName.status, 409);
  assert.match((await duplicateName.json()).error, /project with this name/);
  assert.equal((await store.list()).length, 1);
  const view = await (await fetch(`${base}/api/projects/${project.id}`)).json();
  assert.equal(Object.hasOwn(view, 'review'), false);
  assert.equal(Object.hasOwn(view, 'directoryReview'), false);
  assert.equal(Object.hasOwn(view.architectures[0], 'review'), false);
  assert.equal(view.directorySourceComparison.available, true);
  assert.equal(view.architectures[0].sourceComparison.available, true);
  assert.equal(view.codeScan.directories[0].path, 'src');
  assert.equal(view.codeScan.directories[0].files[0].symbols[0].name, 'main');
  assert.equal(view.architectures[0].nodes[0].title, 'CLI');
  assert.match(
    (await (await fetch(`${base}/api/projects/${project.id}/source?path=src%2Fmain.ts`)).json())
      .content,
    /function main/,
  );
  assert.equal(
    (await fetch(`${base}/api/projects/${project.id}/source?path=..%2Foutside`)).status,
    404,
  );
  assert.equal((await fetch(`${base}/api/projects/missing`)).status, 404);
  assert.equal((await post(`/api/projects/${project.id}/flows`, { feature: '' })).status, 400);

  for (const question of [null, 42, 'a'.repeat(4001)])
    assert.equal((await post(architectureUrl, { question })).status, 400);

  assert.equal((await fetch(base + architectureUrl)).status, 405);
  assert.equal(
    (
      await post(
        architectureUrl,
        { question: 'How does the CLI work?' },
        { Origin: 'https://untrusted.example' },
      )
    ).status,
    403,
  );
  const diagramJob = await post(architectureUrl, { question: 'How does the CLI work?' });
  assert.equal(diagramJob.status, 202);
  assert.equal((await diagramJob.json()).kind, 'architecture');
  await waitFor(
    // Wait for the requested focused diagram to finish before reading its route.
    async () => (await readFixtureJob(store, project.id)).status === 'completed',
  );
  const diagrams = (await (await fetch(`${base}/api/projects/${project.id}`)).json()).architectures;
  assert.equal(diagrams.length, 2);
  assert.equal(diagrams[0].requestedQuestion, null);
  assert.equal(diagrams[1].requestedQuestion, 'How does the CLI work?');
  assert.equal(
    (await fetch(`${base}/projects/${project.id}/architecture/${diagrams[1].id}`)).status,
    200,
  );
  const deletionUrl = `/api/projects/${project.id}/architecture/${diagrams[1].id}/nodes/cli/delete`;
  assert.equal((await fetch(`${base}${deletionUrl}`)).status, 405);
  assert.equal((await post(deletionUrl, {}, { Origin: 'https://untrusted.example' })).status, 403);
  assert.equal((await fetch(`${base}${deletionUrl}`, { method: 'POST' })).status, 415);
  assert.equal(
    (await post(`/api/projects/${project.id}/architecture/missing/nodes/cli/delete`, {})).status,
    404,
  );
  const deletion = await post(deletionUrl, {});
  assert.equal(deletion.status, 200);
  assert.deepEqual(await deletion.json(), { deletedNodeId: 'cli', deletedConnections: 0 });
  const edited = await (await fetch(`${base}/api/projects/${project.id}`)).json();
  assert.deepEqual(edited.architectures[1].nodes, []);
  assert.deepEqual(edited.architectures[1].edges, []);
  assert.equal(edited.architectures[0].nodes.length, 1);
  assert.equal((await fetch(`${base}/api/projects`, { method: 'DELETE' })).status, 405);
  assert.equal((await fetch(`${base}/unknown`)).status, 404);
  const sequencesUrl = `/api/projects/${project.id}/sequences`;
  assert.equal((await fetch(`${base}${sequencesUrl}`)).status, 405);
  assert.equal((await fetch(`${base}${sequencesUrl}`, { method: 'POST' })).status, 415);
  assert.equal((await post(sequencesUrl, { question: 'Run main' }, { Origin: 'https://untrusted.example' })).status, 403);
  for (const question of [undefined, null, '', '  ', 7, 'x'.repeat(4001)])
    assert.equal((await post(sequencesUrl, { question })).status, 400);
  const sequenceResponse = await post(sequencesUrl, { question: '  Diagram main()  ' });
  assert.equal(sequenceResponse.status, 202);
  assert.equal((await sequenceResponse.json()).kind, 'sequence');
  await waitFor(
    // Wait for the sequence result to be persisted through the HTTP API.
    () => !store.analysisJobs.isRunning,
  );
  const sequenceView = await (await fetch(`${base}/api/projects/${project.id}`)).json();
  assert.equal(sequenceView.sequences[0].requestedQuestion, 'Diagram main()');
  assert.equal(sequenceView.job.resultId, sequenceView.sequences[0].id);
  assert.equal((await fetch(`${base}/projects/${project.id}/sequences/${sequenceView.job.resultId}`)).status, 200);
  assert.match(await (await fetch(`${base}/sequence-diagram.js`)).text(), /renderSequenceDiagram/);

  const nounsUrl = `/api/projects/${project.id}/nouns`;
  assert.equal((await fetch(`${base}${nounsUrl}`)).status, 405);
  assert.equal((await fetch(`${base}${nounsUrl}`, { method: 'HEAD' })).status, 405);
  assert.equal((await fetch(`${base}${nounsUrl}`, { method: 'POST' })).status, 415);
  assert.equal((await post(nounsUrl, {}, { Origin: 'https://untrusted.example' })).status, 403);
  for (const scope of [null, 42, [], {}, 'a'.repeat(4001)])
    assert.equal((await post(nounsUrl, { scope })).status, 400);
  for (const body of [{}, { scope: 'src/' }, { scope: '   ' }]) {
    const response = await post(nounsUrl, body);
    assert.equal(response.status, 202);
    assert.equal((await response.json()).kind, 'nouns');
    await waitFor(
      // Wait for each HTTP-requested result before starting the next scope.
      () => !store.analysisJobs.isRunning,
    );
  }
  const nounsView = await (await fetch(`${base}/api/projects/${project.id}`)).json();
  assert.equal(nounsView.nounAnalyses.length, 3);
  assert.equal(nounsView.nounAnalyses[1].requestedScope, 'src/');
  assert.equal(nounsView.nounAnalyses[2].requestedScope, null);
  assert.equal(nounsView.job.resultId, nounsView.nounAnalyses[2].id);
  assert.equal((await fetch(`${base}/projects/${project.id}/nouns/${nounsView.job.resultId}`)).status, 200);
  assert.equal(nounsView.architectures.length, 2);
  const renameUrl = `/api/projects/${project.id}/rename`;
  assert.equal((await fetch(`${base}${renameUrl}`)).status, 405);
  assert.equal((await fetch(`${base}${renameUrl}`, { method: 'HEAD' })).status, 405);
  assert.equal((await fetch(`${base}${renameUrl}`, { method: 'POST' })).status, 415);
  assert.equal((await post(renameUrl, { name: 'New name' }, {
    Origin: 'https://untrusted.example',
  })).status, 403);
  assert.equal((await post('/api/projects/missing/rename', { name: 'New name' })).status, 404);
  for (const name of [null, 42, [], {}, '', '  ', 'a'.repeat(101)])
    assert.equal((await post(renameUrl, { name })).status, 400);
  assert.equal((await post(renameUrl, {})).status, 400);
  const second = await store.add({ path: keepfitRoot, name: 'Keepfit' });
  const duplicateRename = await post(renameUrl, { name: '  KEEPFit  ' });
  assert.equal(duplicateRename.status, 409);
  assert.match((await duplicateRename.json()).error, /project with this name/);
  const renameResponse = await post(renameUrl, { name: '  Renamed project  ' });
  assert.equal(renameResponse.status, 200);
  const renamed = await renameResponse.json();
  assert.equal(renamed.name, 'Renamed project');
  assert.equal(renamed.id, project.id);
  assert.equal(renamed.root, project.root);
  const renamedView = await (await fetch(`${base}/api/projects/${project.id}`)).json();
  assert.equal(renamedView.name, 'Renamed project');
  assert.deepEqual(renamedView.nounAnalyses, nounsView.nounAnalyses);
  const registry = await (await fetch(`${base}/api/projects`)).json();
  assert.equal(registry.projects[0].name, 'Renamed project');
  await store.deleteProject(second.id);
  const projectDeletionUrl = `/api/projects/${project.id}/delete`;
  assert.equal((await fetch(`${base}${projectDeletionUrl}`)).status, 405);
  assert.equal((await fetch(`${base}${projectDeletionUrl}`, { method: 'HEAD' })).status, 405);
  assert.equal((await post(projectDeletionUrl, {}, { Origin: 'https://untrusted.example' })).status, 403);
  assert.equal((await fetch(`${base}${projectDeletionUrl}`, { method: 'POST' })).status, 415);
  assert.equal((await post('/api/projects/missing/delete', {})).status, 404);
  const projectDeletion = await post(projectDeletionUrl, {});
  assert.equal(projectDeletion.status, 200);
  assert.deepEqual(await projectDeletion.json(), { deletedProjectId: project.id });
  assert.equal((await fetch(`${base}/api/projects/${project.id}`)).status, 404);
  assert.deepEqual((await (await fetch(`${base}/api/projects`)).json()).projects, []);
  await readFile(join(setup.root, 'src/main.ts'));
});
