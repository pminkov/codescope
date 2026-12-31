import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { getAnalysisEntries } from '../public/analysis-list.js';
import { getProjectTabCounts } from '../public/analysis-types.js';
import { getJobAnalysisTargets } from '../public/job-progress.js';
import { renderDatabaseInfo, renderDatabaseView } from '../public/views/database.js';
import { selectedAskContext } from '../src/ask.mjs';
import { createApp } from '../src/server.mjs';
import type { ProjectUrl } from '../public/browser-types.js';
import type { GeneratedAnalysis } from '../shared/analysis.js';
import type { ProjectView } from '../shared/project.js';
import type { AssistantRunOptions } from '../src/runner.mjs';
import { ProjectStore } from '../src/storage.mjs';

const SQL_PATH = 'billing/schema.sql';
const PRISMA_PATH = 'auth/schema.prisma';
const SQL = 'CREATE TABLE accounts (\n  "discount<rate>" numeric(10,  2)\n);\n';
const PRISMA = [
  'datasource db { provider = "sqlite" }',
  'model Account {',
  '  id String @id',
  '  @@map("accounts")',
  '}',
].join('\n');

// Point the fixture's database and field evidence to the staged schema files.
function sourceAt(path: string, line: number) {
  return [{ path, line, symbol: '' }];
}

// Model two databases whose table names match but whose fields serve different purposes.
function createDatabaseResult(): GeneratedAnalysis<'database'> {
  return {
    title: 'Application databases',
    description: 'Billing and authentication each have a database.',
    sources: [],
    notes: [],
    databases: [
      {
        name: 'Billing', type: 'PostgreSQL', description: 'Stores billing data.',
        sources: sourceAt(SQL_PATH, 1),
        tables: [{
          name: 'accounts', kind: 'table', description: 'Stores billing accounts.',
          sources: sourceAt(SQL_PATH, 1),
          fields: [{
            name: 'discount<rate>', type: 'numeric(10,  2)',
            description: 'Rate used to calculate the **discounted amount**.',
            sources: sourceAt(SQL_PATH, 2),
          }],
        }],
      },
      {
        name: 'Auth', type: 'SQLite', description: 'Stores sign-in accounts.',
        sources: sourceAt(PRISMA_PATH, 1),
        tables: [{
          name: 'accounts', kind: 'table', description: 'Stores account identifiers.',
          sources: sourceAt(PRISMA_PATH, 4),
          fields: [{
            name: 'id', type: 'String', description: 'Identifies a sign-in account.',
            sources: sourceAt(PRISMA_PATH, 3),
          }],
        }],
      },
    ],
  };
}

// Wait for the worker to finish publishing the result and its citations.
async function waitForDatabaseJob(store: ProjectStore) {
  const deadline = Date.now() + 8000;
  while (store.analysisJobs.isRunning || store.analysisJobs.pendingCount) {
    if (Date.now() > deadline) throw new Error('Database analysis fixture timed out.');
    await delay(10);
  }
}

