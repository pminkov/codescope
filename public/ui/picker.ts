import type { ProjectSummary } from '../browser-types.js';
import { escapeHtml } from '../content.js';
import { renderIcon } from './icons.js';

const REGEXP_METACHARACTERS = /[.*+?^${}()|[\]\\]/g;

// Highlight case-insensitive prefixes at word starts in a menu option.
export function renderPickerLabel(label: string, query: string) {
  if (!query) return escapeHtml(label);

  const prefix = query.replace(REGEXP_METACHARACTERS, '\\$&');
  const wordPrefix = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(${prefix})`, 'iu');
  const parts = label.split(wordPrefix);
  if (parts.length === 1) return null;

  return parts.map(
    // Captured prefixes alternate with the surrounding label text.
    (part, index) => index % 2
      ? `<mark class="picker-match">${escapeHtml(part)}</mark>`
      : escapeHtml(part),
  ).join('');
}

// Sort display names without changing the registry or the demo's default project.
export function renderProjectLinks(
  projects: readonly ProjectSummary[], projectHref: (id: string) => string,
) {
  return projects.toSorted(
    // Match the alphabetical ordering of the Saved menu.
    (left, right) => left.name.localeCompare(right.name),
  ).map(
    // Keep the project ID stable across searches and display-name changes.
    ({ id, name }) => /* HTML */ `
      <a
        href="${escapeHtml(projectHref(id))}"
        id="project-option-${escapeHtml(id)}"
        data-project-id="${escapeHtml(id)}"
        role="option"
        aria-selected="false"
      >
        ${renderIcon('repository')}
        <span data-picker-label>${escapeHtml(name)}</span>
        ${renderIcon('check', 'project-check')}
      </a>
    `,
  ).join('');
}
