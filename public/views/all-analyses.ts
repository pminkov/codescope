import type { BrowserProject, ProjectUrl } from '../browser-types.js';
import { escapeHtml as escape, formatText } from '../content.js';
import { formatAnalysisDate } from '../ui/analysis-controls.js';
import { renderIcon } from '../ui/icons.js';
import { renderAnalysisCollectionHeader } from '../ui/saved-analyses.js';
import { getAnalysisEntries, type AnalysisEntry } from '../analysis-list.js';

// Render a saved result with its type, last analysis date, and original detail link.
function renderAnalysisEntry(entry: AnalysisEntry, projectUrl: ProjectUrl) {
  const date = entry.analyzedAt
    ? /* HTML */ `
        <time datetime="${escape(entry.analyzedAt)}">
          Analyzed ${escape(formatAnalysisDate(entry.analyzedAt))}
        </time>
      `
    : /* HTML */ `
        <span>Analysis date unavailable</span>
      `;

  return /* HTML */ `
    <li>
      <a class="analysis-list-entry" href="${projectUrl(entry.tab, entry.id)}">
        <span class="analysis-list-icon" data-kind="${entry.tab}">
          ${renderIcon(entry.icon)}
        </span>
        <div class="analysis-list-content">
          <div class="analysis-list-meta">
            <span class="analysis-type">${escape(entry.label)}</span>
            ${date}
          </div>
          <h3>${escape(entry.title)}</h3>
          <p>${formatText(entry.description)}</p>
        </div>
        ${renderIcon('arrow')}
      </a>
    </li>
  `;
}

// List every saved analysis in this project, most recently analyzed first.
export function renderAllAnalysesView(project: BrowserProject, projectUrl: ProjectUrl) {
  const entries = getAnalysisEntries(project);

  return /* HTML */ `
    <article class="all-analyses" aria-labelledby="collection-title">
      ${renderAnalysisCollectionHeader(
        'All analyses',
        `${entries.length} saved ${entries.length === 1 ? 'result' : 'results'}, newest first.`,
        'Search saved analyses',
      )}
      ${
        entries.length
          ? /* HTML */ `
              <ul class="analysis-list" aria-label="Analyses, most recently analyzed first">
                ${entries
                  .map(
                    // Link each result to its project-specific detail view.
                    (entry) => renderAnalysisEntry(entry, projectUrl),
                  )
                  .join('')}
              </ul>
            `
          : /* HTML */ `
              <div class="all-analyses-empty">
                <h3>No saved analyses yet</h3>
                <p>
                  Open Add Analysis to create your first result.
                </p>
              </div>
            `
      }
    </article>
  `;
}
