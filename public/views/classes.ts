import type { ClassDiagramAction } from '../../shared/analysis.js';
import type { FileScan, SourceSymbol } from '../../shared/code-scan.js';
import type { BrowserProject, ClassAnalysis, ViewActions } from '../browser-types.js';
import { ANALYSIS_TYPES, type ClassGraphKind } from '../analysis-types.js';
import { escapeHtml as escape, formatText } from '../content.js';
import { groupGraphLevels } from '../graph-routing.js';
import { renderAnalysisControls, renderAnalysisFreshness } from '../ui/analysis-controls.js';
import { renderIcon } from '../ui/icons.js';
import { renderAnalysisSidebarHeading } from '../ui/new-analysis.js';
import { renderSourceList } from '../ui/source-links.js';
import { formatMemberCount, renderSymbolLink, scanStatus } from './code-scan.js';

type CatalogClass = ClassAnalysis['classes'][number];
type ClassRelationship = ClassAnalysis['relationships'][number];
type ClassRelationshipKind = ClassRelationship['kind'];
type ClassMarkerScope =
  'class' | 'class-help' | 'class-detail' | 'class-trail' | 'class-connection';
type ClassGraph = ReturnType<typeof getClassDiagram>;

export interface ClassDetailsTrailStep {
  id: string;
  name: string;
  connection?: {
    kind: ClassRelationshipKind;
    reversed: boolean;
  };
}

export interface ClassCodeScanFile {
  path: string;
  scan?: FileScan;
  error?: string;
}

const CLASS_CONNECTION_DIRECTIONS = ['From', 'To'] as const;
type ClassConnectionDirection = (typeof CLASS_CONNECTION_DIRECTIONS)[number];

interface RelatedClassConnection {
  entry: CatalogClass;
  relationship: ClassRelationship;
}

interface ClassConnectionOptions {
  currentId: string;
  pinned: ReadonlySet<string>;
  expanded: ReadonlySet<string>;
  busy: boolean;
  showExplanation: boolean;
}

const CLASS_RELATIONSHIPS = {
  composition: {
    label: 'Composition', marker: 'diamond', end: 'start',
    meaning: 'Class A owns Class B as one of its parts. B’s lifetime is tied to A. ' +
      'The filled diamond marks the owner.',
  },
  association: {
    label: 'Association', marker: 'arrow', end: 'end',
    meaning: 'Class A keeps a reference to Class B so it can use it later. ' +
      'Class B can exist independently of Class A.',
  },
  dependency: {
    label: 'Dependency', marker: 'arrow', end: 'end',
    meaning: 'Class A relies on Class B to do some work. The dashed arrow points to Class B.',
  },
  inheritance: {
    label: 'Inheritance', marker: 'triangle', end: 'end',
    meaning: 'Class A is a more specific kind of Class B and inherits behavior from it. ' +
      'The hollow triangle points to the base class, B.',
  },
} as const satisfies Record<ClassRelationshipKind, {
  label: string; marker: string; end: 'start' | 'end'; meaning: string;
}>;

// Draw the explicitly pinned classes and their connections, respecting diagram removals.
export function getClassDiagram(analysis: ClassAnalysis) {
  const pinned = new Set(analysis.diagram?.expandedClassIds);
  for (const id of analysis.diagram?.hiddenClassIds ?? []) pinned.delete(id);
  const hiddenRelationships = new Set(analysis.diagram?.hiddenRelationshipIds);

  const nodes = analysis.classes.filter(
    // Keep every pinned class visible, including classes with no drawn connections.
    (entry) => pinned.has(entry.id),
  );
  const edges = analysis.relationships.filter(
    // Draw a relationship once both of its endpoints are pinned.
    ({ id, from, to }) => pinned.has(from) && pinned.has(to) && !hiddenRelationships.has(id),
  );

  return { nodes, edges, pinned };
}

// Index distinct neighbors across the full catalog, regardless of diagram edits.
export function getClassCatalogConnections(analysis: ClassAnalysis) {
  const connections = new Map(analysis.classes.map(
    // Keep isolated classes in the index so both counts can be zero.
    ({ id }) => [id, { incoming: new Set<string>(), outgoing: new Set<string>() }],
  ));
  for (const { from, to } of analysis.relationships) {
    if (from === to) continue;
    const source = connections.get(from);
    const target = connections.get(to);
    if (!source || !target) continue;

    source.outgoing.add(to);
    target.incoming.add(from);
  }

  return connections;
}

