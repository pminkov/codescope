import type {
  Architecture, ArchitectureNode, BrowserProject, ProjectUrl, ViewActions,
} from '../browser-types.js';

import { escapeHtml as escape, formatText } from '../content.js';
import { groupGraphLevels } from '../graph-routing.js';
import type { ArchitectureDrillLevel } from '../hierarchy.js';
import { renderIcon } from '../ui/icons.js';
import { renderSourceDisclosure, renderSourceList } from '../ui/source-links.js';
import {
  renderAnalysisControls,
  renderAnalysisFreshness,
  renderAnalysisLabel,
} from '../ui/analysis-controls.js';
import { renderAnalysisSidebarHeading } from '../ui/new-analysis.js';

type ArchitectureEdge = Architecture['edges'][number];
type ArchitectureKind = 'architecture' | 'architecture-drill';
type DiagramEntry = Pick<Architecture, 'id' | 'title'>;
type DiagramGraph = Pick<Architecture, 'nodes' | 'edges'>;
const MAX_INLINE_DRILL_COMPONENTS = 3;

// Render a saved architecture view's navigation entry.
function renderArchitectureOption(
  kind: ArchitectureKind, graph: DiagramEntry, index: number, selected: DiagramEntry | undefined,
  projectUrl: ProjectUrl,
) {
  return /* HTML */ `
    <a
      class="flow-option ${graph.id === selected?.id ? 'active' : ''}"
      href="${projectUrl(kind, graph.id)}"
      ${graph.id === selected?.id ? 'aria-current="page"' : ''}
    >
      <span class="flow-option-number">${String(index + 1).padStart(2, '0')}</span>
      <strong>${escape(graph.title)}</strong>
      ${renderIcon('arrow')}
    </a>
  `;
}

// Use a consistent header on diagrams and show a stack for boxes that contain another diagram.
function renderNodeLabel(node: ArchitectureNode, icon: string) {
  return /* HTML */ `
    <span class="graph-node-top">
      <span class="system-node-icon" aria-hidden="true">${renderIcon(icon)}</span>
      <span class="graph-node-kind">${escape(node.kind)}</span>
    </span>
    <span class="graph-node-title">${escape(node.title)}</span>
  `;
}

// Open a component in place when it has no diagram of its own.
function renderGraphNode(node: ArchitectureNode, showAction = false) {
  return /* HTML */ `
    <button
      type="button"
      class="system-node graph-node"
      id="graph-node-${escape(node.id)}"
      data-node="${escape(node.id)}"
      aria-label="View details for ${escape(node.title)}"
      aria-haspopup="dialog"
    >
      ${renderNodeLabel(node, node.icon || 'code')}
      ${showAction ? '<span class="drill-action">View details</span>' : ''}
    </button>
  `;
}

// Make the whole box a link so a nested diagram also works with history and new tabs.
function renderDrillNode(node: ArchitectureNode, level: ArchitectureDrillLevel, url: ProjectUrl) {
  const count = level.childCounts.get(node.id);
  if (!count) return renderGraphNode(node, true);
  const label = `${count} ${count === 1 ? 'component' : 'components'}`;
  return /* HTML */ `
    <a
      class="system-node graph-node drill-branch"
      id="graph-node-${escape(node.id)}"
      href="${url('architecture-drill', `${level.id}/${node.id}`)}"
      aria-label="Explore ${label} inside ${escape(node.title)}"
    >
      ${renderNodeLabel(node, 'layers')}
      <span class="drill-action">Explore ${label} ${renderIcon('chevron')}</span>
    </a>
  `;
}

