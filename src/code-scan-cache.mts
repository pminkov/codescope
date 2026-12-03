import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { FileScan } from '../shared/code-scan.js';
import { REPOSITORY_DIRECTORY } from './runtime-paths.mjs';
import { readJson, writeJson } from './storage-format.mjs';

// Invalidate persisted results when the extraction logic or locked grammars change.
async function fingerprintParser() {
  try {
    const [scanner, dependencies] = await Promise.all([
      readFile(new URL('./code-scan.mjs', import.meta.url)),
      readFile(new URL('package-lock.json', REPOSITORY_DIRECTORY)),
    ]);
    return createHash('sha256').update(scanner).update(dependencies).digest('hex');
  } catch {
    return null;
  }
}

const PARSER_VERSION = fingerprintParser();

// Bind the saved entries to this parser build and detect damage to the results.
function cacheSignature(version: string, entries: object) {
  return createHash('sha256').update(version).update(JSON.stringify(entries)).digest('hex');
}

// Reuse the previous scan's saved parser results and collect entries for the current scan.
export class CodeScanCache {
  #path: string;
  #version: string;
  #previous: Map<string, FileScan>;
  #current = new Map<string, FileScan>();

  // Bind the saved entries and their destination to one scan.
  private constructor(path: string, version: string, previous: Map<string, FileScan>) {
    this.#path = path;
    this.#version = version;
    this.#previous = previous;
  }

  // Open the last completed scan's disposable cache, starting empty on a miss.
  static async open(path?: string): Promise<CodeScanCache | undefined> {
    if (!path) return;
    const version = await PARSER_VERSION;
    if (!version) return;

    let previous = new Map<string, FileScan>();
    try {
      const saved = await readJson(path);
      if (saved && typeof saved === 'object' && 'entries' in saved && 'signature' in saved) {
        const { entries, signature } = saved;
        if (entries && typeof entries === 'object' && !Array.isArray(entries) &&
            signature === cacheSignature(version, entries)) {
          previous = new Map(Object.entries(entries as Record<string, FileScan>));
        }
      }
    } catch {
      // Missing, unreadable, and malformed caches can all be rebuilt from source.
    }

    return new CodeScanCache(path, version, previous);
  }

  // Look up a previously saved outline by extension and source hash.
  get(key: string) {
    return this.#previous.get(key);
  }

  // Keep outlines used in this scan and allow unavailable results to be retried later.
  record(key: string, result: FileScan) {
    if (result.status !== 'unavailable') this.#current.set(key, result);
  }

  // Publish just the results used by this scan, pruning removed and changed sources.
  async save() {
    if (this.#previous.size === this.#current.size && [...this.#current.keys()].every(
      // An unchanged set of content hashes already has the same persisted results.
      (key) => this.#previous.has(key),
    )) return;

    try {
      const entries = Object.fromEntries(this.#current);
      const signature = cacheSignature(this.#version, entries);
      await writeJson(this.#path, { signature, entries }, 0);
    } catch {
      // A read-only or full data directory must still allow the live scan to finish.
    }
  }
}
