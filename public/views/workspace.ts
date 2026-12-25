import { escapeHtml } from '../content.js';
import { PROJECT_BLUEPRINT } from '../ui/blueprint.js';
import { renderIcon } from '../ui/icons.js';

// Explain how to start using an empty workspace.
export function renderEmptyProjectWorkspace() {
  return /* HTML */ `
    <article class="empty-analysis blueprint-banner">
      <div>
        <h2>Explore your codebase</h2>
        <p>
          Add a local repository or folder to browse its files, jump to functions,
          and map how the pieces fit together.
        </p>
        <button class="button primary" data-action="add">
          ${renderIcon('plus')} Add project
        </button>
        <small>Code Scan runs locally without AI.</small>
      </div>
      ${PROJECT_BLUEPRINT}
    </article>
  `;
}

// Offer a fresh startup attempt even when there is no selected project yet.
export function renderWorkspaceLoadError(message: string) {
  return /* HTML */ `
    <div class="error-state" role="alert">
      <h2>Could not load CodeScope</h2>
      <p>${escapeHtml(message)}</p>
      <button class="button" type="button" data-action="retry-startup">Try again</button>
    </div>
  `;
}

// Explain a failed project load while leaving navigation available.
export function renderProjectLoadError() {
  return /* HTML */ `
    <div class="error-state">
      <h2>Could not open this project</h2>
      <p>Select another project, or check that its directory is still available.</p>
      <button class="button" type="button" data-action="retry-load">Retry scan</button>
    </div>
  `;
}

// Show discovery immediately, then expose measured file counts as indexing advances.
export function renderScanProgress(name: string, initial: boolean) {
  const title = initial ? 'Initial code scan' : 'Code scan';
  return /* HTML */ `
    <section class="scan-progress" aria-label="${title}">
      <h2>${title} · ${escapeHtml(name)}</h2>
      <p role="status">Finding project files…</p>
      <progress aria-label="Files scanned"></progress>
    </section>
  `;
}
