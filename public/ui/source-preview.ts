import { escapeHtml as escape } from '../content.js';

// Render one source line without inserting display whitespace between inline spans.
function renderSourceLine(text: string, number: number, highlighted: boolean) {
  return `<span
    class="source-line ${highlighted ? 'highlight' : ''}"
    id="source-line-${number}"
  ><span class="line-number">${number}</span><span
    class="line-text"
  >${escape(text) || ' '}</span></span>`;
}

// Mark omitted lines in the gutter without giving the marker a source line number.
function renderSourceOmission(direction: 'above' | 'below') {
  return /* HTML */ `<span class="source-omission line-number" role="img"
    aria-label="More lines ${direction}">···</span>`;
}

// Keep source text and line breaks exact inside the whitespace-sensitive preview.
export function renderSourcePreview(
  lines: string[], targetLine: number, finalLine: number, startLine = 1, hasMoreAfter = false,
) {
  const content = lines
    .map(
      // Highlight every line in the requested citation range.
      (text, index) => {
        const number = startLine + index;
        return renderSourceLine(text, number, number >= targetLine && number <= finalLine);
      },
    )
    .join('');

  const above = startLine > 1 ? renderSourceOmission('above') : '';
  const below = hasMoreAfter ? renderSourceOmission('below') : '';
  return `<pre class="source-code">${above}<code>${content}</code>${below}</pre>`;
}
