import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CodeScanner, isCodeFile, buildCodeScan } from '../src/code-scan.mjs';
import { indexProject } from '../src/analysis.mjs';
import { ProjectScanner } from '../src/project-scanner.mjs';
import { ProjectStore } from '../src/storage.mjs';
import { CodeScanCache } from '../src/code-scan-cache.mjs';
import { buildScanDirectoryView } from '../public/code-scan.js';
import { renderCodeScan } from '../public/views/code-scan.js';
import {
  renderLanguageBreakdown, renderScanLanguageRows, summarizeScanLanguages,
} from '../public/views/scan-languages.js';
import type {
  CodeScanInventory, CodeScanProject, DirectoryNode, FileNode, ScanProgress,
} from '../shared/code-scan.js';
import { requireValue } from './test-assertions.mjs';

// Build directory fixtures with the same project-relative paths as the index.
function folder(path: string, children: DirectoryNode['children']): DirectoryNode {
  const fileCount = children.reduce(
    // Match the live tree's count of all files below the directory.
    (count, entry) => count + (entry.type === 'directory' ? entry.fileCount : 1),
    0,
  );
  return { path, name: path.split('/').at(-1) || 'Demo', type: 'directory', children, fileCount };
}

// Keep small language shares visible while limiting the project legend to five rows.
test('the language bar ranks visible lines, escapes labels and groups the smallest shares', () => {
  const languages = [
    { language: 'C', lines: 1 }, { language: 'Java', lines: 10 },
    { language: 'Python', lines: 20 }, { language: 'Ruby', lines: 5 },
    { language: 'Elixir', lines: 2 }, { language: 'A<&>', lines: 9962 },
  ].map(
    // Give each language one fully measured file.
    (row) => ({ ...row, files: 1, missing: 0 }),
  );
  const html = renderLanguageBreakdown({
    languages, visibleLanguages: languages, lines: 10000, files: languages.length, missing: 0,
  });

  assert.equal(html.match(/class="language-row"/g)?.length, 5);
  assert.match(html, /<span>A&lt;&amp;&gt;<\/span>\s*<span>99.6%<\/span>/);
  assert.match(html, /<span>Other<\/span>\s*<span>&lt;0.1%<\/span>/);
  assert.match(html, /<rect x="9997" width="3" height="1"/);
  assert.doesNotMatch(html, /<span>Elixir<\/span>/);
});

// Read the scan attached to the first file of a single-file fixture.
function firstFileScan(tree: DirectoryNode) {
  const file = tree.children[0];
  assert.ok(file?.type === 'file');
  return requireValue(file.codeScan);
}

// Render a selected directory through the same inventory join used by the browser.
function renderFolder(project: CodeScanProject, path: string, expanded = new Set([''])) {
  return renderCodeScan(buildScanDirectoryView(project, path), {
    expanded, query: '', projectName: 'Demo', directoryUrl: encodeURI,
  });
}

// Exercise real syntax trees, ownership, source positions, and comment/string exclusions.
test('Code Scan retains classes, methods, arrow functions, and nested declarations', () => {
  const codeScanner = new CodeScanner();
  const source = [
    '// function pretend() {}',
    'const text = "class Fake { run() {} }";',
    'export class Store {',
    '  constructor() {}',
    '  async save() {}',
    '  load = () => 1;',
    '}',
    '',
    'export const main = () => {',
    '  function nested() {}',
    '};',
    '',
  ].join('\n');
  const scan = codeScanner.scanFile('app.ts', source);
  assert.equal(scan.status, 'complete');
  assert.equal(scan.lines, 11);
  assert.equal(scan.nonBlankLines, 10);
  assert.deepEqual(scan.symbols.map(
    // Compare the declared names and their exact navigation lines.
    ({ name, line }) => [name, line],
  ), [['Store', 3], ['main', 9]]);
  assert.deepEqual(scan.symbols[0].children.map(
    // Keep methods under their owning class, including arrow fields.
    ({ name }) => name,
  ), ['constructor', 'save', 'load']);
  assert.equal(scan.symbols[1].children[0].name, 'nested');
  assert.equal(codeScanner.scanFile('empty.js', '').lines, 0);
  assert.equal(codeScanner.scanFile('windows.js', 'const a = 1;\r\n\r\n').lines, 2);
  const assignedClass = codeScanner.scanFile('store.js', 'const Store = class { save() {} };');
  assert.equal(assignedClass.symbols[0].name, 'Store');
  assert.equal(assignedClass.symbols[0].children[0].name, 'save');
  const defaultFunction = codeScanner.scanFile('default.js', 'export default function() {}');
  const defaultClass = codeScanner.scanFile('default.ts', 'export default class { save() {} }');
  assert.equal(defaultFunction.symbols[0].name, 'default');
  assert.equal(defaultClass.symbols[0].name, 'default');
});

