import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { getAnalysisEntries } from '../public/analysis-list.js';
import { getProjectTabCounts } from '../public/analysis-types.js';
import { getJobAnalysisTargets } from '../public/job-progress.js';
import { renderNewAnalysisFormContent } from '../public/ui/new-analysis.js';
import {
  getDiskLayoutPath, renderDiskLayoutPathDetails, renderDiskLayoutView,
} from '../public/views/disk-layout.js';
import { selectedAskContext } from '../src/ask.mjs';
import { createApp } from '../src/server.mjs';
import type { ViewActions } from '../public/browser-types.js';
import type { GeneratedAnalysis } from '../shared/analysis.js';
import type { ProjectView } from '../shared/project.js';
import type { AssistantRunOptions } from '../src/runner.mjs';
import { SCHEMAS, validateSchema } from '../src/schemas.mjs';
import { ProjectStore } from '../src/storage.mjs';

const QUERY = 'Show report writes, grouped by pipeline stage';
const LOCAL_ROOT = 'out/report  exports';
const S3_ROOT = 's3://{reportsBucket}/v1';
const REPORT_PATH = 'latest/{date}/report<&>.json';
const WRITER = [
  "import { writeFile } from 'node:fs/promises';",
  'export function writeLocal(report) {',
  `  return writeFile('${LOCAL_ROOT}/today.json', report);`,
  '}',
  'export function publish(s3, reportsBucket, date, report) {',
  '  const key = `v1/latest/${date}/report<&>.json`;',
  '  s3.putObject({ Bucket: reportsBucket, Key: key, Body: report });',
  "  return s3.putObject({ Bucket: reportsBucket, Key: 'v1/latest', Body: date });",
  '}',
  'export function checkpoint(hdfs, state) {',
  '  return hdfs.write(process.env.CHECKPOINT_PATH, state);',
  '}',
  'export function prepareReports(fs) {',
  `  return fs.mkdir('${LOCAL_ROOT}/daily', { recursive: true });`,
  '}',
].join('\n');

// Return a layout with a shared pipeline, distinct backends, and a runtime-only destination.
function diskLayoutResult(scoped: boolean): GeneratedAnalysis<'disk-layout'> {
  const sources = [{ path: 'writer.js', line: 3, symbol: 'writeLocal' }];
  const groups: GeneratedAnalysis<'disk-layout'>['groups'] = [{
    name: 'Publish reports',
    description: 'The report pipeline writes a local export and publishes an archive.',
    destinations: [{
      backend: 'Local filesystem',
      rootPath: LOCAL_ROOT,
      entries: [{
        path: 'today.json', kind: 'file', description: 'Saves the current report.', sources,
      }, {
        path: 'daily', kind: 'directory', description: 'Creates the daily export directory.',
        sources: [{ path: 'writer.js', line: 14, symbol: 'prepareReports' }],
      }],
    }, {
      backend: 'Amazon S3',
      rootPath: S3_ROOT,
      entries: [{
        path: 'latest', kind: 'object', description: 'Stores the latest report pointer.',
        sources: [{ path: 'writer.js', line: 8, symbol: 'publish' }],
      }, {
        path: REPORT_PATH, kind: 'object', description: 'Stores the report under its date.',
        sources: [{ path: 'writer.js', line: 7, symbol: 'publish' }],
      }],
    }],
  }];
  if (!scoped) groups.push({
    name: 'Checkpoint jobs',
    description: 'Workers persist job checkpoints.',
    destinations: [{
      backend: 'HDFS',
      rootPath: null,
      entries: [{
        path: null, kind: 'file', description: 'Uses the configured checkpoint path.',
        sources: [{ path: 'writer.js', line: 11, symbol: 'checkpoint' }],
      }],
    }],
  });

  return {
    title: scoped ? 'Report outputs' : 'Storage writes',
    description: 'Storage destinations used by the writers.',
    sources: [],
    groups,
    notes: scoped ? [] : ['The checkpoint path depends on deployment configuration.'],
  };
}