// List only the saved graphs belonging to the selected analysis type.
function renderClassNavigation(
  kind: ClassGraphKind, analyses: ClassAnalysis[], selected: ClassAnalysis | undefined,
  { projectUrl, actionsBusy }: ViewActions,
) {
  return /* HTML */ `
    <aside class="sidebar" aria-label="${ANALYSIS_TYPES[kind].label}">
      ${renderAnalysisSidebarHeading(kind, ANALYSIS_TYPES[kind].label, { busy: actionsBusy })}
      <nav class="flow-options">
        ${analyses.map(
          // Link to each independent class catalog and diagram.
          (analysis) => /* HTML */ `
            <a
              class="flow-option ${analysis.id === selected?.id ? 'active' : ''}"
              href="${projectUrl(kind, analysis.id)}"
              ${analysis.id === selected?.id ? 'aria-current="page"' : ''}
            >
              <strong>${escape(analysis.title)}</strong>
              ${renderIcon('arrow')}
            </a>
          `,
        ).join('')}
      </nav>
    </aside>
  `;
}

// Render a class button in the inventory or in the diagram.
function renderClassCard(entry: CatalogClass, inDiagram = false) {
  return /* HTML */ `
    <button
      type="button"
      class="${inDiagram ? 'system-node graph-node class-graph-node' : 'class-catalog-entry'}"
      ${inDiagram ? `id="graph-node-${escape(entry.id)}"` : ''}
      data-class-id="${escape(entry.id)}"
      aria-haspopup="dialog"
      aria-controls="class-details-dialog"
    >
      <strong class="class-card-name">${escape(entry.name)}</strong>
      <span class="class-card-source">${escape(entry.sources[0]?.path)}</span>
    </button>
  `;
}

// Normalize the displayed names and containing directories once for repeated searches.
export function createClassCatalogSearch(classes: CatalogClass[]) {
  const entries = classes.map(
    // A root-level declaration has no directory. Leave the filename out of the search.
    ({ id, name, sources }) => {
      const path = sources[0]?.path ?? '';
      const directory = path.substring(0, path.lastIndexOf('/'));
      return { id, name: name.toLowerCase(), directory: directory.toLowerCase() };
    },
  );

  // Keep duplicate class names independently selectable by matching their scanned IDs.
  return (query: string) => {
    const term = query.trim().toLowerCase();
    const matches = new Set<string>();
    for (const { id, name, directory } of entries) {
      if (name.includes(term) || directory.includes(term)) matches.add(id);
    }
    return matches;
  };
}

// Keep the total visible when a search narrows the list.
export function formatClassCatalogCount(total: number, visible = total) {
  const count = `${total} ${total === 1 ? 'class' : 'classes'}`;
  return visible === total ? count : `${visible} of ${count}`;
}

// Show all cataloged declarations with their paths to disambiguate repeated names.
function renderClassCatalog(classes: CatalogClass[]) {
  const ordered = classes.toSorted(
    // Sort repeated names by declaration path.
    (left, right) => left.name.localeCompare(right.name) ||
      (left.sources[0]?.path ?? '').localeCompare(right.sources[0]?.path ?? ''),
  );

  return /* HTML */ `
    <section class="class-catalog" aria-labelledby="class-catalog-title">
      <div class="section-label">
        <h3 id="class-catalog-title" tabindex="-1">Class catalog</h3>
        <span id="class-catalog-count" role="status">
          ${formatClassCatalogCount(classes.length)}
        </span>
        ${classes.length ? /* HTML */ `
          <label class="search-field">
            ${renderIcon('search')}
            <input
              id="class-catalog-search"
              type="search"
              aria-label="Search by class name or directory"
              aria-controls="class-catalog-list"
              placeholder="Search by class name or directory…"
              autocomplete="off"
            />
          </label>
        ` : ''}
      </div>
      ${classes.length ? /* HTML */ `
        <p id="class-catalog-empty" class="lead" hidden>No matching classes.</p>
        <ul id="class-catalog-list" class="class-catalog-list">
          ${ordered.map(
            // Keep each declaration individually inspectable.
            (entry) => `<li>${renderClassCard(entry)}</li>`,
          ).join('')}
        </ul>
      ` : '<p class="lead">No classes were identified.</p>'}
    </section>
  `;
}

// Give help examples their own marker IDs so they also work from the class catalog.
function renderClassMarkers(scope: ClassMarkerScope = 'class') {
  return /* HTML */ `
    <defs>
      <marker
        id="${scope}-diamond"
        class="class-diamond-marker"
        viewBox="0 0 16 12"
        refX="1"
        refY="6"
        markerWidth="16"
        markerHeight="12"
        markerUnits="userSpaceOnUse"
        orient="auto"
      >
        <path d="M1 6 8 2 15 6 8 10Z" />
      </marker>
      <marker
        id="${scope}-arrow"
        class="class-arrow-marker"
        viewBox="0 0 12 12"
        refX="11"
        refY="6"
        markerWidth="12"
        markerHeight="12"
        markerUnits="userSpaceOnUse"
        orient="auto"
      >
        <path d="M2 2 10 6 2 10" />
      </marker>
      <marker
        id="${scope}-triangle"
        class="class-triangle-marker"
        viewBox="0 0 16 14"
        refX="15"
        refY="7"
        markerWidth="16"
        markerHeight="14"
        markerUnits="userSpaceOnUse"
        orient="auto"
      >
        <path d="M2 1 14 7 2 13Z" />
      </marker>
    </defs>
  `;
}

