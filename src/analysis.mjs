import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { resolve, relative, extname, sep, basename, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import ignore from 'ignore';
import { buildCodeScan, isCodeFile, scanCodeFile } from './code-scan.mjs';
import { expandCitationReferences } from './citation-store.mjs';
import { MAX_PROJECT_FILES } from './schemas.mjs';

const MAX_PROJECT_DIRECTORIES = 5000;
const MAX_DIRECTORY_DEPTH = 50;
const IGNORE_FILENAMES = ['.gitignore', '.codescopeignore'];
const OMITTED = new Set([
  'node_modules',
  'dist',
  'build',
  'coverage',
  'vendor',
  '__pycache__',
  'target',
]);
const TEXT_EXTENSIONS = new Set(
  '.ts .mts .cts .tsx .js .jsx .mjs .cjs .json .md .mdx .html .css .scss .sql .dot .txt .py .rb .go .rs .java .kt .kts .swift .m .mm .h .hpp .hh .hxx .c .cpp .cc .cxx .cs .fs .vue .svelte .php .ex .exs .erl .sh .bash .zsh .yaml .yml .toml .xml .graphql .gql .proto .tf .dockerfile .r .R .lua .dart .clj .cljs .scala .pl .ps1 .ipynb'.split(
    ' ',
  ),
);
const NAMED_TEXT_FILES = new Set([
  'Dockerfile',
  'Makefile',
  'Gemfile',
  'Rakefile',
  'Procfile',
  'Justfile',
  'LICENSE',
]);
export const EXCLUSIONS =
  'Respects .gitignore and .codescopeignore. Hidden files, secrets, dependencies, build outputs, and symlinks are excluded. Text previews are limited to 1 MB.';

// Create an error with the HTTP status expected by API handlers.
export const fail = (message, status = 400) => Object.assign(new Error(message), { status });

// Hash source content to detect changes since analysis.
export function fingerprint(content) {
  return createHash('sha256').update(content).digest('hex');
}

// Check whether a resolved path remains within the project root.
export function isInside(root, path) {
  const local = relative(root, path);
  return local !== '..' && !local.startsWith(`..${sep}`) && !local.startsWith(sep);
}

// Canonicalize an accessible absolute project directory.
export async function validateRoot(value) {
  if (typeof value !== 'string' || !value.trim() || !isAbsolute(value.trim()))
    throw fail('Enter an absolute directory path.');

  try {
    const root = await realpath(value.trim());
    if (!(await stat(root)).isDirectory()) throw fail('The path must point to a directory.');
    await readdir(root);

    return root;
  } catch (error) {
    if (error.status) throw error;
    throw fail('The directory does not exist or cannot be read.');
  }
}

// Build a bounded directory tree using nested ignore rules.
export async function scanDirectory(root, options = {}) {
  const canonicalRoot = await realpath(root);
  return new DirectoryScan(canonicalRoot, options).run();
}

// Walk a project directory and build a tree of files and folders eligible for indexing.
class DirectoryScan {
  #canonicalRoot;
  #options;
  #warnings = [];
  #fileCount = 0;
  #directoryCount = 0;

  // Bind a traversal to its canonical project directory and scan options.
  constructor(canonicalRoot, options) {
    this.#canonicalRoot = canonicalRoot;
    this.#options = options;
  }

  // Scan from the project root and attach warnings collected during traversal.
  async run() {
    const tree = await this.#scanChildren('', [], 0);
    tree.warnings = this.#warnings;

    return tree;
  }

  // Scan a directory with its inherited ignore matchers.
  async #scanChildren(path, inherited, depth) {
    const options = this.#options;
    options.signal?.throwIfAborted();

    if (++this.#directoryCount > MAX_PROJECT_DIRECTORIES || depth > MAX_DIRECTORY_DEPTH) {
      throw fail(
        `Directory limit reached (${MAX_PROJECT_DIRECTORIES.toLocaleString('en-US')} ` +
          `directories or ${MAX_DIRECTORY_DEPTH} levels). Choose a smaller project root.`,
      );
    }

    const canonicalRoot = this.#canonicalRoot;
    const absolute = resolve(canonicalRoot, path);
    if (!isInside(canonicalRoot, await realpath(absolute)))
      throw fail('A directory moved outside the project during scanning. Reopen the project.');

    const rules = [...inherited, await this.#readIgnoreRules(absolute, path)];
    const entries = await this.#readDirectoryEntries(absolute, path);
    const children = [];

    for (const entry of entries.sort(
      // Sort directories before files, then order names alphabetically.
      (a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name),
    )) {
      options.signal?.throwIfAborted();
      if (
        entry.name.startsWith('.') ||
        OMITTED.has(entry.name) ||
        entry.isSymbolicLink() ||
        this.#isSensitiveFile(entry.name)
      )
        continue;
      const childPath = path ? `${path}/${entry.name}` : entry.name;
      let ignored = false;

      for (const rule of rules) {
        const localPath =
          (rule.path ? childPath.slice(rule.path.length + 1) : childPath) +
          (entry.isDirectory() ? '/' : '');
        const result = rule.matcher.test(localPath);
        if (result.ignored) ignored = true;
        if (result.unignored) ignored = false;
      }

      if (
        ignored ||
        (options.excludeDirectory && resolve(canonicalRoot, childPath) === options.excludeDirectory)
      )
        continue;
      if (entry.isDirectory()) children.push(await this.#scanChildren(childPath, rules, depth + 1));
      else if (entry.isFile()) {
        if (++this.#fileCount > MAX_PROJECT_FILES)
          throw fail(
            `File limit reached (${MAX_PROJECT_FILES.toLocaleString('en-US')} files). ` +
              'Choose a smaller root or add .codescopeignore rules.',
          );
        children.push({
          path: childPath,
          name: entry.name,
          type: 'file',
          readable: TEXT_EXTENSIONS.has(extname(entry.name)) || NAMED_TEXT_FILES.has(entry.name),
          description: 'Not analyzed yet.',
        });
      }
    }

    return {
      path,
      name: path.split('/').at(-1) || basename(canonicalRoot),
      type: 'directory',
      title: path.split('/').at(-1) || options.name || basename(canonicalRoot),
      kind: path ? 'Directory' : 'Project root',
      description: 'Directory indexed; analysis has not been generated yet.',
      children,
      fileCount: children.reduce(
        // Count files recursively without including directory entries.
        (count, child) => count + (child.type === 'file' ? 1 : child.fileCount),
        0,
      ),
    };
  }

  // Recognize filenames that should be excluded from indexing.
  #isSensitiveFile(name) {
    return (
      /(?:^|[._-])(secrets?|credentials?|private[-_]?key)(?:[._-]|$)/i.test(name) ||
      /\.(pem|key|p12|pfx|keystore)$/i.test(name) ||
      /^id_(rsa|ed25519|ecdsa)/.test(name)
    );
  }

  // Load the rules, including negations, that apply below this directory.
  async #readIgnoreRules(absolute, path) {
    const matcher = ignore();

    for (const name of IGNORE_FILENAMES) {
      try {
        matcher.add(await readFile(resolve(absolute, name), 'utf8'));
      } catch (error) {
        if (error.code !== 'ENOENT')
          this.#warnings.push(`Could not read ${path ? `${path}/` : ''}${name}.`);
      }
    }

    return { path, matcher };
  }

  // Record unreadable directories as warnings so their siblings can still be scanned.
  async #readDirectoryEntries(absolute, path) {
    try {
      return await readdir(absolute, { withFileTypes: true });
    } catch {
      this.#warnings.push(`Could not read directory ${path || '.'}.`);
      return [];
    }
  }
}

