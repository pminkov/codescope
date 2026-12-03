import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { ProjectStore } from './storage.mjs';
import { readSource, scanDirectory, fail } from './analysis.mjs';
import { AskService } from './ask.mjs';
import { renderPresentationDocument } from '../public/views/presentations.js';
import { ASSETS, browserAssetUrl } from './browser-assets.mjs';
import { hasOwnKey, isRecord } from './json-record.mjs';
import { ANALYSIS_TYPES, isAnalysisKind } from './project-saved-analyses.mjs';
import { PROJECT_TABS } from '../public/analysis-types.js';

const PAGE_ROUTE = new RegExp(
  '^/(?:projects/[a-zA-Z0-9_-]+/?$|(?:projects/[a-zA-Z0-9_-]+/)?' +
  `(?:${PROJECT_TABS.join('|')})(?:/|$))`,
);

type SendJson = (value: unknown, status?: number) => void;

interface AppOptions {
  store?: ProjectStore;
  runnerStatus?: () => Promise<unknown>;
}

// Read a bounded JSON object from a mutation request.
async function readJsonBody(request: IncomingMessage) {
  if (!request.headers['content-type']?.startsWith('application/json'))
    throw fail('Use application/json for this request.', 415);
  let body = '';

  for await (const chunk of request) {
    body += chunk;
    if (Buffer.byteLength(body) > 65536) throw fail('Request body is too large.', 413);
  }

  try {
    const value: unknown = JSON.parse(body || '{}');
    if (!isRecord(value)) throw new Error();

    return value;
  } catch {
    throw fail('Request body must be a JSON object.');
  }
}

// Reject unsupported hosts, origins, and methods before resolving the URL.
function validateRequest(request: IncomingMessage, response: ServerResponse) {
  const origin = `http://${request.headers.host}`;
  const host = new URL(origin).hostname;
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(host))
    throw fail('Use the local CodeScope address.', 403);
  if (request.headers.origin && request.headers.origin !== origin)
    throw fail('Cross-origin requests are not allowed.', 403);
  if (!['GET', 'HEAD', 'POST'].includes(request.method ?? '')) {
    response.setHeader('Allow', 'GET, HEAD, POST');
    throw fail('Method not allowed.', 405);
  }

  const url = new URL(request.url ?? '', origin);

  return url;
}

// Handle project reads and mutations using their registered project ID.
async function handleProjectRequest(
  request: IncomingMessage, url: URL, store: ProjectStore, json: SendJson, id: string,
  action?: string,
) {
  if (action === 'rename') {
    if (request.method !== 'POST') throw fail('Use POST to rename a project.', 405);
    const body = await readJsonBody(request);

    return json(await store.renameProject(id, body.name));
  }

  if (action === 'delete') {
    if (request.method !== 'POST') throw fail('Use POST to delete a project.', 405);
    await readJsonBody(request);

    return json(await store.deleteProject(id));
  }

  if (action && (isAnalysisKind(action) || action === 'cancel')) {
    if (request.method !== 'POST') throw fail('Use POST for this action.', 405);
    const body = await readJsonBody(request);
    if (action === 'cancel') return json(await store.cancel(id));

    return json(
      await store.enqueue(
        id,
        ANALYSIS_TYPES[action].stage,
        action === 'presentations' ? body.topic
          : ['nouns', 'areas', 'endpoints'].includes(action) ? body.scope
          : ['architecture', 'sequences', 'json-schemas'].includes(action)
            ? body.question : body.feature,
      ),
      202,
    );
  }

  if (request.method === 'POST') throw fail('Method not allowed.', 405);
  if (action === 'saved') return json(await store.view(id, {
    savedOnly: true, includeTree: url.searchParams.get('directories') === '1',
  }));
  if (action === 'file-check') return json(await store.view(id, { includeTree: false }));
  if (action === 'scan-progress') {
    await store.get(id);
    return json({ progress: store.scanner.progress(id) });
  }
  if (action === 'source' && url.searchParams.has('citationId'))
    return json(await store.citation(id, url.searchParams.get('citationId')));
  if (action === 'source') {
    const { root } = await store.get(id);
    return json(await readSource(root, url.searchParams.get('path'), await scanDirectory(root)));
  }

  return json(await store.view(id));
}

