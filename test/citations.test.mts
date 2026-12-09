import test from 'node:test';
import assert from 'node:assert/strict';
import { extractCitations, normalizeAnalysis } from '../src/citations.mjs';
import { ProjectCitationStore } from '../src/citation-store.mjs';
import { formatText } from '../public/content.js';
import type { SourceLocation, WithEvidence } from '../shared/analysis.js';
import { requireValue } from './test-assertions.mjs';

// Read the identifier written in place by citation capture.
function capturedCitationId(reference: object): string {
  assert.ok('citationId' in reference && typeof reference.citationId === 'string');
  return reference.citationId;
}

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
  const citations = new ProjectCitationStore();
  const snapshot = { sources: { [path]: lines.join('\r\n') + '\r\n' } };
  assert.equal(citations.capture(result, snapshot), true);
  const citationId = capturedCitationId(step.source);
  const excerpt = requireValue(citations.get(citationId));
  assert.equal(Object.keys(citations.toJSON()).length, 3);
  assert.deepEqual(step.source, { citationId });
  assert.deepEqual(step.calls[0], { citationId, symbol: '' });
  assert.equal(excerpt.excerptStartLine, 10);
  assert.equal(excerpt.hasMoreAfter, true);
  assert.deepEqual(excerpt.lines, lines.slice(9, 43));
  const firstLineExcerpt = requireValue(citations.get(capturedCitationId(result.sources[0])));
  assert.deepEqual(firstLineExcerpt.lines, lines.slice(0, 21));
  const lastLineExcerpt = requireValue(citations.get(capturedCitationId(result.sources[1])));
  assert.deepEqual(lastLineExcerpt.lines, lines.slice(69));
  assert.equal(lastLineExcerpt.hasMoreAfter, false);

  const endsAtExcerpt = { sources: [{ ...ranged }] };
  citations.capture(endsAtExcerpt, { sources: { [path]: lines.slice(0, 43).join('\n') } });
  const endId = capturedCitationId(endsAtExcerpt.sources[0]);
  const endExcerpt = requireValue(citations.get(endId));
  assert.notEqual(endId, citationId);
  assert.deepEqual(endExcerpt.lines, excerpt.lines);
  assert.equal(endExcerpt.hasMoreAfter, false);

  lines[79] = 'changed outside the excerpt';
  snapshot.sources[path] = lines.join('\n');
  const next = { sources: [{ ...ranged }] };
  assert.equal(citations.capture(next, snapshot), false);
  assert.deepEqual(next.sources[0], { citationId });
  const expanded = citations.expandReferences(result, { [path]: 'first-version' });
  assert.deepEqual(expanded.steps[0].source, { ...ranged, citationId, hash: 'first-version' });
  assert.equal(expanded.steps[0].calls[0].symbol, '');
  assert.equal(Object.hasOwn(expanded.steps[0].source, 'lines'), false);

  lines[19] = 'changed citation';
  snapshot.sources[path] = lines.join('\n');
  const changed = { sources: [{ ...ranged }] };
  assert.equal(citations.capture(changed, snapshot), true);
  assert.notEqual(capturedCitationId(changed.sources[0]), citationId);
  assert.equal(requireValue(citations.get(citationId)).lines[10], '  line 20');
});

// Preserve class ownership even when the declaration falls outside the captured lines.
test('saved excerpts identify class methods in their original source snapshot', () => {
  const path = 'src/storage.mts';
  const source = [
    'class ProjectStore {',
    ...Array<string>(10).fill(''),
    '  async view() {',
    '    function buildView() { return 1; }',
    '    return buildView();',
    '  }',
    '}',
    'function view() {}',
  ].join('\n');
  const location = { path, line: 12, symbol: 'view' };
  const citations = new ProjectCitationStore();
  const result = { sources: [
    { ...location },
    { path, line: 14, endLine: 15, symbol: '' },
    { path, line: 13, symbol: 'buildView' },
    { path, line: 17, symbol: 'view' },
  ] };

  citations.capture(result, { sources: { [path]: source } });
  const [method, body, nested, standalone] = result.sources.map(
    // Read the saved excerpts for the declarations and the method body.
    (reference) => requireValue(citations.get(capturedCitationId(reference))),
  );
  assert.deepEqual(method.method, { className: 'ProjectStore', name: 'view' });
  assert.deepEqual(body.method, method.method);
  assert.equal(nested.method, undefined);
  assert.equal(standalone.method, undefined);

  const renamed = { source: { ...location } };
  const renamedSource = source.replace('ProjectStore', 'WorkspaceStore');
  citations.capture(renamed, { sources: { [path]: renamedSource } });
  const renamedMethod = requireValue(citations.get(capturedCitationId(renamed.source)));
  assert.deepEqual(renamedMethod.lines, method.lines);
  assert.deepEqual(renamedMethod.method, { className: 'WorkspaceStore', name: 'view' });
  assert.deepEqual(method.method, { className: 'ProjectStore', name: 'view' });
});

// Respect a citation targeting the class when a method starts on the same line.
test('class and method excerpts can cite the same line', () => {
  const path = 'src/storage.mts';
  const snapshot = { sources: { [path]: 'class ProjectStore { view() {} }' } };
  const result = { sources: [
    { path, line: 1, symbol: 'ProjectStore' },
    { path, line: 1, symbol: 'view()' },
  ] };
  const citations = new ProjectCitationStore();

  citations.capture(result, snapshot);
  const [classId, methodId] = result.sources.map(capturedCitationId);
  assert.equal(citations.get(classId)?.method, undefined);
  assert.deepEqual(citations.get(methodId)?.method, { className: 'ProjectStore', name: 'view' });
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
  const result = normalizeAnalysis(original, OPTIONS) as
    WithEvidence<typeof original, SourceLocation>;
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
  const original = {
    description: 'Overview. [src/main.ts:1]',
    nodes: [{ id: 'entry', description: 'Entrypoint. [src/main.ts:2]' }],
    phases: [
      {
        title: 'Run',
        steps: [{
          id: 'run',
          className: '`ProjectStore`',
          description: 'Calls main. [src/main.ts:3]',
        }],
      },
    ],
    requestedFeature: 'Explain [src/main.ts:1]',
  };
  const value = normalizeAnalysis(original, OPTIONS) as
    WithEvidence<typeof original, SourceLocation>;
  assert.equal(value.sources?.[0].line, 1);
  assert.equal(value.nodes[0].sources?.[0].line, 2);
  assert.equal(value.phases[0].steps[0].className, 'ProjectStore');
  assert.equal(value.phases[0].steps[0].sources?.[0].line, 3);
  assert.equal(value.nodes[0].sources?.[0].hash, 'reviewed-hash');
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
