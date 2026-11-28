import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { referencedCitationIds } from './citation-store.mjs';

export const REGISTRY_SCHEMA_VERSION = 1;
export const UNDERSTANDING_SCHEMA_VERSION = 2;
export const CITATIONS_SCHEMA_VERSION = 1;

// Load saved JSON or clone a fallback when the file does not exist.
export async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT' && fallback !== undefined) return structuredClone(fallback);
    throw error;
  }
}

// Reject documents this release cannot safely interpret.
function checkDocumentVersion(document, path, expected) {
  if (!document || typeof document !== 'object' || Array.isArray(document))
    throw new Error(`Invalid saved document in ${path}`);
  if (document.schemaVersion !== expected) {
    const version = JSON.stringify(document.schemaVersion);
    throw new Error(`Unsupported schema version ${version} in ${path}`);
  }
}

// Read the original registry array or its versioned envelope.
export async function readRegistry(path, fallback) {
  const document = await readJson(path, fallback);
  if (Array.isArray(document)) return document;
  checkDocumentVersion(document, path, REGISTRY_SCHEMA_VERSION);
  if (!Array.isArray(document.projects)) throw new Error(`Invalid project list in ${path}`);

  return document.projects;
}

// Apply versioned migrations in memory and record whether the file needs saving.
async function readUnderstandingDocument(path, fallback) {
  const understanding = await readJson(path, fallback);
  const storedVersion = understanding?.schemaVersion;

  // Version two accepts the live-file citations already used by version one.
  if (understanding && typeof understanding === 'object' && !Array.isArray(understanding) &&
      (!Object.hasOwn(understanding, 'schemaVersion') || storedVersion === 1))
    understanding.schemaVersion = 2;
  checkDocumentVersion(understanding, path, UNDERSTANDING_SCHEMA_VERSION);

  return { understanding, migrated: storedVersion !== understanding.schemaVersion };
}

// Read analysis data at the current schema version.
export async function readUnderstanding(path, fallback) {
  const { understanding } = await readUnderstandingDocument(path, fallback);
  return understanding;
}

// Open the project-wide excerpt map, including projects awaiting their first captured citation.
export async function readCitations(directory) {
  const path = join(directory, 'citations.json');
  const document = await readJson(path, { citations: {} });
  // The original unversioned excerpt map already uses the version-one format.
  if (document && typeof document === 'object' && !Array.isArray(document) &&
      !Object.hasOwn(document, 'schemaVersion'))
    document.schemaVersion = 1;
  checkDocumentVersion(document, path, CITATIONS_SCHEMA_VERSION);

  const { citations } = document;
  if (!citations || typeof citations !== 'object' || Array.isArray(citations))
    throw new Error(`Invalid citation store in ${path}`);

  return citations;
}

// Read both sides of a reference consistently if a worker replaces an analysis during the read.
export async function readAnalysisFiles(directory, fallback) {
  const path = join(directory, 'understanding.json');
  for (let attempt = 0; attempt < 2; attempt++) {
    const { understanding, migrated } = await readUnderstandingDocument(path, fallback);
    const citations = await readCitations(directory);
    const missing = [...referencedCitationIds(understanding)].find(
      // A committed replacement may already have pruned IDs from the previous understanding.
      (id) => !Object.hasOwn(citations, id),
    );
    if (!missing) return { understanding, citations, migrated };
    if (attempt === 1) throw new Error(`Missing saved citation ${missing} in ${directory}`);
  }
}
