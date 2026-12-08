import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { CitationEntries, ProjectUnderstanding } from '../shared/analysis.js';
import type { ProjectRecord } from '../shared/project.js';
import { ProjectCitationStore, referencedCitationIds } from './citation-store.mjs';
import { hasErrorCode, isRecord } from './json-record.mjs';

export const REGISTRY_SCHEMA_VERSION = 1;
export const UNDERSTANDING_SCHEMA_VERSION = 3;
export const UNDERSTANDING_FILENAME = 'understanding.json';
const CITATIONS_SCHEMA_VERSION = 1;
const CITATIONS_FILENAME = 'citations.json';

// Replace saved JSON atomically using a private temporary file beside the destination.
export async function writeJson(path: string, value: unknown, indent = 2) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(value, null, indent), { mode: 0o600 });
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

// Load saved JSON or clone a fallback when the file does not exist.
export async function readJson(path: string, fallback?: unknown): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT') && fallback !== undefined) return structuredClone(fallback);
    throw error;
  }
}

// Reject documents this release cannot safely interpret.
function checkDocumentVersion(
  document: unknown, path: string, expected: number,
): asserts document is Record<string, unknown> {
  if (!isRecord(document))
    throw new Error(`Invalid saved document in ${path}`);
  if (document.schemaVersion !== expected) {
    const version = JSON.stringify(document.schemaVersion);
    throw new Error(`Unsupported schema version ${version} in ${path}`);
  }
}

// Read the original registry array or its versioned envelope.
export async function readRegistry(path: string, fallback?: ProjectRecord[]): Promise<ProjectRecord[]> {
  const document = await readJson(path, fallback);
  // Legacy registries stored the same entries directly rather than in an envelope.
  if (Array.isArray(document)) return document as ProjectRecord[];
  checkDocumentVersion(document, path, REGISTRY_SCHEMA_VERSION);
  if (!Array.isArray(document.projects)) throw new Error(`Invalid project list in ${path}`);

  return document.projects as ProjectRecord[];
}

// Remove obsolete tags from saved architecture nodes and report whether a write is needed.
function removeLegacyArchitectureNodeTags(document: Record<string, unknown>) {
  if (!Array.isArray(document.architectures)) return false;

  let removed = false;
  for (const diagram of document.architectures) {
    if (!isRecord(diagram) || !Array.isArray(diagram.nodes)) continue;
    for (const node of diagram.nodes) {
      if (!isRecord(node) || !Object.hasOwn(node, 'tags')) continue;
      delete node.tags;
      removed = true;
    }
  }
  return removed;
}

// Apply versioned migrations in memory and record whether the file needs saving.
async function readUnderstandingDocument(path: string, fallback?: Partial<ProjectUnderstanding>) {
  const document = await readJson(path, fallback);
  const storedVersion = isRecord(document) ? document.schemaVersion : undefined;

  // Earlier files with excerpt IDs already meet the version-three citation format.
  if (isRecord(document) &&
      (storedVersion === undefined || storedVersion === 1 || storedVersion === 2))
    document.schemaVersion = UNDERSTANDING_SCHEMA_VERSION;
  checkDocumentVersion(document, path, UNDERSTANDING_SCHEMA_VERSION);

  // Drop obsolete project tags before reusing or saving an older directory guide.
  if (isRecord(document.directoryAnalysis)) delete document.directoryAnalysis.stack;
  const removedNodeTags = removeLegacyArchitectureNodeTags(document);

  // Ignore retired flow subtitles and cached suggestions, and drop them on the next save.
  if (Array.isArray(document.flows)) {
    for (const flow of document.flows)
      if (isRecord(flow)) delete flow.subtitle;
  }
  delete document.nextPrompts;

  const citationIds = referencedCitationIds(document);
  // Saved results can predate today's model schemas and retain optional historical fields.
  const understanding = document as unknown as ProjectUnderstanding;
  const migrated = storedVersion !== understanding.schemaVersion || removedNodeTags;
  return { understanding, citationIds, migrated };
}

// Read analysis data at the current schema version.
export async function readUnderstanding(path: string, fallback?: Partial<ProjectUnderstanding>) {
  const { understanding } = await readUnderstandingDocument(path, fallback);
  return understanding;
}

// Load a project's saved excerpts, starting empty before its first captured citation.
export async function readCitations(directory: string): Promise<ProjectCitationStore> {
  const path = join(directory, CITATIONS_FILENAME);
  const document = await readJson(path, { citations: {} });
  // The original unversioned excerpt map already uses the version-one format.
  if (isRecord(document) && !Object.hasOwn(document, 'schemaVersion'))
    document.schemaVersion = 1;
  checkDocumentVersion(document, path, CITATIONS_SCHEMA_VERSION);

  const { citations } = document;
  if (!isRecord(citations))
    throw new Error(`Invalid citation store in ${path}`);

  return new ProjectCitationStore(citations as CitationEntries);
}

// Persist a project's captured excerpts in the versioned document.
export function writeCitations(directory: string, citations: ProjectCitationStore) {
  return writeJson(join(directory, CITATIONS_FILENAME), {
    schemaVersion: CITATIONS_SCHEMA_VERSION, citations,
  });
}

// Read both sides of a reference consistently if a worker replaces an analysis during the read.
export async function readAnalysisFiles(directory: string, fallback?: Partial<ProjectUnderstanding>) {
  const path = join(directory, UNDERSTANDING_FILENAME);
  let missing: string | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const { understanding, citationIds, migrated } = await readUnderstandingDocument(path, fallback);
    const citations = await readCitations(directory);
    missing = [...citationIds].find(
      // A committed replacement may already have pruned IDs from the previous understanding.
      (id) => !citations.has(id),
    );
    if (!missing) return { understanding, citations, migrated };
  }
  throw new Error(`Missing saved citation ${missing} in ${directory}`);
}
