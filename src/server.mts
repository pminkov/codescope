import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { ProjectStore } from './storage.mjs';
import { readSource, scanDirectory, flattenTree, fail } from './analysis.mjs';
import { CodeScanner } from './code-scan.mjs';
import { AskService } from './ask.mjs';
import { renderPresentationDocument } from '../public/views/presentations.js';
import { ASSETS, browserAssetUrl } from './browser-assets.mjs';
import { hasOwnKey, isRecord } from './json-record.mjs';
import { ANALYSIS_TYPES, isAnalysisKind, type AnalysisKind } from './project-saved-analyses.mjs';
import { PROJECT_TABS } from '../public/analysis-types.js';

const PAGE_ROUTE = new RegExp(
  '^/(?:projects/[a-zA-Z0-9_-]+/?$|(?:projects/[a-zA-Z0-9_-]+/)?' +
  `(?:classes|${PROJECT_TABS.join('|')})(?:/|$))`,
);
const PROJECT_ROUTE = /^\/api\/projects\/([a-zA-Z0-9_-]+)(?:\/(.+))?$/;
const JOB_PROMPTS_ROUTE = /^jobs\/([a-zA-Z0-9_-]+)\/prompts$/;
const SAVED_ANALYSIS_ACTION_ROUTE =
  /^analyses\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+)\/(rerun|modify|duplicate|rename|delete)$/;
const PRESENTATION_EXPORT_ROUTE = /^presentations\/([a-zA-Z0-9_-]+)\/export$/;
const DIAGRAM_NODE_DELETION_ROUTE =
  /^architecture\/([a-zA-Z0-9_-]+)\/nodes\/([a-zA-Z0-9_-]+)\/delete$/;
const CLASS_DIAGRAM_ROUTE = /^classes\/([a-zA-Z0-9_-]+)\/diagram$/;

const RESPONSE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; " +
    "base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
};
const MAX_REQUEST_BODY_BYTES = 65536;
const ANALYSIS_INPUT_FIELDS = {
  directories: 'feature',
  architecture: 'question',
  'architecture-drill': 'question',
  'class-graph': 'directory',
  'class-graph-ai': 'directory',
  flows: 'feature',
  nouns: 'scope',
  areas: 'scope',
  sequences: 'question',
  endpoints: 'scope',
  presentations: 'topic',
  'json-schemas': 'question',
  'disk-layout': 'question',
  database: 'scope',
} as const satisfies Record<AnalysisKind, string>;

interface RequestContext {
  request: IncomingMessage;
  response: ServerResponse;
  url: URL;
  send: (status: number, body: string | Buffer, type?: string) => void;
  json: (value: unknown, status?: number) => void;
}

type ProjectReadRoute = '' | 'saved' | 'file-check' | 'scan-progress' | 'source' | 'code-scan' |
  'class-graph-directories';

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
    if (Buffer.byteLength(body) > MAX_REQUEST_BODY_BYTES)
      throw fail('Request body is too large.', 413);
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

// Own the local HTTP server and the services that its routes use.
export class CodeScopeApp {
  readonly server;
  #store: ProjectStore;
  #questions: AskService;
  #codeScanner = new CodeScanner();
  #runnerStatus: () => Promise<unknown>;

