import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { getAnalysisEntries } from '../public/analysis-list.js';
import { getJobAnalysisTargets } from '../public/job-progress.js';
import { renderJsonSchemasView } from '../public/views/json-schemas.js';
import { createApp } from '../src/server.mjs';
import type { JsonSchemaAnalysis, ViewActions } from '../public/browser-types.js';
import type { GeneratedAnalysis } from '../shared/analysis.js';
import type { ProjectView } from '../shared/project.js';
import type { AssistantRunOptions } from '../src/runner.mjs';
import { citeFixtureSource } from './analysis-view-fixtures.mjs';
import { ProjectStore } from '../src/storage.mjs';

const SINGLE_QUERY = 'Schema of snapshot.json';
const MULTIPLE_QUERY = 'Schemas of all exports';
const SCHEMA_JSON = JSON.stringify({
  type: 'object',
  description: 'Preserve  spaces, [writer.js:1], and <script>alert(1)</script>.',
  required: ['sources'],
  additionalProperties: false,
  properties: {
    sources: { type: 'array', items: { type: 'string' } },
    'path/id~tag': { type: 'string', description: 'Identifier documented in the schema.' },
  },
}, null, 2);
const FIELD_EXPLANATIONS = [
  { pointer: '', description: 'Snapshot export payload.' },
  {
    pointer: '/properties/sources',
    description: 'Files used to build the snapshot.\nOne per path.',
  },
  { pointer: '/properties/sources/items', description: 'One input path.' },
  { pointer: '/properties/path~1id~0tag', description: 'Tag assigned by the snapshot writer.' },
];

// Provide schema results whose payload keys overlap with CodeScope citation fields.
function createSchemaResult(query: string, schemaJson: string): GeneratedAnalysis<'json-schemas'> {
  const sources = [
    { path: 'writer.js', line: 1, symbol: 'writeSnapshot' },
    { path: 'format.js', line: 1, symbol: 'formatSnapshot' },
  ];
  const schemas: GeneratedAnalysis<'json-schemas'>['schemas'] = [{
    name: 'snapshot.json', provenance: 'inferred', schemaJson,
    fieldExplanations: FIELD_EXPLANATIONS, sources,
  }];
  if (query === MULTIPLE_QUERY) schemas.push({
    name: 'permissive.json', provenance: 'declared', schemaJson: 'true',
    fieldExplanations: [{ pointer: '', description: 'Allows any input value.' }], sources,
  });
  return {
    title: query,
    description: 'Contracts for the JSON exports.',
    schemas,
  };
}

// Wait for a saved result or failure to reach the registry.
async function waitForSchemaJob(store: ProjectStore) {
  const deadline = Date.now() + 8000;
  while (store.analysisJobs.isRunning || store.analysisJobs.pendingCount) {
    if (Date.now() > deadline) throw new Error('JSON Schema job timed out.');
    await delay(10);
  }
}

