import { escapeHtml as escape } from '../content.js';
import { renderIcon } from './icons.js';

// Number a saved analysis by its position in the same list used for navigation.
export function renderAnalysisLabel(label, analyses, selectedId) {
  const index = analyses.findIndex(
    // Match by ID so a refreshed or copied selection retains its list position.
    (analysis) => analysis.id === selectedId,
  );
  const number = index >= 0 ? String(index + 1).padStart(2, '0') : '';

  return /* HTML */ `
    <div class="eyebrow">
      ${escape(label)}
      ${number ? `<span>/</span> ${number}` : ''}
    </div>
  `;
}

// Keep unavailable and incomplete comparisons visible when the header shows a compact count.
export function renderAnalysisFreshness(review) {
  if (review?.pending || review?.failed) return '';
  if (!review?.available)
    return /* HTML */ `
      <p class="analysis-freshness">Source comparison unavailable for this analysis.</p>
    `;
  return review.unknownFiles?.length
    ? /* HTML */ `
        <div class="analysis-freshness">
          <span class="analysis-incomplete">
            Comparison incomplete: some file hashes are unavailable.
          </span>
        </div>
      `
    : '';
}

// Keep the file check inside the analysis header through pending, failed, and completed states.
export function renderFileCheckBadge(review) {
  if (review?.pending) return /* HTML */ `
    <span class="analysis-changes is-checking" role="status">
      <span class="file-check-spinner" aria-hidden="true"></span>
      Checking files…
    </span>
  `;
  if (review?.failed) return /* HTML */ `
    <button type="button" class="analysis-changes" data-action="retry-load">
      File check failed · Retry
    </button>
  `;
  if (review?.available) {
    const count = new Set([...review.changedFiles, ...review.newFiles]).size;
    const label = `${count} ${count === 1 ? 'file' : 'files'} changed since this analysis`;
    const description = review.unknownFiles?.length
      ? `${label}. Comparison incomplete: some file hashes are unavailable.`
      : label;

    return /* HTML */ `
      <button
        type="button"
        class="analysis-changes ${!count && !review.unknownFiles?.length ? 'is-current' : ''}"
        data-analysis-changes
        aria-haspopup="dialog"
        aria-controls="analysis-changes-dialog"
        aria-label="${escape(description)}"
        title="${escape(description)}"
      >
        ${renderIcon('clock')}
        <span>${count}</span>
      </button>
    `;
  }

  return '';
}

// Place the file check beside the selected analysis's overflow menu.
export function renderAnalysisControls(kind, id, { review, ...options }) {
  return /* HTML */ `
    <div class="analysis-header-controls">
      ${renderFileCheckBadge(review)}
      ${renderAnalysisMenu(kind, id, options)}
    </div>
  `;
}

// Render saved-result actions and keep prompt history readable during a background job.
export function renderAnalysisMenu(kind, id, { busy }) {
  const attributes = `data-analysis-kind="${kind}" data-analysis-id="${escape(id)}"`;
  const disabled = busy ? 'disabled' : '';

  return /* HTML */ `
    <details class="analysis-actions actions-dropdown">
      <summary class="overflow-trigger" aria-label="Analysis actions" title="Analysis actions">
        ${renderIcon('more')}
      </summary>
      <div class="actions-menu" role="group" aria-label="Analysis actions">
        <button
          type="button"
          data-analysis-action="prompts"
          aria-label="Prompts"
          aria-haspopup="dialog"
          aria-controls="analysis-prompts-dialog"
          ${attributes}
        >
          ${renderIcon('file')}
          <span><strong>Prompts</strong><small>Original request and modifications</small></span>
        </button>
        <div class="actions-divider" role="separator"></div>
        ${
          busy
            ? /* HTML */ `
                <p class="analysis-actions-status">Wait for the current operation to finish.</p>
              `
            : ''
        }
        <button
          type="button"
          data-analysis-action="rerun"
          aria-label="Rerun analysis"
          ${attributes}
          ${disabled}
        >
          ${renderIcon('rerun')}
          <span>
            <strong>Rerun</strong>
            <small>Analyze the current source</small>
          </span>
        </button>
        ${
          !['directories', 'endpoints'].includes(kind)
            ? /* HTML */ `
                <button
                  type="button"
                  data-analysis-action="modify"
                  aria-label="Modify analysis"
                  aria-haspopup="dialog"
                  aria-controls="modify-analysis-dialog"
                  ${attributes}
                  ${disabled}
                >
                  ${renderIcon('rename')}
                  <span>
                    <strong>Modify</strong>
                    <small>Describe changes to this result</small>
                  </span>
                </button>
                <button
                  type="button"
                  data-analysis-action="duplicate"
                  aria-label="Duplicate analysis"
                  ${attributes}
                  ${disabled}
                >
                  ${renderIcon('duplicate')}
                  <span>
                    <strong>Duplicate</strong>
                    <small>Create a saved copy</small>
                  </span>
                </button>
              `
            : ''
        }
        <div class="actions-divider"></div>
        <button
          type="button"
          class="action-delete"
          data-analysis-action="delete"
          aria-label="Delete analysis"
          ${attributes}
          ${disabled}
        >
          ${renderIcon('delete')}
          <span>
            <strong>Delete</strong>
            <small>Remove this saved analysis</small>
          </span>
        </button>
      </div>
    </details>
  `;
}