  // Create one listener with injectable project storage and assistant status.
  constructor({
    store = new ProjectStore(),
    runnerStatus = store.assistantStatus.bind(store),
  }: AppOptions = {}) {
    this.#store = store;
    this.#runnerStatus = runnerStatus;
    this.#questions = new AskService(store);

    const server = createServer(this.#handleRequest.bind(this));
    // Cancel question workers when the HTTP listener finishes closing.
    server.once('close', () => this.#questions.close());
    this.server = Object.assign(server, { projectStore: store, questions: this.#questions });
  }

  // Apply the common HTTP checks and translate route failures into responses.
  async #handleRequest(request: IncomingMessage, response: ServerResponse) {
    // Send response headers for HEAD requests and omit the body.
    const send: RequestContext['send'] = (status, body, type = 'application/json') => {
      response.writeHead(status, {
        ...RESPONSE_HEADERS, 'Content-Type': `${type}; charset=utf-8`,
      });
      response.end(request.method === 'HEAD' ? undefined : body);
    };

    // Skip serializing large inventories for browsers that have already navigated away.
    const json: RequestContext['json'] = (value, status = 200) => {
      if (!response.destroyed) send(status, JSON.stringify(value));
    };

    try {
      const url = validateRequest(request, response);
      // Await the route so async service failures reach the same error response.
      await this.#dispatchRequest({ request, response, url, send, json });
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
  }

  // Handle app-wide endpoints and delegate project routes and browser assets.
  async #dispatchRequest(context: RequestContext) {
    const { request, url, json } = context;
    switch (url.pathname) {
      case '/api/projects':
        if (request.method === 'POST')
          return json(await this.#store.add(await readJsonBody(request)), 201);
        return json({ projects: await this.#store.list() });
      case '/api/runner': {
        if (request.method === 'POST')
          return json(await this.#store.selectAssistant((await readJsonBody(request)).assistant));
        const runnerStatus = this.#runnerStatus;
        return json(await runnerStatus());
      }
      case '/api/settings':
        if (request.method === 'POST') throw fail('Method not allowed.', 405);
        return json(await this.#store.storageSettings(url.searchParams.get('projectId')));
    }

    const project = url.pathname.match(PROJECT_ROUTE);
    if (project) {
      const [, id, route = ''] = project;
      return this.#dispatchProjectRoute(context, id, route);
    }

    return this.#serveBrowserAsset(context);
  }

  // Match routes beneath one registered project ID.
  #dispatchProjectRoute(context: RequestContext, id: string, route: string) {
    switch (route) {
      case '':
      case 'saved':
      case 'file-check':
      case 'scan-progress':
      case 'source':
      case 'code-scan':
      case 'class-graph-directories':
        return this.#handleProjectRead(context, id, route);
      case 'rename':
      case 'delete':
        return this.#handleProjectMutation(context, id, route);
      case 'ask':
        return this.#handleAsk(context, id);
      // Older clients used the same Classes endpoint for all AI catalogs.
      case 'classes':
        return this.#handleAnalysisJob(context, id, 'class-graph-ai');
      case 'cancel':
        return this.#handleAnalysisJob(context, id, route);
    }
    if (isAnalysisKind(route)) return this.#handleAnalysisJob(context, id, route);

    const jobPrompts = route.match(JOB_PROMPTS_ROUTE);
    if (jobPrompts) return this.#handleJobPrompts(context, id, jobPrompts[1]);

    const analysisAction = route.match(SAVED_ANALYSIS_ACTION_ROUTE);
    if (analysisAction) {
      const [, routeKind, analysisId, action] = analysisAction;
      const kind = routeKind === 'classes' ? 'class-graph-ai' : routeKind;
      if (isAnalysisKind(kind))
        return this.#handleSavedAnalysisAction(context, id, kind, analysisId, action);
    }

    const presentation = route.match(PRESENTATION_EXPORT_ROUTE);
    if (presentation) return this.#handlePresentationExport(context, id, presentation[1]);

    const nodeDeletion = route.match(DIAGRAM_NODE_DELETION_ROUTE);
    if (nodeDeletion)
      return this.#handleDiagramNodeDeletion(context, id, nodeDeletion[1], nodeDeletion[2]);

    const classDiagram = route.match(CLASS_DIAGRAM_ROUTE);
    if (classDiagram) return this.#handleClassDiagramEdit(context, id, classDiagram[1]);

    return this.#serveBrowserAsset(context);
  }

  // Serve project views, scan progress, source previews, and captured excerpts.
  async #handleProjectRead(
    { request, url, json }: RequestContext, id: string, route: ProjectReadRoute,
  ) {
    if (request.method === 'POST') throw fail('Method not allowed.', 405);
    switch (route) {
      case 'class-graph-directories': {
        const { root } = await this.#store.get(id);
        const directories: string[] = [];
        for (const node of flattenTree(await scanDirectory(root))) {
          if (node.type === 'directory' && node.path) directories.push(node.path);
        }
        return json({ directories });
      }
      case 'saved':
        return json(await this.#store.view(id, {
          savedOnly: true, includeTree: url.searchParams.get('directories') === '1',
        }));
      case 'file-check':
        return json(await this.#store.view(id, { includeTree: false }));
      case 'scan-progress':
        await this.#store.get(id);
        return json({ progress: this.#store.scanner.progress(id) });
      case 'source': {
        if (url.searchParams.has('citationId'))
          return json(await this.#store.citation(id, url.searchParams.get('citationId')));
        const { root } = await this.#store.get(id);
        const path = url.searchParams.get('path');
        return json(await readSource(root, path, await scanDirectory(root)));
      }
      case 'code-scan': {
        const { root } = await this.#store.get(id);
        const path = url.searchParams.get('path');
        const source = await readSource(root, path, await scanDirectory(root));
        const { classFacts, ...scan } = this.#codeScanner.scanFile(source.path, source.content);
        return json({ path: source.path, ...scan });
      }
      default:
        return json(await this.#store.view(id));
    }
  }

  // Rename a registered project or stop its active question and delete it.
  async #handleProjectMutation(
    { request, json }: RequestContext, id: string, action: 'rename' | 'delete',
  ) {
    if (action === 'rename') {
      if (request.method !== 'POST') throw fail('Use POST to rename a project.', 405);
      const body = await readJsonBody(request);
      return json(await this.#store.renameProject(id, body.name));
    }

    if (request.method !== 'POST') throw fail('Use POST to delete a project.', 405);
    this.#questions.active.get(id)?.abort();
    await readJsonBody(request);
    return json(await this.#store.deleteProject(id));
  }

  // Enqueue an analysis or cancel the current job for the project.
  async #handleAnalysisJob(
    { request, json }: RequestContext, id: string, action: AnalysisKind | 'cancel',
  ) {
    if (request.method !== 'POST') throw fail('Use POST for this action.', 405);
    const body = await readJsonBody(request);
    if (action === 'cancel') return json(await this.#store.cancel(id));

    const { stage } = ANALYSIS_TYPES[action];
    if (ANALYSIS_INPUT_FIELDS[action] === 'directory' && Object.keys(body).some(
      // An invalid scope must never silently select the entire codebase.
      (key) => key !== 'directory',
    )) throw fail('Choose a source directory or the entire codebase.');
    return json(await this.#store.enqueue(id, stage, body[ANALYSIS_INPUT_FIELDS[action]]), 202);
  }

  // Stream the assistant's answer to a question about the current project view.
  async #handleAsk({ request, response }: RequestContext, id: string) {
    if (request.method !== 'POST') throw fail('Use POST to ask a question.', 405);
    const body = await readJsonBody(request);
    return this.#questions.stream(id, body, response, RESPONSE_HEADERS);
  }

  // Return the prompt and schema files saved for one job.
  async #handleJobPrompts({ request, json }: RequestContext, id: string, jobId: string) {
    if (request.method === 'POST') throw fail('Method not allowed.', 405);
    return json(await this.#store.jobPrompts(id, jobId));
  }

  // Dispatch a saved-result action and report whether it started an asynchronous job.
  async #handleSavedAnalysisAction(
    { request, json }: RequestContext, id: string, kind: AnalysisKind, analysisId: string,
    action: string,
  ) {
    if (request.method !== 'POST') throw fail('Use POST for analysis actions.', 405);
    const body = await readJsonBody(request);
    const input = action === 'rename' ? body.title : body.prompt;
    const result = await this.#store.changeAnalysis(id, kind, analysisId, action, input);
    return json(result, action === 'rerun' || action === 'modify' ? 202 : 200);
  }

  // Download a saved presentation as JSON or standalone HTML.
  async #handlePresentationExport(
    { request, response, url, send }: RequestContext, id: string, deckId: string,
  ) {
    if (request.method === 'POST') throw fail('Use GET to download a presentation.', 405);
    const format = url.searchParams.get('format');
    if (format !== 'html' && format !== 'json') throw fail('Choose HTML or JSON export.');

    const { projectName, deck } = await this.#store.presentation(id, deckId);
    const filename = `presentation-${deckId}.${format}`;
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

  // Delete one node from a saved architecture diagram.
  async #handleDiagramNodeDeletion(
    { request, json }: RequestContext, id: string, diagramId: string, nodeId: string,
  ) {
    if (request.method !== 'POST') throw fail('Use POST to delete a diagram node.', 405);
    await readJsonBody(request);
    return json(await this.#store.deleteArchitectureNode(id, diagramId, nodeId));
  }

  // Apply one edit to a saved classes diagram.
  async #handleClassDiagramEdit(
    { request, json }: RequestContext, id: string, analysisId: string,
  ) {
    if (request.method !== 'POST') throw fail('Use POST to edit the class diagram.', 405);
    const { action, targetId } = await readJsonBody(request);
    return json({ diagram: await this.#store.editClassDiagram(id, analysisId, action, targetId) });
  }

  // Serve the browser entry page and explicitly allowed assets.
  async #serveBrowserAsset({ request, url, send }: RequestContext) {
    if (request.method === 'POST') throw fail('Not found.', 404);
    const assetPath = PAGE_ROUTE.test(url.pathname) ? '/' : url.pathname;
    const asset = hasOwnKey(ASSETS, assetPath) ? ASSETS[assetPath] : undefined;
    if (!asset) throw fail('Not found.', 404);
    send(200, await readFile(browserAssetUrl(asset[0])), asset[1]);
  }
}

// Return the local HTTP server for the CLI and callers that manage its listener directly.
export function createApp(options?: AppOptions) {
  return new CodeScopeApp(options).server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const PORT = Number(process.env.PORT || 4310);
  const server = createApp();

  // Explain port conflicts without recovering jobs owned by the existing server.
  server.on('error', (error: NodeJS.ErrnoException) => {
    const message = error.code === 'EADDRINUSE'
      ? `Port ${PORT} is in use. Check for an existing npm start or npm run dev process.`
      : error.message;
    console.error(`CodeScope could not start: ${message}`);
    process.exitCode = 1;
  });

  // Claim the port before touching job history and announce the URL only when it is ready.
  server.listen(PORT, '127.0.0.1', async () => {
    try {
      await server.projectStore.initializing;
    } catch (error) {
      console.error('CodeScope could not load local projects:', error);
      process.exitCode = 1;
      server.close();
      return;
    }

    const address = server.address();
    if (address && typeof address !== 'string')
      console.log(`CodeScope: http://127.0.0.1:${address.port}`);
  });

  // Close the listener and worker before exiting on a termination signal.
  const shutdownServer = async (signal: NodeJS.Signals) => {
    console.log(`Stopping CodeScope (${signal}).`);
    server.questions.close();
    server.close();
    await server.projectStore.close();
    process.exit(0);
  };

  process.once('SIGINT', shutdownServer);
  process.once('SIGTERM', shutdownServer);
}