// Check language-specific class containers and nonlexical method ownership.
test('Code Scan extracts declarations across supported source languages', () => {
  const codeScanner = new CodeScanner();
  const EXAMPLES = [
    ['main.py', 'class Store:\n def save(self):\n  pass\ndef main(): pass', 'Store', 'save'],
    ['main.swift', 'struct Store { init() {}\n func save() {}\n}\nfunc main() {}', 'Store', 'save'],
    ['main.go', 'package main\ntype Store struct {}\nfunc (s *Store) save() {}\nfunc main() {}', 'Store', 'save'],
    ['main.rs', 'struct Store {}\nimpl Store { fn save(&self) {} }\nfn main() {}', 'Store', 'save'],
    ['Main.java', 'class Store { Store() {} void save() {} }', 'Store', 'save'],
    ['main.cpp', 'class Store { public: Store() {} void save() {} };', 'Store', 'save'],
    ['Main.cs', 'class Store { Store() {} void Save() {} }', 'Store', 'Save'],
    ['main.rb', 'class Store\n def save\n end\nend', 'Store', 'save'],
    ['main.kt', 'class Store { fun save() {} }', 'Store', 'save'],
    ['main.php', '<?php class Store { function save() {} }', 'Store', 'save'],
  ];
  for (const [path, source, owner, method] of EXAMPLES) {
    const scan = codeScanner.scanFile(path, source);
    assert.equal(scan.status, 'complete', path);
    const type = scan.symbols.find(
      // Locate the type regardless of other top-level declarations.
      (symbol) => symbol.name === owner,
    );
    assert.ok(type, path);
    assert.ok(type.children.some(
      // Verify the method is nested rather than duplicated at file level.
      (symbol) => symbol.name === method,
    ), path);
  }
  const cScan = codeScanner.scanFile('main.c', 'int main(void) { return 0; }');
  assert.equal(cScan.symbols[0].name, 'main');
  assert.equal(codeScanner.scanFile('main.sh', 'main() { echo hi; }').symbols[0].name, 'main');
});

// Preserve component source positions while leaving HTML templates out of extraction.
test('Code Scan handles component scripts, unsupported languages, and syntax errors honestly', () => {
  const codeScanner = new CodeScanner();
  const scan = codeScanner.scanFile('View.vue',
    '<template><p>Hello</p></template>\n<script lang="ts">\nfunction greet() {}\n</script>');
  assert.equal(scan.symbols[0].name, 'greet');
  assert.equal(scan.symbols[0].line, 3);
  assert.equal(codeScanner.scanFile('main.js', 'function broken( {').status, 'partial');
  assert.equal(codeScanner.scanFile('main.lua', 'function main() end').status, 'unsupported');
  for (const path of ['index.html', 'view.htm', 'README.md', 'package.json', 'styles.css', 'config.yaml']) {
    assert.equal(isCodeFile(path), false, path);
  }
});

// Check the live scanner's ignore rules, filtered directories, and fresh line inventories.
test('Code Scan lists only direct source directories and updates without model analysis', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'codescope-scan-'));
  // Remove source fixtures after the integration test finishes.
  context.after(() => rm(root, { recursive: true, force: true }));
  for (const directory of ['src/nested', 'docs', 'ignored', 'node_modules/demo']) {
    await mkdir(join(root, directory), { recursive: true });
  }
  await writeFile(join(root, '.gitignore'), 'ignored/\n');
  await writeFile(join(root, 'src/nested/main.ts'), 'export function main() {}\n');
  await writeFile(join(root, 'docs/index.html'), '<h1>Docs</h1>');
  await writeFile(join(root, 'ignored/secret.js'), 'function ignored() {}');
  await writeFile(join(root, 'node_modules/demo/index.js'), 'function dependency() {}');
  let scan = buildCodeScan((await indexProject(root, 'Demo')).tree);
  assert.deepEqual(scan.directories.map(
    // Ancestor-only and HTML-only directories must not enter source navigation.
    ({ path }) => path,
  ), ['src/nested']);
  assert.equal(scan.directories[0].files[0].symbols[0].name, 'main');
  await writeFile(join(root, 'src/nested/main.ts'), 'export class Store {\n save() {}\n}\n');
  scan = buildCodeScan((await indexProject(root, 'Demo')).tree);
  assert.equal(scan.directories[0].files[0].lines, 3);
  assert.equal(scan.directories[0].files[0].symbols[0].name, 'Store');
});

