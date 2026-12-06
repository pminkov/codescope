import type { FileNode, ScannedFile, SourceSymbol } from '../../shared/code-scan.js';
import type { CodeScanView, ScanDirectoryView } from '../code-scan.js';
import { escapeHtml as escape } from '../content.js';
import { renderIcon } from '../ui/icons.js';
import {
  renderDirectoryBreadcrumb, renderDirectoryNavigation, renderSubdirectories,
  type DirectoryNavigationOptions,
} from '../ui/directory-navigation.js';

const CODE_SCAN_LABEL = /* HTML */ `
  <div class="scan-heading-label">
    <span class="eyebrow">CODE SCAN</span>
    <button
      type="button"
      class="scan-note"
      aria-haspopup="dialog"
      aria-controls="scan-help-dialog"
    >Runs locally without AI</button>
  </div>
`;

// Link a symbol to its current source line using the shared source preview dialog.
function renderSymbolLink(file: ScannedFile, symbol: SourceSymbol) {
  return /* HTML */ `
    <button
      type="button"
      class="scan-symbol-link"
      data-source="${escape(file.path)}"
      data-line="${symbol.line}"
      data-symbol="${escape(symbol.name)}"
    ><code>${escape(symbol.name)}</code><span class="scan-line">L${symbol.line}</span></button>
  `;
}

// Place a type's members or a function's nested declarations beneath its source link.
function renderSymbol(file: ScannedFile, symbol: SourceSymbol): string {
  const link = renderSymbolLink(file, symbol);
  const children = symbol.children.length ? renderSymbols(file, symbol.children) : '';
  const isClass = symbol.kind === 'class';

  return /* HTML */ `
    <li class="scan-symbol scan-${symbol.kind}">
      <span class="scan-symbol-kind">${isClass ? 'type' : 'fn'}</span>
      <div>
        ${isClass ? /* HTML */ `
          <details open>
            <summary>${link}</summary>
            ${children || '<p class="scan-empty">No declared methods.</p>'}
          </details>
        ` : link + children}
      </div>
    </li>
  `;
}

// Render nested classes and named functions without flattening their ownership.
function renderSymbols(file: ScannedFile, symbols: SourceSymbol[]) {
  return `<ul class="scan-symbols">${symbols.map(
    // Class methods and nested named functions stay beneath their containing symbol.
    (symbol) => renderSymbol(file, symbol),
  ).join('')}</ul>`;
}

// Explain incomplete inventories rather than presenting them as empty source files.
function scanStatus(file: ScannedFile) {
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
function renderScanFile(file: ScannedFile) {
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
      ${file.symbols.length ? renderSymbols(file, file.symbols) : file.status === 'complete'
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

  return /* HTML */ `
    ${sourceFiles.length ? /* HTML */ `
      <p class="scan-count-note">
        Line counts include comments and blank lines. Select a linked name to open its source.
      </p>
      <div class="scan-files">${sourceFiles.map(renderScanFile).join('')}</div>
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
  if (missing && missing === fileCount) return files + ' · line count unavailable';

  const unit = lines === 1 ? 'line' : 'lines';
  return files + ' · ' + lines.toLocaleString() + (missing ? ' known ' : ' ') + unit;
}

// Render the selected folder's contents and project-wide source totals.
export function renderCodeScan(
  { root, selected, totals }: CodeScanView, treeOptions: DirectoryNavigationOptions,
) {
  const { projectName, directoryUrl } = treeOptions;
  const languageList = totals.visibleLanguages.map(
    // Show the alphabetical language list in the sidebar.
    (row) => row.language,
  ).join(', ') || 'No languages selected';
  const hiddenCount = totals.languages.length - totals.visibleLanguages.length;

  return /* HTML */ `
    <div class="workspace scan-workspace">
      <aside class="sidebar" aria-label="Code Scan directories">
        <div class="sidebar-heading">
          <h2>Code Scan</h2>
        </div>
        <div class="scan-summary" aria-label="Project source totals">
          <span class="eyebrow">PROJECT TOTALS</span>
          <dl>
            <div><dt>Source files</dt><dd>${totals.files.toLocaleString()}</dd></div>
            <div><dt>Lines</dt><dd>${totals.lines.toLocaleString()}</dd></div>
          </dl>
          ${totals.languages.length ? /* HTML */ `
            <button
              type="button"
              class="scan-languages"
              aria-labelledby="scan-languages-label"
              aria-describedby="scan-language-selection"
              aria-haspopup="dialog"
              aria-controls="scan-languages-dialog"
            >
              <span id="scan-languages-label">Languages ${renderIcon('chevron')}</span>
              <span id="scan-language-selection">
                <span id="scan-language-names">${escape(languageList)}</span>
                ${hiddenCount ? /* HTML */ `
                  <span class="scan-language-hidden-count">
                    + ${hiddenCount.toLocaleString()} hidden
                  </span>
                ` : ''}
              </span>
            </button>
          ` : '<p>No source code found.</p>'}
          ${totals.missing ? /* HTML */ `
            <p>${totals.missing.toLocaleString()} ${totals.missing === 1 ? 'file' : 'files'}
              without line counts</p>
          ` : ''}
        </div>
        <p class="sidebar-description">
          Folder counts include source files in subdirectories.
        </p>
        ${renderDirectoryNavigation(root, selected.path, treeOptions)}
      </aside>
      <article class="scan-content">
        <div class="content-heading">
          <div>
            ${CODE_SCAN_LABEL}
            ${renderDirectoryBreadcrumb(selected.path, projectName, directoryUrl)}
            <p class="lead">${formatScanCounts(selected)}</p>
          </div>
          <button type="button" class="button" data-scan-refresh>Rescan</button>
        </div>
        ${renderSubdirectories(selected.children, directoryUrl, formatScanCounts)}
        <section class="files-section">
          <div class="section-label">
            <h3>Files in this directory</h3>
            <span>${selected.files.length} ${selected.files.length === 1 ? 'file' : 'files'}</span>
          </div>
          ${renderDirectoryFiles(selected)}
        </section>
      </article>
    </div>
  `;
}
