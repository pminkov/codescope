import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile }
  from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import type { AnalysisCollections, AnalysisStage, SourceExcerpt } from '../shared/analysis.js';
import type { IndexedProjectView, ProjectRecord } from '../shared/project.js';
import { fingerprint, flattenTree, indexProject, projectView } from '../src/analysis.mjs';
import { ASSETS, browserAssetUrl } from '../src/browser-assets.mjs';
import type { ProjectCitationStore } from '../src/citation-store.mjs';
import { hasErrorCode, hasOwnKey, isRecord } from '../src/json-record.mjs';
import { DEFAULT_DATA_DIRECTORY } from '../src/runtime-paths.mjs';
import { RESULT_SCHEMAS } from '../src/schemas.mjs';

import { readRegistry, readAnalysisFiles } from '../src/storage-format.mjs';

const DATA_DIRECTORY = process.env.CODESCOPE_DATA_DIR || DEFAULT_DATA_DIRECTORY;
const COLLECTIONS = {
  architectures: 'architecture', architectureDrills: 'architecture-drill',
  flows: 'flow', areaAnalyses: 'areas', nounAnalyses: 'nouns',
  sequences: 'sequence', endpointAnalyses: 'endpoints', presentations: 'presentation',
  jsonSchemaAnalyses: 'json-schemas', diskLayoutAnalyses: 'disk-layout',
  databaseAnalyses: 'database', classGraphs: 'class-graph', classAnalyses: 'classes',
} as const satisfies Record<keyof AnalysisCollections, AnalysisStage>;
const DEMO_MARKER = '<html lang="en" data-theme="dark" data-demo>';
const DEMO_PROJECTS_TAG = '<script id="demo-projects" type="application/json">';
const PROJECT_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;
const GA_MEASUREMENT_ID_PATTERN = /^G-[A-Z0-9]+$/;
const USAGE = 'npm run export-demo -- --project <id> [--project <id> ...] --out <directory> ' +
  '[--full-source] [--source <path> ...] [--google-analytics]';

type DemoProject = Pick<ProjectRecord, 'id' | 'name'>;
type SourceCallback = NonNullable<Parameters<typeof indexProject>[3]>['onSourceFile'];

interface ExportOptions {
  paths: string[];
  fullSource: boolean;
  analyticsTag: string;
}

interface SnapshotOptions {
  fullSource: boolean;
  requestedPaths: ReadonlySet<string>;
  missingPaths: Set<string>;
}

// Keep existing default-project links and give each additional snapshot its own filename.
function snapshotFilename(id: unknown, index: number) {
  if (typeof id !== 'string' || !PROJECT_ID_PATTERN.test(id))
    throw new Error('Invalid saved project ID.');
  return index === 0 ? 'project.json' : `project-${id}.json`;
}

// Load one saved project without starting workers or running registry recovery.
async function loadExportProject(project: ProjectRecord, output: string, onSourceFile?: SourceCallback) {
  const directory = join(DATA_DIRECTORY, 'projects', project.id);
  const { understanding, citations } = await readAnalysisFiles(directory);
  // Re-exporting beneath the analyzed root must not index an earlier copy of the demo.
  const index = await indexProject(project.root, project.name, undefined, {
    excludeDirectory: output, onSourceFile,
  });
  const view = projectView(project, index, understanding, null, citations);
  return { view, citations };
}

// Select display fields explicitly so saved prompts and local job metadata stay private.
function selectDemoProject(view: IndexedProjectView) {
  const { id, name, description, scope, tree, codeScan, hasDirectoryAnalysis,
    directorySourceComparison, descriptionSources } = view;
  const project = { id, name, description, scope, tree, codeScan, hasDirectoryAnalysis,
    directorySourceComparison, descriptionSources };

  const results: Partial<Record<keyof AnalysisCollections, Record<string, unknown>[]>> = {};
  for (const collection of Object.keys(COLLECTIONS) as (keyof typeof COLLECTIONS)[]) {
    const displayFields = RESULT_SCHEMAS[COLLECTIONS[collection]].properties;
    // Normalized results can also have evidence attached to the analysis itself.
    results[collection] = view[collection].map((analysis) => {
      const { id, sourceComparison, sources } = analysis;
      const result: Record<string, unknown> = { id, sourceComparison, sources };
      for (const key of Object.keys(displayFields))
        if (hasOwnKey(analysis, key)) result[key] = analysis[key];
      if ('diagram' in analysis) result.diagram = analysis.diagram;
      return result;
    });
  }
  return { ...project, ...results };
}

