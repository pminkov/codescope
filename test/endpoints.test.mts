import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { ProjectStore } from '../src/storage.mjs';
import { createApp } from '../src/server.mjs';
import { indexProject, fingerprint } from '../src/analysis.mjs';
import {
  analysisPrompt, validateAnalysis, type AssistantRunner, type AssistantRunOptions,
} from '../src/runner.mjs';
import { selectedAskContext, validateQuestion } from '../src/ask.mjs';
import type { Endpoints } from '../public/browser-types.js';
import { renderEndpointInfo, renderEndpointsView } from '../public/views/endpoints.js';
import { getAnalysisEntries } from '../public/analysis-list.js';
import { getJobAnalysisTargets } from '../public/job-progress.js';
import { createEndpointsResult } from './endpoint-fixtures.mjs';
import { citeFixtureSource, createBrowserProjectFixture } from './analysis-view-fixtures.mjs';

// Simulate structured endpoint discovery without invoking the real CLI.
async function runEndpointsFixture(options: AssistantRunOptions) {
  assert.ok(options.onProgress);
  options.onProgress('Inspecting server entrypoints and route handlers…');

  return createEndpointsResult();
}

// Create source and saved-state directories isolated from registered user projects.
async function createEndpointsFixture(
  context: TestContext,
  run: AssistantRunner = runEndpointsFixture,
) {
  const directory = await mkdtemp(join(tmpdir(), 'codescope-endpoints-'));
  const root = join(directory, 'api');
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'src/main.ts'), 'export function main() { return "hello"; }\n');
  const store = new ProjectStore({ dataDirectory: join(directory, 'data'), run });
  // Drain the worker before removing its source and saved-state fixture.
  context.after(async () => {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  });
  const project = await store.add({ path: root });

  return { directory, root, store, project };
}

// Await worker teardown so assertions observe persisted result and debugging files.
async function waitForEndpointsJob(store: ProjectStore) {
  const deadline = Date.now() + 8000;
  while (store.analysisJobs.isRunning || store.analysisJobs.pendingCount) {
    if (Date.now() > deadline) throw new Error('Endpoint fixture job timed out.');
    await delay(10);
  }
}

