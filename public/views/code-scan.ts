import type { FileNode, FileScan, ScannedFile, SourceSymbol } from '../../shared/code-scan.js';
import type { CodeScanView, ScanDirectoryView } from '../code-scan.js';
import { escapeHtml as escape } from '../content.js';
import { renderIcon } from '../ui/icons.js';
import { renderSidebarToggle } from '../ui/new-analysis.js';
import { renderLanguageBreakdown } from './scan-languages.js';
import {
  renderDirectoryBreadcrumb, renderDirectoryNavigation, renderSubdirectories,
  type DirectoryNavigationOptions,
} from '../ui/directory-navigation.js';

// Link a symbol to its current source line using the shared source preview dialog.
export function renderSymbolLink(
  file: Pick<ScannedFile, 'path'>, symbol: SourceSymbol, includeLine = true,
) {
  const line = includeLine ? `<span class="scan-line">L${symbol.line}</span>` : '';
  return /* HTML */ `
    <button
      type="button"
      class="scan-symbol-link"
      data-source="${escape(file.path)}"
      data-line="${symbol.line}"
      data-symbol="${escape(symbol.name)}"
    ><code>${escape(symbol.name)}</code>${line}</button>
  `;
}

// Describe the count of direct members shown beneath a collapsible type declaration.
export function formatMemberCount(children: SourceSymbol[]) {
  const allFunctions = children.every(
    // Prefer "methods" when every direct child is a function declaration.
    (child) => child.kind === 'function',
  );
  const noun = allFunctions ? 'method' : 'member';
  return `${children.length.toLocaleString()} ${children.length === 1 ? noun : noun + 's'}`;
}

// Render a type's aligned source link, member disclosure control, and line number.
function renderCollapsibleSymbolHeader(
  file: ScannedFile, symbol: SourceSymbol, membersId: string,
) {
  const memberCount = formatMemberCount(symbol.children);
  const toggleLabel = `${symbol.name}, ${memberCount}`;

  return /* HTML */ `
    <div class="scan-symbol-row">
      ${renderSymbolLink(file, symbol, false)}
      <button
        type="button"
        class="scan-symbol-toggle"
        data-scan-toggle="${escape(toggleLabel)}"
        aria-expanded="true"
        aria-controls="${membersId}"
        aria-label="Collapse ${escape(toggleLabel)}"
      >
        <span>${memberCount}</span>
        ${renderIcon('chevron')}
      </button>
      <span class="scan-line">L${symbol.line}</span>
    </div>
  `;
}

// Place a type's members or a function's nested declarations beneath its source link.
function renderSymbol(
  file: ScannedFile, symbol: SourceSymbol, nextId: { value: number },
): string {
  const isClass = symbol.kind === 'class';
  const hasChildren = symbol.children.length > 0;

  if (isClass && hasChildren) {
    const membersId = `scan-members-${++nextId.value}`;
    const children = renderSymbols(file, symbol.children, nextId, membersId);

    return /* HTML */ `
      <li class="scan-symbol scan-class">
        <span class="scan-symbol-kind">type</span>
        <div>
          ${renderCollapsibleSymbolHeader(file, symbol, membersId)}
          ${children}
        </div>
      </li>
    `;
  }

  const link = renderSymbolLink(file, symbol);
  const children = hasChildren ? renderSymbols(file, symbol.children, nextId) : '';

  return /* HTML */ `
    <li class="scan-symbol scan-${symbol.kind}">
      <span class="scan-symbol-kind">${isClass ? 'type' : 'fn'}</span>
      <div>${link}${children}</div>
    </li>
  `;
}

// Render nested classes and named functions without flattening their ownership.
function renderSymbols(
  file: ScannedFile, symbols: SourceSymbol[], nextId: { value: number }, id = '',
) {
  const idAttr = id ? ` id="${id}"` : '';
  return `<ul${idAttr} class="scan-symbols">${symbols.map(
    // Class methods and nested named functions stay beneath their containing symbol.
    (symbol) => renderSymbol(file, symbol, nextId),
  ).join('')}</ul>`;
}

