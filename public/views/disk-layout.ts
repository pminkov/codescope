import type { DiskLayoutAnalysis, ViewActions } from '../browser-types.js';
import { escapeHtml as escape, formatText } from '../content.js';
import { renderAnalysisControls, renderAnalysisFreshness } from '../ui/analysis-controls.js';
import { renderIcon } from '../ui/icons.js';
import { renderSourceDisclosure } from '../ui/source-links.js';

type DiskLayoutGroup = DiskLayoutAnalysis['groups'][number];
type StorageDestination = DiskLayoutGroup['destinations'][number];
type StorageEntry = StorageDestination['entries'][number];

interface StorageTree {
  entries: StorageEntry[];
  children: Map<string, StorageNode>;
}

interface StorageNode extends StorageTree {
  name: string;
  container: boolean;
}

// Build a directory or prefix tree from the writer's relative paths.
function buildStorageTree(entries: StorageEntry[]) {
  const root: StorageTree = { entries: [], children: new Map() };

  for (const entry of entries) {
    const segments = entry.path?.split('/') ?? [];
    let parent = root;

    for (const [index, segment] of segments.entries()) {
      const container = index < segments.length - 1 ||
        entry.kind === 'directory' || entry.kind === 'prefix';
      // An object key can share its name with the prefix of other keys.
      const name = container ? `${segment}/` : segment;
      let node = parent.children.get(name);
      if (!node) {
        node = { name, container, entries: [], children: new Map() };
        parent.children.set(name, node);
      }
      parent = node;
    }

    parent.entries.push(entry);
  }

  return root;
}

// Explain what is written at a path and link to the code that writes it.
function renderStorageEntries(entries: StorageEntry[]) {
  return entries.map(
    // A path can have multiple writers with different behavior.
    ({ description, sources }) => /* HTML */ `
      <div class="disk-layout-entry">
        <p>${formatText(description)}</p>
        ${renderSourceDisclosure(sources)}
      </div>
    `,
  ).join('');
}

// Present nested paths, including shared parent directories and prefixes.
function renderStorageTree(children: StorageTree['children']): string {
  if (!children.size) return '';

  return /* HTML */ `
    <ul class="disk-layout-tree" role="list">
      ${[...children.values()].map(
        // Display each path segment alongside any writes to that exact path.
        (node) => /* HTML */ `
          <li>
            <div class="disk-layout-path">
              ${renderIcon(node.container ? 'folder' : 'file')}
              <code>${escape(node.name || '""')}</code>
            </div>
            ${renderStorageEntries(node.entries)}
            ${renderStorageTree(node.children)}
          </li>
        `,
      ).join('')}
    </ul>
  `;
}

// Label each destination with its backend and the base path used by its writers.
function renderStorageDestination(destination: StorageDestination) {
  const { backend, rootPath, entries } = destination;
  const tree = buildStorageTree(entries);

  return /* HTML */ `
    <section class="disk-layout-destination">
      <h3 class="disk-layout-root">
        <strong>${escape(backend)}</strong>
        ${rootPath === null ? '<span>Root path unknown</span>' : `<code>${escape(rootPath)}</code>`}
      </h3>
      ${renderStorageEntries(tree.entries)}
      ${renderStorageTree(tree.children)}
    </section>
  `;
}

// Show related writes together, with a backend summary before the group is expanded.
function renderStorageGroup({ name, description, destinations }: DiskLayoutGroup, open: boolean) {
  const backends = new Set(destinations.map(
    // List each backend once even when the group uses several roots on it.
    (destination) => destination.backend,
  ));

  return /* HTML */ `
    <details class="disk-layout-group" ${open ? 'open' : ''}>
      <summary>
        ${renderIcon('chevron')}
        <strong>${escape(name)}</strong>
        <span>${escape([...backends].join(' · '))}</span>
      </summary>
      <div class="disk-layout-group-body">
        <p>${formatText(description)}</p>
        ${destinations.map(renderStorageDestination).join('')}
      </div>
    </details>
  `;
}

// Show saved queries and the storage layout for the selected analysis.
export function renderDiskLayoutView(
  analyses: DiskLayoutAnalysis[], selected: DiskLayoutAnalysis,
  { projectUrl, actionsBusy }: ViewActions,
) {
  const { id, title, description, sources, groups, notes, sourceComparison } = selected;

  return /* HTML */ `
    <div class="workspace disk-layout-workspace">
      <aside class="sidebar" aria-label="Disk Layout analyses">
        <div class="sidebar-heading"><h2>Disk Layout</h2></div>
        <nav class="flow-options disk-layout-saved" aria-label="Saved analyses">
          ${analyses.map(
            // Mark the saved analysis that owns the visible storage groups.
            (analysis) => /* HTML */ `
              <a
                class="flow-option ${analysis.id === id ? 'active' : ''}"
                href="${escape(projectUrl('disk-layout', analysis.id))}"
                ${analysis.id === id ? 'aria-current="page"' : ''}
              >
                <strong>${escape(analysis.title)}</strong>
              </a>
            `,
          ).join('')}
        </nav>
      </aside>
      <article>
        <div class="content-heading">
          <div>
            <h2>${escape(title)}</h2>
            <p class="lead">${formatText(description)}</p>
            ${renderSourceDisclosure(sources)}
          </div>
          ${renderAnalysisControls('disk-layout', id, { busy: actionsBusy, sourceComparison })}
        </div>
        ${renderAnalysisFreshness(sourceComparison)}
        ${groups.length ? /* HTML */ `
          <div class="disk-layout-groups">
            ${groups.map(
              // Open a single group so its paths are immediately visible.
              (group) => renderStorageGroup(group, groups.length === 1),
            ).join('')}
          </div>
        ` : '<p class="disk-layout-empty">No matching storage writes found.</p>'}
        ${notes.length ? /* HTML */ `
          <section class="disk-layout-notes">
            <h3>Notes</h3>
            <ul>
              ${notes.map(
                // Preserve source and runtime limitations after the layout.
                (note) => `<li>${formatText(note)}</li>`,
              ).join('')}
            </ul>
          </section>
        ` : ''}
      </article>
    </div>
  `;
}