// Return every node in a directory tree in traversal order.
export function flattenTree(node) {
  return [node, ...(node.children || []).flatMap(flattenTree)];
}

// Read an indexed text file after rechecking its canonical path.
export async function readSource(root, path, tree) {
  const node = flattenTree(tree).find(
    // Find the requested readable file in the current scan.
    (entry) => entry.path === path && entry.type === 'file' && entry.readable,
  );
  if (!node || typeof path !== 'string') throw fail('Source file is not available.', 404);
  const canonicalRoot = await realpath(root);

  return readIndexedSource(canonicalRoot, path);
}

// Read an eligible tree entry while rechecking its current location and preview limits.
async function readIndexedSource(canonicalRoot, path) {
  let canonicalFile;

  try {
    canonicalFile = await realpath(resolve(canonicalRoot, path));
  } catch {
    throw fail('Source file no longer exists. Reopen the project.', 404);
  }

  if (!isInside(canonicalRoot, canonicalFile) || canonicalRoot === canonicalFile)
    throw fail('Source file is not available.', 404);
  const details = await stat(canonicalFile);
  if (details.size > 1024 * 1024)
    throw fail('This file exceeds the 1 MB source preview limit.', 413);
  const content = await readFile(canonicalFile, 'utf8');
  if (content.includes('\0')) throw fail('Binary files cannot be previewed.', 415);

  return { path, content };
}