// Count every eligible file once, including unreadable files, and finish empty scans.
test('scan progress covers the entire filtered inventory', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'codescope-count-'));
  // Remove all source fixtures once the scanner has finished.
  context.after(() => rm(root, { recursive: true, force: true }));
  const updates: ScanProgress[] = [];
  // Record counts in order as the live indexer finishes each file.
  const onProgress = (counts: ScanProgress) => updates.push(counts);
  await indexProject(root, 'Empty', undefined, { onProgress });
  assert.deepEqual(updates, [{ processed: 0, total: 0 }]);

  await writeFile(join(root, 'a.ts'), 'export const name = "example"');
  await writeFile(join(root, 'b.txt'), Buffer.from([0]));
  await writeFile(join(root, '.hidden'), 'ignored');
  updates.length = 0;
  const index = await indexProject(root, 'Demo', undefined, { onProgress });
  assert.equal(index.tree.fileCount, 2);
  assert.deepEqual(updates, [
    { processed: 0, total: 2 }, { processed: 1, total: 2 }, { processed: 2, total: 2 },
  ]);
});

// Multiple readers join one scan and a failed read releases its slot for a fresh retry.
test('background project scans share work, recover, and pick up edits', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'codescope-worker-'));
  const project = { id: 'demo', name: 'Demo', root: join(directory, 'src') };
  const scanner = new ProjectScanner();
  // Stop the worker before disposing of its project.
  context.after(async () => {
    scanner.close();
    await rm(directory, { recursive: true, force: true });
  });

  const missing = scanner.scan(project);
  assert.equal(scanner.scan(project), missing);
  await assert.rejects(missing);
  assert.equal(scanner.progress(project.id), null);

  await mkdir(project.root);
  const source = join(project.root, 'main.js');
  await writeFile(source, 'function first() {}');
  const pending = scanner.scan(project);
  assert.equal(scanner.scan(project), pending);
  const first = await pending;
  assert.equal(firstFileScan(first.tree).symbols[0].name, 'first');
  await writeFile(source, 'function second() {}');
  const second = await scanner.scan(project);
  assert.equal(firstFileScan(second.tree).symbols[0].name, 'second');
});

// Reopen a registered project with a new worker and recheck source bytes on every visit.
test('parser results survive restart and follow edits, extensions, and deletion', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'codescope-reopen-'));
  const root = join(directory, 'source');
  const dataDirectory = join(directory, 'data');
  let store = new ProjectStore({ dataDirectory });
  // Release the current worker before removing the temporary registry.
  t.after(async () => {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  });
  await mkdir(root);
  const sourcePath = join(root, 'main.js');
  const content = 'function cachedOutline() { return "body stays local"; }';
  await writeFile(sourcePath, content);
  const project = await store.add({ path: root });
  const first = await store.view(project.id);
  const cachePath = store.path(project.id, '.parser-cache.json');
  const firstCache = await stat(cachePath);
  assert.equal(firstCache.mode & 0o777, 0o600);
  const firstCacheContents = await readFile(cachePath, 'utf8');
  assert.doesNotMatch(firstCacheContents, /body stays local/);
  const [firstKey] = Object.keys(JSON.parse(firstCacheContents).entries);
  await store.close();

  store = new ProjectStore({ dataDirectory });
  const reopened = await store.view(project.id);
  assert.deepEqual(reopened.codeScan, first.codeScan);
  assert.equal((await stat(cachePath)).ino, firstCache.ino, 'an unchanged scan skips the write');
  const restored = await CodeScanCache.open(cachePath);
  const saved = requireValue(restored).get(firstKey);
  assert.ok(saved);
  const codeScanner = new CodeScanner();
  assert.equal(codeScanner.scanFile('main.js', content, restored), saved);
  assert.equal(codeScanner.scanFile('copy.js', content), saved, 'reuse the outline from memory');
  assert.notEqual(new CodeScanner().scanFile('copy.js', content), saved, 'cache is per scanner');

  // Preserve the file length and timestamp to prove the cache key follows the actual text.
  const times = await stat(sourcePath);
  await writeFile(sourcePath, content.replace('cachedOutline', 'editedOutline'));
  await utimes(sourcePath, times.atime, times.mtime);
  const edited = await store.view(project.id);
  assert.equal(firstFileScan(edited.tree).symbols[0].name, 'editedOutline');
  await rename(sourcePath, join(root, 'main.ts'));
  const renamed = await store.view(project.id);
  assert.equal(firstFileScan(renamed.tree).language, 'TypeScript');
  const savedKeys = Object.keys(JSON.parse(await readFile(cachePath, 'utf8')).entries);
  assert.equal(savedKeys.length, 1);
  assert.match(savedKeys[0], /^\.ts:/);
  await store.deleteProject(project.id);
  await assert.rejects(stat(cachePath), { code: 'ENOENT' });
});