// Use the same marker direction and line style in diagrams, legends, and help examples.
function renderClassConnector(
  kind: ClassRelationshipKind, { path, index, scope = 'class', className }: {
    path?: string; index?: number; scope?: ClassMarkerScope; className?: string;
  },
) {
  const { marker, end } = CLASS_RELATIONSHIPS[kind];
  const classes = [className, kind === 'dependency' ? 'class-dependency-edge' : '']
    .filter(Boolean)
    .join(' ');
  return /* HTML */ `
    <path
      ${index === undefined ? '' : `id="graph-edge-${index}"`}
      ${path ? `d="${path}"` : ''}
      ${classes ? `class="${classes}"` : ''}
      marker-${end}="url(#${scope}-${marker})"
    />
  `;
}

// Open relationship help from a type label, with a connector sample in the diagram legend.
function renderClassRelationshipButton(kind: ClassRelationshipKind, inLegend = false) {
  const { label } = CLASS_RELATIONSHIPS[kind];
  return /* HTML */ `
    <button
      type="button"
      class="class-relationship-button"
      data-class-relationship="${kind}"
      aria-haspopup="dialog"
      aria-controls="class-relationship-dialog"
      aria-label="Explain ${label.toLowerCase()}"
    >
      ${inLegend ? /* HTML */ `
        <svg class="class-lines" width="34" height="16" aria-hidden="true">
          ${renderClassConnector(kind, { path: 'M2 8H32' })}
        </svg>
      ` : renderIcon('info')}
      ${label}
    </button>
  `;
}

// Explain the selected notation with a self-contained two-class example.
export function renderClassRelationshipHelp(kind?: string) {
  if (!kind || !Object.hasOwn(CLASS_RELATIONSHIPS, kind)) return '';
  const relationshipKind = kind as ClassRelationshipKind;
  const { label, meaning } = CLASS_RELATIONSHIPS[relationshipKind];

  return /* HTML */ `
    <form class="source-heading" method="dialog">
      <h2 id="class-relationship-title">${label}</h2>
      <button type="submit" class="icon-button" aria-label="Close relationship help" autofocus>
        ×
      </button>
    </form>
    <div class="node-dialog-body class-relationship-help">
      <figure class="class-relationship-example" aria-label="UML connector example">
        <span>Class A</span>
        <svg class="class-lines" viewBox="0 0 120 24" aria-hidden="true">
          ${renderClassMarkers('class-help')}
          ${renderClassConnector(relationshipKind, { path: 'M1 12H119', scope: 'class-help' })}
        </svg>
        <span>Class B</span>
      </figure>
      <p id="class-relationship-description">${meaning}</p>
    </div>
  `;
}

// Render one clickable UML edge with a wide transparent stroke for pointer hit testing.
function renderClassGraphEdge(
  edge: ClassRelationship, index: number, names: ReadonlyMap<string, string>,
) {
  const fromName = names.get(edge.from) ?? edge.from;
  const toName = names.get(edge.to) ?? edge.to;
  const { label } = CLASS_RELATIONSHIPS[edge.kind];
  const summary = `${fromName} → ${toName} · ${label}`;

  return /* HTML */ `
    <a
      class="class-graph-edge"
      href="#class-connection-dialog"
      data-class-edge="${escape(edge.id)}"
      data-edge="${index}"
      aria-haspopup="dialog"
      aria-controls="class-connection-dialog"
      aria-label="${escape(`${fromName} to ${toName}, ${label}. View connection details.`)}"
    >
      <title>${escape(summary)}</title>
      <path id="graph-edge-hit-${index}" class="class-graph-edge-hit" />
      ${renderClassConnector(edge.kind, { index, className: 'class-graph-edge-line' })}
    </a>
  `;
}

// Place the arrow that opens UML help between the two class names.
export function renderClassConnectionTitle(
  fromName: string, toName: string, kind: ClassRelationshipKind, wrapNames = false,
) {
  const renderName = wrapNames ? renderClassName : escape;
  return /* HTML */ `
    <span>${renderName(fromName)}</span>
    ${renderClassConnectionArrow(kind, { scope: 'class-connection' })}
    <span>${renderName(toName)}</span>
  `;
}

// Show the saved explanation and evidence for a connection in the diagram or catalog.
export function renderClassConnectionDetails(relationship: ClassRelationship) {
  const evidence = renderSourceList(relationship.sources);

  return /* HTML */ `
    <p id="class-connection-description" class="node-description">
      ${formatText(relationship.description)}
    </p>
    ${evidence ? /* HTML */ `
      <div class="class-detail-sources">${evidence}</div>
    ` : ''}
  `;
}