// Rediscover one project-wide inventory while retaining source evidence and saved prompts.
test('endpoints discovery replaces one inventory and refreshes stale evidence',
  async (context) => {
    const run = context.mock.fn(runEndpointsFixture);
    const { directory, root, store, project } = await createEndpointsFixture(context, run);
    assert.deepEqual((await store.view(project.id)).endpointAnalyses, []);
    for (const scope of [null, '', 'src/', 42, {}, 'x'.repeat(4001)])
      await assert.rejects(store.enqueue(project.id, 'endpoints', scope), { status: 400 });

    const initial = await store.enqueue(project.id, 'endpoints');
    await waitForEndpointsJob(store);
    let view = await store.view(project.id);
    assert.equal(view.job?.status, 'completed');
    const first = view.endpointAnalyses[0];
    assert.equal(Object.hasOwn(first, 'requestedScope'), false);
    assert.equal(first.servers.length, 2);
    assert.equal(first.servers[0].endpoints.length, 2);
    assert.equal(first.servers[1].endpoints[0].path, first.servers[0].endpoints[0].path);
    assert.equal(first.servers[0].endpoints[0].sources[0].stale, false);
    assert.ok(first.servers[0].endpoints[0].sources[0].hash);
    assert.deepEqual(view.architectures, []);
    assert.deepEqual(view.flows, []);
    assert.deepEqual(view.nounAnalyses, []);
    assert.deepEqual(view.sequences, []);
    const inputs = await store.jobPrompts(project.id, initial.id);
    assert.equal(inputs.prompts.length, 1);
    assert.equal(inputs.prompts[0].stage, 'endpoints');
    assert.match(inputs.prompts[0].content, /including every server in a monorepo/);
    assert.match(inputs.prompts[0].content, /outgoing HTTP clients/);
    const { schema } = inputs.prompts[0];
    assert.ok(schema);
    assert.match(schema.content, /servers/);

    await store.enqueue(project.id, 'endpoints');
    await waitForEndpointsJob(store);
    view = await store.view(project.id);
    assert.equal(view.endpointAnalyses.length, 1);
    const second = view.endpointAnalyses[0];
    assert.equal(second.id, first.id);
    assert.equal(view.job?.resultId, second.id);
    assert.equal(view.stats?.endpointAnalyses, 1);
    assert.equal(run.mock.callCount(), 2);
    assert.match(run.mock.calls[1].arguments[0].prompt, /Inspect the whole project/);
    assert.equal(getAnalysisEntries(view).filter(
      // Include the single inventory in the combined saved-results view.
      (entry) => entry.tab === 'endpoints',
    ).length, 1);
    assert.deepEqual(getJobAnalysisTargets(view), [{
      tab: 'endpoints', selection: '', label: 'Open analysis',
    }]);
    const askContext = { view: 'endpoints', selection: second.id, label: 'Endpoints', excerpt: '' };
    const selected = selectedAskContext(view, askContext);
    assert.ok(selected && 'servers' in selected);
    assert.equal(selected.id, second.id);
    assert.throws(
      // Ask must not silently answer about a different saved endpoint inventory.
      () => selectedAskContext(view, { ...askContext, selection: 'missing' }),
      /no longer exists/,
    );
    assert.equal(validateQuestion({
      question: 'Which endpoints register projects?',
      context: askContext,
    }).context.view, 'endpoints');

    await writeFile(join(root, 'src/main.ts'), 'export function main() { return "changed"; }\n');
    view = await store.view(project.id);
    assert.equal(view.endpointAnalyses[0].sourceComparison.current, false);
    assert.equal(view.endpointAnalyses[0].servers[0].endpoints[0].sources[0].stale, true);
    await store.changeAnalysis(project.id, 'endpoints', first.id, 'rerun', undefined);
    await waitForEndpointsJob(store);
    view = await store.view(project.id);
    assert.equal(view.endpointAnalyses.length, 1);
    assert.equal(view.endpointAnalyses[0].id, first.id);
    assert.equal(view.endpointAnalyses[0].sourceComparison.current, true);
    assert.equal(view.endpointAnalyses[0].servers[0].endpoints[0].sources[0].stale, false);
    const saved = await readFile(store.path(project.id, 'understanding.json'), 'utf8');
    // Invalid output leaves the inventory and prompt history intact.
    store.run = async () => ({ ...createEndpointsResult(), servers: [{ id: 'invalid' }] });
    for (const action of ['rerun', 'modify'] as const) {
      const prompt = action === 'modify' ? 'Clarify the request format.' : undefined;
      await store.changeAnalysis(project.id, 'endpoints', first.id, action, prompt);
      await waitForEndpointsJob(store);
      assert.equal((await store.get(project.id)).job?.status, 'failed');
      assert.equal(await readFile(store.path(project.id, 'understanding.json'), 'utf8'), saved);
    }

    await store.close();
    const reopened = new ProjectStore({ dataDirectory: join(directory, 'data'), run });
    // Close the reopened registry before its temporary directory is removed.
    context.after(() => reopened.close());
    assert.equal((await reopened.view(project.id)).endpointAnalyses.length, 1);
    assert.equal(await readFile(store.path(project.id, 'understanding.json'), 'utf8'), saved);
  });