// Treat obsolete signatures, invalid JSON, and an unwritable destination as cache misses.
test('a damaged or unavailable disk cache leaves source scanning usable', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'codescope-cache-repair-'));
  const project = { id: 'demo', name: 'Demo', root: join(directory, 'source') };
  const cachePath = join(directory, 'cache.json');
  // Direct this worker's derived data to the disposable fixture.
  const scanner = new ProjectScanner(() => cachePath);
  // Stop scanning before removing its data directory.
  t.after(async () => {
    scanner.close();
    await rm(directory, { recursive: true, force: true });
  });
  await mkdir(project.root);
  await writeFile(join(project.root, 'app.js'), 'class Fresh {}');
  await scanner.scan(project);
  const saved = JSON.parse(await readFile(cachePath, 'utf8'));
  const [key] = Object.keys(saved.entries);
  for (const damaged of ['{', JSON.stringify({ ...saved, signature: 'obsolete' })]) {
    await writeFile(cachePath, damaged);
    assert.equal(requireValue(await CodeScanCache.open(cachePath)).get(key), undefined);
    const result = await scanner.scan(project);
    assert.equal(firstFileScan(result.tree).symbols[0].name, 'Fresh');
    const rebuilt = await CodeScanCache.open(cachePath);
    const { classFacts, ...outline } = requireValue(requireValue(rebuilt).get(key));
    assert.deepEqual(outline, firstFileScan(result.tree));
    assert.equal(classFacts?.declarations[0].name, 'Fresh');
  }

  await rm(cachePath);
  await mkdir(cachePath);
  const result = await scanner.scan(project);
  assert.equal(firstFileScan(result.tree).symbols[0].name, 'Fresh');
});