// Render the diagram edit action for removing the inspected graph connection.
export function renderClassConnectionActions(relationship: ClassRelationship, busy: boolean) {
  return renderClassEdit('remove-relationship', 'Remove connection', busy, relationship.id);
}

// Render paths to be positioned by the same router used for Architecture.
function renderClassFigure(graph: ClassGraph) {
  const relationshipKinds = new Set(graph.edges.map(
    // Show legend entries for the relationship types on this diagram.
    (edge) => edge.kind,
  ));
  const names = new Map(graph.nodes.map(
    // Resolve pinned class IDs for arrow tooltips and accessible labels.
    (node) => [node.id, node.name],
  ));

  return /* HTML */ `
    <figure class="system-figure class-figure" aria-labelledby="class-diagram-title">
      <figcaption>
        <span id="class-diagram-title" tabindex="-1">Class diagram</span>
        <span class="diagram-legend">
          ${(Object.keys(CLASS_RELATIONSHIPS) as ClassRelationshipKind[]).filter(
            // Keep the legend limited to relationships currently visible.
            (kind) => relationshipKinds.has(kind),
          ).map(
            // Show the connector alongside its explanation trigger.
            (kind) => renderClassRelationshipButton(kind, true),
          ).join('')}
        </span>
      </figcaption>
      <div class="graph-canvas">
        <svg
          class="graph-edges class-lines"
          role="group"
          aria-label="Class diagram connections"
        >
          ${renderClassMarkers()}
          ${graph.edges.map(
            // Attach each UML edge inside a clickable link with a wider hit target.
            (edge, index) => renderClassGraphEdge(edge, index, names),
          ).join('')}
        </svg>
        ${groupGraphLevels(graph).map(
          // Render one row of measured class cards per dependency level.
          (nodes) => /* HTML */ `
            <div class="graph-level">
              ${nodes.map(
                // Give the router a measurable card for each pinned class.
                (entry) => renderClassCard(entry, true),
              ).join('')}
            </div>
          `,
        ).join('')}
      </div>
    </figure>
  `;
}

// Render a control for an edit to the current diagram.
function renderClassEdit(
  action: ClassDiagramAction, label: string, busy: boolean, targetId = '', name?: string,
) {
  return /* HTML */ `
    <button
      type="button"
      class="button ${action === 'pin' ? 'primary' : ''}"
      data-class-action="${action}"
      ${targetId ? `data-class-target="${escape(targetId)}"` : ''}
      ${name ? `aria-label="${escape(name)}"` : ''}
      ${action === 'reset' ? /* HTML */ `
        aria-haspopup="dialog"
        aria-controls="action-dialog"
      ` : ''}
      ${busy ? 'disabled' : ''}
    >${label}</button>
  `;
}

// Open the catalog until the user pins classes to the diagram.
export function renderClassesView(
  project: BrowserProject, analysis: ClassAnalysis | undefined, graph: ClassGraph | undefined,
  showCatalog: boolean, options: ViewActions & { kind: ClassGraphKind },
) {
  const { kind, actionsBusy } = options;
  const analyses = kind === 'class-graph' ? project.classGraphs : project.classAnalyses;
  const navigation = renderClassNavigation(kind, analyses ?? [], analysis, options);
  if (!analysis || !graph) return /* HTML */ `
    <div class="workspace architecture-workspace classes-workspace">
      ${navigation}
      <article class="architecture-content classes-content">
        <h2>${ANALYSIS_TYPES[kind].label}</h2>
        <p class="lead">${ANALYSIS_TYPES[kind].description}</p>
      </article>
    </div>
  `;
  const showingDiagram = graph.nodes.length > 0 && !showCatalog;

  return /* HTML */ `
    <div class="workspace architecture-workspace classes-workspace">
      ${navigation}
      <article class="architecture-content classes-content">
        <div class="content-heading">
          <div>
            <h2>${escape(analysis.title)}</h2>
            <p class="lead">${formatText(analysis.description)}</p>
          </div>
          ${renderAnalysisControls(kind, analysis.id, {
            busy: actionsBusy, sourceComparison: analysis.sourceComparison,
          })}
        </div>
        ${renderAnalysisFreshness(analysis.sourceComparison)}
        ${analysis.diagram && analysis.classes.length ? /* HTML */ `
          <div class="class-view-actions">
            ${graph.nodes.length ? /* HTML */ `
              <button type="button" class="button" data-toggle-class-catalog>
                ${showingDiagram ? 'Browse classes' : 'Show diagram'}
              </button>
            ` : ''}
            ${renderClassEdit('reset', 'Reset diagram', actionsBusy)}
            ${showingDiagram && graph.nodes.length < analysis.classes.length ? /* HTML */ `
              <span>Showing ${graph.nodes.length} of ${analysis.classes.length} classes</span>
            ` : ''}
          </div>
        ` : ''}
        ${showingDiagram ? renderClassFigure(graph) : renderClassCatalog(analysis.classes)}
        <div class="scope-note">
          ${renderIcon('info')}
          <span>${formatText(analysis.scope)}</span>
        </div>
      </article>
    </div>
  `;
}

