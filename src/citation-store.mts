import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import type {
  CapturedResult, CitationEntries, CitationReference, DisplayCitation, FileHashes, NormalizedResult,
  ProjectUnderstanding, SourceExcerpt, SourceLocation, SourceSnapshot, WithEvidence,
} from '../shared/analysis.js';
import type { SourceSymbol } from '../shared/code-scan.js';
import { CodeScanner } from './code-scan.mjs';
import { isRecord } from './json-record.mjs';
import {
  fingerprint, flattenTree, readIndexedSource, type ProjectIndex,
} from './project-index.mjs';

const CONTEXT_BEFORE = 10;
const CONTEXT_AFTER = 20;
const codeScanner = new CodeScanner();

// Split a source file into numbered lines, preserving indentation and interior blank lines.
export function sourceLines(content: string) {
  const lines = content.split(/\r?\n/);
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();

  return lines;
}

// Resolve the innermost declaration covering the citation when its owner is a class.
function findExcerptMethod(
  symbols: SourceSymbol[], { line, endLine = line, symbol: citedSymbol }: SourceLocation,
): SourceExcerpt['method'] {
  const citedName = citedSymbol?.replace(/\(\)$/, '');
  const matches = new Map<SourceSymbol, SourceSymbol | undefined>();
  const stack: {
    symbols: SourceSymbol[]; owner?: SourceSymbol; enclosing?: SourceSymbol;
  }[] = [{ symbols }];

  for (let scope = stack.pop(); scope; scope = stack.pop()) {
    for (const symbol of scope.symbols) {
      let enclosing = scope.enclosing;
      if (symbol.line <= line && endLine <= symbol.endLine) {
        if (enclosing) matches.delete(enclosing);
        matches.set(symbol, scope.owner);
        enclosing = symbol;
        // A class and its methods can start on the same line.
        if (symbol.line === line && symbol.name === citedName) continue;
      }
      // Go and Rust methods can be outside the owning type's source range.
      if (symbol.children.length)
        stack.push({ symbols: symbol.children, owner: symbol, enclosing });
    }
  }

  // Separate declarations on the same line can make the citation ambiguous.
  if (matches.size !== 1) return undefined;
  const [[symbol, owner]] = matches;
  return symbol.kind === 'function' && owner?.kind === 'class'
    ? { className: owner.name, name: symbol.name }
    : undefined;
}

interface CitationSlot {
  value: unknown;
  replace: (value: CitationReference | DisplayCitation) => void;
}

// Expose a reference and its parent field so citations can be stored or expanded in place.
function citationSlot<K extends PropertyKey>(owner: Record<K, unknown>, key: K): CitationSlot {
  return {
    value: owner[key],
    // Update the original field, preserving surrounding result order and metadata.
    replace: (value) => { owner[key] = value; },
  };
}

// Locate the actual evidence fields, including single flow sources and call references.
function* citationSlots(record: unknown): Generator<CitationSlot> {
  if (!record || typeof record !== 'object') return;
  for (const [key, value] of Object.entries(record)) {
    if ((key === 'sources' || key === 'calls') && Array.isArray(value)) {
      for (let index = 0; index < value.length; index++) yield citationSlot(value, index);
    } else if (key === 'source' && value && typeof value === 'object') {
      if (isRecord(record)) yield citationSlot(record, key);
    } else if (key !== 'baseline' && key !== 'coverage') {
      yield* citationSlots(value);
    }
  }
}

// Collect IDs across all saved analyses, including copies and partially completed jobs.
export function referencedCitationIds(understanding: unknown) {
  const ids = new Set<string>();
  for (const { value } of citationSlots(understanding)) {
    const id = isRecord(value) ? value.citationId : undefined;
    if (typeof id !== 'string' || !id)
      throw new Error('Saved citations must reference an excerpt by citationId.');
    ids.add(id);
  }

  return ids;
}

// Own the captured source excerpts for a single loaded project.
export class ProjectCitationStore {
  #excerpts: CitationEntries;

  // Initialize the store from a project's saved excerpts or start empty.
  constructor(excerpts: CitationEntries = {}) {
    this.#excerpts = { ...excerpts };
  }

