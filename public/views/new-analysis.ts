import {
  ANALYSIS_TYPES, getNewAnalysisAction, type AnalysisKind, type AnalysisType, type TabCounts,
} from '../analysis-types.js';
import { renderIcon } from '../ui/icons.js';
import { renderAnalysisCollectionHeader } from '../ui/saved-analyses.js';

// Align each type's creation, discovery, or rerun action beside its name.
function renderAnalysisChoice(
  kind: AnalysisKind, type: AnalysisType, count: number | undefined, busy: boolean,
) {
  const action = getNewAnalysisAction(type, 'new-analysis', count);
  const rerun = action === 'rerun';
  const actionLabel = rerun ? `Rerun ${type.savedName}` : type.title;
  const buttonText = rerun ? 'Rerun' : type.shortAction || 'New';

  return /* HTML */ `
    <li class="analysis-choice">
      <span class="analysis-list-icon" data-kind="${kind}">${renderIcon(type.icon)}</span>
      <h3>${type.label}</h3>
      <button
        type="button"
        class="button primary"
        data-new-analysis="${kind}"
        aria-label="${actionLabel}"
        aria-describedby="choice-description-${kind}"
        ${action === 'run' ? '' : 'aria-haspopup="dialog" aria-controls="new-analysis-dialog"'}
        ${busy ? 'disabled' : ''}
      >
        ${buttonText}
      </button>
      <p id="choice-description-${kind}">${type.description}</p>
    </li>
  `;
}

// List every available analysis, including types that already have saved results.
export function renderNewAnalysisView(counts: TabCounts, busy: boolean) {
  return /* HTML */ `
    <article class="analysis-catalog" aria-labelledby="collection-title">
      ${renderAnalysisCollectionHeader(
        'Add Analysis', 'Choose what to explore in this project.', 'Find an analysis type',
      )}
      <ul class="analysis-choice-list">
        ${(Object.keys(ANALYSIS_TYPES) as AnalysisKind[]).map(
          // Keep creation choices in their configured order.
          (kind) => renderAnalysisChoice(kind, ANALYSIS_TYPES[kind], counts[kind], busy),
        ).join('')}
      </ul>
    </article>
  `;
}