// List the saved architecture diagrams by title.
function renderArchitectureNavigation(
  kind: ArchitectureKind, views: DiagramEntry[], selected: DiagramEntry | undefined,
  { projectUrl, actionsBusy }: ViewActions,
) {
  const drill = kind === 'architecture-drill';
  const name = drill ? 'Architecture Drill' : 'Architecture';
  const title = drill ? name : 'Architecture views';
  const description = drill
    ? 'Open a component to see how its parts work together.'
    : 'Explore the whole system or focus on a smaller part.';
  return /* HTML */ `
    <aside class="sidebar architecture-sidebar" aria-label="${name} navigation">
      ${renderAnalysisSidebarHeading(kind, title, { busy: actionsBusy })}
      <p class="sidebar-description">${description}</p>
      <h3 class="tiny-label saved-analysis-count">${views.length} SAVED</h3>
      <div class="flow-options">
        ${views
          .map(
            // Render each saved diagram with the selected view highlighted.
            (graph, index) => renderArchitectureOption(kind, graph, index, selected, projectUrl),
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
  const navigation = renderArchitectureNavigation('architecture', views, graph, {
    projectUrl, actionsBusy,
  });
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
        ${renderArchitectureDiagram(project, graph, projectUrl)}
        ${renderArchitectureNotes(graph, projectUrl)}
        <div class="scope-note">
          ${renderIcon('info')}
          <span>${formatText(graph.scope)}</span>
        </div>
      </article>
    </div>
  `;
}

// Keep every ancestor addressable, with a direct route up even on a bookmarked deep view.
function renderDrillTrail(level: ArchitectureDrillLevel, projectUrl: ProjectUrl) {
  const { id, trail, current } = level;
  const overview = projectUrl('architecture-drill', id);
  const parent = current?.parentId ? projectUrl('architecture-drill', `${id}/${current.parentId}`)
    : overview;
  return /* HTML */ `
    <nav class="area-breadcrumb drill-trail" aria-label="Architecture hierarchy">
      <a href="${overview}" ${current ? '' : 'aria-current="page"'}>Overview</a>
      ${trail.map(
        // The selected component closes the trail regardless of how deep this branch goes.
        (box) => /* HTML */ `
          <span class="drill-step">
            ${renderIcon('chevron')}
            <a
              href="${projectUrl('architecture-drill', `${id}/${box.id}`)}"
              ${box === current ? 'aria-current="page"' : ''}
            >${escape(box.title)}</a>
          </span>
        `,
      ).join('')}
      ${current ? /* HTML */ `
        <a class="drill-up" href="${parent}">${renderIcon('arrow')} Up one level</a>
      ` : ''}
    </nav>
  `;
}

// Replace the overview with the selected component's explanation and immediate subgraph.
export function renderArchitectureDrillView(
  project: BrowserProject, level: ArchitectureDrillLevel | undefined, options: ViewActions,
) {
  const views = project.architectureDrills || [];
  const navigation = renderArchitectureNavigation('architecture-drill', views, level, options);
  if (!level) return /* HTML */ `
    <div class="workspace architecture-workspace">
      ${navigation}
      <article class="architecture-content">
        <span class="eyebrow">ARCHITECTURE DRILL</span>
        <h2>Explore the architecture of ${escape(project.name)}</h2>
        <p class="lead">Start with the whole project or choose a subsystem to explore.</p>
      </article>
    </div>
  `;

  const focus = level.current ?? level;
  return /* HTML */ `
    <div class="workspace drill-workspace">
      ${navigation}
      <article class="drill-content" data-drill-id="${escape(level.id)}">
        <div class="content-heading">
          <div>
            ${renderAnalysisLabel('ARCHITECTURE DRILL', views, level.id)}
            <h2>${escape(level.title)}</h2>
          </div>
          ${renderAnalysisControls('architecture-drill', level.id, {
            busy: options.actionsBusy, sourceComparison: level.sourceComparison,
          })}
        </div>
        ${renderAnalysisFreshness(level.sourceComparison)}
        <p class="lead">${formatText(focus.description)}</p>
        ${renderSourceDisclosure(focus.sources)}
        ${renderArchitectureDiagram(project, level, options.projectUrl)}
        ${level.current ? '' : /* HTML */ `
          <div class="scope-note">
            ${renderIcon('info')}
            <span>${formatText(level.scope)}</span>
          </div>
        `}
      </article>
    </div>
  `;
}