// Explain incomplete inventories rather than presenting them as empty source files.
export function scanStatus(file: Pick<FileScan, 'status'>) {
  if (file.status === 'unsupported')
    return 'Symbol extraction is not yet supported for this language. ' +
      'Open the file to inspect its source.';
  if (file.status === 'unavailable')
    return 'Could not scan this file. It may be unreadable, binary, ' +
      'or over the 1 MB preview limit.';
  if (file.status === 'partial')
    return 'Some syntax could not be parsed. The symbol list may be incomplete.';

  return '';
}

// Link readable filenames to their preview and show other names as plain text.
function renderFileName(file: Pick<FileNode, 'path' | 'name' | 'readable'>) {
  return file.readable
    ? /* HTML */ `
        <button type="button" class="file-button" data-source="${escape(file.path)}">
          ${escape(file.name)}
        </button>
      `
    : escape(file.name);
}

// Show a source file's counts, declarations, and scan status.
function renderScanFile(file: ScannedFile, nextId: { value: number }) {
  const status = scanStatus(file);
  return /* HTML */ `
    <section class="scan-file">
      <header class="scan-file-heading">
        <div>
          <h4>${renderFileName(file)}</h4>
          <span>${escape(file.language || 'Source')}</span>
        </div>
        <div class="scan-file-count">
          ${file.lines === null ? 'Line count unavailable' : /* HTML */ `
            <strong>${file.lines.toLocaleString()}</strong> lines
            <span>· ${file.nonBlankLines.toLocaleString()} nonblank</span>
          `}
        </div>
      </header>
      ${status ? `<p class="scan-status">${escape(status)}</p>` : ''}
      ${file.symbols.length ? renderSymbols(file, file.symbols, nextId) : file.status === 'complete'
        ? '<p class="scan-empty">No named functions or classes declared in this file.</p>' : ''}
    </section>
  `;
}

// Show source outlines and group the remaining filenames under one compact heading.
function renderDirectoryFiles({ files, hasHiddenFiles }: ScanDirectoryView) {
  const sourceFiles: ScannedFile[] = [];
  const otherFiles: FileNode[] = [];
  for (const file of files) {
    if ('symbols' in file) sourceFiles.push(file);
    else otherFiles.push(file);
  }
  const nextId = { value: 0 };

  return /* HTML */ `
    ${sourceFiles.length ? /* HTML */ `
      <p class="scan-count-note">
        Line counts include comments and blank lines. Select a linked name to open its source.
      </p>
      <div class="scan-files">${sourceFiles.map(
        // Share one ID counter across files so member disclosure controls stay unique.
        (file) => renderScanFile(file, nextId),
      ).join('')}</div>
    ` : hasHiddenFiles ? /* HTML */ `
      <span class="scan-note" role="note">No source files match the selected languages.</span>
    ` : /* HTML */ `
      <span class="scan-note" role="note">No source files directly in this folder.</span>
    `}
    ${otherFiles.length ? /* HTML */ `
      <section class="scan-other-files">
        <h4>Non-source files</h4>
        <ul>
          ${otherFiles.map(
            // Keep the directory's filename order and preview availability.
            (file) => `<li>${renderFileName(file)}</li>`,
          ).join('')}
        </ul>
      </section>
    ` : ''}
  `;
}

// Format recursive source counts, identifying totals that omit unreadable files.
function formatScanCounts({ fileCount, lines, missing }: ScanDirectoryView) {
  const files = fileCount.toLocaleString() + (fileCount === 1 ? ' source file' : ' source files');
  if (missing && missing === fileCount) return [files, 'line count unavailable'];

  const unit = lines === 1 ? 'line' : 'lines';
  return [files, lines.toLocaleString() + (missing ? ' known ' : ' ') + unit];
}

