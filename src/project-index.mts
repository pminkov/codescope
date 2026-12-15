import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { resolve, relative, extname, sep, basename, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import ignore from 'ignore';
import type { DirectoryNode, FileNode, ScanProgress } from '../shared/code-scan.js';
import { CodeScanner, isCodeFile } from './code-scan.mjs';
import type { CodeScanCache } from './code-scan-cache.mjs';
import { buildClassCatalog, type ClassFile } from './class-catalog.mjs';
import { MAX_PROJECT_FILES } from './schemas.mjs';

interface DirectoryScanOptions {
  name?: string;
  signal?: AbortSignal;
  excludeDirectory?: string;
  directory?: string;
}

interface IgnoreRule {
  path: string;
  matcher: ReturnType<typeof ignore>;
}

interface SourceFile {
  path: string;
  content: string;
}

interface IndexOptions {
  excludeDirectory?: string;
  // Only graph jobs link references. An empty directory selects the full codebase.
  classGraphDirectory?: string;
  onSourceFile?: (source: SourceFile) => void | Promise<void>;
  onProgress?: (progress: ScanProgress) => void;
  parserCache?: CodeScanCache;
}

export interface ProjectIndex {
  tree: DirectoryNode;
  classScan?: ReturnType<typeof buildClassCatalog>;
  files: Record<string, string | null>;
  indexedAt: string;
  warnings: string[];
}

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
  (
    '.ts .mts .cts .tsx .js .jsx .mjs .cjs .json .md .mdx .html .css .scss .sql .dot .txt ' +
    '.py .rb .go .rs .java .kt .kts .swift .m .mm .h .hpp .hh .hxx .c .cpp .cc .cxx .cs ' +
    '.fs .vue .svelte .php .ex .exs .erl .sh .bash .zsh .yaml .yml .toml .xml .graphql .gql ' +
    '.proto .tf .dockerfile .r .R .lua .dart .clj .cljs .scala .pl .ps1 .ipynb .prisma .cql'
  ).split(' '),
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
  'Respects .gitignore and .codescopeignore. Hidden files, secrets, dependencies, build ' +
  'outputs, and symlinks are excluded. Text previews are limited to 1 MB.';

// Keep outlines warm across index requests in the scan worker and other callers.
const codeScanner = new CodeScanner();

// Create an error with the HTTP status expected by API handlers.
export function fail(message: string, status = 400) {
  return Object.assign(new Error(message), { status });
}

// Hash source content to detect changes since analysis.
export function fingerprint(content: string | Buffer) {
  return createHash('sha256').update(content).digest('hex');
}

// Check whether a resolved path remains within the project root.
export function isInside(root: string, path: string) {
  const local = relative(root, path);
  return local !== '..' && !local.startsWith(`..${sep}`) && !local.startsWith(sep);
}

// Canonicalize an accessible absolute project directory.
export async function validateRoot(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || !isAbsolute(value.trim()))
    throw fail('Enter an absolute directory path.');

  try {
    const root = await realpath(value.trim());
    if (!(await stat(root)).isDirectory()) throw fail('The path must point to a directory.');
    await readdir(root);

    return root;
  } catch (error) {
    if (error instanceof Error && 'status' in error && error.status) throw error;
    throw fail('The directory does not exist or cannot be read.');
  }
}

// Build a bounded directory tree using nested ignore rules.
export async function scanDirectory(root: string, options: DirectoryScanOptions = {}) {
  const canonicalRoot = await realpath(root);
  return new DirectoryScan(canonicalRoot, options).run();
}

// Walk a project directory and build a tree of files and folders eligible for indexing.
class DirectoryScan {
  #canonicalRoot: string;
  #options: DirectoryScanOptions;
  #warnings: string[] = [];
  #fileCount = 0;
  #directoryCount = 0;

  // Bind a traversal to its canonical project directory and scan options.
  constructor(canonicalRoot: string, options: DirectoryScanOptions) {
    this.#canonicalRoot = canonicalRoot;
    this.#options = options;
  }

  // Walk through the original root so every ancestor's exclusions still apply.
  async run() {
    const root = await this.#scanChildren('', [], 0);
    const directory = this.#options.directory;
    const tree = directory ? flattenTree(root).find(
      // Resolve only a directory reached through the eligible, non-symlink traversal.
      (entry): entry is DirectoryNode => entry.type === 'directory' && entry.path === directory,
    ) : root;
    if (!tree) throw fail('Choose an available project directory.', 404);
    tree.warnings = this.#warnings;

    return tree;
  }

  // Scan a directory with its inherited ignore matchers.
  async #scanChildren(
    path: string, inherited: IgnoreRule[], depth: number,
  ): Promise<DirectoryNode> {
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
    const children: DirectoryNode['children'] = [];
    const directory = options.directory;
    const descending = directory && directory !== path && !path.startsWith(directory + '/');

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
      // Before reaching the selected subtree, skip sibling folders and files entirely.
      if (descending && (!entry.isDirectory() ||
        (directory !== childPath && !directory.startsWith(childPath + '/')))) continue;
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
  #isSensitiveFile(name: string) {
    return (
      /(?:^|[._-])(secrets?|credentials?|private[-_]?key)(?:[._-]|$)/i.test(name) ||
      /\.(pem|key|p12|pfx|keystore)$/i.test(name) ||
      /^id_(rsa|ed25519|ecdsa)/.test(name)
    );
  }

  // Load the rules, including negations, that apply below this directory.
  async #readIgnoreRules(absolute: string, path: string) {
    const matcher = ignore();

    for (const name of IGNORE_FILENAMES) {
      try {
        matcher.add(await readFile(resolve(absolute, name), 'utf8'));
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
          this.#warnings.push(`Could not read ${path ? `${path}/` : ''}${name}.`);
      }
    }

    return { path, matcher };
  }

  // Record unreadable directories as warnings so their siblings can still be scanned.
  async #readDirectoryEntries(absolute: string, path: string) {
    try {
      return await readdir(absolute, { withFileTypes: true });
    } catch {
      this.#warnings.push(`Could not read directory ${path || '.'}.`);
      return [];
    }
  }
}

