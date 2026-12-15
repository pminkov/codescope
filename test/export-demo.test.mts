import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import type { BrowserProject } from '../public/browser-types.js';
import { ProjectAnalysisStore } from '../src/project-analysis-store.mjs';
import { ProjectStore } from '../src/storage.mjs';
import { requireValue } from './test-assertions.mjs';

const runNode = promisify(execFile);
const EXPORTER = fileURLToPath(new URL('../scripts/export-demo.mjs', import.meta.url));

// Isolate a saved project and exercise the public CLI with its output inside the scanned root.
async function createExportFixture(t: TestContext) {
  const work = await mkdtemp(join(tmpdir(), 'codescope-export-test-'));
  // Remove only this test's isolated source, storage, and generated site.
  t.after(() => rm(work, { recursive: true, force: true }));
  const root = join(work, 'repo');
  const storage = join(work, 'store');
  const saved = join(storage, 'projects', 'example');
  const site = join(root, 'demo');
  const exportEnv: NodeJS.ProcessEnv = { ...process.env, CODESCOPE_DATA_DIR: storage };
  await mkdir(root);
  await mkdir(saved, { recursive: true });

  // Run the same CLI used to publish the real demo.
  const runExport = (...args: string[]) => runNode(process.execPath, [
    EXPORTER, '--project', 'example', '--out', site, ...args,
  ], { env: exportEnv, encoding: 'utf8' });

  return {
    root, saved, site, storage, registryPath: join(storage, 'projects.json'), runExport, exportEnv,
  };
}