// Wait for the job worker to publish a terminal state.
async function waitForDiskLayoutJob(store: ProjectStore) {
  const deadline = Date.now() + 8000;
  while (store.analysisJobs.isRunning || store.analysisJobs.pendingCount) {
    if (Date.now() > deadline) throw new Error('Disk Layout job timed out.');
    await delay(10);
  }
}

// Run both request scopes through the production HTTP, persistence, and presentation paths.
test('Disk Layout saves scoped and whole-project layouts with source evidence', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'codescope-disk-layout-'));
  const root = join(directory, 'source');
  await mkdir(root);
  await writeFile(join(root, 'writer.js'), WRITER);
  const run = context.mock.fn(
    // Vary the fixture by the current task, independently of saved request history.
    async ({ prompt }: AssistantRunOptions) =>
      diskLayoutResult(prompt.includes('Task: Map storage writes for this query:')),
  );
  const store = new ProjectStore({ dataDirectory: join(directory, 'data'), run });
  const app = createApp({ store });
  // Release the listener and worker before removing the temporary project.
  context.after(async () => {
    app.closeAllConnections();
    if (app.listening) await new Promise(
      // Wait for the listener to close.
      (resolve) => app.close(resolve),
    );
    await store.close();
    await rm(directory, { recursive: true, force: true });
  });

  const project = await store.add({ path: root });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const address = app.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  const api = `${base}/api/projects/${project.id}`;

  // Use the same JSON requests as the creation form and saved-result controls.
  const post = (route: string, body: unknown) => fetch(`${api}${route}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });

  assert.equal((await post('/disk-layout', { question: 42 })).status, 400);
  assert.equal((await post('/disk-layout', { question: 'a'.repeat(4001) })).status, 400);

  for (const question of ['   ', `  ${QUERY}  `]) {
    assert.equal((await post('/disk-layout', { question })).status, 202);
    await waitForDiskLayoutJob(store);
  }
  const [broadCall, scopedCall] = run.mock.calls;
  for (const call of [broadCall, scopedCall]) {
    const { prompt } = call.arguments[0];
    assert.match(prompt, /Exclude test-only writes, fixtures/);
    assert.match(prompt, /unless the query or a modification request explicitly asks/);
    assert.match(prompt, /20 words or fewer per entry/);
    assert.match(prompt, /Cite the writer once per entry/);
  }
  assert.ok(scopedCall.arguments[0].prompt.includes(JSON.stringify(QUERY)));
  assert.match(scopedCall.arguments[0].prompt, /requested grouping/);

  const view: ProjectView = await (await fetch(`${api}/saved`)).json();
  assert.equal(view.job?.status, 'completed');
  const [broad, scoped] = view.diskLayoutAnalyses;
  assert.equal(broad.requestedQuestion, null);
  assert.ok(broad.builtInPrompt);
  assert.match(broad.builtInPrompt, /Exclude test-only writes/);
  assert.equal(scoped.requestedQuestion, QUERY);
  assert.equal(broad.groups.length, 2);
  assert.equal(scoped.groups.length, 1);
  assert.equal(scoped.groups[0].destinations[0].rootPath, LOCAL_ROOT);
  assert.ok(scoped.groups[0].destinations[1].entries[1].sources[0].citationId);
  assert.equal(getProjectTabCounts(view)['disk-layout'], 2);
  assert.equal(getAnalysisEntries(view).filter(
    // Both saved queries appear independently in All analyses.
    (entry) => entry.tab === 'disk-layout',
  ).length, 2);
  assert.equal(getJobAnalysisTargets(view)[0].selection, scoped.id);
  const askContext = selectedAskContext(view, {
    view: 'disk-layout', selection: scoped.id, label: '', excerpt: '',
  });
  assert.ok(askContext && 'groups' in askContext);
  assert.deepEqual(askContext.groups, scoped.groups);
  const page = `${base}/projects/${project.id}/disk-layout/${scoped.id}`;
  assert.equal((await fetch(page)).status, 200);
  assert.equal((await fetch(`${base}/views/disk-layout.js`)).status, 200);

  const options: ViewActions = {
    // Give saved result links the usual project-relative URLs.
    projectUrl: (tab, id) => `/projects/${project.id}/${tab}/${id}`,
    actionsBusy: false,
  };
  const markup = renderDiskLayoutView(view.diskLayoutAnalyses, scoped, options);
  const summaryMatch = markup.match(
    /<details class="disk-layout-group" open>\s*<summary>([\s\S]*?)<\/summary>/,
  );
  assert.ok(summaryMatch);
  const [, summary] = summaryMatch;
  assert.match(summary, /class="disk-layout-group-title">Publish reports<\/span>/);
  const backendTags = Array.from(summary.matchAll(/class="disk-layout-backend-tag">([^<]+)/g),
    // Verify the backend tags appear in the same order as their destinations.
    ([, label]) => label);
  assert.deepEqual(backendTags, ['Local filesystem', 'Amazon S3']);
  assert.ok(markup.includes(`<code>${S3_ROOT}</code>`));
  assert.match(markup, /<code>latest<\/code>/);
  assert.match(markup, /<code>latest\/<\/code>[\s\S]+<code>{date}\/<\/code>/);
  assert.match(markup, /<code>report&lt;&amp;&gt;\.json<\/code>/);
  assert.match(markup, /data-disk-layout-path="0\/1\/1"\s+aria-haspopup="dialog"/);
  assert.doesNotMatch(markup, /data-citation-id=|Stores the latest report pointer/);
  assert.doesNotMatch(markup, /HDFS/);

  const object = getDiskLayoutPath(scoped, '0/1/0');
  assert.ok(object);
  const objectDetails = renderDiskLayoutPathDetails(object.node);
  assert.equal(object.title, 'latest');
  assert.match(objectDetails, /Stores the latest report pointer/);
  assert.match(objectDetails, /<h3>Sources<\/h3>\s*<ul class="source-list">/);
  assert.match(objectDetails, /data-citation-id="cit_[^"]+"\s+data-line="8"/);
  assert.doesNotMatch(objectDetails, /<details/);

  const prefix = getDiskLayoutPath(scoped, '0/1/1');
  assert.ok(prefix);
  const prefixDetails = renderDiskLayoutPathDetails(prefix.node);
  assert.equal(prefix.title, 'latest/');
  assert.match(prefixDetails, /Sources for writes under this path/);
  assert.match(prefixDetails, /data-line="7"/);
  assert.doesNotMatch(prefixDetails, /data-line="8"/);

  const directoryPath = getDiskLayoutPath(scoped, '0/0/1');
  assert.ok(directoryPath);
  const directoryDetails = renderDiskLayoutPathDetails(directoryPath.node);
  assert.equal(directoryPath.title, 'daily/');
  assert.match(directoryDetails, /Creates the daily export directory/);
  assert.match(directoryDetails, /data-line="14"/);

  const fullMarkup = renderDiskLayoutView(view.diskLayoutAnalyses, broad, options);
  assert.doesNotMatch(fullMarkup, /class="disk-layout-group" open/);
  assert.match(fullMarkup, /HDFS/);
  assert.match(fullMarkup, /Root path unknown/);
  assert.doesNotMatch(fullMarkup, /Uses the configured checkpoint path/);
  const checkpoint = getDiskLayoutPath(broad, '1/0');
  assert.ok(checkpoint);
  assert.equal(checkpoint.title, 'Root path unknown');
  assert.match(renderDiskLayoutPathDetails(checkpoint.node), /Uses the configured checkpoint path/);
  const emptyMarkup = renderDiskLayoutView([broad], { ...broad, groups: [] }, options);
  assert.match(emptyMarkup, /No matching storage writes found/);

  const rerun = await post(`/analyses/disk-layout/${broad.id}/rerun`, {});
  assert.equal(rerun.status, 202);
  assert.equal((await rerun.json()).feature, null);
  await waitForDiskLayoutJob(store);
  const after: ProjectView = await (await fetch(`${api}/saved`)).json();
  assert.equal(after.job?.status, 'completed');
  assert.deepEqual(after.diskLayoutAnalyses.map(
    // A rerun updates the chosen layout in place and preserves the other query.
    (analysis) => analysis.id,
  ), [broad.id, scoped.id]);
  const lastCall = run.mock.calls.at(-1);
  assert.ok(lastCall);
  assert.match(lastCall.arguments[0].prompt, /Task: Map storage writes across the project/);
});

// Verify the actual staged files for new analyses, revisions and later reruns.
test('Disk Layout skips test files by default and honors requests to include them', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'codescope-layout-tests-'));
  const root = join(directory, 'source');
  await mkdir(join(root, 'test'), { recursive: true });
  await mkdir(join(root, '__fixtures__'));
  await writeFile(join(root, 'writer.js'), WRITER);
  await writeFile(join(root, 'latest.js'), WRITER);
  await writeFile(join(root, 'api.spec.json'), '{}');
  const testPaths = ['test/cli.test.mjs', '__fixtures__/data.json', 'writer.spec.ts', 'test_io.py'];
  for (const path of testPaths) await writeFile(join(root, path), '1');

  const snapshots: string[][] = [];
  const store = new ProjectStore({
    dataDirectory: join(directory, 'data'),
    // Read the staged files before the next job can prune this snapshot.
    run: async (options) => {
      snapshots.push(await readdir(options.root, { recursive: true }));
      return diskLayoutResult(false);
    },
  });
  // Stop the worker before removing its temporary data.
  t.after(async () => {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  });
  const { id } = await store.add({ path: root });
  await store.enqueue(id, 'disk-layout');
  await waitForDiskLayoutJob(store);
  const job = (await store.get(id)).job;
  assert.ok(job?.resultId);
  assert.equal(job.coverage?.excludedTestFiles, testPaths.length);
  assert.equal(job.coverage?.total, 7);
  assert.deepEqual(snapshots[0].sort(), ['api.spec.json', 'latest.js', 'writer.js']);

  const query = 'Include all test fixtures and temporary writes.';
  await store.changeAnalysis(id, 'disk-layout', job.resultId, 'modify', query);
  await waitForDiskLayoutJob(store);
  await store.changeAnalysis(id, 'disk-layout', job.resultId, 'rerun', undefined);
  await waitForDiskLayoutJob(store);
  await store.enqueue(id, 'disk-layout', query);
  await waitForDiskLayoutJob(store);
  assert.equal(snapshots.length, 4);
  for (const snapshot of snapshots.slice(1))
    for (const path of testPaths) assert.ok(snapshot.includes(path), path);
});

// Bound the generated answer while retaining evidence for the writer and its configuration.
test('Disk Layout entries require concise descriptions and one or two sources', () => {
  const result = diskLayoutResult(false);
  const entry = result.groups[0].destinations[0].entries[0];
  const writer = entry.sources[0];
  entry.sources.push({ ...writer, line: 2 });
  entry.description = 'a'.repeat(200);
  validateSchema(result, SCHEMAS['disk-layout']);

  entry.description += 'a';
  // Long descriptions fail the same schema passed to the CLI.
  assert.throws(() => validateSchema(result, SCHEMAS['disk-layout']), /description: invalid text/);
  entry.description = 'Writes the report.';
  for (const sources of [[], [...entry.sources, { ...writer, line: 1 }]]) {
    entry.sources = sources;
    // Reject both unsupported entries and excessive citations.
    assert.throws(() => validateSchema(result, SCHEMAS['disk-layout']), /sources: invalid array/);
  }
});

// Keep the query optional in the actual creation form.
test('Disk Layout offers an optional query with a whole-project default', () => {
  const markup = renderNewAnalysisFormContent('disk-layout', 'Demo');
  const textarea = markup.match(/<textarea[^>]*>/)?.[0];
  assert.ok(textarea);
  assert.match(textarea, /name="question"/);
  assert.match(textarea, /aria-describedby="new-analysis-hint"/);
  assert.doesNotMatch(textarea, /\brequired\b/);
  assert.match(markup, /Leave blank to map project writes. Ask to include tests and fixtures/);
});