// Group the class's catalog connections by their direction.
function groupRelatedClassConnections(analysis: ClassAnalysis, currentId: string) {
  const classes = new Map(analysis.classes.map(
    // Resolve each endpoint to a declaration in the catalog.
    (item) => [item.id, item],
  ));
  const incoming: RelatedClassConnection[] = [];
  const outgoing: RelatedClassConnection[] = [];
  for (const relationship of analysis.relationships) {
    const { from, to } = relationship;
    if (from !== currentId && to !== currentId) continue;
    const isOutgoing = from === currentId;
    const entry = classes.get(isOutgoing ? to : from);
    if (!entry) continue;

    const group = isOutgoing ? outgoing : incoming;
    group.push({ entry, relationship });
  }

  return { incoming, outgoing };
}

// Toggle a connected class's membership in the diagram from its connection row.
function renderClassConnectionPin(
  entry: CatalogClass, relationshipId: string, pinned: boolean, busy: boolean,
) {
  const label = escape(`Pin ${entry.name}`);

  return /* HTML */ `
    <button
      type="button"
      class="button class-detail-connection-pin"
      data-class-action="${pinned ? 'remove-class' : 'pin'}"
      data-class-target="${escape(entry.id)}"
      data-class-connection-pin="${escape(relationshipId)}"
      aria-label="${label}"
      aria-pressed="${pinned}"
      title="${pinned ? escape(`Unpin ${entry.name}`) : label}"
      ${busy ? 'disabled' : ''}
    >${pinned ? 'Pinned' : 'Pin'}</button>
  `;
}

// AI rows open the specific connection. Other arrows explain the UML symbol directly.
function renderClassConnectionArrow(
  kind: ClassRelationshipKind, { scope, connection }: {
    scope: 'class-detail' | 'class-connection';
    connection?: { id: string; direction: ClassConnectionDirection; name: string };
  },
) {
  const { label } = CLASS_RELATIONSHIPS[kind];
  const trigger = connection
    ? `data-class-edge="${escape(connection.id)}"` : `data-class-relationship="${kind}"`;
  const action = connection
    ? `View connection ${connection.direction.toLowerCase()} ${connection.name} (${label})`
    : `Explain ${label.toLowerCase()}`;

  return /* HTML */ `
    <button
      type="button"
      class="class-detail-connection-arrow"
      ${trigger}
      aria-haspopup="dialog"
      aria-controls="${connection ? 'class-connection-dialog' : 'class-relationship-dialog'}"
      aria-label="${escape(action)}"
      title="${connection ? escape(action) : label}"
    >
      <svg class="class-lines" width="46" height="16" viewBox="0 0 46 16" aria-hidden="true">
        ${scope === 'class-connection' ? renderClassMarkers(scope) : ''}
        ${renderClassConnector(kind, { path: 'M2 8H44', scope })}
      </svg>
    </button>
  `;
}

// Let long identifiers wrap between words without adding spaces to the class name.
function renderClassName(name: string) {
  return escape(name).replace(/([a-z0-9])([A-Z])/g, '$1<wbr>$2');
}

// Render the pin control, class link, UML arrow, and row disclosure for one connection.
function renderClassConnectionRow(
  { entry, relationship }: RelatedClassConnection, direction: ClassConnectionDirection,
  { currentId, pinned, expanded, busy, showExplanation }: ClassConnectionOptions,
) {
  const { id, kind, description, sources } = relationship;
  const detailsId = `class-connection-details-${escape(id)}`;
  const isExpanded = expanded.has(id);
  const evidence = renderSourceList(sources);
  const classLabel = `${direction} ${entry.name}`;
  const className = `<strong>${renderClassName(entry.name)}</strong>`;
  const isFrom = direction === 'From';
  const pin = entry.id === currentId
    ? ''
    : renderClassConnectionPin(entry, id, pinned.has(entry.id), busy);
  const controls = `<div class="class-detail-connection-controls">${pin}</div>`;
  const classControl = /* HTML */ `
    <div class="class-detail-connection-class">
      ${entry.id === currentId ? /* HTML */ `
        <span class="class-detail-connection-name">${className}</span>
      ` : /* HTML */ `
        <button
          type="button"
          class="class-detail-connection-name"
          data-class-id="${escape(entry.id)}"
          data-class-connection-id="${escape(id)}"
          aria-label="${escape(classLabel)}"
        >
          ${className}
        </button>
      `}
    </div>
  `;
  const arrow = renderClassConnectionArrow(kind, {
    scope: 'class-detail',
    connection: showExplanation ? { id, direction, name: entry.name } : undefined,
  });

  return /* HTML */ `
    <li>
      <div
        class="class-detail-connection-row"
        data-class-connection-details="${escape(id)}"
        aria-expanded="${isExpanded}"
        aria-controls="${detailsId}"
      >
        ${isFrom ? `${controls}${classControl}${arrow}` : `${arrow}${classControl}${controls}`}
      </div>
      <div
        id="${detailsId}"
        class="class-detail-connection-body"
        ${isExpanded ? '' : 'hidden'}
      >
        <p class="node-description">${formatText(description)}</p>
        ${evidence}
      </div>
    </li>
  `;
}

