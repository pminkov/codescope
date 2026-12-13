import type {
  Architecture, ArchitectureNode, BrowserProject, ProjectUrl, ViewActions,
} from '../browser-types.js';

import { escapeHtml as escape, formatText } from '../content.js';
import { groupGraphLevels } from '../graph-routing.js';
import { renderIcon } from '../ui/icons.js';
import { renderSourceDisclosure, renderSourceList } from '../ui/source-links.js';
import {
  renderAnalysisControls,
  renderAnalysisFreshness,
  renderAnalysisLabel,
} from '../ui/analysis-controls.js';
import { renderAnalysisSidebarHeading } from '../ui/new-analysis.js';

type ArchitectureEdge = Architecture['edges'][number];

// Render a saved architecture view's navigation entry.
function renderArchitectureOption(
  graph: Architecture, index: number, selected: Architecture | undefined, projectUrl: ProjectUrl,
) {
  return /* HTML */ `
    <a
      class="flow-option ${graph.id === selected?.id ? 'active' : ''}"
      href="${projectUrl('architecture', graph.id)}"
      ${graph.id === selected?.id ? 'aria-current="page"' : ''}
    >
      <span class="flow-option-number">${String(index + 1).padStart(2, '0')}</span>
      <strong>${escape(graph.title)}</strong>
      ${renderIcon('arrow')}
    </a>
  `;
}

// Render a compact architecture component card.
function renderGraphNode(node: ArchitectureNode) {
  return /* HTML */ `
    <button
      type="button"
      class="system-node graph-node"
      id="graph-node-${node.id}"
      data-node="${escape(node.id)}"
      aria-label="View details for ${escape(node.title)}"
      aria-haspopup="dialog"
    >
      <span class="graph-node-top">
        <span class="system-node-icon" aria-hidden="true">${renderIcon(node.icon || 'code')}</span>
        <span class="graph-node-kind">${escape(node.kind)}</span>
      </span>
      <span class="graph-node-title">${escape(node.title)}</span>
    </button>
  `;
}

// List the saved architecture diagrams by title.
function renderArchitectureNavigation(
  views: Architecture[], selected: Architecture | undefined,
  { projectUrl, actionsBusy }: ViewActions,
) {
  return /* HTML */ `
    <aside class="sidebar architecture-sidebar" aria-label="Architecture navigation">
      ${renderAnalysisSidebarHeading('architecture', 'Architecture views', { busy: actionsBusy })}
      <p class="sidebar-description">Explore the whole system or focus on a smaller part.</p>
      <h3 class="tiny-label saved-analysis-count">${views.length} SAVED</h3>
      <div class="flow-options">
        ${views
          .map(
            // Render each saved diagram with the selected view highlighted.
            (graph, index) => renderArchitectureOption(graph, index, selected, projectUrl),
          )
          .join('')}
      </div>
    </aside>
  `;
}

// Compose a saved architecture diagram and its evidence.
export function renderArchitectureView(
  project: BrowserProject, graph: Architecture | undefined,
  { projectUrl, actionsBusy }: ViewActions,
) {
  const views = project.architectures || [];
  const navigation = renderArchitectureNavigation(views, graph, { projectUrl, actionsBusy });
  if (!graph) {
    const generatingDiagram = project.job?.kind === 'architecture' &&
      ['queued', 'running'].includes(project.job.status);
    const message = generatingDiagram
      ? 'Analysis is in progress. Saved diagrams will appear here as they finish.'
      : 'Diagram the whole project or ask about a subsystem, boundary, or dependency.';
    return /* HTML */ `
      <div class="workspace architecture-workspace">
        ${navigation}
        <article class="architecture-content">
          <span class="eyebrow">ARCHITECTURE</span>
          <h2>Explore the architecture of ${escape(project.name)}</h2>
          <p class="lead">${message}</p>
        </article>
      </div>
    `;
  }

  const titles = new Map(graph.nodes.map(
    // Resolve component IDs to readable names for arrow labels and connection rows.
    (node) => [node.id, node.title],
  ));

  return /* HTML */ `
    <div class="workspace architecture-workspace">
      ${navigation}
      <article class="architecture-content">
        <div class="content-heading">
          <div>
            ${renderAnalysisLabel('ARCHITECTURE', views, graph.id)}
            <h2>${escape(graph.title)}</h2>
            <p class="lead">${formatText(graph.description)}</p>
            ${renderSourceDisclosure(graph.sources)}
          </div>
          ${renderAnalysisControls('architecture', graph.id, {
            busy: actionsBusy,
            sourceComparison: graph.sourceComparison,
          })}
        </div>
        ${renderAnalysisFreshness(graph.sourceComparison)}
        ${renderArchitectureFigure(project, graph, titles)}
        ${renderGraphConnections(graph, titles)}
        ${renderArchitectureNotes(graph, projectUrl)}
        <div class="scope-note">
          ${renderIcon('info')}
          <span>${formatText(graph.scope)}</span>
        </div>
      </article>
    </div>
  `;
}

