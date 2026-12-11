import type { BrowserProject, Endpoints } from '../browser-types.js';

type EndpointServer = Endpoints['servers'][number];
type Endpoint = EndpointServer['endpoints'][number];

import { escapeHtml as escape, formatText } from '../content.js';
import { renderIcon } from '../ui/icons.js';
import { renderSourceDisclosure, renderSourceList } from '../ui/source-links.js';
import {
  renderAnalysisControls,
  renderAnalysisFreshness,
} from '../ui/analysis-controls.js';

// Keep method and path scannable while exposing request details and evidence on demand.
function renderEndpoint(endpoint: Endpoint) {
  return /* HTML */ `
    <details class="endpoint-route">
      <summary>
        <span class="endpoint-method">${escape(endpoint.method)}</span>
        <code>${escape(endpoint.path)}</code>
        ${renderIcon('down')}
      </summary>
      <div class="endpoint-details">
        <p>${formatText(endpoint.description)}</p>
        <dl>
          ${endpoint.handler ? /* HTML */ `
            <div><dt>Handler</dt><dd><code>${escape(endpoint.handler)}</code></dd></div>
          ` : ''}
          <div><dt>Request</dt><dd>${formatText(endpoint.request)}</dd></div>
          <div><dt>Response</dt><dd>${formatText(endpoint.response)}</dd></div>
        </dl>
        ${renderSourceDisclosure(endpoint.sources)}
      </div>
    </details>
  `;
}

// Put an explicit dialog trigger next to the analysis or server heading.
function renderEndpointInfoButton(serverId = '', label = 'Analysis details') {
  return /* HTML */ `
    <button
      type="button"
      class="text-button endpoint-info-button"
      data-endpoint-info="${escape(serverId)}"
      aria-haspopup="dialog"
      aria-controls="endpoint-info-dialog"
      aria-label="${escape(label)}"
    >
      ${renderIcon('info')}
      Details
    </button>
  `;
}

// Group routes by their owning server, including servers with no identified REST routes.
function renderEndpointServer(server: EndpointServer) {
  const count = server.endpoints.length;

  return /* HTML */ `
    <section class="endpoint-server">
      <header>
        <div class="endpoint-title">
          <h3>${escape(server.name)}</h3>
          ${renderEndpointInfoButton(server.id, `Details for ${server.name}`)}
        </div>
        <span class="endpoint-count">${count} ${count === 1 ? 'endpoint' : 'endpoints'}</span>
      </header>
      ${count ? server.endpoints.map(renderEndpoint).join('') : /* HTML */ `
        <p class="lead">No REST endpoints were identified for this server.</p>
      `}
    </section>
  `;
}

// Render the selected analysis or server metadata with its source links.
export function renderEndpointInfo(analysis: Endpoints, server?: EndpointServer) {
  const { description, sources } = server ?? analysis;
  const sourceList = renderSourceList(sources);
  const label = server ? 'Address' : 'Scope';
  const value = server
    ? server.address && /* HTML */ `<code class="inline-code">${escape(server.address)}</code>`
    : formatText(analysis.scope);

  return /* HTML */ `
    <p class="node-description">${formatText(description)}</p>
    ${value ? /* HTML */ `
      <dl class="endpoint-info-field">
        <dt>${label}</dt>
        <dd>${value}</dd>
      </dl>
    ` : ''}
    ${sourceList ? /* HTML */ `
      <section class="endpoint-info-sources">
        <h3>Sources</h3>
        ${sourceList}
      </section>
    ` : ''}
  `;
}

// Render the project-wide inventory with its counts and saved-result controls.
function renderEndpointsContent(
  project: BrowserProject, selected: Endpoints | undefined, actionsBusy: boolean,
) {
  if (!selected) return /* HTML */ `
    <span class="eyebrow">ENDPOINTS</span>
    <h2>Find the REST endpoints in ${escape(project.name)}</h2>
    <p class="lead">
      Discover every server and its HTTP API routes, grouped by server.
      Each endpoint includes its method, path, behavior, and links to the source.
    </p>
  `;

  const count = selected.servers.reduce(
    // Count server-owned routes without merging identical paths on different servers.
    (total, server) => total + server.endpoints.length,
    0,
  );

  return /* HTML */ `
    <div class="content-heading">
      <div>
        <span class="eyebrow">ENDPOINTS</span>
        <div class="endpoint-title">
          <h2>${escape(selected.title)}</h2>
          ${renderEndpointInfoButton()}
        </div>
        <p class="endpoint-count">
          ${selected.servers.length} ${selected.servers.length === 1 ? 'server' : 'servers'} ·
          ${count} ${count === 1 ? 'endpoint' : 'endpoints'}
        </p>
      </div>
      ${renderAnalysisControls('endpoints', selected.id, {
        busy: actionsBusy,
        sourceComparison: selected.sourceComparison,
      })}
    </div>
    ${renderAnalysisFreshness(selected.sourceComparison)}
    ${selected.servers.map(renderEndpointServer).join('')}
    ${!selected.servers.length ? /* HTML */ `
      <p class="lead endpoints-empty">No HTTP API servers were identified in this project.</p>
    ` : ''}
  `;
}

// Show a single project-wide endpoint inventory with its saved-result actions.
export function renderEndpointsView(
  project: BrowserProject, selected: Endpoints | undefined,
  { actionsBusy }: { actionsBusy: boolean },
) {
  return /* HTML */ `
    <div class="workspace endpoints-workspace">
      <article class="endpoints-content">
        ${renderEndpointsContent(project, selected, actionsBusy)}
      </article>
    </div>
  `;
}
