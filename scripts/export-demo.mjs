import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile }
  from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import {
  fingerprint, flattenTree, indexProject, projectView, readSource,
} from '../src/analysis.mjs';
import { ASSETS } from '../src/browser-assets.mjs';
import { SCHEMAS } from '../src/schemas.mjs';

import { readRegistry, readAnalysisFiles } from '../src/storage-format.mjs';

const PUBLIC_DIRECTORY = new URL('../public/', import.meta.url);
const DATA_DIRECTORY = process.env.CODESCOPE_DATA_DIR ||
  resolve(import.meta.dirname, '../.codescope');
const COLLECTIONS = {
  architectures: 'architecture', flows: 'flow', areaAnalyses: 'areas', nounAnalyses: 'nouns',
  sequences: 'sequence', endpointAnalyses: 'endpoints', presentations: 'presentation',
};
const DEMO_MARKER = '<html lang="en" data-theme="dark" data-demo>';
const USAGE = 'npm run export-demo -- --project <id> --out <directory> ' +
  '[--full-source] [--source <path> ...]';

// Load one saved project without starting workers or running registry recovery.
async function loadExportProject(id, output, onSourceFile) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('Invalid saved project ID.');
  const registry = await readRegistry(join(DATA_DIRECTORY, 'projects.json'));
  // Resolve the exact registered project before reading any analysis or source.
  const project = registry.find((entry) => entry.id === id);
  if (!project) throw new Error(`No saved project with ID "${id}".`);
  const directory = join(DATA_DIRECTORY, 'projects', id);
  const { understanding, citations } = await readAnalysisFiles(directory);
  // Re-exporting beneath the analyzed root must not index an earlier copy of the demo.
  const index = await indexProject(project.root, project.name, undefined, {
    excludeDirectory: output, onSourceFile,
  });
  const view = await projectView(project, index, understanding, null, citations);
  return { view, citations };
}

// Select display fields explicitly so saved prompts and local job metadata stay private.
function selectDemoProject(view) {
  const { id, name, description, scope, stack, tree, codeScan, hasDirectoryAnalysis,
    directoryReview, descriptionSources } = view;
  const project = { id, name, description, scope, stack, tree, codeScan, hasDirectoryAnalysis,
    directoryReview, descriptionSources };

  for (const [collection, schema] of Object.entries(COLLECTIONS)) {
    const { nextPrompts, ...displayFields } = SCHEMAS[schema].properties;
    // Normalized results can also have evidence attached to the analysis itself.
    project[collection] = view[collection].map((analysis) => {
      const result = { id: analysis.id, review: analysis.review, sources: analysis.sources };
      for (const key of Object.keys(displayFields)) result[key] = analysis[key];
      return result;
    });
  }
  return project;
}

// Merge overlapping citations and preserve their original, one-based line numbers.
function extractCitedLines(content, ranges) {
  const lines = content.split('\n');
  const excerpts = [];
  // Process citations in file order so repeated evidence is stored only once.
  for (const [start, end] of ranges.sort((left, right) => left[0] - right[0])) {
    if (start < 1 || end < start || end > lines.length) continue;
    const previous = excerpts.at(-1);
    const nextLine = previous && previous.start + previous.lines.length;
    if (previous && start <= nextLine) {
      if (end >= nextLine) previous.lines = previous.lines.concat(lines.slice(nextLine - 1, end));
    } else excerpts.push({ start, lines: lines.slice(start - 1, end) });
  }
  return excerpts;
}

// Serialize the display data, opted-in excerpts, and paths to complete source previews.
async function serializeSnapshot(view, citations, paths, sourceFiles) {
  const ranges = new Map();
  for (const path of paths) ranges.set(path, []);
  const project = selectDemoProject(view);
  const readablePaths = new Set();
  for (const file of flattenTree(view.tree)) {
    if (file.type === 'file' && file.readable) readablePaths.add(file.path);
  }
  const publishedCitations = {};
  const capturedPaths = new Set();

  // Strip redundant scan data and machine-specific paths while visiting displayed citations.
  const displayJson = JSON.stringify(project, function serializeDisplayField(key, value) {
    if (key === 'codeScan' && this.type === 'file') return undefined;
    if (key === 'hash' && Object.hasOwn(this, 'line')) return undefined;
    if (value?.citationId && readablePaths.has(value.path)) {
      if (ranges.has(value.path) || Object.hasOwn(sourceFiles, value.path)) {
        const { excerptStartLine, lines } = citations[value.citationId];
        publishedCitations[value.citationId] = { excerptStartLine, lines };
        capturedPaths.add(value.path);
      }
    }
    // File and Code Scan links can still open live ranges that match a captured version.
    if (value && (!value.citationId || !value.stale) && Object.hasOwn(value, 'stale') &&
        Number.isSafeInteger(value.line))
      ranges.get(value.path)?.push([value.line, value.endLine ?? value.line]);
    if (typeof value === 'string')
      return value.replaceAll(view.root, '.').replaceAll(homedir() + '/', '~/');
    return value;
  });

  const excerpts = Object.create(null);
  for (const [path, liveRanges] of ranges) {
    if (!liveRanges.length) {
      if (capturedPaths.has(path)) continue;
      throw new Error(`No resolved citations for --source "${path}".`);
    }
    const { content } = await readSource(view.root, path, view.tree);
    excerpts[path] = extractCitedLines(content, liveRanges);
  }
  const excerptJson = JSON.stringify(excerpts);
  const citationJson = JSON.stringify(publishedCitations);
  const sourceJson = JSON.stringify(sourceFiles);
  return `{"project":${displayJson},"excerpts":${excerptJson},` +
    `"citations":${citationJson},"sourceFiles":${sourceJson}}\n`;
}