// Keep parent folders navigable and count all descendants without mixing their file lists.
test('Code Scan shows subtree counts, child folders, and direct files with their functions', () => {
  const codeScanner = new CodeScanner();

  // Give each file a unique function so the test can identify which folder owns it.
  const source = (path: string, name: string): FileNode => ({
    path, name: path.split('/').at(-1) ?? path, type: 'file', readable: true,
    codeScan: codeScanner.scanFile(path, 'function ' + name + '() {\n}'),
  });

  const tree = folder('', [
    source('main.js', 'main'),
    { type: 'file', name: 'config.json', path: 'config.json', readable: true },
    folder('docs', [
      { type: 'file', name: 'notes.md', path: 'docs/notes.md', readable: true },
      { type: 'file', name: 'a&b.bin', path: 'docs/a&b.bin', readable: false },
    ]),
    folder('empty', []),
    folder('src', [folder('src/lib', [
      source('src/lib/a.js', 'first'), source('src/lib/c.js', 'second'),
      folder('src/lib/nested', [source('src/lib/nested/b.js', 'nestedFn')]),
    ])]),
    folder('src-new', [source('src-new/next.js', 'next')]),
  ]);
  const project = { tree, codeScan: buildCodeScan(tree) };
  const counts = [['', 5], ['docs', 0], ['empty', 0], ['src', 3], ['src/lib', 3]] as const;
  for (const [path, count] of counts) {
    assert.equal(buildScanDirectoryView(project, path).selected.fileCount, count);
  }
  // Inspect the content pane separately from the tree, where ancestor links also appear.
  const content = (path: string) =>
    renderFolder(project, path).split('<article class="scan-content">')[1];

  assert.match(content(''), /<dt>Source files<\/dt>\s*<dd>5<\/dd>/);
  assert.match(content(''), /<dt>Lines<\/dt>\s*<dd>10<\/dd>/);
  assert.match(content(''), /data-layout="grid" aria-pressed="true"/);
  assert.match(content(''), /data-layout="list" aria-pressed="false"/);
  assert.match(content('src'), /class="file-count">\s*<span>3 source files<\/span><span>6 lines/);
  assert.match(content('empty'), /0 source files · 0 lines/);
  assert.match(content('removed'), /<h2>Demo<\/h2>/);
  assert.match(content(''), /data-symbol="main"/);
  assert.match(content(''), /class="folder-card" href="docs"/);
  assert.match(content(''), /class="scan-other-files"[\s\S]*?data-source="config.json"/);
  const docs = content('docs');
  const NO_SOURCE_NOTICE = /role="note">No source files directly in this folder\.<\/span>/;
  assert.match(docs, NO_SOURCE_NOTICE);
  assert.equal(docs.match(/<h4>Non-source files<\/h4>/g)?.length, 1);
  assert.match(docs, /<ul>\s*<li>\s*<button[^>]*data-source="docs\/notes.md"/);
  assert.match(docs, /<li>a&amp;b\.bin<\/li>/);
  assert.doesNotMatch(docs, /class="scan-file"|Not scanned for functions|scan-count-note/);
  assert.match(content('empty'), NO_SOURCE_NOTICE);
  assert.match(content('src'), NO_SOURCE_NOTICE);
  assert.doesNotMatch(content(''), NO_SOURCE_NOTICE);
  assert.match(content('src'), /class="folder-card" href="src\/lib"/);
  assert.doesNotMatch(content('src'), /data-symbol=/);
  const lib = content('src/lib');
  const breadcrumb = requireValue(
    lib.match(/<nav class="directory-breadcrumb"[^>]*>([\s\S]*?)<\/nav>/),
  )[1];
  assert.match(breadcrumb, /href="">Demo<\/a>/);
  assert.match(breadcrumb, /href="src">src<\/a>/);
  assert.match(breadcrumb, /href="src\/lib" aria-current="page">lib<\/a>/);
  assert.match(lib, /class="folder-card" href="src\/lib\/nested"/);
  assert.match(lib, /data-symbol="first"/);
  assert.match(lib, /data-symbol="second"/);
  assert.doesNotMatch(lib, /data-symbol="nestedFn"/);
  assert.match(content('src/lib/nested'), /data-symbol="nestedFn"/);
});

// Summarize the entire source inventory, including files with no available declarations.
test('Code Scan counts files and physical lines per language across directories', () => {
  const codeScanner = new CodeScanner();

  // Build indexed files using the same language detection as a live scan.
  const sourceFile = (path: string, content = ''): FileNode => ({
    type: 'file', name: path.split('/').at(-1) ?? path, path,
    readable: true, codeScan: codeScanner.scanFile(path, content),
  });

  const tree = folder('', [
    sourceFile('main.ts', '// Comment\n\nconst n = 1;\n'),
    folder('src', [
      sourceFile('src/view.tsx', 'const n = 2;\n'),
      { type: 'file', name: 'large.ts', path: 'src/large.ts', readable: false },
      sourceFile('src/run.exs'),
      { type: 'file', name: 'large.c', path: 'src/large.c', readable: false },
    ]),
  ]);
  const scan = buildCodeScan(tree);
  for (const path of ['', 'src']) {
    const html = renderFolder({ tree, codeScan: scan }, path);
    assert.match(html, /aria-controls="scan-languages-dialog"/);
    assert.match(html, /id="scan-language-names">C, Elixir, TypeScript</);
    assert.doesNotMatch(html, /scan-language-hidden-count/);
    assert.match(html, /<dt>Source files<\/dt>\s*<dd>5<\/dd>/);
    assert.match(html, /<dt>Known lines<\/dt>\s*<dd>4<\/dd>/);
    assert.match(html, /class="language-bar"\s*viewBox="0 0 4 1"/);
    assert.match(html, /<span>TypeScript<\/span>\s*<span>100.0%<\/span>/);
    assert.match(html, /<span>C<\/span>\s*<span>—<\/span>/);
  }
  const totals = summarizeScanLanguages(scan.directories);
  assert.deepEqual(totals.languages, [
    { language: 'C', files: 1, lines: 0, missing: 1 },
    { language: 'Elixir', files: 1, lines: 0, missing: 0 },
    { language: 'TypeScript', files: 3, lines: 4, missing: 1 },
  ]);
  const rows = renderScanLanguageRows(totals.languages).replace(/\s+/g, ' ');
  const rowHeadings = [...rows.matchAll(/data-scan-language value="([^"]+)" checked/g)];
  assert.deepEqual(rowHeadings.map(
    // Read the checked languages from most lines through unavailable counts.
    (match) => match[1],
  ), ['TypeScript', 'Elixir', 'C']);
  assert.match(rows, /<span>Elixir<\/span> <\/label> <\/th> <td>1<\/td> <td> 0 <\/td>/);
  assert.match(rows, /<span>C<\/span> <\/label> <\/th> <td>1<\/td> <td> Unavailable <\/td>/);
  assert.match(rows, /<td>3<\/td> <td> 4 <small>1 file uncounted<\/small>/);
});