// Render one side-by-side column of connections with its heading and empty state.
function renderClassConnectionDirection(
  direction: ClassConnectionDirection, connections: RelatedClassConnection[],
  options: ClassConnectionOptions,
) {
  const side = direction.toLowerCase();
  const kind = direction === 'From' ? 'incoming' : 'outgoing';
  const neighbors = new Set(connections.map(
    // Match the catalog count while keeping each relationship's evidence in its own row.
    ({ entry }) => entry.id,
  ));
  neighbors.delete(options.currentId);

  return /* HTML */ `
    <div
      id="class-connections-${side}"
      class="class-detail-connection-column class-detail-connection-column-${side}"
    >
      <h3 class="class-detail-column-heading">${direction} ${neighbors.size}</h3>
      ${connections.length ? /* HTML */ `
        <ul class="class-detail-connection-list">
          ${connections.map(
            // Preserve the catalog's order within each direction.
            (connection) => renderClassConnectionRow(connection, direction, options),
          ).join('')}
        </ul>
      ` : `<p class="node-description class-detail-empty">No ${kind} connections.</p>`}
    </div>
  `;
}

// Give the selected class and its own diagram controls a single, distinct place between the lists.
function renderCurrentClass(entry: CatalogClass, graph: ClassGraph, busy: boolean) {
  const evidence = renderSourceList(entry.sources);
  const pin = graph.pinned.has(entry.id)
    ? renderClassEdit('remove-class', 'Unpin', busy, entry.id, `Unpin ${entry.name}`)
    : renderClassEdit('pin', 'Pin', busy, entry.id, `Pin ${entry.name}`);

  return /* HTML */ `
    <article class="class-detail-current">
      <header>
        <h2 id="class-details-title">${renderClassName(entry.name)}</h2>
        <div id="class-details-actions">
          ${pin}
          ${entry.sources.length ? /* HTML */ `
            <button
              type="button"
              class="button class-details-code-scan"
              data-class-code-scan="${escape(entry.id)}"
              aria-haspopup="dialog"
              aria-controls="class-code-scan-dialog"
            >
              ${renderIcon('scan')}
              Code Scan
            </button>
          ` : ''}
        </div>
      </header>
      <p class="node-description">${formatText(entry.description)}</p>
      ${evidence}
    </article>
  `;
}

// Read the selected class first, then place its incoming and outgoing connections on either side.
export function renderClassDetails(
  analysis: ClassAnalysis, entry: CatalogClass, graph: ClassGraph, busy: boolean,
  { expanded = new Set(), kind }: { expanded?: ReadonlySet<string>; kind?: ClassGraphKind } = {},
) {
  const { incoming, outgoing } = groupRelatedClassConnections(analysis, entry.id);
  const options = {
    currentId: entry.id, pinned: graph.pinned, expanded, busy,
    showExplanation: kind === 'class-graph-ai',
  };

  return /* HTML */ `
    <section class="class-detail-connections">
      ${incoming.length || outgoing.length ? /* HTML */ `
        <svg class="class-detail-marker-defs" aria-hidden="true">
          ${renderClassMarkers('class-detail')}
        </svg>
      ` : ''}
      ${renderCurrentClass(entry, graph, busy)}
      ${renderClassConnectionDirection('From', incoming, options)}
      ${renderClassConnectionDirection('To', outgoing, options)}
    </section>
  `;
}

// Render one compact UML connector in the trail, matching the relationship's actual direction.
function renderClassTrailConnector(
  { kind, reversed }: NonNullable<ClassDetailsTrailStep['connection']>,
) {
  const { label } = CLASS_RELATIONSHIPS[kind];
  const path = reversed ? 'M36 8H2' : 'M2 8H36';
  return /* HTML */ `
    <button
      type="button"
      class="class-details-trail-connector"
      data-class-relationship="${kind}"
      aria-haspopup="dialog"
      aria-controls="class-relationship-dialog"
      aria-label="Explain ${label.toLowerCase()}"
      title="${label}"
    >
      <svg class="class-lines" width="38" height="16" viewBox="0 0 38 16" aria-hidden="true">
        ${renderClassConnector(kind, { path, scope: 'class-trail' })}
      </svg>
    </button>
  `;
}

