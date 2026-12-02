import { createHash } from 'node:crypto';

const CONTEXT_BEFORE = 10;
const CONTEXT_AFTER = 20;

// Split a source file into numbered lines, preserving indentation and interior blank lines.
export function sourceLines(content) {
  const lines = content.split(/\r?\n/);
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();

  return lines;
}

// Locate the actual evidence fields, including single flow sources and call references.
function* citationSlots(record) {
  if (!record || typeof record !== 'object') return;
  for (const [key, value] of Object.entries(record)) {
    if ((key === 'sources' || key === 'calls') && Array.isArray(value)) {
      for (let index = 0; index < value.length; index++) yield [value, index];
    } else if (key === 'source' && value && typeof value === 'object') {
      yield [record, key];
    } else if (key !== 'baseline' && key !== 'coverage') {
      yield* citationSlots(value);
    }
  }
}

// Replace a newly validated result's references with IDs for excerpts from its own snapshot.
export function captureCitations(result, snapshot, citations) {
  const files = new Map();
  const locations = new Map();
  let added = false;

  for (const [owner, key] of citationSlots(result)) {
    const { path, line, endLine, symbol } = owner[key];
    const excerptStartLine = Math.max(1, line - CONTEXT_BEFORE);
    const location = JSON.stringify([path, line, endLine ?? line, excerptStartLine]);
    let citationId = locations.get(location);
    if (!citationId) {
      if (!files.has(path)) files.set(path, sourceLines(snapshot.sources[path]));
      const fileLines = files.get(path);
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
          path, line, ...(endLine > line ? { endLine } : {}), symbol,
          excerptStartLine, hasMoreAfter, lines,
        };
        added = true;
      }
    }

    // Different labels for the same source range can share the captured lines.
    owner[key] = symbol === citations[citationId].symbol ? { citationId } : { citationId, symbol };
  }

  return added;
}

// Collect IDs across all saved analyses, including copies and partially completed jobs.
export function referencedCitationIds(understanding) {
  const ids = new Set();
  for (const [owner, key] of citationSlots(understanding)) {
    const id = owner[key]?.citationId;
    if (typeof id !== 'string' || !id)
      throw new Error('Saved citations must reference an excerpt by citationId.');
    ids.add(id);
  }

  return ids;
}

// Restore display and prompt metadata while leaving the excerpt itself in the citation store.
export function expandCitationReferences(
  content, citations, hashes, currentHashes, staleCitations,
) {
  const expanded = structuredClone(content);
  for (const [owner, key] of citationSlots(expanded)) {
    const reference = owner[key];
    const { lines, excerptStartLine, hasMoreAfter, ...metadata } = citations[reference.citationId];
    const hash = hashes?.[metadata.path];
    const stale = currentHashes && hash !== currentHashes[metadata.path];
    if (stale) staleCitations?.add(reference.citationId);
    owner[key] = {
      ...metadata, citationId: reference.citationId, symbol: reference.symbol ?? metadata.symbol,
      hash,
      ...(currentHashes ? { stale } : {}),
    };
  }

  return expanded;
}