// Keep filtered counts, file outlines, and language controls in sync for a selected folder.
test('Code Scan can restore hidden languages after clearing every selection', () => {
  const codeScanner = new CodeScanner();
  const tree = folder('', [
    folder('src', [{
      type: 'file', path: 'src/app.ts', name: 'app.ts', readable: true,
      codeScan: codeScanner.scanFile('src/app.ts', 'function run() {}'),
    }]),
    folder('test', [
      {
        type: 'file', path: 'test/check.mjs', name: 'check.mjs', readable: true,
        codeScan: codeScanner.scanFile('test/check.mjs', 'function check() {}'),
      },
      { type: 'file', path: 'test/large.mjs', name: 'large.mjs', readable: false },
      { type: 'file', path: 'test/notes.md', name: 'notes.md', readable: true },
    ]),
  ]);
  const project = { tree, codeScan: buildCodeScan(tree) };
  const hiddenLanguages = new Set(['JavaScript']);
  const filtered = buildScanDirectoryView(project, 'test', hiddenLanguages);
  const { root, selected, totals } = filtered;
  assert.deepEqual([root.fileCount, root.lines, root.missing], [1, 1, 0]);
  assert.deepEqual([totals.files, totals.lines, totals.missing], [1, 1, 0]);
  assert.deepEqual([selected.path, selected.fileCount, selected.lines, selected.missing],
    ['test', 0, 0, 0]);

  const options = {
    expanded: new Set(['']), query: '', projectName: 'Demo', directoryUrl: encodeURI,
  };
  const html = renderCodeScan(filtered, options);
  assert.match(html, /id="scan-language-names">TypeScript</);
  assert.match(html, /class="scan-language-hidden-count">\s*\+ 1 hidden/);
  assert.match(html, /No source files match the selected languages/);
  assert.match(html, /data-source="test\/notes.md"/);
  assert.doesNotMatch(html, /check\.mjs|large\.mjs/);
  const rows = renderScanLanguageRows(totals.languages, hiddenLanguages).replace(/\s+/g, ' ');
  assert.match(rows, /data-scan-language value="JavaScript" >/);
  assert.match(rows, /data-scan-language value="TypeScript" checked/);

  hiddenLanguages.add('TypeScript');
  const empty = buildScanDirectoryView(project, 'test', hiddenLanguages);
  assert.deepEqual([empty.totals.files, empty.totals.lines, empty.totals.missing], [0, 0, 0]);
  const emptyHtml = renderCodeScan(empty, options);
  assert.match(emptyHtml, /aria-controls="scan-languages-dialog"/);
  assert.match(emptyHtml, /id="scan-language-names">No languages selected</);
  assert.doesNotMatch(emptyHtml, /class="language-bar"/);
  assert.match(emptyHtml, /class="scan-language-hidden-count">\s*\+ 2 hidden/);

  hiddenLanguages.delete('JavaScript');
  const restored = buildScanDirectoryView(project, 'test', hiddenLanguages);
  const { files, lines, missing } = restored.totals;
  assert.deepEqual([files, lines, missing], [2, 1, 1]);
  assert.match(renderCodeScan(restored, options), /data-symbol="check"/);
});