// End the visit trail at the selected class so the last connector has a visible endpoint.
export function renderClassDetailsTrail(
  trail: readonly ClassDetailsTrailStep[], currentName: string,
) {
  if (!trail.length) return '';

  return /* HTML */ `
    <button
      type="button"
      class="button class-details-back"
      data-class-details-back
      aria-label="Back to previous class"
    >
      ${renderIcon('arrow')}
      Back
    </button>
    <svg class="class-detail-marker-defs" aria-hidden="true">
      ${renderClassMarkers('class-trail')}
    </svg>
    <ol class="class-details-trail-list">
      ${trail.map(
        // Show each visited class followed by the connector taken to reach the next class.
        (step, index) => /* HTML */ `
          <li class="class-details-trail-item">
            <button
              type="button"
              class="class-details-trail-class"
              data-class-trail-index="${index}"
              aria-label="Return to ${escape(step.name)}"
            >${renderClassName(step.name)}</button>
            ${step.connection ? renderClassTrailConnector(step.connection) : /* HTML */ `
              <span class="class-details-trail-fallback" aria-hidden="true">→</span>
            `}
          </li>
        `,
      ).join('')}
      <li class="class-details-trail-current" aria-current="location">
        ${renderClassName(currentName)}
      </li>
    </ol>
  `;
}

// Flatten nested declarations so inner classes and types remain searchable.
function flattenSymbols(symbols: SourceSymbol[]): SourceSymbol[] {
  const result: SourceSymbol[] = [];
  const stack = [...symbols].reverse();
  for (let symbol = stack.pop(); symbol; symbol = stack.pop()) {
    result.push(symbol);
    for (let i = symbol.children.length - 1; i >= 0; i -= 1) stack.push(symbol.children[i]);
  }

  return result;
}

// Measure distance from a symbol declaration to the closest cited source line.
function symbolDistance(symbol: SourceSymbol, lines: number[]) {
  if (!lines.length) return 0;
  let best = Number.POSITIVE_INFINITY;
  for (const line of lines) {
    if (line >= symbol.line && line <= symbol.endLine) return 0;
    const distance = Math.min(Math.abs(symbol.line - line), Math.abs(symbol.endLine - line));
    if (distance < best) best = distance;
  }

  return best;
}

// Extract the trailing identifier from a namespace- or module-qualified symbol name.
function shortSymbolName(name: string) {
  return name.split(/\.|::/).at(-1) || name;
}

// Locate the scanned declaration matching a cataloged class inside one source file.
export function findClassSymbols(
  entry: CatalogClass, path: string, symbols: SourceSymbol[],
): SourceSymbol[] {
  const all = flattenSymbols(symbols);
  if (!all.length) return [];

  const fileSources = entry.sources.filter(
    // Restrict line and symbol hints to citations in this file.
    (source) => source.path === path,
  );
  const citedLines = fileSources.map(
    // Collect cited line numbers to disambiguate repeated declaration names.
    (source) => source.line,
  );
  const names = new Set<string>([entry.name, shortSymbolName(entry.name)]);
  for (const source of fileSources) {
    if (!source.symbol) continue;
    names.add(source.symbol);
    names.add(shortSymbolName(source.symbol));
  }

  const pickMatches = (matches: SourceSymbol[]) => {
    if (matches.length <= 1 || !citedLines.length) return matches;
    const sorted = matches.toSorted(
      // Prefer the declaration whose range contains or lies closest to a cited line.
      (left, right) => symbolDistance(left, citedLines) - symbolDistance(right, citedLines),
    );
    return [sorted[0]];
  };

  const classByName = all.filter(
    // Match class-like declarations by exact or trailing name first.
    (symbol) => symbol.kind === 'class' && names.has(symbol.name),
  );
  if (classByName.length) return pickMatches(classByName);

  const classByLine = all.filter(
    // Fall back to a class declaration enclosing or starting near a cited line.
    (symbol) => symbol.kind === 'class' && symbolDistance(symbol, citedLines) <= 3,
  );
  if (classByLine.length) return pickMatches(classByLine);

  const functionByName = all.filter(
    // Match factory or constructor functions when no class keyword was parsed.
    (symbol) => symbol.kind === 'function' && names.has(symbol.name),
  );
  return pickMatches(functionByName);
}

// Render one symbol and its nested members inside the class Code Scan modal.
function renderScannedMember(path: string, symbol: SourceSymbol): string {
  const isClass = symbol.kind === 'class';
  const children = symbol.children.length
    ? /* HTML */ `
        <ul class="scan-symbols">
          ${symbol.children.map(
            // Keep methods and nested declarations grouped beneath their parent.
            (child) => renderScannedMember(path, child),
          ).join('')}
        </ul>
      `
    : '';

  return /* HTML */ `
    <li class="scan-symbol scan-${symbol.kind}">
      <span class="scan-symbol-kind">${isClass ? 'type' : 'fn'}</span>
      <div>${renderSymbolLink({ path }, symbol)}${children}</div>
    </li>
  `;
}