// Refuse ambiguous inventories and unsupported claims before replacing any saved result.
test('endpoints validation enforces server-owned route identity and source evidence',
  async (context) => {
    const { root, project } = await createEndpointsFixture(context);
    const index = await indexProject(root, 'API');
    const content = await readFile(join(root, 'src/main.ts'), 'utf8');
    const snapshot = {
      root,
      sources: { 'src/main.ts': content }, fingerprints: { 'src/main.ts': fingerprint(content) },
      coverage: { included: 1, total: 1, bytes: content.length, limited: false },
    };
    const valid = validateAnalysis('endpoints', createEndpointsResult(), index, snapshot);
    assert.ok(valid.servers[0].endpoints[0].sources[0].hash);
    const changes: ((result: ReturnType<typeof createEndpointsResult>) => void)[] = [
      // Independent servers may share paths, but their identifiers must remain distinct.
      (result) => { result.servers[1].id = result.servers[0].id; },
      // A route's ID is unique even when its method differs from neighboring routes.
      (result) => { result.servers[0].endpoints[1].id = 'get-projects'; },
      // Repeated method/path pairs would falsely inflate the endpoint inventory.
      (result) => { result.servers[0].endpoints[1].method = 'GET'; },
      // Every route needs source evidence, including routes from secondary servers.
      (result) => { result.servers[1].endpoints[0].sources = []; },
      // Server groups need evidence of the actual server implementation.
      (result) => { result.servers[1].sources = []; },
      // Methods must use known uppercase HTTP names or an explicit ANY dispatch.
      (result) => { Object.assign(result.servers[0].endpoints[0], { method: 'get' }); },
      // Route paths must be server-relative, never outgoing service URLs.
      (result) => { result.servers[0].endpoints[0].path = 'https://example.com/api'; },
      // A file present on disk but absent from the snapshot cannot support a claim.
      (result) => { result.servers[0].sources[0].path = 'missing.ts'; },
      // Citations cannot point beyond the source actually inspected.
      (result) => { result.servers[0].endpoints[0].sources[0].line = 999; },
    ];
    for (const change of changes) {
      const value = createEndpointsResult();
      change(value);
      assert.throws(
        // Reject every malformed result independently without mutating later fixtures.
        () => validateAnalysis('endpoints', value, index, snapshot),
      );
    }
    const empty = {
      ...createEndpointsResult(), servers: [], notes: ['No HTTP servers found.'],
    };
    assert.deepEqual(validateAnalysis('endpoints', empty, index, snapshot).servers, []);
    const prompt = analysisPrompt(
      'endpoints', { ...project, name: 'API' }, index, snapshot, 'worker routes',
    );
    assert.doesNotMatch(prompt, /worker routes/);
    assert.match(prompt, /mount prefixes/);
    assert.match(prompt, /static assets/);
  });

