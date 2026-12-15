import { escapeHtml as escape } from '../content.js';
import { ANALYSIS_TYPES, type AnalysisKind, type AnalysisType } from '../analysis-types.js';
import { renderIcon } from './icons.js';

// Let narrow screens keep the navigation within reach above the current result.
export function renderSidebarToggle(title: string) {
  return /* HTML */ `
    <button
      class="sidebar-toggle"
      type="button"
      aria-expanded="false"
      aria-label="Toggle ${escape(title)} navigation"
    >${renderIcon('chevron')}</button>
  `;
}

// Offer New beside the sidebar title for types with independent saved results.
export function renderAnalysisSidebarHeading(
  kind: AnalysisKind,
  title: string,
  { busy }: { busy: boolean },
) {
  const type = ANALYSIS_TYPES[kind];
  const label = type.field ? type.title : `New analysis for ${type.label}`;

  return /* HTML */ `
    <div class="sidebar-heading analysis-sidebar-heading">
      ${renderSidebarToggle(title)}
      ${renderIcon(type.icon)}
      <h2>${escape(title)}</h2>
      ${type.rerunTitle ? '' : /* HTML */ `
        <button
          type="button"
          class="button primary"
          data-new-analysis="${kind}"
          aria-label="${escape(label)}"
          aria-haspopup="dialog"
          aria-controls="new-analysis-dialog"
          ${busy ? 'disabled' : ''}
        >
          New
        </button>
      `}
    </div>
  `;
}

// Use project-relative paths to distinguish folders with the same name.
export function renderClassDirectoryOptions(paths: string[]) {
  if (!paths.length) return '<option value="">No subdirectories available</option>';
  return /* HTML */ `
    <option value="">Choose a directory…</option>
    ${paths.map(
      // Treat repository names as plain text in labels and submitted values.
      (path) => `<option value="${escape(path)}">${escape(path)}</option>`,
    ).join('')}
  `;
}

// Default both graph types to a full scan and offer the same recursive folder selection.
function renderClassGraphScope(kind: AnalysisKind) {
  const details = kind === 'class-graph'
    ? 'Code Scan finds classes and connections locally. This analysis runs without AI.'
    : 'Code Scan finds classes and connections. Your assistant uses the graph and filtered ' +
      'source to explain each one without changing the diagram.';

  return /* HTML */ `
    <p>${details}</p>
    <fieldset class="class-graph-scope">
      <legend>Source scope</legend>
      <label>
        <input type="radio" name="graph-scope" value="all" checked />
        Entire codebase
      </label>
      <label>
        <input type="radio" name="graph-scope" value="directory" />
        Specific directory
      </label>
      <div class="graph-directory" hidden>
        <select
          name="directory"
          aria-label="Source directory"
          aria-describedby="graph-directory-hint"
          required
          disabled
        >
          <option value="">Loading directories…</option>
        </select>
        <p class="form-note" id="graph-directory-hint">Includes all subdirectories.</p>
      </div>
    </fieldset>
  `;
}

// Render the prompt and input rules for a scoped analysis.
function renderAnalysisPrompt({ field, promptLabel, placeholder, optionalHint }: AnalysisType) {
  const hint = field === 'scope' ? 'Leave blank to analyze the whole project.' : optionalHint;

  return /* HTML */ `
    <label for="new-analysis-prompt">${promptLabel ?? 'Scope'}${hint ? ' (optional)' : ''}</label>
    <textarea
      id="new-analysis-prompt"
      name="${field}"
      rows="5"
      maxlength="4000"
      placeholder="${placeholder}"
      ${hint ? 'aria-describedby="new-analysis-hint"' : 'required'}
      autofocus
    ></textarea>
    ${hint ? /* HTML */ `
      <p id="new-analysis-hint" class="form-note">${hint}</p>
    ` : ''}
  `;
}

// Offer the saved result before replacing an existing project-wide analysis.
function renderSavedAnalysisChoice(name?: string, url?: string) {
  return /* HTML */ `
    <p>This project already has a saved ${name}. A new run will replace it when it finishes.</p>
    ${url ? /* HTML */ `
      <a class="saved-analysis-link" href="${escape(url)}">View saved ${name}</a>
    ` : ''}
  `;
}

// Share the dialog shell between scoped prompts, new catalogs, and inventory reruns.
export function renderNewAnalysisFormContent(
  kind: AnalysisKind, projectName: string, savedUrl?: string,
) {
  const type = ANALYSIS_TYPES[kind];
  const rerun = Boolean(type.rerunTitle);
  const title = rerun ? `Run the ${type.savedName} again?` : type.title;
  const body = type.field === 'directory' ? renderClassGraphScope(kind)
    : type.field ? renderAnalysisPrompt(type)
    : rerun ? renderSavedAnalysisChoice(type.savedName, savedUrl)
    : `<p>${escape(type.confirmation ?? type.description)}</p>`;
  const submit = rerun ? 'Yes, run again' : type.submit ?? 'Start analysis';

  return /* HTML */ `
    <div class="source-heading">
      <div>
        <span class="eyebrow">${escape(projectName)}</span>
        <h2 id="new-analysis-title">${title}</h2>
      </div>
      <button
        type="button"
        class="icon-button"
        aria-label="Close dialog"
        data-close-new-analysis
      >×</button>
    </div>
    <div class="project-form-body">
      ${body}
      <p id="new-analysis-error" role="alert"></p>
    </div>
    <div class="action-dialog-buttons">
      <button type="button" class="button" data-close-new-analysis ${type.field ? '' : 'autofocus'}>
        ${rerun ? 'No' : 'Cancel'}
      </button>
      <button type="submit" class="button primary">${submit}</button>
    </div>
  `;
}