// Give the original prompt and each applied modification a labeled tab and quoted panel.
export function renderAnalysisPrompts(kind, analysis, isDemo = false, selectedIndex = 0) {
  if (isDemo) return '<p>Prompt history is private to the local project.</p>';
  const original = analysis.requestedQuestion ?? analysis.requestedScope ??
    analysis.requestedFeature ?? analysis.requestedTopic;
  const wholeProject = ['directories', 'endpoints'].includes(kind) ||
    analysis.requestedQuestion === null || analysis.requestedScope === null ||
    (kind === 'architecture' && analysis.id === 'overview');
  const fallback = wholeProject
    ? 'This analysis used the whole-project default. Its original wording is unavailable.'
    : 'The original prompt is unavailable for this analysis.';
  const first = typeof original === 'string' && original.trim() ? original : analysis.builtInPrompt;
  const prompts = [first, ...(analysis.modificationPrompts || [])];
  const active = Math.min(selectedIndex, prompts.length - 1);
  const originalLabel = analysis.builtInPrompt ? 'Original prompt (built-in)' : 'Original prompt';

  return /* HTML */ `
    <div class="prompt-tabs" role="tablist" aria-label="Prompt history">
      ${prompts.map(
        // Keep one tab stop in the strip as the reader moves between revisions.
        (_, index) => /* HTML */ `
          <button
            type="button"
            role="tab"
            id="prompt-tab-${index}"
            aria-controls="prompt-panel-${index}"
            aria-selected="${index === active}"
            tabindex="${index === active ? 0 : -1}"
            data-prompt-tab="${index}"
          >${index === 0 ? originalLabel : `Modification ${index}`}</button>
        `,
      ).join('')}
    </div>
    ${prompts.map(
      // Preserve the saved wording and whitespace, and keep missing-history notices outside quotes.
      (prompt, index) => /* HTML */ `
        <div
          role="tabpanel"
          id="prompt-panel-${index}"
          aria-labelledby="prompt-tab-${index}"
          tabindex="0"
          ${index === active ? '' : 'hidden'}
        >
          ${prompt
            ? `<blockquote class="prompt-quote mono">${escape(prompt)}</blockquote>`
            : `<p>${fallback}</p>`}
        </div>
      `,
    ).join('')}
  `;
}

// Render changed paths with the existing comparison reason badges.
export function renderAnalysisChanges(paths, review) {
  const CHANGE_TYPES = {
    added: 'Added',
    modified: 'Modified',
    removed: 'Removed',
    unreadable: 'Could not read',
    changed: 'Changed',
  };
  return paths
    .map(
      // Keep badge styles limited to the known comparison reasons.
      (path) => {
        const reason = review.fileChanges?.[path];
        const status = Object.hasOwn(CHANGE_TYPES, reason) ? reason : 'changed';
        const label = CHANGE_TYPES[status];

        return /* HTML */ `
          <li>
            <code>${escape(path)}</code>
            <span class="file-change-badge" data-change="${status}">${label}</span>
          </li>
        `;
      },
    )
    .join('');
}

// Format analysis dates consistently in comparison details and the saved result list.
export function formatAnalysisDate(timestamp) {
  return timestamp
    ? new Date(timestamp).toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      })
    : '';
}