// Create the local HTTP server with injectable storage and integrations.
export function createApp({
  store = new ProjectStore(),
  runnerStatus = store.assistantStatus.bind(store),
}: AppOptions = {}) {
  const questions = new AskService(store);
  const server = createServer(
    // Dispatch local API requests and serve the browser assets.
    async (request, response) => {
      const HEADERS = {
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy':
          "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      };

      // Write a response while suppressing its body for HEAD requests.
      const send = (status: number, body: string | Buffer, type = 'application/json') => {
        response.writeHead(status, { ...HEADERS, 'Content-Type': `${type}; charset=utf-8` });
        response.end(request.method === 'HEAD' ? undefined : body);
      };

      // Skip serializing large inventories for browsers that have already navigated away.
      const json: SendJson = (value, status = 200) => {
        if (!response.destroyed) send(status, JSON.stringify(value));
      };

      try {
        const url = validateRequest(request, response);
        if (url.pathname === '/api/projects') {
          if (request.method === 'POST')
            return json(await store.add(await readJsonBody(request)), 201);
          return json({ projects: await store.list() });
        }

        if (url.pathname === '/api/runner') {
          if (request.method === 'POST')
            return json(await store.selectAssistant((await readJsonBody(request)).assistant));
          return json(await runnerStatus());
        }

        if (url.pathname === '/api/settings') {
          if (request.method === 'POST') throw fail('Method not allowed.', 405);
          return json(await store.storageSettings(url.searchParams.get('projectId')));
        }

        const ask = url.pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/ask$/);
        if (ask) {
          if (request.method !== 'POST') throw fail('Use POST to ask a question.', 405);

          return await questions.stream(ask[1], await readJsonBody(request), response, HEADERS);
        }

        const jobPrompts = url.pathname.match(
          /^\/api\/projects\/([a-zA-Z0-9_-]+)\/jobs\/([a-zA-Z0-9_-]+)\/prompts$/,
        );
        if (jobPrompts) {
          if (request.method === 'POST') throw fail('Method not allowed.', 405);

          return json(await store.jobPrompts(jobPrompts[1], jobPrompts[2]));
        }

        const analysisAction = url.pathname.match(
          new RegExp(
            '^/api/projects/([a-zA-Z0-9_-]+)/analyses/' +
            '(directories|architecture|areas|flows|nouns|sequences|endpoints|presentations|' +
            'json-schemas)/' +
            '([a-zA-Z0-9_-]+)/(rerun|modify|duplicate|rename|delete)$',
          ),
        );
        if (analysisAction) {
          if (request.method !== 'POST') throw fail('Use POST for analysis actions.', 405);
          const body = await readJsonBody(request);
          const action = analysisAction[4];
          const input = action === 'rename' ? body.title : body.prompt;

          const [, id, kind, analysisId] = analysisAction;
          return json(await store.changeAnalysis(id, kind, analysisId, action, input),
            ['rerun', 'modify'].includes(action) ? 202 : 200);
        }

        const presentationExport = url.pathname.match(
          /^\/api\/projects\/([a-zA-Z0-9_-]+)\/presentations\/([a-zA-Z0-9_-]+)\/export$/,
        );
        if (presentationExport) {
          if (request.method === 'POST') throw fail('Use GET to download a presentation.', 405);
          const format = url.searchParams.get('format');
          if (format !== 'html' && format !== 'json') throw fail('Choose HTML or JSON export.');
          const [, id, deckId] = presentationExport;
          const { projectName, deck } = await store.presentation(id, deckId);
          const filename = `presentation-${presentationExport[2]}.${format}`;
          response.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
          if (format === 'json') return send(200, JSON.stringify(deck, null, 2));
          const [palette, slides] = await Promise.all([
            readFile(browserAssetUrl('theme.css'), 'utf8'),
            readFile(browserAssetUrl('presentation.css'), 'utf8'),
          ]);
          const html = renderPresentationDocument(
            deck, projectName, `${palette}\n${slides}`, url.searchParams.get('theme') ?? undefined,
          );

          return send(200, html, 'text/html');
        }

        // Delete individual nodes in a diagram.
        const nodeDeletion = url.pathname.match(
          /^\/api\/projects\/([a-zA-Z0-9_-]+)\/architecture\/([a-zA-Z0-9_-]+)\/nodes\/([a-zA-Z0-9_-]+)\/delete$/,
        );
        if (nodeDeletion) {
          if (request.method !== 'POST') throw fail('Use POST to delete a diagram node.', 405);
          await readJsonBody(request);

          const [, id, diagramId, nodeId] = nodeDeletion;
          return json(await store.deleteArchitectureNode(id, diagramId, nodeId));
        }

        const match = url.pathname.match(
          new RegExp(
            '^/api/projects/([a-zA-Z0-9_-]+)(?:/' +
            '(saved|file-check|scan-progress|source|directories|flows|architecture|' +
            'areas|nouns|sequences|endpoints|' +
            'presentations|json-schemas|cancel|delete|rename))?$',
          ),
        );
        if (match) {
          if (match[2] === 'delete' && request.method === 'POST')
            questions.active.get(match[1])?.abort();
          // Await inside this handler so rejected route operations reach the JSON error response.
          return await handleProjectRequest(request, url, store, json, match[1], match[2]);
        }

        if (request.method === 'POST') throw fail('Not found.', 404);
        const assetPath = PAGE_ROUTE.test(url.pathname) ? '/' : url.pathname;
        const asset = hasOwnKey(ASSETS, assetPath) ? ASSETS[assetPath] : undefined;
        if (!asset) throw fail('Not found.', 404);
        send(200, await readFile(browserAssetUrl(asset[0])), asset[1]);
      } catch (error) {
        if (response.destroyed) return;
        const status = error instanceof Error && 'status' in error && typeof error.status === 'number'
          ? error.status : undefined;
        const message = error instanceof Error ? error.message : String(error);
        if (!status) console.error('CodeScope request failed:', message);
        if (response.headersSent) return response.end();
        json(
          {
            error: status
              ? message
              : 'Could not load project data. Check the server terminal and try again.',
          },
          status || 500,
        );
      }
    },
  );
  // Cancel question workers when the HTTP listener finishes closing.
  server.once('close', () => questions.close());

  return Object.assign(server, { projectStore: store, questions });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const PORT = Number(process.env.PORT || 4310);
  const server = createApp();
  // Report startup failures without leaving a successful exit status.
  server.on('error', (error) => {
    console.error(`CodeScope could not start: ${error.message}`);
    process.exitCode = 1;
  });
  // Print the local URL once the server starts listening.
  server.listen(PORT, '127.0.0.1', () => {
    const address = server.address();
    if (address && typeof address !== 'string')
      console.log(`CodeScope: http://127.0.0.1:${address.port}`);
  });

  // Close the listener and worker before exiting on a termination signal.
  const shutdownServer = async () => {
    server.questions.close();
    server.close();
    await server.projectStore.close();
    process.exit(0);
  };

  process.once('SIGINT', shutdownServer);
  process.once('SIGTERM', shutdownServer);
}
