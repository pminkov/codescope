import type { ClassDiagramAction } from '../../shared/analysis.js';
import type { BrowserProject, ClassAnalysis, ViewActions } from '../browser-types.js';
import { escapeHtml as escape, formatText } from '../content.js';
import { groupGraphLevels } from '../graph-routing.js';
import { renderAnalysisControls, renderAnalysisFreshness } from '../ui/analysis-controls.js';
import { renderIcon } from '../ui/icons.js';
import { renderAnalysisSidebarHeading } from '../ui/new-analysis.js';
import { renderSourceDisclosure, renderSourceList } from '../ui/source-links.js';

type CatalogClass = ClassAnalysis['classes'][number];
type ClassRelationship = ClassAnalysis['relationships'][number];
type ClassRelationshipKind = ClassRelationship['kind'];
type ClassMarkerScope = 'class' | 'class-help' | 'class-detail' | 'class-trail';
type ClassGraph = ReturnType<typeof getClassDiagram>;

export interface ClassDetailsTrailStep {
  id: string;
  name: string;
  connection?: {
    kind: ClassRelationshipKind;
    reversed: boolean;
  };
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

// List the saved class catalogs beside the action to discover a new one.
function renderClassNavigation(
  analyses: ClassAnalysis[], selected: ClassAnalysis | undefined,
  { projectUrl, actionsBusy }: ViewActions,
) {
  return /* HTML */ `
    <aside class="sidebar" aria-label="Saved Classes analyses">
      ${renderAnalysisSidebarHeading('classes', 'Saved analyses', { busy: actionsBusy })}
      ${analyses.length ? /* HTML */ `
        <nav class="flow-options">
          ${analyses.map(
            // Link to each independent class catalog and diagram.
            (analysis) => /* HTML */ `
              <a
                class="flow-option ${analysis.id === selected?.id ? 'active' : ''}"
                href="${projectUrl('classes', analysis.id)}"
                ${analysis.id === selected?.id ? 'aria-current="page"' : ''}
              >
                <strong>${escape(analysis.title)}</strong>
                ${renderIcon('arrow')}
              </a>
            `,
          ).join('')}
        </nav>
      ` : ''}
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
        <span>${classes.length} ${classes.length === 1 ? 'class' : 'classes'}</span>
      </div>
      ${classes.length ? /* HTML */ `
        <ul class="class-catalog-list">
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
  kind: ClassRelationshipKind, { path, index, scope = 'class' }: {
    path?: string; index?: number; scope?: ClassMarkerScope;
  },
) {
  const { marker, end } = CLASS_RELATIONSHIPS[kind];
  return /* HTML */ `
    <path
      ${index === undefined ? '' : `id="graph-edge-${index}"`}
      ${path ? `d="${path}"` : ''}
      ${kind === 'dependency' ? 'class="class-dependency-edge"' : ''}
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

// Render paths to be positioned by the same router used for Architecture.
function renderClassFigure(graph: ClassGraph) {
  const relationshipKinds = new Set(graph.edges.map(
    // Show legend entries for the relationship types on this diagram.
    (edge) => edge.kind,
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
        <svg class="graph-edges class-lines" aria-hidden="true">
          ${renderClassMarkers()}
          ${graph.edges.map(
            // Attach the UML endpoint at the side appropriate to its relationship type.
            ({ kind }, index) => renderClassConnector(kind, { index }),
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

// Show the drawn connections with source evidence and individual remove controls.
function renderClassConnections(graph: ClassGraph, busy: boolean) {
  const entries = new Map(graph.nodes.map(
    // Show names rather than internal identifiers on the connection list.
    (node) => [node.id, node.name],
  ));

  return /* HTML */ `
    <section class="graph-connections">
      <div class="section-label"><h3>Connections</h3><span>${graph.edges.length}</span></div>
      ${graph.edges.map(
        // Keep each visible connection independently editable.
        (edge, index) => /* HTML */ `
          <details class="edge-row" data-edge="${index}">
            <summary>
              <div>
                <span class="edge-ends">${escape(entries.get(edge.from))} →
                  ${escape(entries.get(edge.to))}</span>
                <strong>${CLASS_RELATIONSHIPS[edge.kind].label}</strong>
              </div>
              ${renderIcon('chevron')}
            </summary>
            <div class="edge-details class-edge-details">
              ${renderClassRelationshipButton(edge.kind)}
              <p>${formatText(edge.description)}</p>
              ${renderSourceDisclosure(edge.sources)}
              ${renderClassEdit('remove-relationship', 'Remove connection', busy, edge.id)}
            </div>
          </details>
        `,
      ).join('') || '<p class="lead">No connections in this diagram.</p>'}
    </section>
  `;
}

// Show the class list on first open, or restore the saved diagram on return.
export function renderClassesView(
  project: BrowserProject, analysis: ClassAnalysis | undefined, graph: ClassGraph | undefined,
  showCatalog: boolean, { projectUrl, actionsBusy }: ViewActions,
) {
  const navigation = renderClassNavigation(project.classAnalyses ?? [], analysis, {
    projectUrl, actionsBusy,
  });
  if (!analysis || !graph) return /* HTML */ `
    <div class="workspace architecture-workspace classes-workspace">
      ${navigation}
      <article class="architecture-content classes-content">
        <h2>Classes</h2>
        <p class="lead">Discover project classes and pin them to a UML diagram.</p>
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
          ${renderAnalysisControls('classes', analysis.id, {
            busy: actionsBusy, sourceComparison: analysis.sourceComparison,
          })}
        </div>
        ${renderAnalysisFreshness(analysis.sourceComparison)}
        ${analysis.diagram ? /* HTML */ `
          <div class="class-view-actions">
            ${graph.nodes.length ? /* HTML */ `
              <button type="button" class="button" data-toggle-class-catalog>
                ${showingDiagram ? 'Browse classes' : 'Show diagram'}
              </button>
            ` : ''}
            ${renderClassEdit('reset', 'Reset diagram', actionsBusy)}
          </div>
        ` : ''}
        ${showingDiagram
          ? renderClassFigure(graph) + renderClassConnections(graph, actionsBusy)
          : renderClassCatalog(analysis.classes)}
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

// Render an interactive UML connector arrow that opens the relationship notation guide.
function renderClassConnectionArrow(kind: ClassRelationshipKind) {
  const { label } = CLASS_RELATIONSHIPS[kind];
  return /* HTML */ `
    <button
      type="button"
      class="class-detail-connection-arrow"
      data-class-relationship="${kind}"
      aria-haspopup="dialog"
      aria-controls="class-relationship-dialog"
      aria-label="Explain ${label.toLowerCase()}"
      title="${label}"
    >
      <svg class="class-lines" width="46" height="16" viewBox="0 0 46 16" aria-hidden="true">
        ${renderClassConnector(kind, { path: 'M2 8H44', scope: 'class-detail' })}
      </svg>
    </button>
  `;
}

// Render the pin control, class link, UML arrow, and row disclosure for one connection.
function renderClassConnectionRow(
  { entry, relationship }: RelatedClassConnection, direction: ClassConnectionDirection,
  { currentId, pinned, expanded, busy }: ClassConnectionOptions,
) {
  const { id, kind, description, sources } = relationship;
  const detailsId = `class-connection-details-${escape(id)}`;
  const isExpanded = expanded.has(id);
  const evidence = renderSourceList(sources);
  const classLabel = `${direction} ${entry.name}`;
  const className = `<strong>${escape(entry.name)}</strong>`;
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
  const arrow = renderClassConnectionArrow(kind);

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
  return /* HTML */ `
    <div
      id="class-connections-${side}"
      class="class-detail-connection-column class-detail-connection-column-${side}"
    >
      <h3 class="class-detail-column-heading">${direction}</h3>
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

// Render the class summary and its side-by-side From and To connections inside the dialog.
export function renderClassDetails(
  analysis: ClassAnalysis, entry: CatalogClass, graph: ClassGraph, busy: boolean,
  { expanded = new Set() }: { expanded?: ReadonlySet<string> } = {},
) {
  const { incoming, outgoing } = groupRelatedClassConnections(analysis, entry.id);
  const options = { currentId: entry.id, pinned: graph.pinned, expanded, busy };
  const evidence = renderSourceList(entry.sources);

  return /* HTML */ `
    <p class="node-description">${formatText(entry.description)}</p>
    ${evidence ? /* HTML */ `
      <div class="class-detail-sources">${evidence}</div>
    ` : ''}
    <section class="node-relationships class-detail-connections">
      ${incoming.length || outgoing.length ? /* HTML */ `
        <svg class="class-detail-marker-defs" aria-hidden="true">
          ${renderClassMarkers('class-detail')}
        </svg>
        <div class="class-detail-connection-columns">
          ${renderClassConnectionDirection('From', incoming, options)}
          ${renderClassConnectionDirection('To', outgoing, options)}
        </div>
      ` : /* HTML */ `
        <p class="node-description">No relationships were identified for this class.</p>
      `}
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

// Render a clickable breadcrumb trail of visited classes with UML connectors between them.
export function renderClassDetailsTrail(trail: readonly ClassDetailsTrailStep[]) {
  if (!trail.length) return '';

  return /* HTML */ `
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
            >${escape(step.name)}</button>
            ${step.connection ? renderClassTrailConnector(step.connection) : /* HTML */ `
              <span class="class-details-trail-fallback" aria-hidden="true">→</span>
            `}
          </li>
        `,
      ).join('')}
    </ol>
  `;
}

// Render the Back and Pin or Unpin controls in the compact bar below the title.
export function renderClassDetailsActions(
  entry: CatalogClass, graph: ClassGraph, busy: boolean, canGoBack: boolean,
) {
  const pin = graph.pinned.has(entry.id)
    ? renderClassEdit('remove-class', 'Unpin', busy, entry.id, `Unpin ${entry.name}`)
    : renderClassEdit('pin', 'Pin', busy, entry.id, `Pin ${entry.name}`);

  return /* HTML */ `
    ${canGoBack ? /* HTML */ `
      <button
        type="button"
        class="button class-details-back"
        data-class-details-back
        aria-label="Back to previous class"
      >
        ${renderIcon('arrow')}
        Back
      </button>
    ` : ''}
    ${pin}
  `;
}
