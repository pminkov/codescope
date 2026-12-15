import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { GeneratedAnalysis } from '../shared/analysis.js';
import { ProjectCitationStore } from '../src/citation-store.mjs';
import { classGraphContext } from '../src/class-enrichment.mjs';
import { indexProject } from '../src/project-index.mjs';
import { analyzeStage, createSnapshot, validateAnalysis } from '../src/runner.mjs';
import type { SCHEMAS, SchemaValue } from '../src/schemas.mjs';
import { UNDERSTANDING_SCHEMA_VERSION } from '../src/storage-format.mjs';
import { requireValue } from './test-assertions.mjs';

type Annotations = SchemaValue<typeof SCHEMAS.classes>;
const SOURCE = [
  'class Base {}',
  'class Cache {}',
  'class Job {}',
  'class Worker extends Base {',
  '  cache = new Cache();',
  '  run() { return new Job(); }',
  '}',
  'class Isolated {}',
].join('\n');

// Build the same index and filtered snapshot used by a real Class Graph AI job.
async function createGraphFixture(context: TestContext, source = SOURCE) {
  const root = await mkdtemp(join(tmpdir(), 'codescope-enrichment-'));
  // Release the isolated source, graph attachment and job result files.
  context.after(() => rm(root, { recursive: true, force: true }));
  const project = { id: 'project', name: 'Graph', root };
  await writeFile(join(root, 'app.ts'), source);
  const index = await indexProject(root, project.name, undefined, { classGraphDirectory: '' });
  const snapshot = await createSnapshot(project, index, root, undefined, '', 'classes');
  const local = requireValue(index.classScan);

  return { root, project, index, snapshot, local };
}

// Deliberately invert both lists to exercise the ID-based match.
function annotationsFor(graph: GeneratedAnalysis<'classes'>): Annotations {
  return {
    classes: graph.classes.toReversed().map(
      // Make each explanation identify its own class.
      ({ id, name }) => ({ id, description: `Explains ${name}.` }),
    ),
    relationships: graph.relationships.toReversed().map(
      // Give each connection a unique explanation even for repeated kinds.
      ({ id }) => ({ id, description: `Explains ${id}.` }),
    ),
  };
}

// Compare all structural fields, including source locations and ordering.
test('AI may annotate every scanned ID without modifying the scan', async (context) => {
  const { index, snapshot, local } = await createGraphFixture(context);
  const before = structuredClone(local);
  const result = validateAnalysis('classes', annotationsFor(local), index, snapshot);
  assert.deepEqual(result, {
    ...local, classes: result.classes, relationships: result.relationships,
  });
  assert.deepEqual(result.classes, local.classes.map(
    // Only the class description should change.
    (entry) => ({ ...entry, description: `Explains ${entry.name}.` }),
  ));
  assert.deepEqual(result.relationships, local.relationships.map(
    // Preserve even repeated references and their order.
    (entry) => ({ ...entry, description: `Explains ${entry.id}.` }),
  ));
  assert.deepEqual(local, before);
});

// Reject structural edits, stale IDs and incomplete explanations before saving anything.
test('class annotations must describe exactly the scanned IDs', async (context) => {
  const { index, snapshot, local } = await createGraphFixture(context);
  const before = structuredClone(local);
  const annotations = annotationsFor(local);
  // Send the proposed output through the same validator as the assistant response.
  const validate = (input: unknown) => validateAnalysis('classes', input, index, snapshot);
  for (const key of ['classes', 'relationships'] as const) {
    const entries = annotations[key];
    const [first, ...rest] = entries;
    // Replace the first entry to isolate a single schema violation.
    const replace = (fields: object) => validate({
      ...annotations, [key]: [{ ...first, ...fields }, ...rest],
    });
    // Require a single explanation per class and connection.
    assert.throws(() => validate({ ...annotations, [key]: rest }), /Missing/);
    // Detect duplicates even for identical text.
    assert.throws(() => validate({ ...annotations, [key]: [...entries, first] }), /Duplicate/);
    const extra = { ...first, id: 'other' };
    // IDs from other snapshots or invented entries are invalid.
    assert.throws(() => validate({ ...annotations, [key]: [...entries, extra] }), /Unknown/);
    // Whitespace alone conveys no information.
    assert.throws(() => replace({ description: '  ' }), /invalid text/);
    for (const field of ['name', 'sources', 'from', 'to', 'kind']) {
      // No graph field can be rewritten by the assistant.
      assert.throws(() => replace({ [field]: 'changed' }), /unexpected field/);
    }
  }
  // A complete graph cannot replace the original scan.
  assert.throws(() => validate(local), /unexpected field/);
  for (const field of ['additions', 'corrections', 'removeClassIds', 'removeRelationshipIds']) {
    // Refuse older change requests even if all annotations are also present.
    assert.throws(() => validate({ ...annotations, [field]: [] }), /unexpected field/);
  }
  assert.deepEqual(local, before);
});

