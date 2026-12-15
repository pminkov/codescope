import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { getProjectTabCounts } from '../public/analysis-types.js';
import { getClassDiagram } from '../public/views/classes.js';
import { buildClassCatalog } from '../src/class-catalog.mjs';
import { CodeScanner } from '../src/code-scan.mjs';
import { indexProject } from '../src/project-index.mjs';
import { ProjectStore } from '../src/storage.mjs';
import { requireValue } from './test-assertions.mjs';

// Link the same cached syntax facts as the indexer without touching a working directory.
function scanExamples(sources: Record<string, string>) {
  const scanner = new CodeScanner();
  const files = Object.entries(sources).flatMap(
    // Keep modules with class declarations, constructor helpers or startup code.
    ([path, source]) => {
      const { classFacts, language, status } = scanner.scanFile(path, source);
      assert.equal(status, 'complete', path);
      return classFacts ? [{ ...classFacts, path, language }] : [];
    },
  );

  return buildClassCatalog(files, 0);
}

// Verify that class-specific extraction is distinct from broader Code Scan type outlines.
test('real class declarations, inheritance and fields use the language grammar', () => {
  const EXAMPLES = {
    'app.ts': [
      'abstract class Base {} class Store {} interface Config {} enum Level { Debug }',
      'class App extends Base { constructor(readonly store: Store) { super(); } }',
    ],
    'app.js': [
      'class Base {} const Store = class {};',
      'class App extends Base { cache = new Store(); }',
    ],
    'app.py': [
      'class Base: pass', 'class Store: pass', 'class App(Base):',
      ' def init(self): self.s = Store()',
    ],
    'app.swift': [
      'class Base {}', 'class Store {}', 'class App: Base { let s = Store() }',
      'struct Other {}', 'extension App {}',
    ],
    'App.java': [
      'class Base {} class Store {} interface Config {}',
      'class App extends Base { Store s = new Store(); }',
    ],
    'App.cs': [
      'class Base {} class Store {} struct Config {}',
      'class App: Base { Store s = new Store(); }',
    ],
    'app.cpp': [
      'class Base {}; class Store {}; struct Config {}; class Forward;',
      'class App: public Base { Store s; };',
    ],
    'app.rb': [
      'class Base', 'end', 'class Store', 'end', 'class App < Base',
      ' def init', '  @s = Store.new', ' end', 'end',
    ],
    'app.kt': [
      'class Base {}', 'class Store {}', 'interface Config {}',
      'class App(val s: Store): Base() {}',
    ],
    'app.php': [
      '<?php class Base {} class Store {}',
      'class App extends Base { function init() { $this->s = new Store(); } }',
    ],
  };
  for (const [path, lines] of Object.entries(EXAMPLES)) {
    const { classes, relationships } = scanExamples({ [path]: lines.join('\n') });
    assert.deepEqual(classes.map(
      // Require all three classes and exclude non-class types and forward declarations.
      (entry) => entry.name,
    ), ['Base', 'Store', 'App'], path);
    const [base, store, app] = classes;
    assert.deepEqual(relationships.map(
      // Constructors alone provide no evidence of exclusive lifetime ownership.
      ({ from, to, kind }) => [from, to, kind],
    ), [[app.id, base.id, 'inheritance'], [app.id, store.id, 'association']], path);
  }
});