// Copy the app and rewrite its entry page for a static host.
async function writeDemoAssets(directory, snapshotHash) {
  for (const [file] of Object.values(ASSETS)) {
    if (file === 'index.html') continue;
    const destination = join(directory, file);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(new URL(file, PUBLIC_DIRECTORY), destination);
  }

  // Refresh the entry module and its snapshot together when either changes between exports.
  const script = await readFile(join(directory, 'app.js'));
  const version = fingerprint(snapshotHash + fingerprint(script)).slice(0, 16);
  const template = await readFile(new URL('index.html', PUBLIC_DIRECTORY), 'utf8');
  const html = template.replace('<html lang="en" data-theme="dark">', DEMO_MARKER)
    .replace('Loading local projects…', 'Loading demo…')
    .replace(/href="\/([\w-]+\.css)"/g, 'href="./$1"')
    .replaceAll('src="/app.js"', `src="./app.js?v=${version}"`)
    .replace(/href="\/([a-z-]+)"/g, 'href="#/$1"');
  await writeFile(join(directory, 'index.html'), html);
}

// Write full files separately so a visitor downloads only the previews they open.
async function writeDemoSnapshot(directory, id, output, paths, fullSource) {
  const sourceFiles = Object.create(null);
  const sourceDirectory = join(directory, 'sources');
  if (fullSource) await mkdir(sourceDirectory);

  // Opaque filenames keep arbitrary project paths out of asset URLs and host routing.
  async function writeSourceFile({ path, content }) {
    const hash = fingerprint(content);
    await writeFile(join(sourceDirectory, `${hash}.json`), JSON.stringify({ content }));
    sourceFiles[path] = hash;
  }

  const { view, citations } = await loadExportProject(id, output,
    fullSource ? writeSourceFile : undefined);
  const snapshot = await serializeSnapshot(view, citations, paths, sourceFiles);
  await writeFile(join(directory, 'project.json'), snapshot);
  return fingerprint(snapshot);
}

// Accept an empty destination or a previous export containing only known generated files.
async function checkDestination(output) {
  const info = await lstat(output).catch(
    // A new directory can be installed with a single rename.
    (error) => { if (error.code !== 'ENOENT') throw error; },
  );
  if (!info) return false;
  if (!info.isDirectory()) throw new Error('Choose a dedicated demo output directory.');
  const names = await readdir(output);
  if (!names.length) return true;
  const index = await readFile(join(output, 'index.html'), 'utf8').catch(
    // Treat directories without an entry page as unrelated output.
    (error) => { if (error.code !== 'ENOENT') throw error; },
  );
  if (!index?.includes(DEMO_MARKER)) throw new Error('Output already contains unrelated files.');
  const entries = await readdir(output, { recursive: true, withFileTypes: true });
  const files = new Set(['project.json']);
  for (const [file] of Object.values(ASSETS)) files.add(file);
  const dirs = new Set();
  for (const file of files) dirs.add(dirname(file));
  if (names.includes('sources')) {
    const { sourceFiles } = JSON.parse(await readFile(join(output, 'project.json'), 'utf8'));
    if (sourceFiles) {
      dirs.add('sources');
      for (const hash of Object.values(sourceFiles)) {
        if (/^[a-f0-9]{64}$/.test(hash)) files.add(join('sources', `${hash}.json`));
      }
    }
  }

  for (const entry of entries) {
    const path = join(entry.parentPath, entry.name).slice(output.length + 1);
    if (entry.isDirectory() && dirs.has(path) || entry.isFile() && files.has(path)) continue;
    throw new Error(`Output contains unrelated files: ${path}. Choose a dedicated directory.`);
  }
  return true;
}

// Swap a fully written export into place, restoring the previous copy on failure.
async function exportDemo(id, destination, paths, fullSource) {
  const requested = resolve(destination);
  await mkdir(dirname(requested), { recursive: true });
  // Match the scanner's canonical root even when the output parent is a symlink.
  const output = join(await realpath(dirname(requested)), basename(requested));
  const staging = await mkdtemp(join(dirname(output), `.${basename(output)}-export-`));
  const site = join(staging, 'site');
  const previous = join(staging, 'previous');
  let restoreNeeded = false;
  try {
    await mkdir(site);
    const snapshotHash = await writeDemoSnapshot(site, id, output, paths, fullSource);
    await writeDemoAssets(site, snapshotHash);
    if (await checkDestination(output)) {
      await rename(output, previous);
      restoreNeeded = true;
    }
    try {
      await rename(site, output);
      restoreNeeded = false;
    } catch (error) {
      if (restoreNeeded) {
        await rename(previous, output);
        restoreNeeded = false;
      }
      throw error;
    }
  } finally {
    if (!restoreNeeded) await rm(staging, { recursive: true, force: true });
  }
  console.log(`Exported ${id} to ${output}`);
}

try {
  const { values } = parseArgs({ options: {
    project: { type: 'string' }, out: { type: 'string' },
    'full-source': { type: 'boolean', default: false },
    source: { type: 'string', multiple: true, default: [] }, help: { type: 'boolean' },
  } });
  if (values.help) console.log(USAGE);
  else if (!values.project || !values.out) throw new Error(`Usage: ${USAGE}`);
  else await exportDemo(values.project, values.out, values.source, values['full-source']);
} catch (error) {
  console.error(`Export failed: ${error.message}`);
  process.exitCode = 1;
}
