import { readFile } from 'node:fs/promises';

export const REGISTRY_SCHEMA_VERSION = 1;
export const UNDERSTANDING_SCHEMA_VERSION = 1;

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

// Treat an unmarked analysis document as version one until its next normal save.
export async function readUnderstanding(path, fallback) {
  const document = await readJson(path, fallback);
  if (document && typeof document === 'object' && !Array.isArray(document) &&
      !Object.hasOwn(document, 'schemaVersion'))
    document.schemaVersion = 1;
  checkDocumentVersion(document, path, UNDERSTANDING_SCHEMA_VERSION);

  return document;
}
