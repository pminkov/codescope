import { ANALYSIS_TYPES } from '../analysis-types.js';
import { escapeHtml } from '../content.js';
import { renderIcon } from './icons.js';

// Build the Saved menu links in display-label order.
export function renderSavedAnalysisLinks() {
  const destinations = [
    { tab: 'all', label: 'All analyses', icon: 'all', showCount: false },
    { tab: 'code-scan', label: 'Code Scan', icon: 'scan', showCount: false },
    ...Object.entries(ANALYSIS_TYPES).map(
      // Show per-type counts for collections that can contain several results.
      ([tab, { label, icon, rerunTitle }]) => ({ tab, label, icon, showCount: !rerunTitle }),
    ),
  ];

  return destinations.sort(
    // Sort by display label so route names do not affect the order.
    (left, right) => left.label.localeCompare(right.label),
  ).map(
    // Let the current project's state determine which links are available.
    ({ tab, label, icon, showCount }) => /* HTML */ `
      <a
        href="/${tab}"
        id="tab-${tab}"
        data-saved-label="${escapeHtml(label)}"
        role="option"
        aria-selected="false"
        hidden
      >
        ${renderIcon(icon)}
        ${escapeHtml(label)}
        ${showCount ? '<span class="count">0</span>' : ''}
      </a>
    `,
  ).join('');
}