// Keep project totals in the sidebar when a folder has its own counts.
function renderScanTotals(totals: CodeScanView['totals']) {
  const missingAll = totals.missing > 0 && totals.files === totals.missing;
  const lines = missingAll ? '—' : totals.lines.toLocaleString();
  const linesLabel = totals.missing ? 'Known lines' : totals.lines === 1 ? 'Line' : 'Lines';

  return /* HTML */ `
    <dl class="scan-metrics" aria-label="Project source totals">
      <div>
        ${renderIcon('file')}
        <dt>${totals.files === 1 ? 'Source file' : 'Source files'}</dt>
        <dd>${totals.files.toLocaleString()}</dd>
      </div>
      <div>
        ${renderIcon('code')}
        <dt>${linesLabel}</dt>
        <dd>${lines}</dd>
      </div>
      <div>
        ${renderIcon('layers')}
        <dt>${totals.visibleLanguages.length === 1 ? 'Language' : 'Languages'}</dt>
        <dd>${totals.visibleLanguages.length.toLocaleString()}</dd>
      </div>
    </dl>
  `;
}

// Show line shares for visible languages, with the full selection available to screen readers.
function renderLanguageFilter(totals: CodeScanView['totals']) {
  if (!totals.languages.length) return '<p>No source code found.</p>';
  const languageList = totals.visibleLanguages.map(
    // Keep the complete accessible list alphabetical regardless of rank.
    (row) => row.language,
  ).join(', ') || 'No languages selected';
  const hiddenCount = totals.languages.length - totals.visibleLanguages.length;
  const breakdown = renderLanguageBreakdown(totals);

  return /* HTML */ `
    <button
      type="button"
      class="scan-languages"
      aria-labelledby="scan-languages-label"
      aria-describedby="scan-language-selection"
      aria-haspopup="dialog"
      aria-controls="scan-languages-dialog"
      title="Filter project languages"
    >
      <span id="scan-languages-label">
        Languages
        ${breakdown ? '<small>By lines</small>' : ''}
        ${renderIcon('sliders')}
      </span>
      <span id="scan-language-selection">
        ${breakdown}
        <span id="scan-language-names">${escape(languageList)}</span>
        ${hiddenCount ? /* HTML */ `
          <span class="scan-language-hidden-count">
            + ${hiddenCount.toLocaleString()} hidden
          </span>
        ` : ''}
      </span>
    </button>
  `;
}

// Render the selected folder's contents and project-wide source totals.
export function renderCodeScan(
  { root, selected, totals }: CodeScanView, treeOptions: DirectoryNavigationOptions,
) {
  const { projectName, directoryUrl } = treeOptions;
  const isRoot = root === selected;

  return /* HTML */ `
    <div class="workspace scan-workspace">
      <aside class="sidebar" aria-label="Code scan directories">
        <div class="sidebar-heading">
          ${renderSidebarToggle('Code scan')}
          ${renderIcon('explorer')}
          <h2>Code scan</h2>
        </div>
        ${renderDirectoryNavigation(root, selected.path, treeOptions)}
        <p class="sidebar-description">Counts include source files in subdirectories.</p>
        <div class="scan-summary">
          ${isRoot ? '' : /* HTML */ `
            <h3>Project totals</h3>
            ${renderScanTotals(totals)}
          `}
          ${renderLanguageFilter(totals)}
          ${totals.missing ? /* HTML */ `
            <p>${totals.missing.toLocaleString()} ${totals.missing === 1 ? 'file' : 'files'}
              without line counts</p>
          ` : ''}
        </div>
      </aside>
      <article class="scan-content">
        <header class="scan-overview">
          <div class="scan-heading">
            ${renderDirectoryBreadcrumb(selected.path, projectName, directoryUrl)}
            <button
              type="button"
              class="scan-note"
              aria-haspopup="dialog"
              aria-controls="scan-help-dialog"
            >Runs locally without AI</button>
          </div>
          ${isRoot ? renderScanTotals(totals)
            : `<p class="lead">${formatScanCounts(selected).join(' · ')}</p>`}
        </header>
        ${renderSubdirectories(selected.children, directoryUrl, formatScanCounts)}
        <section class="files-section">
          <div class="section-label">
            <h3>Files in this directory</h3>
            <span class="section-count">${selected.files.length.toLocaleString()}</span>
          </div>
          ${renderDirectoryFiles(selected)}
        </section>
      </article>
    </div>
  `;
}
