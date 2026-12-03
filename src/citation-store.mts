import { createHash } from 'node:crypto';
import type {
  CapturedResult, CitationReference, CitationStore, DisplayCitation, FileHashes, NormalizedResult,
  SourceLocation, SourceSnapshot, WithEvidence,
} from '../shared/analysis.js';
import { isRecord } from './json-record.mjs';

const CONTEXT_BEFORE = 10;
const CONTEXT_AFTER = 20;

// Split a source file into numbered lines, preserving indentation and interior blank lines.
export function sourceLines(content: string) {
  const lines = content.split(/\r?\n/);
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();

  return lines;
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

// Replace a newly validated result's references with IDs for excerpts from its own snapshot.
export function captureCitations(
  result: unknown, snapshot: Pick<SourceSnapshot, 'sources'>, citations: CitationStore,
) {
  const files = new Map<string, string[]>();
  const locations = new Map<string, string>();
  let added = false;

  for (const { value, replace } of citationSlots(result)) {
    // The worker validates source locations before capturing their excerpts.
    const { path, line, endLine, symbol } = value as SourceLocation;
    const excerptStartLine = Math.max(1, line - CONTEXT_BEFORE);
    const location = JSON.stringify([path, line, endLine ?? line, excerptStartLine]);
    let citationId = locations.get(location);
    if (!citationId) {
      let fileLines = files.get(path);
      if (!fileLines) {
        fileLines = sourceLines(snapshot.sources[path]);
        files.set(path, fileLines);
      }
      const excerptLimit = (endLine ?? line) + CONTEXT_AFTER;
      const lines = fileLines.slice(excerptStartLine - 1, excerptLimit);
      const hasMoreAfter = fileLines.length > excerptLimit;
      const excerptHash = createHash('sha256').update(JSON.stringify([location, lines]));
      const previousId = `cit_${excerptHash.copy().digest('hex')}`;

      // Reuse verified older entries and distinguish excerpts with different trailing boundaries.
      citationId = citations[previousId]?.hasMoreAfter === hasMoreAfter
        ? previousId
        : `cit_${excerptHash.update(String(hasMoreAfter)).digest('hex')}`;
      locations.set(location, citationId);
      if (!Object.hasOwn(citations, citationId)) {
        citations[citationId] = {
          path, line, ...(endLine !== undefined && endLine > line ? { endLine } : {}), symbol,
          excerptStartLine, hasMoreAfter, lines,
        };
        added = true;
      }
    }

    // Different labels for the same source range can share the captured lines.
    replace(symbol === citations[citationId].symbol ? { citationId } : { citationId, symbol });
  }

  return added;
}

// Convert a validated stage result to its persisted reference format.
export function captureAnalysisResult(
  result: NormalizedResult, snapshot: SourceSnapshot, citations: CitationStore,
) {
  const added = captureCitations(result.value, snapshot, citations);
  return { added, result: result as unknown as CapturedResult };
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

// Restore display and prompt metadata while leaving the excerpt itself in the citation store.
export function expandCitationReferences<T>(
  content: T, citations: CitationStore, hashes?: FileHashes, currentHashes?: FileHashes,
  staleCitations?: Set<string>,
): WithEvidence<T, DisplayCitation> {
  const expanded = structuredClone(content);
  for (const { value, replace } of citationSlots(expanded)) {
    const reference = value as CitationReference;
    const { lines, excerptStartLine, hasMoreAfter, ...metadata } = citations[reference.citationId];
    const hash = hashes?.[metadata.path];
    const stale = currentHashes && hash !== currentHashes[metadata.path];
    if (stale) staleCitations?.add(reference.citationId);
    replace({
      ...metadata, citationId: reference.citationId, symbol: reference.symbol ?? metadata.symbol,
      hash,
      ...(currentHashes ? { stale } : {}),
    });
  }

  return expanded as WithEvidence<T, DisplayCitation>;
}
