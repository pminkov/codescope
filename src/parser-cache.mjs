import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readJson, writeJson } from './storage-format.mjs';

// Invalidate persisted results when the extraction logic or locked grammars change.
async function fingerprintParser() {
  try {
    const [scanner, dependencies] = await Promise.all([
      readFile(new URL('./code-scan.mjs', import.meta.url)),
      readFile(new URL('../package-lock.json', import.meta.url)),
    ]);
    return createHash('sha256').update(scanner).update(dependencies).digest('hex');
  } catch {
    return null;
  }
}

const PARSER_VERSION = fingerprintParser();

// Bind the saved entries to this parser build and detect damage to the results.
function cacheSignature(version, entries) {
  return createHash('sha256').update(version).update(JSON.stringify(entries)).digest('hex');
}

// Open the last completed scan's disposable cache, starting empty on a miss.
export async function loadParserCache(path) {
  if (!path) return;
  const version = await PARSER_VERSION;
  if (!version) return;
  let previous = new Map();
  try {
    const saved = await readJson(path);
    if (saved.signature === cacheSignature(version, saved.entries))
      previous = new Map(Object.entries(saved.entries));
  } catch {
    // Missing, unreadable, and malformed caches can all be rebuilt from source.
  }
  return { path, version, previous, current: new Map() };
}

// Publish just the results used by this scan, pruning removed and changed sources.
export async function saveParserCache(cache) {
  if (!cache) return;
  const { path, version, previous, current } = cache;
  if (previous.size === current.size && [...current.keys()].every(
    // An unchanged set of content hashes already has the same persisted results.
    (key) => previous.has(key),
  )) return;

  try {
    const entries = Object.fromEntries(current);
    await writeJson(path, { signature: cacheSignature(version, entries), entries }, 0);
  } catch {
    // A read-only or full data directory must still allow the live scan to finish.
  }
}