// Exercise the HTTP entry point, saved results, citations, and both preview layouts.
test('JSON Schema queries save one or many source-backed schemas without rewriting JSON',
  async (context) => {
    const directory = await mkdtemp(join(tmpdir(), 'codescope-json-schemas-'));
    const root = join(directory, 'source');
    await mkdir(root);
    await writeFile(join(root, 'writer.js'), 'export function writeSnapshot() {}\n');
    await writeFile(join(root, 'format.js'), 'export function formatSnapshot() {}\n');
    await writeFile(join(root, 'snapshot.json'), '{"sampleOnlyKey": true}\n');
    let schemaJson = SCHEMA_JSON;
    const run = context.mock.fn(
      // Return the requested cardinality while exercising the real job and storage pipeline.
      async ({ prompt }: AssistantRunOptions) => createSchemaResult(
        prompt.includes(MULTIPLE_QUERY) ? MULTIPLE_QUERY : SINGLE_QUERY, schemaJson,
      ),
    );
    const store = new ProjectStore({ dataDirectory: join(directory, 'data'), run });
    const app = createApp({ store });
    // Stop the fixture listener and worker before removing their files.
    context.after(async () => {
      app.closeAllConnections();
      if (app.listening) await new Promise(
        // Wait for the listener to release the socket.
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
    const api = `/api/projects/${project.id}`;
    // Post user queries and actions to their normal app routes.
    const post = (path: string, body: unknown) => fetch(`${base}${api}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal((await post('/json-schemas', { question: '   ' })).status, 400);
    for (const question of [SINGLE_QUERY, MULTIPLE_QUERY]) {
      assert.equal((await post('/json-schemas', { question })).status, 202);
      await waitForSchemaJob(store);
    }
    const [{ arguments: [{ prompt }] }] = run.mock.calls;
    assert.match(prompt, /Start with targeted searches/);
    assert.match(prompt, /Skip generated JSON files/);
    assert.match(prompt, /Use lower camelCase for names under \$defs in inferred schemas/);
    assert.ok(prompt.includes('"#/$defs/analysisJob"'));
    assert.match(prompt, /fieldExplanations.*exact JSON Pointers/);
    assert.doesNotMatch(prompt, /Available source files:|sampleOnlyKey|understanding\.json/);

    const view: ProjectView = await (await fetch(`${base}${api}/saved`)).json();
    assert.equal(view.job?.status, 'completed');
    const [single, multiple] = view.jsonSchemaAnalyses;
    assert.equal(single.requestedQuestion, SINGLE_QUERY);
    assert.equal(single.schemas[0].schemaJson, SCHEMA_JSON);
    assert.deepEqual(single.schemas[0].fieldExplanations, FIELD_EXPLANATIONS);
    assert.equal(Object.hasOwn(single.schemas[0], 'notes'), false);
    assert.ok(single.schemas[0].sources[0].citationId);
    assert.equal(multiple.schemas[1].schemaJson, 'true');
    assert.equal(getAnalysisEntries(view)[0].tab, 'json-schemas');
    assert.equal(getJobAnalysisTargets(view)[0].selection, multiple.id);
    assert.equal((await fetch(`${base}/projects/${project.id}/json-schemas/${single.id}`)).status,
      200);
    assert.equal((await fetch(`${base}/views/json-schemas.js`)).status, 200);

    const options: ViewActions = {
      // Keep rendered links deterministic for the fixture.
      projectUrl: (tab, id) => `/projects/example/${tab}/${id}`,
      actionsBusy: false,
    };
    const oldNote = 'Verbose output from an older analysis.';
    Object.assign(single.schemas[0], { notes: [oldNote] });
    const singleHtml = renderJsonSchemasView([single, multiple], single, options);
    assert.deepEqual(
      Array.from(
        singleHtml.matchAll(/class="flow-option-number">(\d+)</g),
        // Read the visible numbers in saved-query order.
        ([, number]) => number,
      ),
      ['01', '02'],
    );
    assert.match(singleHtml, /JSON SCHEMAS\s*<span>\/<\/span> 01/);
    assert.match(singleHtml, /class="json-schema-card" open/);
    assert.match(singleHtml, /Required/);
    assert.match(singleHtml, /aria-label="path\/id~tag description"\s*>Tag assigned by the/);
    assert.ok(singleHtml.includes('<code class="json-schema-field-type">string[]</code>'));
    assert.doesNotMatch(singleHtml, /aria-label="items description"/);
    const previewMatch = singleHtml.match(
      /popovertarget="([^"]+)"\s*>Files used to build the snapshot\. One per path\.<\/button>/,
    );
    const popoverMatch = singleHtml.match(
      /id="([^"]+)"\s+popover\s+[^>]*aria-label="sources description"/,
    );
    assert.ok(previewMatch && popoverMatch);
    assert.equal(previewMatch[1], popoverMatch[1]);
    assert.match(
      singleHtml,
      /aria-label="sources description"\s*>Files used[^<]*<br>One per path\.<br>/,
    );
    assert.match(singleHtml, /<strong>Each element<\/strong><br>One input path\./);
    assert.doesNotMatch(singleHtml, /data-schema-field-toggle/);
    assert.match(singleHtml, /Allows only named properties and properties that match a pattern/);
    assert.equal([...singleHtml.matchAll(/\bpopovertarget=/g)].length, FIELD_EXPLANATIONS.length);
    const header = singleHtml.match(
      /<summary class="json-schema-summary">([\s\S]*?)<\/summary>/,
    )?.[1];
    assert.ok(header);
    assert.match(
      header,
      /Inferred from code[\s\S]*data-copy-schema="0"\s*>\s*<svg[\s\S]*?<\/svg>\s*Copy JSON/,
    );
    assert.doesNotMatch(header, /writer\.js/);
    assert.match(singleHtml, /Raw JSON<\/summary>[\s\S]*Relevant source code<\/summary>/);
    const [schemaMarkup, sourcesMarkup] = singleHtml.split('Relevant source code</summary>');
    assert.doesNotMatch(schemaMarkup, /data-citation-id=/);
    assert.match(sourcesMarkup, /data-path="writer\.js"/);
    assert.match(sourcesMarkup, /data-path="format\.js"/);
    assert.ok(!singleHtml.includes(oldNote));
    assert.doesNotMatch(singleHtml, /<script>/);

    Reflect.deleteProperty(single.schemas[0], 'fieldExplanations');
    const legacyHtml = renderJsonSchemasView([single, multiple], single, options);
    assert.match(legacyHtml, /aria-label="path\/id~tag description"\s*>Identifier documented/);
    assert.match(legacyHtml, /aria-label="sources description"\s*>Rerun the analysis to explain/);
    const listHtml = renderJsonSchemasView([single, multiple], multiple, options);
    assert.match(listHtml, /JSON SCHEMAS\s*<span>\/<\/span> 02/);
    assert.doesNotMatch(listHtml, /class="json-schema-card" open/);
    assert.equal([...listHtml.matchAll(/class="json-schema-card"/g)].length, 2);

    const analysisPath = `/analyses/json-schemas/${single.id}`;
    const title = 'Snapshot export contracts';
    assert.equal((await post(`${analysisPath}/rename`, { title })).status, 200);
    const renamedView: ProjectView = await (await fetch(`${base}${api}/saved`)).json();
    const [renamed, sibling] = renamedView.jsonSchemaAnalyses;
    assert.equal(renamed.id, single.id);
    assert.equal(renamed.requestedQuestion, SINGLE_QUERY);
    assert.equal(renamed.schemas[0].name, 'snapshot.json');
    assert.equal(renamed.schemas[0].schemaJson, SCHEMA_JSON);
    assert.deepEqual(sibling, multiple);
    const renamedHtml = renderJsonSchemasView([renamed, sibling], renamed, options);
    assert.ok(renamedHtml.includes(`<h2>${title}</h2>`));
    assert.ok(renamedHtml.includes(`<strong>${title}</strong>`));
    assert.ok(getAnalysisEntries(renamedView).some(
      // Match the original result's entry in All Analyses.
      (entry) => entry.id === single.id && entry.title === title,
    ));

    schemaJson = '[1, 2]';
    const rerun = await post(`${analysisPath}/rerun`, {});
    assert.equal(rerun.status, 202);
    assert.equal((await rerun.json()).feature, SINGLE_QUERY);
    await waitForSchemaJob(store);
    const after = await store.view(project.id);
    assert.ok(after.job);
    assert.equal(after.job.status, 'failed');
    assert.match(after.job.message, /must be an object or boolean/);
    assert.equal(after.jsonSchemaAnalyses[0].title, title);
    assert.equal(after.jsonSchemaAnalyses[0].schemas[0].schemaJson, SCHEMA_JSON);
  });

// Exercise inline array types alongside literal field names and positional element rules.
test('schema preview puts uniform array types on their rows and promotes object fields', () => {
  const schemaJson = JSON.stringify({
    type: 'array',
    items: {
      type: 'object',
      properties: {
        nodes: {
          type: ['array'],
          items: {
            type: ['object'],
            required: ['id', 'tags'],
            properties: {
              id: { type: 'string' },
              items: { type: 'integer' },
              tags: { type: 'array', items: { type: 'string' } },
            },
          },
        },
        coordinates: {
          type: 'array', prefixItems: [{ type: 'number' }], items: false,
        },
      },
    },
  });
  const result = createSchemaResult(SINGLE_QUERY, schemaJson);
  const analysis: JsonSchemaAnalysis = {
    ...result,
    id: 'shape',
    sourceComparison: { available: false, analyzedAt: null },
    schemas: result.schemas.map(
      // The view consumes expanded citations from the saved result.
      (schema) => ({ ...schema, sources: schema.sources.map(citeFixtureSource) }),
    ),
  };
  analysis.schemas[0].fieldExplanations = [{
    pointer: '/items/properties/nodes/items/properties/id', description: 'Node identifier.',
  }];
  const markup = renderJsonSchemasView([analysis], analysis, {
    // Keep links local to the fixture.
    projectUrl: () => '#shape',
    actionsBusy: false,
  });

  assert.ok(markup.includes('<code class="json-schema-field-name">object[]</code>'));
  assert.ok(markup.includes('<code class="json-schema-field-type">object[]</code>'));
  const branchMatch = markup.match(
    /aria-controls="([^"]+)"\s*>\s*<svg[\s\S]*?<\/svg>\s*<code>nodes<\/code>/,
  );
  assert.ok(branchMatch);
  const [, nodeFields] = markup.split(`id="${branchMatch[1]}" hidden>`);
  assert.match(nodeFields, /^<ul class="json-schema-fields">\s*<li>/);
  const [firstNodeField] = nodeFields.split('</li>');
  assert.match(firstNodeField, /class="json-schema-field-name"><code>id<\/code><\/span>/);
  assert.match(nodeFields, /aria-label="id description"\s*>Node identifier\./);
  assert.ok(nodeFields.includes('<code class="json-schema-field-type">string[]</code>'));
  assert.equal([...markup.matchAll(/<code>items<\/code>/g)].length, 1);
  assert.match(markup, /class="json-schema-field-name">Element 1<\/span>/);
  assert.match(markup, /class="json-schema-field-name">Remaining elements<\/span>/);
});