// Verify a source-backed inventory through the same routes that the browser uses.
test('Database discovery saves and displays field types, explanations, and citations',
  async (context) => {
    const directory = await mkdtemp(join(tmpdir(), 'codescope-database-'));
    const root = join(directory, 'project');
    await mkdir(join(root, 'billing'), { recursive: true });
    await mkdir(join(root, 'auth'), { recursive: true });
    await writeFile(join(root, SQL_PATH), SQL);
    await writeFile(join(root, PRISMA_PATH), PRISMA);

    let duplicateField = false;
    // Prove that the assistant can read SQL and Prisma schema files through the normal snapshot.
    const run = async ({ root: snapshot, prompt }: AssistantRunOptions) => {
      assert.equal(await readFile(join(snapshot, SQL_PATH), 'utf8'), SQL);
      assert.equal(await readFile(join(snapshot, PRISMA_PATH), 'utf8'), PRISMA);
      assert.match(prompt, /Inventory every database, table, and persisted collection/);
      assert.match(prompt, /Exclude service integrations accessed only through application APIs/);
      assert.match(prompt, /database-specific operations over HTTP remain in scope/);
      const result = createDatabaseResult();
      if (duplicateField) {
        const fields = result.databases[0].tables[0].fields;
        fields.push({ ...fields[0], type: 'text' });
      }

      return result;
    };

    const store = new ProjectStore({ dataDirectory: join(directory, 'data'), run });
    const app = createApp({ store });
    // Drain the listener and worker before removing the fixture project.
    context.after(async () => {
      if (app.listening) {
        const closed = once(app, 'close');
        app.closeAllConnections();
        app.close();
        await closed;
      }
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

    // Submit the creation and rerun requests just as the browser does.
    const post = (route: string, body: unknown = {}) => fetch(`${api}${route}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });

    assert.equal((await post('/database', { scope: 'billing' })).status, 400);
    assert.equal((await post('/database')).status, 202);
    await waitForDatabaseJob(store);

    const view: ProjectView = await (await fetch(`${api}/saved`)).json();
    assert.equal(view.job?.status, 'completed', view.job?.message);
    const [analysis] = view.databaseAnalyses;
    assert.deepEqual(analysis.databases.map(
      // Identical table names belong to separate databases.
      (database) => database.tables[0].name,
    ), ['accounts', 'accounts']);
    assert.ok(analysis.builtInPrompt);
    assert.match(analysis.builtInPrompt, /Apply migrations in order/);
    assert.equal(getProjectTabCounts(view).database, 1);
    assert.equal(getAnalysisEntries(view)[0].tab, 'database');
    assert.deepEqual(getJobAnalysisTargets(view), [{
      tab: 'database', selection: analysis.id, label: 'Open analysis',
    }]);
    const ask = selectedAskContext(view, {
      view: 'database', selection: analysis.id, label: '', excerpt: '',
    });
    assert.ok(ask && 'databases' in ask);
    assert.deepEqual(ask.databases, analysis.databases);

    // Provide the same project-relative selection URLs as the browser router.
    const projectUrl: ProjectUrl = (tab, id) => `/projects/${project.id}/${tab}/${id}`;

    assert.equal((await fetch(`${base}${projectUrl('database', analysis.id)}`)).status, 200);
    assert.equal((await fetch(`${base}/views/database.js`)).status, 200);
    const markup = renderDatabaseView(view.databaseAnalyses, analysis, {
      projectUrl, actionsBusy: false,
    });
    assert.match(
      markup, /<h2>Saved Database analyses<\/h2>\s*<button[^>]*data-new-analysis="database"/,
    );
    assert.match(markup, /class="database-engine">PostgreSQL</);
    assert.match(markup, /<code>discount&lt;rate&gt;<\/code>/);
    assert.match(markup, /<code>numeric\(10,  2\)<\/code>/);
    assert.match(markup, /<strong>discounted amount<\/strong>/);
    assert.match(markup, /Billing and authentication each have a database/);
    assert.equal(markup.match(/data-database-info=/g)?.length, 4);
    assert.equal(markup.match(/data-table-index="0"/g)?.length, 2);
    for (const [index, database] of analysis.databases.entries()) {
      assert.ok(markup.includes(`data-database-info="${index}"`));
      for (const item of [database, database.tables[0]]) {
        const details = renderDatabaseInfo(item);
        const source = `data-citation-id="${item.sources[0].citationId}"`;
        assert.ok(!markup.includes(item.description));
        assert.ok(details.includes(item.description));
        assert.ok(details.includes(source));
        assert.doesNotMatch(details, /source-disclosure/);
      }
    }

    const sourceTargets = Array.from(markup.matchAll(/\bpopovertarget="([^"]+)"/g),
      // Verify that fields in both accounts tables control their own popovers.
      ([, id]) => id);
    const sourcePopovers = Array.from(
      markup.matchAll(/class="database-field-source-popover"\s+id="([^"]+)"\s+popover/g),
      // Read the corresponding native popover IDs in row order.
      ([, id]) => id,
    );
    assert.equal(new Set(sourceTargets).size, 2);
    assert.deepEqual(sourceTargets, sourcePopovers);
    assert.match(markup, /popover\s+role="group"\s+aria-label="Sources for discount&lt;rate&gt;"/);
    for (const [, fields] of markup.matchAll(/<tbody>([\s\S]*?)<\/tbody>/g))
      assert.doesNotMatch(fields, /source-disclosure/);

    const [citation] = analysis.databases[1].tables[0].fields[0].sources;
    assert.ok(markup.includes(`data-citation-id="${citation.citationId}"`));
    const excerpt = await (await fetch(`${api}/source?citationId=${citation.citationId}`)).json();
    assert.equal(excerpt.path, PRISMA_PATH);
    assert.equal(excerpt.line, 3);

    const rerun = `/analyses/database/${analysis.id}/rerun`;
    assert.equal((await post(rerun)).status, 202);
    await waitForDatabaseJob(store);
    const refreshed: ProjectView = await (await fetch(`${api}/saved`)).json();
    assert.ok(refreshed.job);
    assert.equal(refreshed.job.status, 'completed', refreshed.job.message);
    assert.equal(refreshed.job.resultId, analysis.id);
    assert.equal(refreshed.databaseAnalyses.length, 1);

    duplicateField = true;
    assert.equal((await post(rerun)).status, 202);
    await waitForDatabaseJob(store);
    const failed: ProjectView = await (await fetch(`${api}/saved`)).json();
    assert.ok(failed.job);
    assert.equal(failed.job.status, 'failed');
    assert.match(failed.job.message, /repeated the field name/);
    assert.deepEqual(failed.databaseAnalyses, refreshed.databaseAnalyses);
  });