// Ensure source-linked outlines escape filenames and symbols and disclose partial counts.
test('Code Scan renderer escapes content and exposes accessible directory and source controls', () => {
  const codeScanner = new CodeScanner();
  const scan: CodeScanInventory = {
    directories: [{
      path: 'src/<unsafe>',
      name: '<unsafe>',
      files: [{
        path: 'src/<unsafe>/app.js', name: '<app>.js', readable: true,
        ...codeScanner.scanFile('app.js', 'class Store { save() {} }'),
      }, {
        path: 'src/<unsafe>/huge.js', name: 'huge.js', readable: false,
        language: '', lines: null, nonBlankLines: null, symbols: [], status: 'unavailable',
      }],
    }],
  };
  const files = scan.directories[0].files.map(
    // Join scan results to the corresponding file entries in the directory tree.
    (file): FileNode => ({ ...file, type: 'file' }),
  );
  const tree = folder('', [folder('src', [folder('src/<unsafe>', files)])]);
  const html = renderFolder({ tree, codeScan: scan }, 'src/<unsafe>', new Set(['', 'src']));
  assert.match(html, /aria-current="page"/);
  assert.match(html, /&lt;app&gt;\.js/);
  assert.doesNotMatch(html, /<unsafe>|<app>/);
  assert.match(html, /data-source="src\/&lt;unsafe&gt;\/app.js"/);
  assert.match(html, /data-symbol="save"/);
  assert.match(html, /1 file\s+without line counts/);
  assert.match(html, /id="scan-language-names">JavaScript, Unknown</);
  assert.match(html, /Line count unavailable/);
  const docsOnly = folder('', [
    { type: 'file', path: 'readme.md', name: 'readme.md', readable: true },
  ]);
  const empty = renderFolder({ tree: docsOnly, codeScan: { directories: [] } }, '');
  assert.match(empty, /data-source="readme.md"/);
  assert.match(empty, /No source code found/);
  assert.doesNotMatch(empty, /aria-controls="scan-languages-dialog"/);
  assert.match(html.trimStart(), /^<div class="workspace scan-workspace">/);
  for (const view of [html, empty]) {
    assert.match(view, /aria-label="Toggle Code scan navigation"/);
    assert.match(view, /<aside\b[^>]*>[\s\S]*?<h2>Code scan<\/h2>/);
    const article = requireValue(view.match(/<article\b[^>]*>([\s\S]*?)<\/article>/))[1];
    assert.doesNotMatch(article, />\s*Rescan\s*</);
    assert.match(
      article,
      /<button[^>]+aria-controls="scan-help-dialog"\s*>Runs locally without AI<\/button>/,
    );
  }
});

// Keep class member disclosure controls inline, accessible, and absent for empty types.
test('Code Scan renders inline member toggles only for types with members', () => {
  const codeScanner = new CodeScanner();

  // Build scanned file entries with mixed empty types, method classes, and nested types.
  const sourceFile = (path: string, content: string): FileNode => ({
    type: 'file', name: path.split('/').at(-1) ?? path, path, readable: true,
    codeScan: codeScanner.scanFile(path, content),
  });

  const tree = folder('', [
    sourceFile(
      'queue.ts',
      'interface EmptyJob {}\nclass Queue { enqueue() {} dequeue() {} }\n',
    ),
    sourceFile(
      'outer.java',
      'class Outer { class Inner { void run() {} } void start() {} }\n',
    ),
  ]);
  const html = renderFolder({ tree, codeScan: buildCodeScan(tree) }, '');
  assert.doesNotMatch(html, /<details\b|No declared methods\./);

  const toggles = [...html.matchAll(/data-scan-toggle="([^"]+)"[\s\S]*?aria-controls="([^"]+)"/g)];
  assert.deepEqual(toggles.map(
    // Pair each disclosure label with its target member list ID.
    (match) => [match[1], match[2]],
  ), [
    ['Queue, 2 methods', 'scan-members-1'],
    ['Outer, 2 members', 'scan-members-2'],
    ['Inner, 1 method', 'scan-members-3'],
  ]);
  for (const [, , id] of toggles) {
    assert.match(html, new RegExp(`<ul id="${id}" class="scan-symbols">`));
  }
});