// Build an in-memory tree and hash every eligible file, including binary files.
export async function indexProject(root, name, signal, options = {}) {
  return new ProjectIndexer(root, name, signal, options).run();
}

// Collect file fingerprints, source outlines, and progress for one project index.
class ProjectIndexer {
  #options;
  #canonicalRoot;
  #files = {};

  // Capture the project settings, callbacks, and parser cache for this index.
  constructor(root, name, signal, { excludeDirectory, onSourceFile, onProgress, parserCache }) {
    this.#options = { root, name, signal, excludeDirectory, onSourceFile, onProgress, parserCache };
  }

  // Scan the tree and report progress as each eligible file is indexed.
  async run() {
    const { root, name, signal, excludeDirectory, onProgress } = this.#options;
    const tree = await scanDirectory(root, { name, signal, excludeDirectory });
    this.#canonicalRoot = await realpath(root);
    let processed = 0;

    for (const node of flattenTree(tree)) {
      signal?.throwIfAborted();
      if (node.type !== 'file') continue;
      onProgress?.({ processed, total: tree.fileCount });
      processed++;
      await this.#indexFile(node, tree.warnings);
    }

    onProgress?.({ processed, total: tree.fileCount });
    return {
      tree,
      files: this.#files,
      indexedAt: new Date().toISOString(),
      warnings: tree.warnings || [],
    };
  }

  // Hash a file and read its outline when source text is available.
  async #indexFile(node, warnings) {
    const { signal, onSourceFile, parserCache } = this.#options;

    try {
      this.#files[node.path] = await this.#fingerprintFile(node.path);
    } catch (error) {
      signal?.throwIfAborted();
      this.#files[node.path] = null;
      node.readable = false;
      node.description = error.message;
      warnings.push(`Could not hash ${node.path}.`);
    }

    if (!node.readable) return;
    let source;
    try {
      source = await readIndexedSource(this.#canonicalRoot, node.path);
      node.bytes = Buffer.byteLength(source.content);
      if (isCodeFile(node.path))
        node.codeScan = scanCodeFile(node.path, source.content, parserCache);
    } catch (error) {
      node.readable = false;
      node.description = error.message;
      return;
    }

    // Export the same text used for the symbol locations, even if the working file changes.
    if (onSourceFile) await onSourceFile(source);
  }

  // Hash a file of any size after rechecking its canonical project boundary.
  async #fingerprintFile(path) {
    const canonicalRoot = this.#canonicalRoot;
    const { signal } = this.#options;
    const canonicalFile = await realpath(resolve(canonicalRoot, path));
    if (!isInside(canonicalRoot, canonicalFile) || canonicalFile === canonicalRoot)
      throw fail('Source file is not available.', 404);

