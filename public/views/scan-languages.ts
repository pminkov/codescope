import type { ScannedDirectory } from '../../shared/code-scan.js';
import { escapeHtml } from '../content.js';

export const UNKNOWN_SCAN_LANGUAGE = 'Unknown';

interface ScanLanguageRow {
  language: string;
  files: number;
  lines: number;
  missing: number;
}

// Count every language for the dialog and total the selected languages for the sidebar.
export function summarizeScanLanguages(
  directories: ScannedDirectory[],
  hiddenLanguages?: ReadonlySet<string>,
) {
  const byLanguage = new Map<string, ScanLanguageRow>();
  for (const directory of directories) {
    for (const file of directory.files) {
      const language = file.language || UNKNOWN_SCAN_LANGUAGE;
      let row = byLanguage.get(language);
      if (!row) {
        row = { language, files: 0, lines: 0, missing: 0 };
        byLanguage.set(language, row);
      }
      row.files++;
      if (file.lines == null) row.missing++;
      else row.lines += file.lines;
    }
  }

  const languages = [...byLanguage.values()].sort(
    // List languages alphabetically in the sidebar and use that order to break ties in the dialog.
    (left, right) => left.language.localeCompare(right.language),
  );
  const visibleLanguages = languages.filter(
    // Keep unchecked languages available in the dialog so they can be shown again.
    ({ language }) => !hiddenLanguages?.has(language),
  );
  const totals = { files: 0, lines: 0, missing: 0, languages, visibleLanguages };
  for (const row of visibleLanguages) {
    totals.files += row.files;
    totals.lines += row.lines;
    totals.missing += row.missing;
  }
  return totals;
}

// Label each language checkbox and disclose any missing line counts.
function renderScanLanguageRow(
  { language, files, lines, missing }: ScanLanguageRow,
  checked: boolean,
) {
  const name = escapeHtml(language);
  const partial = missing > 0 && missing < files;
  return /* HTML */ `
    <tr>
      <th scope="row">
        <label class="scan-language-option">
          <input
            type="checkbox"
            data-scan-language
            value="${name}"${checked ? ' checked' : ''}
          >
          <span>${name}</span>
        </label>
      </th>
      <td>${files.toLocaleString()}</td>
      <td>
        ${missing === files ? 'Unavailable' : lines.toLocaleString()}
        ${partial ? /* HTML */ `
          <small>${missing.toLocaleString()} ${missing === 1 ? 'file' : 'files'} uncounted</small>
        ` : ''}
      </td>
    </tr>
  `;
}

// Rank languages by measured lines, keeping unavailable counts below measured zeroes.
function rankScanLanguages(languages: ScanLanguageRow[]) {
  // Stable sorting preserves alphabetical order for equal line counts.
  return [...languages].sort((left, right) => {
    const leftLines = left.missing === left.files ? -1 : left.lines;
    const rightLines = right.missing === right.files ? -1 : right.lines;
    return rightLines - leftLines;
  });
}

// Limit the legend in large repositories and keep the full breakdown in the filter dialog.
export function renderLanguageBreakdown(totals: ReturnType<typeof summarizeScanLanguages>) {
  const { visibleLanguages, lines } = totals;
  if (!lines) return '';
  const MAX_ROWS = 5;
  const ranked = rankScanLanguages(visibleLanguages);
  const rows = ranked.slice(0, MAX_ROWS);
  if (ranked.length > MAX_ROWS) {
    const other = { language: 'Other', lines: 0, files: 0, missing: 0 };
    for (const row of ranked.slice(MAX_ROWS - 1)) {
      other.lines += row.lines;
      other.files += row.files;
      other.missing += row.missing;
    }
    rows[MAX_ROWS - 1] = other;
  }

  let start = 0;
  const segments = [];
  const legend = [];
  for (const row of rows) {
    const share = row.lines / lines * 100;
    const value = row.missing === row.files ? '—' :
      share > 0 && share < 0.1 ? '&lt;0.1%' : share.toFixed(1) + '%';
    segments.push(`<rect x="${start}" width="${row.lines}" height="1"/>`);
    legend.push(/* HTML */ `
      <span class="language-row">
        <span>${escapeHtml(row.language)}</span>
        <span>${value}</span>
      </span>
    `);
    start += row.lines;
  }

  return /* HTML */ `
    <svg
      class="language-bar"
      viewBox="0 0 ${lines} 1"
      preserveAspectRatio="none"
      aria-hidden="true"
    >${segments.join('')}</svg>
    <span class="language-legend">${legend.join('')}</span>
  `;
}

// Keep the filter dialog ordered like the project breakdown, including hidden languages.
export function renderScanLanguageRows(
  languages: ScanLanguageRow[],
  hiddenLanguages?: ReadonlySet<string>,
) {
  return rankScanLanguages(languages).map(
    // Mirror the current selection when opening or refreshing the dialog.
    (row) => renderScanLanguageRow(row, !hiddenLanguages?.has(row.language)),
  ).join('');
}