// Render a component's description, source evidence, and navigable relationships.
export function renderNodeDetails(graph: Architecture, node: ArchitectureNode) {
  const sourceList = renderSourceList(node.sources);
  const related = graph.edges.filter(
    // Select incoming and outgoing connections for the component.
    (edge) => edge.from === node.id || edge.to === node.id,
  );

  return /* HTML */ `
    <p class="node-description">${formatText(node.description)}</p>
    ${sourceList ? /* HTML */ `
      <section class="node-sources">
        <h3>Sources</h3>
        ${sourceList}
      </section>
    ` : ''}
    ${
      related.length
        ? /* HTML */ `
            <section class="node-relationships">
              <h3>Connections</h3>
              <ul>
                ${related
                  .map(
                    // Render a navigable connection to the neighboring component.
                    (edge) => {
                      const outgoing = edge.from === node.id;
                      const other = graph.nodes.find(
                        // Find the component at the opposite end of a connection.
                        (entry) => entry.id === (outgoing ? edge.to : edge.from),
                      );
                      if (!other) return '';

                      return /* HTML */ `
                        <li>
                          <button
                            type="button"
                            class="node-connection"
                            data-node="${escape(other.id)}"
                            aria-label="View details for ${escape(other.title)}"
                            aria-haspopup="dialog"
                          >
                            <span class="node-direction">${outgoing ? 'To' : 'From'}</span>
                            <span class="node-connection-main">
                              <strong>${escape(other.title)}</strong>
                              <span class="node-connection-label">${formatText(edge.label)}</span>
                              ${
                                edge.inferred
                                  ? /* HTML */ `
                                      <span class="effect external">Inferred</span>
                                    `
                                  : ''
                              }
                            </span>
                            ${renderIcon('arrow')}
                          </button>
                        </li>
                      `;
                    },
                  )
                  .join('')}
              </ul>
            </section>
          `
        : ''
    }
  `;
}

// Render a graph connection's explanation and its source evidence.
export function renderArchitectureConnectionDetails(edge: ArchitectureEdge) {
  const description = edge.description?.trim();
  if (!description) return '';

  return /* HTML */ `
    <p class="architecture-connection-label">
      <strong>${escape(edge.label)}</strong>
      ${edge.inferred ? '<span class="effect external">Inferred</span>' : ''}
    </p>
    <p id="architecture-connection-description" class="node-description">
      ${formatText(description)}
    </p>
    ${renderSourceDisclosure(edge.sources)}
  `;
}

// Keep every arrow visible and give the explained ones a wider hit target.
function renderArchitectureGraphEdge(
  edge: ArchitectureEdge, index: number, titles: ReadonlyMap<string, string>,
) {
  const inferredStyle = edge.inferred || edge.kind === 'redirect';
  const path = /* HTML */ `
    <path
      id="graph-edge-${index}"
      class="graph-edge-line${inferredStyle ? ' inferred-edge' : ''}"
      marker-end="url(#${inferredStyle ? 'graph-arrow-inferred' : 'graph-arrow'})"
      aria-hidden="true"
    />
  `;
  if (!edge.description?.trim()) return path;

  const from = titles.get(edge.from) ?? edge.from;
  const to = titles.get(edge.to) ?? edge.to;
  const label = `${from} to ${to}, ${edge.label}. View connection details.`;
  return /* HTML */ `
    <a
      href="#architecture-connection-dialog"
      data-architecture-edge
      data-edge="${index}"
      aria-haspopup="dialog"
      aria-controls="architecture-connection-dialog"
      aria-label="${escape(label)}"
    >
      <title>${escape(`${from} → ${to} · ${edge.label}`)}</title>
      <path id="graph-edge-hit-${index}" class="graph-edge-hit" aria-hidden="true" />
      ${path}
    </a>
  `;
}