    const hash = createHash('sha256');
    for await (const chunk of createReadStream(canonicalFile, { signal })) hash.update(chunk);

    return hash.digest('hex');
  }
}

// Present saved analyses with any available directory inventory and source comparison.
export function projectView(project, index, understanding, job, citations = {}) {
  return new ProjectViewBuilder(project, index, understanding, job, citations).build();
}

// Build the project view, which supplies the browser with project metadata, saved
// analyses, job status, and the current source tree when available.
class ProjectViewBuilder {
  #context;

  // Capture the project, saved analyses, and current scan for this view.
  constructor(project, index, understanding, job, citations) {
    this.#context = { project, index, understanding, job, citations };
  }

  // Present the saved results and add live inventory details when available.
  build() {
    const { project, index, understanding, job } = this.#context;
    const presentAnalysis = this.#presentAnalysis.bind(this);
    const directoryData = presentAnalysis(understanding.directoryAnalysis);
    const architectures = (understanding.architectures || []).map(presentAnalysis);
    const flows = (understanding.flows || []).map(presentAnalysis);
    const areaAnalyses = (understanding.areaAnalyses || []).map(presentAnalysis);
    const nounAnalyses = (understanding.nounAnalyses || []).map(presentAnalysis);
    const sequences = (understanding.sequences || []).map(presentAnalysis);
    const endpointAnalyses = (understanding.endpointAnalyses || []).slice(-1).map(presentAnalysis);
    const presentations = (understanding.presentations || []).map(presentAnalysis);
    const saved = {
      ...project,
      description: directoryData?.summary ||
        'Browse the project’s directories and source files.',
      descriptionSources: directoryData?.sources || [],
      appName: project.name,
      scope: directoryData?.scope || `Analysis of ${project.name}.`,
      directoryReview: directoryData?.review || this.#compareAnalysisSource(null),
      directoryBuiltInPrompt: directoryData?.builtInPrompt,
      hasDirectoryAnalysis: Boolean(understanding.directoryAnalysis),
      flows,
      architectures,
      nounAnalyses,
      areaAnalyses,
      sequences,
      endpointAnalyses,
      presentations,
      nextPrompts: understanding.nextPrompts || {},
      job,
      coverage: job?.coverage || understanding.directoryAnalysis?.coverage || null,
      version: understanding.updatedAt || project.createdAt,
      warnings: index.warnings || index.tree?.warnings || [],
    };
    if (!index.tree) return saved;

    const tree = this.#annotateDirectoryTree(directoryData);
    const nodes = flattenTree(tree);
    const inventory = nodes.map(
      // Preserve the open directory when only citation and file-change badges need updating.
      (node) => [node.path, node.type, node.readable],
    );
    const treeVersion = fingerprint(JSON.stringify(inventory));
    if (!index.files) return { ...saved, tree, treeVersion };

    const review = this.#summarizeSourceReviews([
      directoryData, ...architectures, ...flows, ...nounAnalyses, ...sequences, ...endpointAnalyses,
      ...presentations, ...areaAnalyses,
    ]);

    return {
      ...saved,
      tree,
      codeScan: buildCodeScan(tree),
      treeVersion,
      sourceVersion: fingerprint(JSON.stringify([index.files, inventory])),
      stats: {
        files: nodes.filter(
          // Count current file entries, including files added since analysis.
          (node) => node.type === 'file',
        ).length,
        directories: nodes.filter(
          // Count directories below the project root.
          (node) => node.type === 'directory' && node.path,
        ).length,
        flows: flows.length,
        architectures: architectures.length,
        nounAnalyses: nounAnalyses.length,
        areaAnalyses: areaAnalyses.length,
        sequences: sequences.length,
        endpointAnalyses: endpointAnalyses.length,
        presentations: presentations.length,
      },
      review,
      indexedAt: index.indexedAt,
      excluded: EXCLUSIONS,
    };
  }

  // Expand a saved result's citations and compare its source baseline with the current index.
  #presentAnalysis(analysis) {
    if (!analysis) return null;

    const { index, citations } = this.#context;
    const { baseline, coverage, customTitle, ...content } = analysis;
    const staleCitations = new Set();
    const expanded = expandCitationReferences(
      content, citations, baseline?.files, index.files, staleCitations,
    );
    const review = this.#compareAnalysisSource(baseline);
    if (staleCitations.size) review.staleCitations = [...staleCitations];
    if (customTitle) expanded.title = customTitle;

    return { ...expanded, review };
  }

  // Overlay saved descriptions on a copy of the live directory tree.
  #annotateDirectoryTree(directoryData) {
    const tree = structuredClone(this.#context.index.tree);
    const directoryDescriptions = new Map((directoryData?.directories || []).map(
      // Index directory explanations by their project-relative path.
      (node) => [node.path, node],
    ));
    const fileDescriptions = new Map((directoryData?.files || []).map(
      // Index file explanations by their project-relative path.
      (node) => [node.path, node],
    ));

    for (const node of flattenTree(tree)) {
      if (node.type === 'directory' && directoryDescriptions.has(node.path))
        Object.assign(node, directoryDescriptions.get(node.path));
      else if (node.type === 'file' && fileDescriptions.has(node.path))
        Object.assign(node, fileDescriptions.get(node.path));
    }

    return tree;
  }

  // Compare the saved file hashes for one analysis against the current index.
  #compareAnalysisSource(baseline) {
    const currentHashes = this.#context.index.files;
    if (!currentHashes) return {
      pending: Boolean(baseline), available: false, reviewedAt: baseline?.analyzedAt || null,
    };

    const available = Boolean(baseline);
    const previousHashes = baseline?.files || {};
    const changedFiles = [];
    const unknownFiles = [];
    const fileChanges = {};

    for (const [path, hash] of Object.entries(previousHashes)) {
      if (!Object.hasOwn(currentHashes, path)) fileChanges[path] = 'removed';
      else if (currentHashes[path] === null) fileChanges[path] = 'unreadable';
      else if (hash === null) unknownFiles.push(path);
      else if (currentHashes[path] !== hash) fileChanges[path] = 'modified';
      if (fileChanges[path]) changedFiles.push(path);
    }

    const newFiles = available ? Object.keys(currentHashes).filter(
      // A file is new only if it was absent from this analysis's own inventory.
      (path) => !Object.hasOwn(previousHashes, path),
    ).sort() : [];
    for (const path of newFiles) fileChanges[path] = 'added';

    return {
      available,
      reviewedAt: baseline?.analyzedAt || null,
      current: available && !changedFiles.length && !newFiles.length && !unknownFiles.length,
      changedFiles: changedFiles.sort(),
      newFiles,
      unknownFiles,
      fileChanges,
    };
  }

  // Combine per-analysis source reviews into the project header status.
  #summarizeSourceReviews(analyses) {
    const reviews = analyses.filter(Boolean).map(
      // Use the comparison already built for each presented result.
      (analysis) => analysis.review,
    );
    const availableReviews = reviews.filter(
      // Results without historical hashes cannot establish source freshness.
      (review) => review.available,
    );
    const changedFiles = [...new Set(availableReviews.flatMap(
      // Count each modified or missing file once across saved analyses.
      (review) => review.changedFiles,
    ))].sort();
    const newFiles = [...new Set(availableReviews.flatMap(
      // Track additions in the changed-files dialog.
      (review) => review.newFiles,
    ))].sort();

    return {
      available: availableReviews.length > 0,
      current: availableReviews.length > 0 && reviews.every(
        // A project is current only when all saved results have a complete comparison.
        (review) => review.current,
      ),
      changedFiles,
      newFiles,
    };
  }
}