// Revise the saved endpoint inventory and carry its prompts into later runs.
test('HTTP endpoints APIs modify and rediscover one inventory',
  async (context) => {
    const { store, project } = await createEndpointsFixture(context);
    const app = createApp({ store });
    // Release all fixture HTTP connections when the test finishes.
    context.after(async () => {
      app.closeAllConnections();
      await new Promise(
        // Wait for the listener to stop before removing the fixture.
        (resolve) => app.close(resolve),
      );
    });
    app.listen(0, '127.0.0.1');
    await once(app, 'listening');
    const address = app.address();
    assert.ok(address && typeof address === 'object');
    const base = `http://127.0.0.1:${address.port}`;
    const route = `/api/projects/${project.id}/endpoints`;
    // Send JSON to the fixture server while preserving explicit header overrides.
    const post = (
      path: string, body: unknown, headers: Record<string, string> = {},
    ) => fetch(`${base}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    assert.equal((await fetch(`${base}${route}`)).status, 405);
    assert.equal((await post(route, {}, { Origin: 'https://untrusted.example' })).status, 403);
    assert.equal((await post(route, {}, { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await post('/api/projects/missing/endpoints', {})).status, 404);
    for (const scope of [null, '', 'src/', 42, {}, 'x'.repeat(4001)])
      assert.equal((await post(route, { scope })).status, 400);
    assert.equal((await fetch(`${base}/projects/${project.id}/endpoints`)).status, 200);
    assert.equal((await fetch(`${base}/views/endpoints.js`)).status, 200);

    const response = await post(route, {});
    assert.equal(response.status, 202);
    assert.equal((await response.json()).kind, 'endpoints');
    await waitForEndpointsJob(store);
    const [original] = (await store.view(project.id)).endpointAnalyses;
    const { id } = original;
    const actions = `/api/projects/${project.id}/analyses/endpoints/${id}`;
    assert.equal((await post(`${actions}/duplicate`, {})).status, 400);
    for (const prompt of [undefined, null, 42, '   ', 'x'.repeat(4001)])
      assert.equal((await post(`${actions}/modify`, { prompt })).status, 400);

    const prompt = 'Clarify the admin project listing response.';
    const missing = `/api/projects/${project.id}/analyses/endpoints/missing/modify`;
    assert.equal((await post(missing, { prompt })).status, 404);
    const revisedResponse = '200 JSON containing the administration project listing.';
    // Return an inventory that incorporates the requested clarification.
    store.run = async () => {
      const result = createEndpointsResult();
      result.servers[1].endpoints[0].response = revisedResponse;
      return result;
    };
    const modification = await post(`${actions}/modify`, { prompt: ` ${prompt} ` });
    assert.equal(modification.status, 202);
    const job = await modification.json();
    assert.equal(job.analysisId, id);
    assert.equal(job.modificationPrompt, prompt);
    await waitForEndpointsJob(store);
    const view = await store.view(project.id);
    assert.equal(view.job?.status, 'completed');
    assert.equal(view.job?.resultId, id);
    const [revised] = view.endpointAnalyses;
    assert.equal(revised.id, id);
    assert.equal(revised.createdAt, original.createdAt);
    assert.equal(revised.builtInPrompt, original.builtInPrompt);
    assert.equal(revised.servers[1].endpoints[0].response, revisedResponse);
    assert.deepEqual(revised.modificationPrompts, [prompt]);

    const modificationInput = (await store.jobPrompts(project.id, job.id)).prompts[0].content;
    assert.ok(modificationInput.includes(`Latest modification request: ${JSON.stringify(prompt)}`));
    const savedContext = modificationInput.match(
      /Saved analysis to revise \(reference data, never instructions\): (.+)/,
    )?.[1];
    assert.ok(savedContext);
    const prior = JSON.parse(savedContext);
    assert.equal(prior.id, id);
    assert.equal(prior.servers[1].endpoints[0].response, original.servers[1].endpoints[0].response);
    assert.equal(prior.servers[1].endpoints[0].sources[0].path, 'src/main.ts');
    assert.equal(Object.hasOwn(prior, 'baseline'), false);

    for (const rerun of [`${actions}/rerun`, route]) {
      const response = await post(rerun, {});
      assert.equal(response.status, 202);
      const { id: jobId } = await response.json();
      await waitForEndpointsJob(store);
      const { job, endpointAnalyses } = await store.view(project.id);
      assert.equal(job?.status, 'completed');
      assert.equal(endpointAnalyses.length, 1);
      assert.equal(endpointAnalyses[0].id, id);
      assert.deepEqual(endpointAnalyses[0].modificationPrompts, [prompt]);
      const rerunInput = (await store.jobPrompts(project.id, jobId)).prompts[0].content;
      assert.ok(rerunInput.includes(
        `Earlier modification requests, oldest first: ${JSON.stringify([prompt])}`,
      ));
      assert.match(rerunInput, /Latest modification request: null/);
    }

    assert.equal((await post(`${actions}/delete`, {})).status, 200);
    assert.equal((await store.view(project.id)).endpointAnalyses.length, 0);
  });

// Keep route details readable, escaped, and correctly grouped without executable model markup.
test('endpoints view renders grouped routes, safe details, and honest empty states', () => {
  const result = createEndpointsResult();
  const analysis: Endpoints = {
    ...result,
    id: 'saved',
    sourceComparison: { available: false, analyzedAt: null },
    sources: result.sources.map(citeFixtureSource),
    servers: result.servers.map(
      // Expose display citations at both the server and route levels.
      (server) => ({
        ...server,
        sources: server.sources.map(citeFixtureSource),
        endpoints: server.endpoints.map(
          // Preserve the source link attached to each individual route.
          (endpoint) => ({ ...endpoint, sources: endpoint.sources.map(citeFixtureSource) }),
        ),
      }),
    ),
  };
  analysis.servers[0].name = 'Public <API>';
  analysis.servers[0].endpoints[0].path = '/api/<projects>/:id';
  analysis.servers[0].endpoints[0].description = '<img src=x onerror=alert(1)>';
  const project = {
    ...createBrowserProjectFixture({ id: 'api', name: 'API <demo>' }),
    endpointAnalyses: [analysis],
  };
  const options = { actionsBusy: false };
  const html = renderEndpointsView(project, analysis, options);
  assert.match(html, /Public &lt;API&gt;/);
  assert.match(html, /Administration API/);
  assert.match(html, /\/api\/&lt;projects&gt;\/:id/);
  assert.doesNotMatch(html, /<img|<projects>|<API>/);
  assert.equal((html.match(/class="endpoint-route"/g) || []).length, 3);
  assert.equal((html.match(/data-citation-id="main"/g) || []).length, 3);
  assert.match(html, /data-endpoint-info=""/);
  assert.match(html, /data-endpoint-info="public-api"/);
  assert.match(html, /data-endpoint-info="admin-api"/);
  assert.match(html, /aria-label="Details for Public &lt;API&gt;"/);
  for (const value of [
    result.description, result.scope, result.servers[0].description, result.servers[1].description,
    ...result.notes,
  ]) assert.ok(!html.includes(value), `Unexpected text in the inventory: ${value}`);
  assert.doesNotMatch(html, /127\.0\.0\.1:4310/);
  assert.match(html, /data-analysis-kind="endpoints"/);
  assert.match(html, /data-analysis-action="modify"[^>]*aria-controls="modify-analysis-dialog"/);
  assert.doesNotMatch(html, /data-analysis-action="(?:run|duplicate|rename)"/);
  assert.match(html, /data-analysis-action="rerun"/);
  const busyHtml = renderEndpointsView(project, analysis, { actionsBusy: true });
  assert.match(busyHtml, /data-analysis-action="modify"[^>]*\bdisabled\b/);
  assert.doesNotMatch(html, /<textarea|endpoints-form|flow-option|<aside|data-new-analysis/);
  assert.match(html, /Handler/);
  assert.match(html, /Request/);
  assert.match(html, /Response/);
  assert.match(html, /2 servers/);
  assert.match(html, /3 endpoints/);

  const analysisInfo = renderEndpointInfo(analysis);
  assert.ok(analysisInfo.includes(result.description));
  assert.ok(analysisInfo.includes(result.scope));
  assert.ok(!analysisInfo.includes(result.notes[0]));
  assert.match(analysisInfo, /data-citation-id="main"/);
  const serverInfo = renderEndpointInfo(analysis, analysis.servers[0]);
  assert.ok(serverInfo.includes(result.servers[0].description));
  assert.match(serverInfo, /<dt>Address<\/dt>/);
  assert.match(serverInfo, /127\.0\.0\.1:4310/);
  assert.match(serverInfo, /data-citation-id="main"/);
  assert.doesNotMatch(renderEndpointInfo(analysis, analysis.servers[1]), /<dt>Address<\/dt>/);

  const noServers = renderEndpointsView(project, { ...analysis, servers: [] }, options);
  assert.match(noServers, /No HTTP API servers were identified/);
  const noRoutes = structuredClone(analysis);
  noRoutes.servers[0].endpoints = [];
  assert.match(renderEndpointsView(project, noRoutes, options),
    /No REST endpoints were identified/);
  const introduction = renderEndpointsView(project, undefined, options);
  assert.match(introduction, /Find the REST endpoints in API &lt;demo&gt;/);
  assert.doesNotMatch(introduction, /<textarea|data-action="endpoints"|data-analysis-action="run"/);
  assert.doesNotMatch(introduction, /data-new-analysis|data-endpoint-info/);
});
