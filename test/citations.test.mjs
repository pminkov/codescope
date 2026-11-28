import test from 'node:test';
import assert from 'node:assert/strict';
import { extractCitations, normalizeAnalysis } from '../src/citations.mjs';
import { fingerprint, resolveReference } from '../src/analysis.mjs';
import { captureCitations, expandCitationReferences } from '../src/citation-store.mjs';
import { formatText } from '../public/content.js';

const OPTIONS = {
  knownPaths: new Set(['src/main.ts', 'README']),
  hashes: { 'src/main.ts': 'reviewed-hash' },
};

// Exercise context boundaries and reuse across flow calls, ranges, and file revisions.
test('saved excerpts preserve lines and share identical context across citations', () => {
  // Give each source line a recognizable number for checking the context boundaries.
  const lines = Array.from({ length: 80 }, (_, index) => `  line ${index + 1}`);
  lines[18] = '';
  lines[20] = '\t' + 'x'.repeat(2000);
  const path = 'src/main.ts';
  const ranged = { path, line: 20, endLine: 23, symbol: 'main' };
  const step = { source: { ...ranged }, calls: [{ ...ranged, symbol: '' }] };
  const result = { steps: [step], sources: [{ path, line: 1 }, { path, line: 80 }] };
  const citations = {};
  const snapshot = { sources: { [path]: lines.join('\r\n') + '\r\n' } };
  assert.equal(captureCitations(result, snapshot, citations), true);
  const { citationId } = step.source;
  assert.equal(Object.keys(citations).length, 3);
  assert.deepEqual(step.source, { citationId });
  assert.deepEqual(step.calls[0], { citationId, symbol: '' });
  assert.equal(citations[citationId].excerptStartLine, 10);
  assert.deepEqual(citations[citationId].lines, lines.slice(9, 43));
  assert.deepEqual(citations[result.sources[0].citationId].lines, lines.slice(0, 21));
  assert.deepEqual(citations[result.sources[1].citationId].lines, lines.slice(69));

  lines[79] = 'changed outside the excerpt';
  snapshot.sources[path] = lines.join('\n');
  const next = { sources: [{ ...ranged }] };
  assert.equal(captureCitations(next, snapshot, citations), false);
  assert.deepEqual(next.sources[0], { citationId });
  const expanded = expandCitationReferences(result, citations, { [path]: 'first-version' });
  assert.deepEqual(expanded.steps[0].source, { ...ranged, citationId, hash: 'first-version' });
  assert.equal(expanded.steps[0].calls[0].symbol, '');
  assert.equal(Object.hasOwn(expanded.steps[0].source, 'lines'), false);

  lines[19] = 'changed citation';
  snapshot.sources[path] = lines.join('\n');
  const changed = { sources: [{ ...ranged }] };
  assert.equal(captureCitations(changed, snapshot, citations), true);
  assert.notEqual(changed.sources[0].citationId, citationId);
  assert.equal(citations[citationId].lines[10], '  line 20');
});

// Resolve exact saved lines without guessing locations from symbols or match text.
test('source references require explicit lines and retain source freshness', () => {
  const content = 'export function main() { return 42; }\n';
  const sources = { 'src/main.ts': content };
  const reference = { path: 'src/main.ts', symbol: 'main', hash: fingerprint(content) };
  assert.equal(resolveReference({ ...reference, line: 1 }, sources).line, 1);
  assert.equal(resolveReference({ ...reference, line: 1 }, sources).stale, false);
  assert.equal(resolveReference({ ...reference, match: 'return 42' }, sources).line, null);
  assert.equal(resolveReference(reference, sources).line, null);
  assert.equal(resolveReference({ ...reference, line: 99 }, sources).line, null);
  assert.equal(resolveReference({ ...reference, line: 1, endLine: 99 }, sources).line, null);
  assert.equal(resolveReference({ ...reference, line: 1, hash: 'old' }, sources).stale, true);
  assert.equal(resolveReference({ ...reference, line: 1 }, {}).stale, true);
});

// Verify generated inline markers become structured evidence without changing identifiers.
test('inline citation markers become deduplicated evidence without changing source identifiers', () => {
  const original = {
    path: 'src',
    title: '`Source` [src/main.ts:1]',
    description: 'Runs `main()`. [src/main.ts:1] [src/main.ts:1]',
    detail: 'See the guide. [README:2]',
    highlights: ['Has one handler. [src/main.ts:1]', '[src/main.ts:3]'],
    sources: [{ path: 'src/main.ts', line: 1, symbol: 'main', hash: 'reviewed-hash' }],
    source: { path: 'src/main.ts', line: 1, symbol: 'main' },
  };
  const result = normalizeAnalysis(original, OPTIONS);
  assert.equal(result.title, 'Source');
  assert.equal(result.description, 'Runs `main()`.');
  assert.equal(result.detail, 'See the guide.');
  assert.deepEqual(result.highlights, ['Has one handler.']);
  assert.deepEqual(
    result.sources.map(
      // Read citation paths and lines for the expected evidence assertion.
      ({ path, line }) => [path, line],
    ),
    [
      ['src/main.ts', 1],
      ['README', 2],
      ['src/main.ts', 3],
    ],
  );
  assert.deepEqual(result.source, original.source);
  assert.equal(result.path, 'src');
  assert.ok(original.description.includes('[src/main.ts:1]'));
});

// Verify evidence remains attached to its diagram or flow record.
test('normalization keeps evidence at the relevant record across diagrams and flows', () => {
  const value = normalizeAnalysis(
    {
      description: 'Overview. [src/main.ts:1]',
      nodes: [{ id: 'entry', description: 'Entrypoint. [src/main.ts:2]' }],
      phases: [
        { title: 'Run', steps: [{ id: 'run', description: 'Calls main. [src/main.ts:3]' }] },
      ],
      requestedFeature: 'Explain [src/main.ts:1]',
    },
    OPTIONS,
  );
  assert.equal(value.sources[0].line, 1);
  assert.equal(value.nodes[0].sources[0].line, 2);
  assert.equal(value.phases[0].steps[0].sources[0].line, 3);
  assert.equal(value.nodes[0].sources[0].hash, 'reviewed-hash');
  assert.equal(value.requestedFeature, 'Explain [src/main.ts:1]');
});

// Verify citation ranges survive while ordinary array slices remain prose.
test('file ranges are preserved while code array slices remain ordinary text', () => {
  const result = extractCitations('See [src/main.ts:L2-L8]. Keep `[start:10]`.', OPTIONS);
  assert.equal(result.text, 'See. Keep `[start:10]`.');
  assert.deepEqual(result.sources[0], {
    path: 'src/main.ts',
    line: 2,
    endLine: 8,
    symbol: '',
    hash: 'reviewed-hash',
  });
});

// Verify supported inline formatting escapes untrusted HTML.
test('inline formatting renders code and emphasis without trusting generated HTML', () => {
  assert.equal(
    formatText('Loads `/reflections.json` and **formats** it.'),
    'Loads <code class="inline-code">/reflections.json</code> and <strong>formats</strong> it.',
  );
  const html = formatText('<img src=x onerror=alert(1)> and `<script>bad()</script>`');
  assert.ok(!html.includes('<img'));
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;img'));
  assert.ok(html.includes('<code class="inline-code">&lt;script&gt;bad()&lt;/script&gt;</code>'));
  assert.equal(
    formatText('First paragraph.\n\nSecond paragraph.'),
    'First paragraph.<br><br>Second paragraph.',
  );
});