  // Check whether the excerpt map has an entry for a saved citation.
  has(citationId: string) {
    return Object.hasOwn(this.#excerpts, citationId);
  }

  // Look up a captured excerpt by its saved ID.
  get(citationId: string) {
    return this.has(citationId) ? this.#excerpts[citationId] : undefined;
  }

  // Replace validated source locations with excerpt IDs and report whether any were added.
  capture(result: unknown, snapshot: Pick<SourceSnapshot, 'sources'>) {
    return this.#captureSlots(citationSlots(result), snapshot);
  }

  // Replace the selected evidence fields in place while sharing work for repeated locations.
  #captureSlots(
    slots: Iterable<CitationSlot>, snapshot: Pick<SourceSnapshot, 'sources'>,
    outline?: SourceSymbol[],
  ) {
    const files = new Map<string, { lines: string[]; symbols: SourceSymbol[] }>();
    const locations = new Map<string, string>();
    let added = false;

    for (const { value, replace } of slots) {
      // The worker validates source locations before capturing their excerpts.
      const source = value as SourceLocation;
      const { path, line, endLine, symbol } = source;
      const excerptStartLine = Math.max(1, line - CONTEXT_BEFORE);
      const location = JSON.stringify([path, line, endLine ?? line, excerptStartLine]);
      const lookupKey = JSON.stringify([location, symbol]);
      let citationId = locations.get(lookupKey);
      if (!citationId) {
        let file = files.get(path);
        if (!file) {
          const content = snapshot.sources[path];
          file = {
            lines: sourceLines(content),
            symbols: outline ?? codeScanner.scanFile(path, content).symbols,
          };
          files.set(path, file);
        }
        const excerptLimit = (endLine ?? line) + CONTEXT_AFTER;
        const lines = file.lines.slice(excerptStartLine - 1, excerptLimit);
        const hasMoreAfter = file.lines.length > excerptLimit;
        const method = findExcerptMethod(file.symbols, source);
        // A class name can change outside the captured lines.
        const excerptHash = createHash('sha256').update(
          JSON.stringify(method ? [location, lines, method] : [location, lines]),
        );
        const previousId = `cit_${excerptHash.copy().digest('hex')}`;

        // Reuse verified older entries and distinguish excerpts with different trailing boundaries.
        citationId = this.get(previousId)?.hasMoreAfter === hasMoreAfter
          ? previousId
          : `cit_${excerptHash.update(String(hasMoreAfter)).digest('hex')}`;
        locations.set(lookupKey, citationId);
        if (!this.has(citationId)) {
          this.#excerpts[citationId] = {
            path, line, ...(endLine !== undefined && endLine > line ? { endLine } : {}), symbol,
            excerptStartLine, hasMoreAfter, lines, ...(method ? { method } : {}),
          };
          added = true;
        }
      }

      // Different labels for the same source range can share the captured lines.
      const excerpt = this.#excerpts[citationId];
      replace(symbol === excerpt.symbol ? { citationId } : { citationId, symbol });
    }

    return added;
  }

  // Convert a validated stage result to its persisted reference format.
  captureAnalysisResult(result: NormalizedResult, snapshot: SourceSnapshot) {
    const added = this.capture(result.value, snapshot);
    return { added, result: result as unknown as CapturedResult };
  }

  // Capture the full graph one file at a time, independently of AI snapshot limits.
  async captureClassGraph(
    result: Extract<NormalizedResult, { stage: 'class-graph' | 'classes' }>,
    root: string, index: ProjectIndex, signal: AbortSignal, snapshot?: SourceSnapshot,
  ) {
    const canonicalRoot = await realpath(root);
    const groups = new Map<string, CitationSlot[]>();
    // A connection can cite both the caller and a constructor in a different module.
    for (const slot of citationSlots(result.value)) {
      const { path } = slot.value as SourceLocation;
      const group = groups.get(path) ?? [];
      group.push(slot);
      groups.set(path, group);
    }

    let added = false;
    for (const node of flattenTree(index.tree)) {
      signal.throwIfAborted();
      if (node.type !== 'file') continue;
      const { path } = node;
      const entries = groups.get(path);
      if (!entries) continue;

      const content = snapshot?.sources[path] ??
        (await readIndexedSource(canonicalRoot, path)).content;
      if (fingerprint(content) !== index.files[path])
        throw new Error(`${path} changed during the class scan. Run the analysis again.`);
      if (this.#captureSlots(entries, { sources: { [path]: content } }, node.codeScan?.symbols))
        added = true;
      groups.delete(path);
    }
    if (groups.size) throw new Error('Class evidence is outside the scanned directory.');
    return { added, result: result as unknown as CapturedResult };
  }

  // Restore citation metadata for display and prompts without including excerpt text.
  expandReferences<T>(
    content: T, hashes?: FileHashes, currentHashes?: FileHashes, staleCitations?: Set<string>,
  ): WithEvidence<T, DisplayCitation> {
    const expanded = structuredClone(content);
    for (const { value, replace } of citationSlots(expanded)) {
      const { citationId, symbol } = value as CitationReference;
      const excerpt = this.get(citationId);
      if (!excerpt) throw new Error(`Missing saved citation ${citationId}`);

      const { lines, excerptStartLine, hasMoreAfter, method, ...metadata } = excerpt;
      const hash = hashes?.[metadata.path];
      const stale = currentHashes && hash !== currentHashes[metadata.path];
      if (stale) staleCitations?.add(citationId);
      replace({
        ...metadata, citationId, symbol: symbol ?? metadata.symbol, hash,
        ...(currentHashes ? { stale } : {}),
      });
    }

    return expanded as WithEvidence<T, DisplayCitation>;
  }

  // Remove excerpts that no saved analysis references and report whether any were removed.
  pruneUnreferenced(understanding: ProjectUnderstanding) {
    const retained = referencedCitationIds(understanding);
    let removed = false;
    for (const id of Object.keys(this.#excerpts)) {
      if (retained.has(id)) continue;
      delete this.#excerpts[id];
      removed = true;
    }

    return removed;
  }

  // Serialize the store as the existing citation ID to excerpt record.
  toJSON() {
    return { ...this.#excerpts };
  }
}