// Render graph cards and SVG placeholders before app.js measures their geometry.
function renderArchitectureFigure(
  project: BrowserProject, graph: Architecture, titles: ReadonlyMap<string, string>,
) {
  const levels = groupGraphLevels(graph);
  const diagramLabel =
    graph.id === 'overview' || graph.requestedQuestion === null
      ? 'System overview'
      : 'Focused architecture';
  const hasExplainedEdges = graph.edges.some(
    // Show the arrow interaction hint only when the diagram offers it.
    (edge) => edge.description?.trim(),
  );
  return /* HTML */ `
    <figure class="system-figure" aria-labelledby="system-caption">
      <figcaption id="system-caption">
        <span>${escape(project.name)} · ${diagramLabel}</span>
        <span class="diagram-legend">
          <span>
            <i></i>
            Source-backed connection
          </span>
          <span>
            <i class="oauth-dot"></i>
            Redirect or inferred connection
          </span>
        </span>
      </figcaption>
      <div class="graph-canvas">
        <svg
          class="graph-edges"
          ${hasExplainedEdges
            ? 'role="group" aria-label="Architecture diagram connections"'
            : 'aria-hidden="true"'}
        >
          <defs>
            <marker
              id="graph-arrow"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="10"
              markerHeight="10"
              markerUnits="userSpaceOnUse"
              orient="auto"
            >
              <path d="M 2 2 L 8 5 L 2 8" />
            </marker>
            <marker
              id="graph-arrow-inferred"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="10"
              markerHeight="10"
              markerUnits="userSpaceOnUse"
              orient="auto"
            >
              <path d="M 2 2 L 8 5 L 2 8" />
            </marker>
          </defs>
          ${graph.edges
            .map(
              // Preserve the edge index used to position and highlight the routed paths.
              (edge, index) => renderArchitectureGraphEdge(edge, index, titles),
            )
            .join('')}
        </svg>
        ${
          levels
            .map(
              // Render a row of component cards at the same dependency level.
              (level) => /* HTML */ `
                <div class="graph-level">${level.map(renderGraphNode).join('')}</div>
              `,
            )
            .join('') ||
          /* HTML */ `
            <div class="graph-empty">
              <h3>No components in this diagram</h3>
              <p>
                All nodes have been removed. Select New to create another diagram.
              </p>
            </div>
          `
        }
      </div>
      <div class="diagram-caption">
        ${renderIcon('info')}
        <p>
          Hover or focus a component to highlight its connections. Click it to view descriptions,
          sources, and related components in a dialog. Inferred relationships are marked explicitly.
          ${hasExplainedEdges ? 'Select an arrow to read its explanation.' : ''}
        </p>
      </div>
    </figure>
  `;
}

// Render source-backed connection rows using human-readable endpoint titles.
function renderGraphConnections(graph: Architecture, titles: ReadonlyMap<string, string>) {
  return /* HTML */ `
    <section class="graph-connections">
      <div class="section-label">
        <h3>Connections</h3>
        <span>
          ${graph.edges.length} ${graph.edges.length === 1 ? 'relationship' : 'relationships'}
        </span>
      </div>
      ${
        graph.edges
          .map(
            // Render a connection's label, description, and source evidence.
            (edge, index) => /* HTML */ `
              <details class="edge-row" data-edge="${index}">
                <summary>
                  <span class="edge-number">${index + 1}</span>
                  <div>
                    <span class="edge-ends">
                      ${escape(titles.get(edge.from))} → ${escape(titles.get(edge.to))}
                    </span>
                    <strong>${escape(edge.label)}</strong>
                  </div>
                  ${
                    edge.inferred
                      ? /* HTML */ `
                          <span class="effect external">Inferred</span>
                        `
                      : ''
                  }${renderIcon('chevron')}
                </summary>
                <div class="edge-details">
                  ${edge.description?.trim() ? `<p>${formatText(edge.description)}</p>` : ''}
                  ${renderSourceDisclosure(edge.sources)}
                </div>
              </details>
            `,
          )
          .join('') ||
        /* HTML */ `
          <p class="lead">No inter-component connections were identified.</p>
        `
      }
    </section>
  `;
}

// Render architecture notes and their optional links to saved walkthroughs.
function renderArchitectureNotes(graph: Architecture, projectUrl: ProjectUrl) {
  return /* HTML */ `
    <div class="architecture-notes">
      ${(graph.notes || [])
        .map(
          // Render an architecture note and its optional related flow link.
          (note) => /* HTML */ `
            <section>
              <h3>${escape(note.title)}</h3>
              <p>${formatText(note.description)}</p>
              ${renderSourceDisclosure(note.sources)}${
                note.flow
                  ? /* HTML */ `
                      <a href="${projectUrl('flows', note.flow)}">
                        ${escape(note.link)} ${renderIcon('arrow')}
                      </a>
                    `
                  : ''
              }
            </section>
          `,
        )
        .join('')}
    </div>
  `;
}