// Render a component's description, source evidence, and navigable relationships.
export function renderNodeDetails(graph: DiagramGraph, node: ArchitectureNode) {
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

// Keep navigation, component count and arrow guidance together in the diagram header.
function renderDiagramCaption(
  project: BrowserProject, graph: Architecture | ArchitectureDrillLevel, projectUrl: ProjectUrl,
) {
  if ('trail' in graph) {
    const count = graph.nodes.length;
    const dashed = graph.edges.some(
      // Redirects and inferred connections use the same dashed path.
      (edge) => edge.inferred || edge.kind === 'redirect',
    );
    return /* HTML */ `
      <figcaption id="system-caption">
        ${renderDrillTrail(graph, projectUrl)}
        <span class="drill-count">${count} ${count === 1 ? 'component' : 'components'}</span>
        ${graph.edges.length ? /* HTML */ `
          <span class="diagram-legend">
            ${dashed ? /* HTML */ `
              <span><i class="oauth-dot"></i>Redirect or inferred connection</span>
            ` : ''}
            <span>Select an arrow for details</span>
          </span>
        ` : ''}
      </figcaption>
    `;
  }

  const overview = graph.id === 'overview' || graph.requestedQuestion === null;
  const label = overview ? 'System overview' : 'Focused architecture';
  return /* HTML */ `
    <figcaption id="system-caption">
      <span>${escape(project.name)} · ${label}</span>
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
  `;
}

// Render only the active diagram's cards, SVG paths and matching connection rows.
function renderArchitectureDiagram(
  project: BrowserProject, graph: Architecture | ArchitectureDrillLevel, projectUrl: ProjectUrl,
) {
  const caption = renderDiagramCaption(project, graph, projectUrl);
  const drill = 'trail' in graph ? graph : undefined;
  // A bookmarked component can lose its children after a rerun. Keep the return path.
  if (drill && !drill.nodes.length) return /* HTML */ `
    <figure class="system-figure" aria-labelledby="system-caption">
      ${caption}
      <p class="graph-empty">
        ${drill.current ? 'This component has no further breakdown.'
          : 'No components were identified in this scope.'}
      </p>
    </figure>
  `;

  const levels = groupGraphLevels<ArchitectureNode>(graph);
  const titles = new Map(graph.nodes.map(
    // Resolve component IDs to readable names for arrow labels and connection rows.
    (node) => [node.id, node.title],
  ));
  // A short chain can run left to right and wrap naturally on small screens.
  const inline = drill && levels.length === graph.nodes.length &&
    levels.length <= MAX_INLINE_DRILL_COMPONENTS;
  const rows = inline ? [levels.flat()] : levels;

  // Use ordinary links for branches and buttons for component details.
  const renderCard = (node: ArchitectureNode) =>
    drill ? renderDrillNode(node, drill, projectUrl) : renderGraphNode(node);
  const hasExplainedEdges = graph.edges.some(
    // Show the arrow interaction hint only when the diagram offers it.
    (edge) => edge.description?.trim(),
  );
  return /* HTML */ `
    <figure class="system-figure" aria-labelledby="system-caption">
      ${caption}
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
          rows
            .map(
              // Render the component cards in dependency order.
              (level) => /* HTML */ `
                <div class="graph-level">${level.map(renderCard).join('')}</div>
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
      ${drill ? '' : /* HTML */ `
        <div class="diagram-caption">
          ${renderIcon('info')}
          <p>
            Hover or focus a component to highlight its connections. Click it to view descriptions,
            sources, and related components in a dialog. Inferred relationships are marked
            explicitly.
            ${hasExplainedEdges ? 'Select an arrow to read its explanation.' : ''}
          </p>
        </div>
      `}
    </figure>
    ${!drill || graph.edges.length ? renderGraphConnections(graph, titles) : ''}
  `;
}

// Render source-backed connection rows using human-readable endpoint titles.
function renderGraphConnections(graph: DiagramGraph, titles: ReadonlyMap<string, string>) {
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