// Return every node in a directory tree in traversal order.
export function flattenTree(node: DirectoryNode | FileNode): (DirectoryNode | FileNode)[] {
  const children = node.type === 'directory' ? node.children : undefined;
  return [node, ...(children || []).flatMap(flattenTree)];
}

// Read an indexed text file after rechecking its canonical path.
export async function readSource(root: string, path: unknown, tree: DirectoryNode) {
  const node = flattenTree(tree).find(
    // Find the requested readable file in the current scan.
    (entry) => entry.path === path && entry.type === 'file' && entry.readable,
  );
  if (!node || typeof path !== 'string') throw fail('Source file is not available.', 404);
  const canonicalRoot = await realpath(root);

  return readIndexedSource(canonicalRoot, path);
}

// Read an eligible tree entry while rechecking its current location and preview limits.
export async function readIndexedSource(canonicalRoot: string, path: string): Promise<SourceFile> {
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
export async function indexProject(
  root: string, name?: string, signal?: AbortSignal, options: IndexOptions = {},
): Promise<ProjectIndex> {
  return new ProjectIndexer(root, name, signal, options).run();
}

// Collect file fingerprints, source outlines, and progress for one project index.
class ProjectIndexer {
  #options: IndexOptions & { root: string; name?: string; signal?: AbortSignal };
  #files: ProjectIndex['files'] = {};
  #classFiles?: ClassFile[];

  // Capture the project settings, callbacks, and parser cache for this index.
  constructor(root: string, name?: string, signal?: AbortSignal, options: IndexOptions = {}) {
    this.#options = { root, name, signal, ...options };
    if (options.classGraphDirectory !== undefined) this.#classFiles = [];
  }

  // Scan the tree and report progress as each eligible file is indexed.
  async run() {
    const { root, name, signal, excludeDirectory, classGraphDirectory, onProgress } = this.#options;
    const tree = await scanDirectory(root, {
      name, signal, excludeDirectory, directory: classGraphDirectory,
    });
    const canonicalRoot = await realpath(root);
    const warnings = tree.warnings ?? [];
    let processed = 0;
    let incomplete = 0;

    for (const node of flattenTree(tree)) {
      signal?.throwIfAborted();
      if (node.type !== 'file') continue;
      onProgress?.({ processed, total: tree.fileCount });
      processed++;
      await this.#indexFile(canonicalRoot, node, warnings);
      if (this.#classFiles && isCodeFile(node.path) && node.codeScan?.status !== 'complete')
        incomplete++;
    }

    onProgress?.({ processed, total: tree.fileCount });
    return {
      tree,
      ...(this.#classFiles && { classScan: buildClassCatalog(this.#classFiles, incomplete) }),
      files: this.#files,
      indexedAt: new Date().toISOString(),
      warnings,
    };
  }

  // Hash a file and read its outline when source text is available.
  async #indexFile(canonicalRoot: string, node: FileNode, warnings: string[]) {
    const { signal, onSourceFile, parserCache } = this.#options;

    try {
      this.#files[node.path] = await this.#fingerprintFile(canonicalRoot, node.path);
    } catch (error) {
      signal?.throwIfAborted();
      this.#files[node.path] = null;
      node.readable = false;
      node.description = error instanceof Error ? error.message : String(error);
      warnings.push(`Could not hash ${node.path}.`);
    }

    if (!node.readable) return;
    let source;
    try {
      source = await readIndexedSource(canonicalRoot, node.path);
      node.bytes = Buffer.byteLength(source.content);
      if (isCodeFile(node.path)) {
        const scan = codeScanner.scanFile(node.path, source.content, parserCache);
        const { classFacts, ...outline } = scan;
        node.codeScan = outline;
        if (classFacts)
          this.#classFiles?.push({ path: node.path, language: outline.language, ...classFacts });
      }
    } catch (error) {
      node.readable = false;
      node.description = error instanceof Error ? error.message : String(error);
      return;
    }

    // Export the same text used for the symbol locations, even if the working file changes.
    if (onSourceFile) await onSourceFile(source);
  }

  // Hash a file of any size after rechecking its canonical project boundary.
  async #fingerprintFile(canonicalRoot: string, path: string) {
    const { signal } = this.#options;
    const canonicalFile = await realpath(resolve(canonicalRoot, path));
    if (!isInside(canonicalRoot, canonicalFile) || canonicalFile === canonicalRoot)
      throw fail('Source file is not available.', 404);

    const hash = createHash('sha256');
    for await (const chunk of createReadStream(canonicalFile, { signal })) hash.update(chunk);

    return hash.digest('hex');
  }
}