// Format a class declaration's line range and line count for the scan card header.
function formatClassLineSummary(symbol: SourceSymbol) {
  const range = symbol.endLine > symbol.line
    ? `L${symbol.line}–L${symbol.endLine}` : `L${symbol.line}`;
  const lineCount = Math.max(1, symbol.endLine - symbol.line + 1);
  return `${range} · ${lineCount.toLocaleString()} ${lineCount === 1 ? 'line' : 'lines'}`;
}

// Render one matched class declaration with its source link, starting line, and methods.
function renderMatchedClassSymbol(path: string, language: string, symbol: SourceSymbol) {
  const members = symbol.children.length ? formatMemberCount(symbol.children) : '0 methods';
  const kindBadge = symbol.kind === 'class' ? 'type' : 'fn';

  return /* HTML */ `
    <section class="scan-file class-code-scan-card">
      <header class="scan-file-heading">
        <div>
          <h4>
            <button
              type="button"
              class="file-button"
              data-source="${escape(path)}"
              data-line="${symbol.line}"
              data-symbol="${escape(symbol.name)}"
            >${escape(path)}</button>
          </h4>
          <span>${escape(language || 'Source')} · ${formatClassLineSummary(symbol)}</span>
        </div>
        <div class="scan-file-count">
          <strong>${members}</strong>
        </div>
      </header>
      <ul class="scan-symbols">
        <li class="scan-symbol scan-${symbol.kind}">
          <span class="scan-symbol-kind">${kindBadge}</span>
          <div>
            ${renderSymbolLink({ path }, symbol)}
            ${symbol.children.length ? /* HTML */ `
              <ul class="scan-symbols">
                ${symbol.children.map(
                  // Render each method or nested declaration beneath the class definition.
                  (child) => renderScannedMember(path, child),
                ).join('')}
              </ul>
            ` : /* HTML */ `
              <p class="scan-empty class-code-scan-empty">No methods declared in this class.</p>
            `}
          </div>
        </li>
      </ul>
    </section>
  `;
}

// Render a fallback card when a file could not be parsed or no matching class was found.
function renderUnmatchedClassScan(entry: CatalogClass, file: ClassCodeScanFile) {
  const cited = entry.sources.find(
    // Link directly to the saved citation line when no AST declaration matched.
    (source) => source.path === file.path,
  );
  const status = file.error || (file.scan ? scanStatus(file.scan) : '') ||
    `No matching class declaration found for ${entry.name} in this file.`;
  const language = file.scan?.language || 'Source';

  return /* HTML */ `
    <section class="scan-file class-code-scan-card">
      <header class="scan-file-heading">
        <div>
          <h4>
            <button
              type="button"
              class="file-button"
              data-source="${escape(file.path)}"
              ${cited ? `data-line="${cited.line}"` : ''}
              data-symbol="${escape(entry.name)}"
            >${escape(file.path)}</button>
          </h4>
          <span>
            ${escape(language)}${cited ? ` · Cited at L${cited.line}` : ''}
          </span>
        </div>
      </header>
      <p class="scan-status">${escape(status)}</p>
    </section>
  `;
}

// Render the Code Scan modal body for one class across its source files.
export function renderClassCodeScan(entry: CatalogClass, files: readonly ClassCodeScanFile[]) {
  if (!files.length) {
    return '<p class="node-description">No source files are linked to this class.</p>';
  }

  const matched = files.flatMap(
    // Keep files whose scanned AST contains a matching declaration for this class.
    (file) => {
      if (!file.scan) return [];
      const symbols = findClassSymbols(entry, file.path, file.scan.symbols);
      return symbols.length ? [{ file, scan: file.scan, symbols }] : [];
    },
  );

  if (matched.length) {
    return /* HTML */ `
      <p class="scan-count-note class-code-scan-note">
        Select the class or any method to open its definition in source.
      </p>
      <div class="scan-files">
        ${matched.map(
          // Show any partial-parse notice alongside each matched declaration card.
          ({ file, scan, symbols }) => {
            const status = scanStatus(scan);
            return (status ? `<p class="scan-status">${escape(status)}</p>` : '') +
              symbols.map(
                // Render each matching declaration and its methods.
                (symbol) => renderMatchedClassSymbol(file.path, scan.language, symbol),
              ).join('');
          },
        ).join('')}
      </div>
    `;
  }

  return /* HTML */ `
    <div class="scan-files">
      ${files.map(
        // Show parse errors or missing-symbol guidance with a direct file link.
        (file) => renderUnmatchedClassScan(entry, file),
      ).join('')}
    </div>
  `;
}