// Serialize the display data, opted-in excerpts, and paths to complete source previews.
function serializeSnapshot(
  view: IndexedProjectView, citations: ProjectCitationStore, sourceFiles: Record<string, string>,
  requestedPaths: ReadonlySet<string>, missingPaths: Set<string>,
) {
  const project = selectDemoProject(view);
  const readablePaths = new Set<string>();
  for (const file of flattenTree(view.tree)) {
    if (file.type === 'file' && file.readable) readablePaths.add(file.path);
  }
  const publishedCitations: Record<string, SourceExcerpt> = {};

  // Strip redundant scan data and machine-specific paths while visiting displayed citations.
  const displayJson = JSON.stringify(project, function serializeDisplayField(
    this: Record<string, unknown>, key: string, value: unknown,
  ) {
    if (key === 'codeScan' && this.type === 'file') return undefined;
    if (key === 'hash' && Object.hasOwn(this, 'line')) return undefined;
    if (isRecord(value) && typeof value.citationId === 'string' && value.citationId &&
        typeof value.path === 'string' && readablePaths.has(value.path) &&
        (requestedPaths.has(value.path) || Object.hasOwn(sourceFiles, value.path))) {
      const excerpt = citations.get(value.citationId);
      if (!excerpt) throw new Error(`Missing saved citation ${value.citationId}`);
      const { excerptStartLine, hasMoreAfter, lines, method } = excerpt;
      publishedCitations[value.citationId] = { excerptStartLine, hasMoreAfter, lines, method };
      missingPaths.delete(value.path);
    }
    if (typeof value === 'string')
      return value.replaceAll(view.root, '.').replaceAll(homedir() + '/', '~/');
    return value;
  });

  const citationJson = JSON.stringify(publishedCitations);
  const sourceJson = JSON.stringify(sourceFiles);
  return `{"project":${displayJson},` +
    `"citations":${citationJson},"sourceFiles":${sourceJson}}\n`;
}

// Build the Google tag for a publishing environment's GA4 web stream.
function renderGoogleAnalyticsTag(measurementId?: string) {
  if (!GA_MEASUREMENT_ID_PATTERN.test(measurementId ?? '')) {
    throw new Error('--google-analytics requires a valid GA4 ID in CODESCOPE_GA_MEASUREMENT_ID.');
  }

  return /* HTML */ `
    <script
      async
      src="https://www.googletagmanager.com/gtag/js?id=${measurementId}"
    ></script>
    <script>
      window.dataLayer = window.dataLayer || [];

      // Queue commands until the Google tag finishes loading.
      function gtag() {
        window.dataLayer.push(arguments);
      }

      gtag('js', new Date());
      gtag('config', '${measurementId}');
    </script>`;
}

// Copy the app and rewrite its entry page for a static host.
async function writeDemoAssets(
  directory: string, snapshotHash: string, projects: DemoProject[], analyticsTag: string,
) {
  for (const [file] of Object.values(ASSETS)) {
    if (file === 'index.html') continue;
    const destination = join(directory, file);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(browserAssetUrl(file), destination);
  }

  // Refresh the entry module and its snapshot together when either changes between exports.
  const script = await readFile(join(directory, 'app.js'));
  const version = fingerprint(snapshotHash + fingerprint(script)).slice(0, 16);
  const template = await readFile(browserAssetUrl('index.html'), 'utf8');
  // Script data is raw HTML text. Escape "<" so a project name cannot close the tag.
  const catalog = JSON.stringify(projects).replaceAll('<', '\\u003c');
  const html = template.replace('<html lang="en" data-theme="dark">', DEMO_MARKER)
    .replace('Loading local projects…', 'Loading demo…')
    .replace(/href="\/([\w-]+\.css)"/g, 'href="./$1"')
    .replaceAll('src="/app.js"', `src="./app.js?v=${version}"`)
    .replace(/href="\/([a-z-]+)"/g, 'href="#/$1"')
    // Insert names literally, including dollar signs used by String.replace.
    .replace('<head>', () => `<head>${analyticsTag}\n    ${DEMO_PROJECTS_TAG}${catalog}</script>`);
  await writeFile(join(directory, 'index.html'), html);
}

// Write full files separately so a visitor downloads only the previews they open.
async function writeDemoSnapshot(
  directory: string, project: ProjectRecord, filename: string, output: string,
  options: SnapshotOptions,
) {
  const sourceFiles: Record<string, string> = Object.create(null);
  const sourceDirectory = join(directory, 'sources');

  // Opaque filenames keep arbitrary project paths out of asset URLs and host routing.
  const writeSourceFile: NonNullable<SourceCallback> = async ({ path, content }) => {
    const hash = fingerprint(content);
    await writeFile(join(sourceDirectory, `${hash}.json`), JSON.stringify({ content }));
    sourceFiles[path] = hash;
  };

  const { view, citations } = await loadExportProject(project, output,
    options.fullSource ? writeSourceFile : undefined);
  const snapshot = serializeSnapshot(view, citations, sourceFiles,
    options.requestedPaths, options.missingPaths);
  await writeFile(join(directory, filename), snapshot);
  return fingerprint(snapshot);
}