// Exercise the public command against a saved analysis without running a local server.
test('static export selects one project, preserves the registry, and replaces opted-in excerpts',
  async (t) => {
    const { root, saved, site, registryPath, runExport } = await createExportFixture(t);
    await writeFile(join(root, 'README.md'), 'LIVE SOURCE\nPRIVATE\n');
    await writeFile(join(root, '.ignored'), 'HIDDEN FILE');
    const registry = JSON.stringify([
      { id: 'example', root, name: 'Example', job: { status: 'running', feature: 'PRIVATE JOB' } },
      { id: 'other', root, name: 'UNSELECTED PROJECT' },
    ]);
    await writeFile(registryPath, registry);
    await writeFile(join(saved, 'understanding.json'), JSON.stringify({
      nextPrompts: { flows: 'PRIVATE SUGGESTION' },
      directoryAnalysis: {
        summary: 'Example project', sources: [{ citationId: 'readme' }],
      },
      architectures: [{
        id: 'overview', title: 'System', nodes: [], edges: [], notes: [],
        requestedQuestion: 'PRIVATE QUESTION', modificationPrompts: ['PRIVATE REVISION'],
        baseline: { files: {}, analyzedAt: '2026-01-01' },
      }],
      architectureDrills: [{
        id: 'drill', title: 'Components', requestedQuestion: 'PRIVATE DRILL',
        nodes: [{ id: 'app', parentId: null }, { id: 'entry', parentId: 'app' }],
        edges: [],
      }],
      classGraphs: [{
        id: 'local', title: 'src', description: 'Local', scope: 'src', relationships: [],
        classes: [{ id: 'local-app', name: 'App', description: 'Declared in src.', sources: [] }],
      }],
      classAnalyses: [{
        id: 'older', title: 'Services', scope: 'Whole project', description: 'Data access.',
        classes: [
          { id: 'app', name: 'App', description: 'Loads data.', sources: [] },
          { id: 'store', name: 'Store', description: 'Stores data.', sources: [] },
        ],
        relationships: [{
          id: 'load', from: 'app', to: 'store', kind: 'dependency',
          description: 'Reads from the store.', sources: [{ citationId: 'readme' }],
        }],
        diagram: {
          expandedClassIds: ['app', 'store'], hiddenClassIds: [], hiddenRelationshipIds: [],
        },
        builtInPrompt: 'PRIVATE GRAPH PROMPT',
      }],
    }));
    const citations = JSON.stringify({ schemaVersion: 1, citations: {
      readme: { path: 'README.md', line: 2, endLine: 3, symbol: '', excerptStartLine: 2,
        hasMoreAfter: true, lines: ['public one', 'public two'] },
    } });
    await writeFile(join(saved, 'citations.json'), citations);

    await runExport('--source', 'README.md');
    const snapshotPath = join(site, 'project.json');
    const first = await readFile(snapshotPath, 'utf8');
    const { project, citations: publishedCitations } = JSON.parse(first);
    assert.equal(project.directorySourceComparison.available, false);
    assert.equal(project.architectures[0].sourceComparison.available, true);
    assert.equal(project.architectureDrills[0].nodes[1].parentId, 'app');
    assert.equal(project.classGraphs[0].classes[0].id, 'local-app');
    const [graph] = project.classAnalyses;
    assert.equal(graph.classes[1].name, 'Store');
    assert.equal(graph.relationships[0].sources[0].citationId, 'readme');
    assert.deepEqual(graph.diagram.expandedClassIds, ['app', 'store']);
    assert.equal(graph.additions, undefined);
    assert.deepEqual(publishedCitations, {
      readme: { excerptStartLine: 2, hasMoreAfter: true, lines: ['public one', 'public two'] },
    });
    assert.ok(!first.includes(root));
    assert.doesNotMatch(first, /PRIVATE|LIVE SOURCE|UNSELECTED|\.ignored|"(?:job|baseline)":/);
    const indexPath = join(site, 'index.html');
    const html = await readFile(indexPath, 'utf8');
    const MODULE_URL = /src="(\.\/app\.js\?v=[a-f0-9]{16})"/;
    assert.match(html, MODULE_URL);
    assert.match(html, /data-demo>/);
    assert.doesNotMatch(html, /(?:src|href)="\//);
    assert.match(html, /href="#\/new-analysis"/);
    assert.doesNotMatch(html, /id="classes-link"/);
    assert.match(html, /<details id="saved-analyses"/);
    assert.match(html, /<details id="project-picker"/);
    for (const file of ['ui/saved-analyses.js', 'ui/picker.js', 'hierarchy.js']) {
      const menuModule = new URL(`../public/${file}`, import.meta.url);
      assert.equal(await readFile(join(site, file), 'utf8'), await readFile(menuModule, 'utf8'));
    }
    assert.equal(await readFile(registryPath, 'utf8'), registry);
    assert.equal(await readFile(join(saved, 'citations.json'), 'utf8'), citations);

    await assert.rejects(runExport('--source', '.ignored'), /No saved citations/);
    assert.equal(await readFile(snapshotPath, 'utf8'), first);
    await runExport();
    const second = await readFile(snapshotPath, 'utf8');
    assert.deepEqual(JSON.parse(second).citations, {});
    assert.deepEqual(JSON.parse(second).sourceFiles, {});
    assert.doesNotMatch(second, /public one|demo\/index\.html/);
    const refreshedHtml = await readFile(indexPath, 'utf8');
    assert.match(refreshedHtml, MODULE_URL);
    assert.notEqual(requireValue(refreshedHtml.match(MODULE_URL))[1],
      requireValue(html.match(MODULE_URL))[1]);

    await writeFile(join(site, 'keep.txt'), 'keep');
    await assert.rejects(runExport(), /Output contains unrelated files/);
    assert.equal(await readFile(join(site, 'keep.txt'), 'utf8'), 'keep');
    assert.equal(await readFile(snapshotPath, 'utf8'), second);
  });

// Keep project choices, snapshots, and full-source previews consistent across repeat exports.
test('multi-project demo publishes the selected projects and removes stale snapshots', async (t) => {
  const { root, site, storage, registryPath, runExport } = await createExportFixture(t);
  const otherRoot = join(storage, 'other-repo');
  const otherName = 'Other $& </script> project';
  await mkdir(otherRoot);
  await mkdir(join(storage, 'projects', 'other'));
  for (const id of ['example', 'other']) {
    await writeFile(join(storage, 'projects', id, 'understanding.json'), '{}');
  }
  await writeFile(join(root, 'README.md'), 'First project');
  await writeFile(join(otherRoot, 'README.md'), 'Second project');
  await writeFile(registryPath, JSON.stringify([
    { id: 'other', name: otherName, root: otherRoot },
    { id: 'example', name: 'Example', root },
    { id: 'excluded', name: 'Excluded', root },
  ]));

  await runExport('--project', 'other', '--full-source');
  const html = await readFile(join(site, 'index.html'), 'utf8');
  const catalog = html.match(/<script id="demo-projects" type="application\/json">(.*?)<\/script>/);
  assert.deepEqual(JSON.parse(requireValue(catalog)[1]), [
    { id: 'example', name: 'Example' }, { id: 'other', name: otherName },
  ]);
  const snapshots = ['project.json', 'project-other.json'];
  for (const [index, filename] of snapshots.entries()) {
    const { project, sourceFiles } = JSON.parse(await readFile(join(site, filename), 'utf8'));
    assert.equal(project.id, ['example', 'other'][index]);
    const preview = join(site, 'sources', `${sourceFiles['README.md']}.json`);
    assert.equal(JSON.parse(await readFile(preview, 'utf8')).content,
      ['First project', 'Second project'][index]);
  }

  await assert.rejects(runExport('--project', 'missing'), /No saved project/);
  assert.equal(await readFile(join(site, 'index.html'), 'utf8'), html);
  await runExport();
  assert.ok(!(await readdir(site)).includes('project-other.json'));
  assert.ok(!(await readdir(site)).includes('sources'));
});

// Exercise analytics opt-in, validation, and removal through the publishing command.
test('static export embeds Google Analytics only when requested with a valid ID', async (t) => {
  const { root, saved, site, registryPath, runExport, exportEnv } = await createExportFixture(t);
  await writeFile(registryPath, JSON.stringify([{ id: 'example', root, name: 'Example' }]));
  await writeFile(join(saved, 'understanding.json'), '{}');

  const TEST_MEASUREMENT_ID = 'G-TEST000000';
  exportEnv.CODESCOPE_GA_MEASUREMENT_ID = TEST_MEASUREMENT_ID;
  const indexPath = join(site, 'index.html');

  await runExport('--google-analytics');
  const html = await readFile(indexPath, 'utf8');
  const head = requireValue(html.match(/<head>([\s\S]*?)<\/head>/))[1];
  const loader = `https://www.googletagmanager.com/gtag/js?id=${TEST_MEASUREMENT_ID}`;
  assert.ok(head.includes(`src="${loader}"`));
  assert.ok(head.includes(`gtag('config', '${TEST_MEASUREMENT_ID}')`));
  const snapshot = await readFile(join(site, 'project.json'), 'utf8');
  assert.ok(!snapshot.includes(TEST_MEASUREMENT_ID));

  delete exportEnv.CODESCOPE_GA_MEASUREMENT_ID;
  await assert.rejects(runExport('--google-analytics'), /CODESCOPE_GA_MEASUREMENT_ID/);
  exportEnv.CODESCOPE_GA_MEASUREMENT_ID = 'G-INVALID"';
  await assert.rejects(runExport('--google-analytics'), /CODESCOPE_GA_MEASUREMENT_ID/);
  assert.equal(await readFile(indexPath, 'utf8'), html);

  exportEnv.CODESCOPE_GA_MEASUREMENT_ID = TEST_MEASUREMENT_ID;
  await runExport();
  assert.doesNotMatch(await readFile(indexPath, 'utf8'), /googletagmanager\.com|\bgtag\(/);
});

// Only opted-in files may expose saved excerpts, even when several versions cite the same line.
test('static export keeps captured versions separate and honors source selection', async (t) => {
  const { root, saved, site, registryPath, runExport } = await createExportFixture(t);
  const path = 'store.ts';
  await writeFile(join(root, path), 'current file\n');
  await writeFile(registryPath, JSON.stringify([{ id: 'example', root, name: 'Example' }]));
  const summary = { summary: 'Example', sources: [{ citationId: 'first' }] };
  const graph = { id: 'overview', title: 'System', sources: [{ citationId: 'second' }] };
  await writeFile(join(saved, 'understanding.json'), JSON.stringify({
    schemaVersion: 2, directoryAnalysis: summary, architectures: [graph],
  }));
  const metadata = { path, line: 2, symbol: '', excerptStartLine: 1 };
  const method = { className: 'Store', name: 'load' };
  await writeFile(join(saved, 'citations.json'), JSON.stringify({ citations: {
    first: { ...metadata, lines: ['first context', 'first target'], method },
    second: { ...metadata, lines: ['second context', 'second target'] },
  } }));
  // Read the same exported snapshot the static browser loads.
  const snapshot = async () => JSON.parse(await readFile(join(site, 'project.json'), 'utf8'));
  await runExport();
  assert.deepEqual((await snapshot()).citations, {});
  for (const args of [['--source', path], ['--full-source']]) {
    await runExport(...args);
    const output = await snapshot();
    assert.deepEqual(output.citations.first.lines, ['first context', 'first target']);
    assert.deepEqual(output.citations.first.method, method);
    assert.deepEqual(output.citations.second.lines, ['second context', 'second target']);
    assert.equal(output.project.descriptionSources[0].citationId, 'first');
    assert.equal(output.project.architectures[0].sources[0].citationId, 'second');
  }
  await writeFile(join(root, '.codescopeignore'), path);
  await runExport('--full-source');
  assert.deepEqual((await snapshot()).citations, {});
});

// Full previews use the scanner's exact text and disappear when a later export omits them.
test('full-source export links uncited symbols to complete files and respects preview exclusions',
  async (t) => {
    const { root, saved, site, registryPath, runExport } = await createExportFixture(t);
    await writeFile(registryPath, JSON.stringify([{ id: 'example', root, name: 'Example' }]));
    await writeFile(join(saved, 'understanding.json'), '{}');
    await mkdir(join(root, 'src'));
    const path = 'src/example #1.js';
    const content = '// Example\r\nclass Store {\r\n  load() { return "café <&>"; }\r\n}\r\n';
    await writeFile(join(root, path), content);
    await writeFile(join(root, 'README.md'), 'Read me\n');
    await writeFile(join(root, '.codescopeignore'), 'excluded.js\n');
    await writeFile(join(root, 'excluded.js'), 'ignored');
    await writeFile(join(root, 'credentials.js'), 'sensitive');
    await writeFile(join(root, 'binary.js'), 'a\0b');
    await writeFile(join(root, 'large.js'), Buffer.alloc(1024 * 1024 + 1, 32));
    await symlink(join(root, 'excluded.js'), join(root, 'linked.js'));

    await runExport('--full-source');
    for (const module of [
      'code-scan.js', 'views/code-scan.js', 'views/scan-languages.js', 'ui/blueprint.js',
    ]) {
      const served = new URL(`../public/${module}`, import.meta.url);
      assert.equal(await readFile(join(site, module), 'utf8'), await readFile(served, 'utf8'));
    }
    const snapshotPath = join(site, 'project.json');
    const snapshotText = await readFile(snapshotPath, 'utf8');
    const { project, sourceFiles }: { project: BrowserProject; sourceFiles: Record<string, string> }
      = JSON.parse(snapshotText);
    assert.deepEqual(Object.keys(sourceFiles).sort(), ['README.md', path]);
    assert.doesNotMatch(snapshotText, /café/);
    const sources = join(site, 'sources');
    const hash = sourceFiles[path];
    assert.match(hash, /^[a-f0-9]{64}$/);
    const preview = JSON.parse(await readFile(join(sources, `${hash}.json`), 'utf8'));
    assert.equal(preview.content, content);
    const directory = requireValue(project.codeScan?.directories.find(
      // Select the directory containing the nested declaration.
      (entry) => entry.path === 'src',
    ));
    const [method] = directory.files[0].symbols[0].children;
    assert.equal(method.name, 'load');
    assert.match(preview.content.split('\n')[method.line - 1], /load\(\)/);

    const unrelated = join(sources, `${'0'.repeat(64)}.json`);
    await writeFile(unrelated, 'keep');
    await assert.rejects(runExport(), /Output contains unrelated files/);
    assert.equal(await readFile(unrelated, 'utf8'), 'keep');
    await rm(unrelated);

    await writeFile(join(root, path), '\n' + content);
    await runExport('--full-source');
    const refreshed = JSON.parse(await readFile(snapshotPath, 'utf8'));
    assert.notEqual(refreshed.sourceFiles[path], hash);
    assert.ok(!(await readdir(sources)).includes(`${hash}.json`));
    await runExport();
    assert.deepEqual(JSON.parse(await readFile(snapshotPath, 'utf8')).sourceFiles, {});
    assert.ok(!(await readdir(site)).includes('sources'));
  });

// Persist the migration through the app while keeping static exports read-only.
test('opening a legacy project saves its migration once and static exports leave it alone', async (t) => {
  const { root, saved, site, storage, registryPath, runExport } = await createExportFixture(t);
  const project = { id: 'example', name: 'Legacy', root };
  const graph = { id: 'overview', title: 'Original diagram', nodes: [], edges: [] };
  const analysisPath = join(saved, 'understanding.json');
  const registry = JSON.stringify([project]);
  const updatedAt = '2026-01-01T00:00:00.000Z';
  const nextPrompts = { flows: 'Trace the entry point.' };
  const analyses = JSON.stringify({ architectures: [graph], updatedAt, nextPrompts });
  await writeFile(registryPath, registry);
  await writeFile(analysisPath, analyses);

  const store = new ProjectStore({ dataDirectory: storage });
  // Drain pending writes before removing the temporary project.
  t.after(() => store.close());
  await store.list();
  assert.equal(await readFile(analysisPath, 'utf8'), analyses);
  await runExport();
  const legacyExport = JSON.parse(await readFile(join(site, 'project.json'), 'utf8'));
  assert.equal(legacyExport.project.architectures[0].title, graph.title);
  assert.equal(await readFile(registryPath, 'utf8'), registry);
  assert.equal(await readFile(analysisPath, 'utf8'), analyses);

  const saveUnderstanding = t.mock.method(ProjectAnalysisStore.prototype, 'saveUnderstanding');
  const [first, second] = await Promise.all([store.view(project.id), store.view(project.id)]);
  assert.equal(first.architectures[0].title, graph.title);
  assert.equal(second.architectures[0].title, graph.title);
  const migrated = await readFile(analysisPath, 'utf8');
  const migratedData = JSON.parse(migrated);
  assert.deepEqual(migratedData, { schemaVersion: 3, updatedAt, architectures: [graph] });
  assert.deepEqual(Object.keys(migratedData), ['schemaVersion', 'updatedAt', 'architectures']);
  await store.view(project.id);
  assert.equal(saveUnderstanding.mock.callCount(), 1);
  assert.equal(await readFile(registryPath, 'utf8'), registry);

  await store.renameProject(project.id, 'Renamed');
  assert.equal(JSON.parse(await readFile(registryPath, 'utf8')).schemaVersion, 1);
  assert.equal(await readFile(analysisPath, 'utf8'), migrated);
  await store.changeAnalysis(project.id, 'architecture', graph.id, 'duplicate', undefined);
  const savedEdit = await readFile(analysisPath, 'utf8');
  const updated = JSON.parse(savedEdit);
  assert.deepEqual(Object.keys(updated).slice(0, 2), ['schemaVersion', 'updatedAt']);
  assert.equal(updated.schemaVersion, 3);
  assert.ok(Number.isFinite(Date.parse(updated.updatedAt)));
  assert.equal(Object.hasOwn(updated, 'nextPrompts'), false);
  assert.deepEqual(updated.architectures[0], graph);
  await runExport();
  const exported = JSON.parse(await readFile(join(site, 'project.json'), 'utf8'));
  assert.equal(exported.project.name, 'Renamed');
  assert.equal(exported.project.architectures.length, 2);
  assert.equal(await readFile(analysisPath, 'utf8'), savedEdit);

  const broken = JSON.stringify({
    schemaVersion: 1, architectures: [{ ...graph, sources: [{ citationId: 'missing' }] }],
  });
  await writeFile(analysisPath, broken);
  await assert.rejects(store.view(project.id), /Missing saved citation missing/);
  assert.equal(await readFile(analysisPath, 'utf8'), broken);
  assert.equal(saveUnderstanding.mock.callCount(), 2);

  const liveCitation = JSON.stringify({
    ...updated, schemaVersion: 2,
    architectures: [{ ...graph, sources: [{ path: 'README.md', line: 1 }] }],
  });
  await writeFile(analysisPath, liveCitation);
  await assert.rejects(store.view(project.id), /must reference an excerpt by citationId/);
  await assert.rejects(runExport(), /must reference an excerpt by citationId/);
  assert.equal(await readFile(analysisPath, 'utf8'), liveCitation);

  const future = JSON.stringify({ ...updated, schemaVersion: 4 });
  await writeFile(analysisPath, future);
  await assert.rejects(store.view(project.id), /Unsupported schema version 4/);
  await assert.rejects(
    store.changeAnalysis(project.id, 'architecture', graph.id, 'delete', undefined),
    /Unsupported schema version 4/);
  await assert.rejects(runExport(), /Unsupported schema version 4/);
  assert.equal(await readFile(analysisPath, 'utf8'), future);
});