// Duplicate names, module aliases and nested types must remain tied to their declarations.
test('class links resolve local imports, group evidence and ignore ambiguous uses', () => {
  const files = {
    'src/storage.mts': 'export abstract class Service {} export default class Store {}',
    'src/cache.ts': 'export class Cache {}',
    'other/storage.ts': 'export class Service {} export class Store {}',
    'other/unrelated.ts': 'class External {}',
    'src/main.ts': [
      "import Data, { Service as Parent } from './storage.mjs';",
      "import * as S from './cache.js';",
      "import { External } from 'external-library';",
      'export class Client extends Parent {',
      '  cache: S.Cache = new S.Cache();',
      '  handle() {',
      '    class Nested { open() { return new Data(); } }',
      '    new Data(); new Data();',
      '    new Data();',
      '    new External(); new Store(); new Client();',
      '    // class Fake extends Client {}',
      '    return "new Parent()";',
      '  }',
      '}',
    ].join('\n'),
  };
  const { classes, relationships } = scanExamples(files);
  assert.equal(classes.length, 8);
  const [base, store, cache, , , , client, nested] = classes;
  assert.equal(nested.name, 'Client.Nested');
  assert.equal(nested.sources[0].line, 7);
  assert.deepEqual(relationships.map(
    // Match each reference to the right owner and preserve exact source lines.
    ({ from, to, kind, sources }) => [
      from, to, kind,
      // Repeated uses on the same line share a single source link.
      sources.map((source) => source.line),
    ],
  ), [
    [client.id, base.id, 'inheritance', [4]],
    [client.id, cache.id, 'association', [5]],
    [client.id, store.id, 'dependency', [8, 9]],
    [nested.id, store.id, 'dependency', [7]],
  ]);

  const shifted = scanExamples({ ...files, 'src/main.ts': '\n' + files['src/main.ts'] });
  assert.equal(shifted.classes[6].id, client.id);
  assert.equal(shifted.relationships[0].id, relationships[0].id);
  assert.equal(shifted.relationships[0].sources[0].line, 5);
});

// Mirror the indexer's incoming factory call and both kinds of outgoing dependency.
test('class graphs follow constructor helpers and calls on module instances', () => {
  const { classes, relationships } = scanExamples({
    'src/worker.mts': [
      "import { indexProject as scan } from './index.mjs';",
      'class Worker { run() { return scan(); } }',
    ].join('\n'),
    'src/index.mts': [
      "import { Scanner } from './scanner.mjs';",
      'const scanner = new Scanner();',
      'class DirectoryScan { run() {} }',
      'async function scanDirectory() {',
      '  return new DirectoryScan().run();',
      '}',
      'export async function indexProject() {',
      '  return new ProjectIndexer().run();',
      '}',
      'class ProjectIndexer {',
      '  async run() {',
      '    await scanDirectory();',
      '    scanner.scanFile();',
      '    scanner.scanFile();',
      '  }',
      '}',
    ].join('\n'),
    'src/scanner.mts': 'export class Scanner { scanFile() {} }',
    'other/scanner.mts': 'export class Scanner {}',
  });
  const [worker, directory, indexer, scanner] = classes;
  assert.equal(classes.length, 5);
  assert.deepEqual(relationships.map(
    // The helper and instance names never create extra class nodes.
    ({ from, to, kind }) => [from, to, kind],
  ), [
    [worker.id, indexer.id, 'dependency'],
    [indexer.id, directory.id, 'dependency'],
    [indexer.id, scanner.id, 'dependency'],
  ]);
  assert.deepEqual(relationships[0].sources, [
    { path: 'src/worker.mts', line: 2, symbol: 'scan' },
    { path: 'src/index.mts', line: 8, symbol: 'ProjectIndexer' },
  ]);
  assert.match(relationships[0].description, /scan\(\).*creates ProjectIndexer/);
  assert.match(relationships[1].description, /scanDirectory\(\).*creates DirectoryScan/);
  assert.match(relationships[2].description, /scanner\.scanFile\(\).*instance of Scanner/);
  assert.deepEqual(relationships[2].sources.map(
    // Both calls use the same constructor, which needs only one citation.
    (source) => source.line,
  ), [13, 2, 14]);
});

// Support imports from modules that define only functions and instances.
test('module dependencies require a resolved constructor and an unshadowed call', () => {
  const files = {
    'lib.js': 'export class Store {} export class Reader {}',
    'helpers.js': [
      "import { Store, Reader } from './lib.js';",
      'export const open = () => new Store();',
      'export const reader = new Reader();',
      'export function unrelated() { new Store(); return 1; }',
      'export function hidden(Store) { return new Store(); }',
      'export function nested() { return () => new Store(); }',
      'function privateHelper() { return new Store(); }',
    ].join('\n'),
    'client.ts': [
      "import * as tools from './helpers.js';",
      "import { open, reader, privateHelper } from './helpers.js';",
      "import { open as external } from 'other';",
      'class Client { use() { tools.open(); reader.read(); } }',
      'class Other {',
      '  local(open: Function) { open(); }',
      '  scoped() { const { reader } = this; reader.read(); }',
      '  loop() { for (const reader of items) reader.read(); }',
      '  catchError() { try {} catch (reader) { reader.read(); } }',
      '  callback() { items.map(tools => tools.open()); }',
      '  unrelated() { tools.unrelated(); tools.nested(); tools.hidden(); }',
      '  missing() { external(); privateHelper(); }',
      '}',
    ].join('\n'),
  };
  const { classes, relationships } = scanExamples(files);
  const [store, reader, client] = classes;
  assert.deepEqual(relationships.map(
    // Only the explicit, in-scope calls belong to the class graph.
    ({ from, to }) => [from, to],
  ), [[client.id, store.id], [client.id, reader.id]]);
  const scoped = scanExamples({ 'client.ts': files['client.ts'], 'lib.js': files['lib.js'] });
  assert.deepEqual(scoped.relationships, []);
});