// Index the selected projects in order and publish one shared set of browser and source assets.
async function writeDemoSite(
  site: string, ids: string[], output: string, { paths, fullSource, analyticsTag }: ExportOptions,
) {
  const registry = await readRegistry(join(DATA_DIRECTORY, 'projects.json'));
  const projects = [];
  const hashes = [];
  const requestedPaths = new Set(paths);
  const missingPaths = new Set(paths);
  if (fullSource) await mkdir(join(site, 'sources'));

  for (const id of new Set(ids)) {
    const filename = snapshotFilename(id, projects.length);
    // Use only projects explicitly selected from the saved registry.
    const project = registry.find((entry) => entry.id === id);
    if (!project) throw new Error(`No saved project with ID "${id}".`);
    projects.push({ id, name: project.name });
    hashes.push(await writeDemoSnapshot(site, project, filename, output, {
      fullSource, requestedPaths, missingPaths,
    }));
  }

  for (const path of missingPaths) throw new Error(`No saved citations for --source "${path}".`);
  await writeDemoAssets(site, hashes.join(''), projects, analyticsTag);
}

// Accept an empty destination or a previous export containing only known generated files.
async function checkDestination(output: string) {
  const info = await lstat(output).catch(
    // A new directory can be installed with a single rename.
    (error: unknown) => { if (!hasErrorCode(error, 'ENOENT')) throw error; },
  );
  if (!info) return false;
  if (!info.isDirectory()) throw new Error('Choose a dedicated demo output directory.');
  const names = await readdir(output);
  if (!names.length) return true;
  const index = await readFile(join(output, 'index.html'), 'utf8').catch(
    // Treat directories without an entry page as unrelated output.
    (error: unknown) => { if (!hasErrorCode(error, 'ENOENT')) throw error; },
  );
  if (!index?.includes(DEMO_MARKER)) throw new Error('Output already contains unrelated files.');
  const entries = await readdir(output, { recursive: true, withFileTypes: true });
  // Older single-project exports predate the embedded picker catalog.
  const catalog = index.split(DEMO_PROJECTS_TAG)[1]?.split('</script>')[0];
  const registered: unknown = catalog ? JSON.parse(catalog) : [];
  if (!Array.isArray(registered)) throw new Error('Invalid demo project catalog.');
  const snapshots = catalog ? registered.map(
    // Derive allowed filenames using the same validated IDs as a fresh export.
    (project: unknown, position) => snapshotFilename(isRecord(project) ? project.id : undefined,
      position),
  ) : ['project.json'];
  const files = new Set(snapshots);
  for (const [file] of Object.values(ASSETS)) files.add(file);
  const dirs = new Set();
  for (const file of files) dirs.add(dirname(file));
  if (names.includes('sources')) {
    for (const snapshot of snapshots) {
      const document: unknown = JSON.parse(await readFile(join(output, snapshot), 'utf8'));
      if (!isRecord(document) || !isRecord(document.sourceFiles)) continue;
      dirs.add('sources');
      for (const hash of Object.values(document.sourceFiles)) {
        if (typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash))
          files.add(join('sources', `${hash}.json`));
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
async function exportDemo(ids: string[], destination: string, options: ExportOptions) {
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
    await writeDemoSite(site, ids, output, options);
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
  console.log(`Exported ${ids.join(', ')} to ${output}`);
}

try {
  const { values } = parseArgs({ options: {
    project: { type: 'string', multiple: true }, out: { type: 'string' },
    'full-source': { type: 'boolean', default: false },
    'google-analytics': { type: 'boolean', default: false },
    source: { type: 'string', multiple: true, default: [] }, help: { type: 'boolean' },
  } });
  if (values.help) console.log(USAGE);
  else if (!values.project || !values.out) throw new Error(`Usage: ${USAGE}`);
  else {
    const analyticsTag = values['google-analytics']
      ? renderGoogleAnalyticsTag(process.env.CODESCOPE_GA_MEASUREMENT_ID) : '';
    await exportDemo(values.project, values.out, {
      paths: values.source, fullSource: values['full-source'], analyticsTag,
    });
  }
} catch (error) {
  console.error(`Export failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
