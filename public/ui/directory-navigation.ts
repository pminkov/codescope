import { escapeHtml as escape, formatText } from '../content.js';
import { renderIcon } from './icons.js';

interface DirectoryNavigationNode {
  type: 'directory';
  path: string;
  name: string;
  children: (DirectoryNavigationNode | { type: 'file' })[];
  fileCount: number;
  title?: string;
  kind?: string;
  description?: string;
}

type DirectoryUrl = (path: string) => string;

export interface DirectoryNavigationOptions {
  expanded: ReadonlySet<string>;
  query: string;
  projectName: string;
  directoryUrl: DirectoryUrl;
}

// Link each path segment to its directory, starting at the project root.
export function renderDirectoryBreadcrumb(
  path: string, projectName: string, directoryUrl: DirectoryUrl,
  variant: 'heading' | 'bar' = 'heading',
) {
  if (!path) return `<h2>${escape(projectName)}</h2>`;

  const segments = path.split('/');
  const folder = variant === 'bar' ? renderIcon('folder') : '';
  const links = [`<a href="${escape(directoryUrl(''))}">${folder}${escape(projectName)}</a>`];
  let target = '';
  for (const segment of segments) {
    target = target ? target + '/' + segment : segment;
    const current = target === path ? ' aria-current="page"' : '';
    links.push(/* HTML */ `
      <span>
        ${renderIcon('chevron')}
        <a href="${escape(directoryUrl(target))}"${current}>${escape(segment)}</a>
      </span>
    `);
  }

  const trail = links.join(' ');
  return /* HTML */ `
    <nav class="directory-breadcrumb" aria-label="Directory path">
      ${variant === 'heading' ? `<h2>${trail}</h2>` : trail}
    </nav>
  `;
}

// Match a directory or any descendant against the search query.
function treeMatches(node: DirectoryNavigationNode, query: string): boolean {
  return (
    `${node.name} ${node.title || ''} ${node.description || ''} ${node.path}`
      .toLowerCase()
      .includes(query.toLowerCase()) ||
    node.children?.some(
      // Keep parent directories visible when a nested directory matches.
      (child) => child.type === 'directory' && treeMatches(child, query),
    )
  );
}

// Render a directory tree row and its expanded children.
export function renderDirectoryTree(
  node: DirectoryNavigationNode, selected: string, options: DirectoryNavigationOptions, depth = 0,
): string {
  const { expanded, query, projectName, directoryUrl } = options;
  if (!treeMatches(node, query)) return '';
  const children = node.children.filter(
    // Select only directory children for tree navigation.
    (child) => child.type === 'directory',
  );
  const isOpen = expanded.has(node.path) || Boolean(query);
  const label = node.path ? node.name : projectName;
  const slash = node.path ? '<span class="slash">/</span>' : '';

  return /* HTML */ `
    <li class="tree-item level-${Math.min(depth, 3)}">
      <div class="tree-row ${selected === node.path ? 'selected' : ''}">
        ${
          children.length
            ? /* HTML */ `
                <button
                  class="tree-toggle ${isOpen ? 'open' : ''}"
                  data-expand="${escape(node.path)}"
                  aria-expanded="${isOpen}"
                  aria-label="${isOpen ? 'Collapse' : 'Expand'} ${escape(label)}"
                >
                  ${renderIcon('chevron')}
                </button>
              `
            : /* HTML */ `
                <span class="tree-spacer"></span>
              `
        }
        <a
          href="${escape(directoryUrl(node.path))}"
          ${selected === node.path ? 'aria-current="page"' : ''}
        >
          ${renderIcon('folder')}
          <span>${escape(label)}${slash}</span>
          <small>${node.fileCount}</small>
        </a>
      </div>
      ${
        isOpen && children.length
          ? /* HTML */ `
              <ul>
                ${children
                  .map(
                    // Render each visible child with its selection and nesting depth.
                    (child) => renderDirectoryTree(child, selected, options, depth + 1),
                  )
                  .join('')}
              </ul>
            `
          : ''
      }
    </li>
  `;
}

// Format the file total for a directory in the project browser.
function formatFileCount({ fileCount }: DirectoryNavigationNode) {
  return [fileCount + (fileCount === 1 ? ' file' : ' files')];
}

// Render a subdirectory card with its description and file count.
function renderDirectoryCard<T extends DirectoryNavigationNode>(
  child: T, directoryUrl: DirectoryUrl, formatCounts: (child: T) => string[],
) {
  const SLASH = '<span class="slash">/</span>';

  return /* HTML */ `
    <a class="folder-card" href="${escape(directoryUrl(child.path))}">
      <div class="folder-card-top">
        ${renderIcon('folder')}
        <strong>${escape(child.name)}${SLASH}</strong>
        ${child.kind ? `<span class="kind">${escape(child.kind)}</span>` : ''}
        ${renderIcon('arrow-up-right')}
      </div>
      ${child.description ? `<p>${formatText(child.description)}</p>` : ''}
      <span class="file-count">
        ${formatCounts(child).map(
          // Let narrow cards stack complete counts without separating numbers from units.
          (count) => `<span>${escape(count)}</span>`,
        ).join('')}
      </span>
    </a>
  `;
}

// Preserve directory filtering feedback without rebuilding the selected content.
export function renderDirectorySearchResults(tree: string) {
  return tree
    ? /* HTML */ `
        <ul class="tree">
          ${tree}
        </ul>
      `
    : /* HTML */ `
        <p class="no-results">No directories match. Try another name or description.</p>
      `;
}

// Render the search field and the visible hierarchy for either directory browser.
export function renderDirectoryNavigation(
  root: DirectoryNavigationNode, selected: string, options: DirectoryNavigationOptions,
) {
  const tree = renderDirectoryTree(root, selected, options);
  return /* HTML */ `
    <label class="search-field">
      ${renderIcon('search')}
      <input
        id="directory-search"
        type="search"
        placeholder="Find a directory…"
        aria-label="Find a directory"
        value="${escape(options.query)}"
      />
      <kbd>/</kbd>
    </label>
    <nav id="tree-container" aria-label="Directory tree">
      ${renderDirectorySearchResults(tree)}
    </nav>
  `;
}

// Link immediate child folders to their view and show their recursive file counts.
export function renderSubdirectories<T extends DirectoryNavigationNode>(
  folders: T[], directoryUrl: DirectoryUrl, formatCounts: (child: T) => string[] = formatFileCount,
) {
  if (!folders.length) return '';
  return /* HTML */ `
    <section class="subdirectories">
      <div class="section-label">
        <h3>Subdirectories</h3>
        <span class="section-count">${folders.length.toLocaleString()}</span>
        <div class="folder-layout" role="group" aria-label="Directory layout">
          <button type="button" data-layout="grid" aria-pressed="true" title="Grid view">
            ${renderIcon('all')}
          </button>
          <button type="button" data-layout="list" aria-pressed="false" title="List view">
            ${renderIcon('list')}
          </button>
        </div>
      </div>
      <div class="folder-cards">
        ${folders.map(
          // Use the current view's route for each immediate child.
          (child) => renderDirectoryCard(child, directoryUrl, formatCounts),
        ).join('')}
      </div>
    </section>
  `;
}