// A child process starts at a module, whose top-level code identifies the worker class.
test('class graphs follow Node forks to the class started by the worker module', () => {
  const { classes, relationships } = scanExamples({
    'src/project-scanner.mts': [
      "import { fork, type ChildProcess } from 'node:child_process';",
      'class ProjectScanner {',
      '  connect() {',
      "    return fork(new URL('./scan-worker.mjs', import.meta.url), [], {});",
      '  }',
      '}',
    ].join('\n'),
    'src/scan-worker.mts': [
      'class Other {}',
      'const service = new Other();',
      'class ScanWorker { start() {} }',
      'new ScanWorker().start();',
    ].join('\n'),
    'unrelated/scan-worker.mts': 'class ScanWorker {} new ScanWorker().start();',
  });
  const [scanner, , worker] = classes;
  assert.equal(relationships.length, 1);
  const [edge] = relationships;
  assert.equal(edge.from, scanner.id);
  assert.equal(edge.to, worker.id);
  assert.equal(edge.kind, 'dependency');
  assert.match(edge.description, /ProjectScanner.*ScanWorker.*child process/);
  assert.deepEqual(edge.sources, [
    { path: 'src/project-scanner.mts', line: 4, symbol: 'fork' },
    { path: 'src/scan-worker.mts', line: 4, symbol: 'ScanWorker' },
  ]);
});

// Only unshadowed Node calls and a clear in-scope startup identify a worker.
test('fork dependencies resolve aliases and skip unrelated or ambiguous launches', () => {
  const files = {
    'src/client.js': [
      "import { fork as launch } from 'child_process';",
      "import * as cp from 'node:child_process';",
      "import { fork } from './unrelated.js';",
      'class Client {',
      "  start() { launch(new URL('./entry.js', import.meta.url)); }",
      "  retry() { cp.fork(new URL('./entry.js', import.meta.url)); }",
      '}',
      'class Other {',
      "  unrelated() { fork(new URL('./entry.js', import.meta.url)); }",
      "  local(launch) { launch(new URL('./entry.js', import.meta.url)); }",
      "  custom(URL) { cp.fork(new URL('./entry.js', import.meta.url)); }",
      '  dynamic(path) { launch(new URL(path, import.meta.url)); }',
      "  differentBase(base) { launch(new URL('./entry.js', base)); }",
      "  ambiguous() { launch(new URL('./many.js', import.meta.url)); }",
      "  partial() { launch(new URL('./partial.js', import.meta.url)); }",
      "  unused() { launch(new URL('./unused.js', import.meta.url)); }",
      '}',
    ].join('\n'),
    'src/entry.js': "import { Task as Main } from './task.js'; new Main().run();",
    'src/task.js': 'export class Task {}',
    'src/many.js': 'class A {} class B {} new A().run(); new B().run();',
    'src/partial.js': 'class Local {} new Unknown().run(); new Local().run();',
    'src/unused.js': 'class Idle {} function later() { new Idle().start(); }',
    'src/custom.js': [
      "import { fork } from 'node:child_process';",
      'const URL = customURLType();',
      "class Custom { run() { fork(new URL('./entry.js', import.meta.url)); } }",
    ].join('\n'),
  };
  const { classes, relationships } = scanExamples(files);
  assert.equal(relationships.length, 1);
  assert.equal(relationships[0].from, classes[0].id);
  assert.equal(relationships[0].to, classes[2].id);
  assert.deepEqual(relationships[0].sources.map(
    // Repeated launches share one startup citation.
    (source) => source.symbol,
  ), ['launch', 'Main', 'cp.fork']);
  const scoped = scanExamples({
    'src/client.js': files['src/client.js'],
    'src/task.js': files['src/task.js'],
  });
  assert.deepEqual(scoped.relationships, []);
});