// Preserve the call site and constructor as separate excerpts even on identical line numbers.
test('local and annotated graphs cite both files for indirect calls', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'codescope-class-evidence-'));
  // Remove only the files and source snapshot belonging to this test.
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'index.ts'), [
    'class Indexer {}', 'export function start() { return new Indexer(); }',
  ].join('\n'));
  await writeFile(join(root, 'worker.ts'), [
    "import { start } from './index.js';", 'class Worker { run() { return start(); } }',
  ].join('\n'));
  const index = await indexProject(root, 'Example', undefined, { classGraphDirectory: '' });
  const graph = requireValue(index.classScan);
  assert.equal(graph.relationships.length, 1);
  assert.ok(classGraphContext(graph).includes('"dependency",2,["index.ts",2]'));
  const snapshot = await createSnapshot({ root }, index, root, undefined, '', 'classes');
  const annotated = validateAnalysis('classes', annotationsFor(graph), index, snapshot);
  assert.deepEqual(annotated.relationships[0].sources, graph.relationships[0].sources);

  for (const stage of ['class-graph', 'classes'] as const) {
    const citations = new ProjectCitationStore();
    const value = structuredClone(stage === 'classes' ? annotated : graph);
    const { result } = await citations.captureClassGraph(
      { stage, value }, root, index, new AbortController().signal,
      stage === 'classes' ? snapshot : undefined,
    );
    assert.ok(result.stage === 'classes' || result.stage === 'class-graph');
    const [call, creation] = result.value.relationships[0].sources;
    const caller = requireValue(citations.get(call.citationId));
    const constructor = requireValue(citations.get(creation.citationId));
    assert.equal(caller.path, 'worker.ts');
    assert.match(caller.lines[1], /return start\(\)/);
    assert.equal(constructor.path, 'index.ts');
    assert.match(constructor.lines[1], /new Indexer\(\)/);
  }
});

// A bounded source snapshot must never silently shrink either graph.
test('graph citations survive source snapshot limits', async (context) => {
  const { root, index, snapshot, local } = await createGraphFixture(context);
  delete snapshot.sources['app.ts'];
  delete snapshot.fingerprints['app.ts'];
  const value = validateAnalysis('classes', annotationsFor(local), index, snapshot);
  const citations = new ProjectCitationStore();
  const { result } = await citations.captureClassGraph(
    { stage: 'classes', value }, root, index, new AbortController().signal, snapshot,
  );
  assert.equal(result.stage, 'classes');
  assert.equal(result.value.classes.length, local.classes.length);
  assert.equal(result.value.relationships.length, local.relationships.length);
  for (const entry of [...result.value.classes, ...result.value.relationships]) {
    const excerpt = requireValue(citations.get(entry.sources[0].citationId));
    assert.equal(excerpt.path, 'app.ts');
    assert.ok(excerpt.lines.length);
  }

  await writeFile(join(root, 'app.ts'), 'class Different {}');
  await assert.rejects(citations.captureClassGraph(
    { stage: 'class-graph', value: structuredClone(local) }, root, index,
    new AbortController().signal,
  ), /changed during the class scan/);
});

// Empty class inventories need no synthetic declarations.
test('AI can return empty annotations for an empty graph', async (context) => {
  const { index, snapshot, local } = await createGraphFixture(context, 'const flag = true;');
  const result = validateAnalysis('classes', annotationsFor(local), index, snapshot);
  assert.deepEqual(result.classes, []);
  assert.deepEqual(result.relationships, []);
});

// Exercise the file attachment path with an inventory too large for an inline prompt.
test('large class graphs use a separate, non-citable input with all IDs', async (context) => {
  const source = Array.from({ length: 1500 },
    // Generate enough real declarations to exceed the inline graph limit.
    (_, index) => `class ScannedClass${index} {}`,
  ).join('\n') + '\nclass Child extends ScannedClass1499 {}';
  const { root, project, index, snapshot, local } = await createGraphFixture(context, source);
  const result = await analyzeStage({
    stage: 'classes', index, snapshot, project, jobDirectory: root, feature: null,
    understanding: { schemaVersion: UNDERSTANDING_SCHEMA_VERSION },
    signal: new AbortController().signal,

    // No progress events are needed for the simulated assistant.
    onProgress() {},

    // Read exactly the attachment the assistant would see inside the snapshot.
    async run({ prompt }) {
      const [file] = requireValue(prompt.match(/codescope-class-graph-[a-f0-9-]+\.txt/));
      const content = await readFile(join(snapshot.root, file), 'utf8');
      assert.ok(!Object.hasOwn(snapshot.sources, file));
      assert.ok(!prompt.includes(local.classes[0].id));
      assert.ok(content.includes(local.classes[0].id));
      assert.ok(content.includes(local.classes[1500].id));
      assert.ok(content.includes(local.relationships[0].id));
      return annotationsFor(local);
    },
  });
  assert.equal(result.stage, 'classes');
  assert.equal(result.value.classes.length, 1501);
  assert.equal(result.value.relationships.length, 1);
});