// Resolve Python relative imports without binding repeated names from other packages.
test('class imports stay within their package and language', () => {
  const { classes, relationships } = scanExamples({
    'package/base.py': 'class Base: pass',
    'other/base.py': 'class Base: pass',
    'main.ts': 'class Base {} class Service {}',
    'package/main.py': [
      'from .base import Base as Parent',
      'import other.base as second',
      'class Child(Parent):',
      ' def use(self): return Service()',
      ' def make(self): return second.Base()',
    ].join('\n'),
  });
  assert.equal(relationships.length, 2);
  assert.equal(relationships[0].from, classes[4].id);
  assert.equal(relationships[0].to, classes[0].id);
  assert.equal(relationships[1].to, classes[1].id);
  assert.equal(relationships[1].kind, 'dependency');
});

// Preserve physical lines across component templates and multiline inheritance clauses.
test('component scripts cite the actual reference line and exclude markup', () => {
  for (const path of ['View.vue', 'View.svelte']) {
    const { classes, relationships } = scanExamples({
      [path]: [
        '<div>class Fake {}</div>',
        '<script lang="ts">',
        'class Base {}',
        'class Child extends',
        '  /* parent */ Base {}',
        '</script>',
      ].join('\n'),
    });
    assert.equal(classes.length, 2);
    assert.equal(classes[1].sources[0].line, 4);
    assert.equal(relationships[0].sources[0].line, 5);
  }
});

// Run both graph types from scratch, including multiple analyses of a single subtree.
test('saved graphs scope parsing, assistant inputs and freshness independently', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'codescope-class-scan-'));
  const root = join(directory, 'project');
  const dataDirectory = join(directory, 'data');
  const scope = 'src/payments & api';
  let calls = 0;
  let store = new ProjectStore({
    dataDirectory,

    // Derive annotations solely from the IDs provided in the scoped prompt.
    async run({ root: snapshot, prompt }) {
      calls++;
      assert.doesNotMatch(prompt, /Outsider|ignored.ts|payments & api-old|Saved analysis context/);
      assert.ok(prompt.includes(scope));
      const files = await readdir(snapshot, { recursive: true });
      assert.ok(files.includes(scope + '/nested/worker.ts'));
      assert.ok(!files.includes('outside.ts'));
      assert.ok(!files.includes(scope + '/ignored.ts'));
      const classes: { id: string; description: string }[] = [];
      const relationships: typeof classes = [];
      for (const line of prompt.split('\n')) {
        if (!line.startsWith('["c-') && !line.startsWith('["r-')) continue;
        const [id] = JSON.parse(line);
        const entries = id.startsWith('c-') ? classes : relationships;
        entries.unshift({ id, description: `Explanation of ${id}.` });
      }
      return { classes, relationships };
    },
  });
  // Release the worker and remove only this test's fixtures.
  t.after(async () => {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  });
  await mkdir(join(root, scope, 'nested'), { recursive: true });
  await mkdir(join(root, scope + '-old'));
  await writeFile(join(root, 'outside.ts'), 'class Outsider {}');
  await writeFile(join(root, scope + '-old', 'old.ts'), 'class Old {}');
  await writeFile(join(root, scope, 'base.ts'), 'export class Base {}');
  await writeFile(join(root, scope, 'nested', 'worker.ts'), [
    "import { Base } from '../base';",
    'class Worker extends Base { outside = new Outsider(); }',
  ].join('\n'));
  await writeFile(join(root, '.codescopeignore'), 'ignored.ts');
  await writeFile(join(root, scope, 'ignored.ts'), 'class Ignored {}');
  const project = await store.add({ path: root });
  const view = await store.view(project.id);
  assert.equal(getProjectTabCounts(view).all, undefined);
  assert.equal(view.job, null);

  // Wait for persisted analyses so the next scan can start on the same project.
  const runGraph = async (stage: 'class-graph' | 'classes', path?: string) => {
    await store.enqueue(project.id, stage, path);
    const start = Date.now();
    while (store.analysisJobs.isRunning || store.analysisJobs.pendingCount) {
      if (Date.now() - start > 8000) throw new Error('Timed out waiting for graph generation.');
      await delay(20);
    }
    const saved = await store.view(project.id);
    const job = requireValue(saved.job);
    assert.equal(job.status, 'completed', job.message);
    assert.equal(job.feature, path || null);
    if (stage === 'class-graph') assert.ok(!job.assistant);
    return saved;
  };

  const initial = await runGraph('classes', scope);
  assert.deepEqual(initial.classGraphs, []);
  const [annotated] = initial.classAnalyses;
  assert.equal(annotated.classes.length, 2);
  assert.equal(annotated.relationships.length, 1);
  assert.equal(annotated.relationships[0].kind, 'inheritance');
  const paired = await runGraph('class-graph', scope);
  const [local] = paired.classGraphs;
  assert.equal(local.title, scope);
  assert.equal(local.sourceComparison.current, true);
  for (const key of ['classes', 'relationships'] as const) {
    assert.deepEqual(annotated[key], local[key].map(
      // Compare the full catalog including all captured evidence.
      (entry) => ({ ...entry, description: `Explanation of ${entry.id}.` }),
    ));
  }
  for (const graph of [local, annotated]) {
    assert.equal(graph.diagram, undefined);
    for (const entry of graph.classes)
      await store.editClassDiagram(project.id, graph.id, 'pin', entry.id);
  }
  await store.editClassDiagram(
    project.id, local.id, 'remove-relationship', local.relationships[0].id,
  );
  await runGraph('classes', scope);
  const repeated = await runGraph('class-graph', scope);
  assert.equal(calls, 2);
  for (const collection of [repeated.classGraphs, repeated.classAnalyses]) {
    assert.equal(collection.length, 2);
    assert.notEqual(collection[0].id, collection[1].id);
    assert.equal(collection[1].title, scope + ' (2)');
    assert.equal(getClassDiagram(collection[0]).nodes.length, 2);
    assert.equal(collection[1].diagram, undefined);
    assert.equal(getClassDiagram(collection[1]).nodes.length, 0);
  }

  await store.close();
  store = new ProjectStore({ dataDirectory });
  await writeFile(join(root, scope + '-old', 'new.ts'), 'class Sibling {}');
  const reopened = await runGraph('class-graph');
  assert.equal(getProjectTabCounts(reopened).all, 5);
  assert.equal(reopened.classGraphs[2].title, 'Entire codebase');
  assert.equal(reopened.classGraphs[2].classes.length, 5);
  assert.equal(getClassDiagram(reopened.classGraphs[0]).edges.length, 0);
  assert.equal(getClassDiagram(reopened.classAnalyses[0]).edges.length, 1);
  assert.equal(reopened.classGraphs[0].sourceComparison.current, true);
  assert.equal(reopened.classAnalyses[0].sourceComparison.current, true);

  await writeFile(join(root, scope, 'more.ts'), 'class NewWorker extends Worker {}');
  const edited = await store.view(project.id);
  assert.equal(edited.classGraphs[0].sourceComparison.current, false);
  assert.deepEqual(edited.classAnalyses[0].sourceComparison.newFiles, [scope + '/more.ts']);
  assert.equal(edited.classGraphs[0].classes.length, 2);
  assert.equal(edited.classAnalyses[0].classes.length, 2);
});

// Directory selection must never broaden an empty or invalid choice to the entire project.
test('class scan honors empty directories, ignored paths and symlink boundaries', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'codescope-scoped-index-'));
  // Release only the isolated directory tree for this test.
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'empty'));
  await mkdir(join(root, 'private'));
  await writeFile(join(root, '.codescopeignore'), 'private/');
  await writeFile(join(root, 'app.ts'), 'class App {}');
  await symlink(join(root, 'private'), join(root, 'alias'), 'dir');

  const inventory = await indexProject(root, 'Graph');
  assert.equal(inventory.classScan, undefined);
  const index = await indexProject(root, 'Graph', undefined, { classGraphDirectory: 'empty' });
  assert.deepEqual(index.files, {});
  assert.deepEqual(requireValue(index.classScan).classes, []);
  for (const directory of ['missing', 'app.ts', 'private', 'alias']) {
    await assert.rejects(
      indexProject(root, 'Graph', undefined, { classGraphDirectory: directory }),
      /available project directory/,
    );
  }
});
