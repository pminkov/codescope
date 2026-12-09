import type { FileHashes, SourceLocation } from '../shared/analysis.js';
import { isRecord } from './json-record.mjs';

interface CitationOptions {
  knownPaths?: ReadonlySet<string>;
  hashes?: FileHashes;
  literalFields?: ReadonlySet<string>;
}

// Recognize inline source markers returned despite the structured evidence schema.
const CITATION_PATTERN = /\[([^\]\r\n]+?):L?(\d+)(?:-L?(\d+))?\]/g;
const LABELS = new Set([
  'title',
  'kind',
  'name',
  'className',
  'subtitle',
  'label',
  'effect',
  'route',
  'transition',
]);
const PROTECTED_FIELDS = new Set([
  'path',
  'rootPath',
  'entry',
  'id',
  'parentId',
  'hash',
  'from',
  'to',
  'flow',
  'relatedFlow',
  'requestedFeature',
  'requestedQuestion',
  'requestedScope',
  'baseline',
  'coverage',
  'modificationPrompts',
  'schemaJson',
  'location',
  'pointer',
]);

// Remove inline citation markers and return their structured evidence.
export function extractCitations(
  value: unknown, { knownPaths = new Set<string>(), hashes = {} }: CitationOptions = {},
) {
  const sources: SourceLocation[] = [];
  const text = String(value)
    .replace(
      CITATION_PATTERN,
      // Collect valid source markers while leaving ordinary array slices intact.
      (marker: string, rawPath: string, start: string, end: string | undefined) => {
        const path = rawPath.trim().replace(/^`|`$/g, '');
        // Do not mistake array slices such as [start:10] for source references.
        if (!knownPaths.has(path) && !/[./\\]/.test(path)) return marker;
        const line = Number(start);
        const hash = hashes[path];
        sources.push({
          path,
          line,
          symbol: '',
          ...(end ? { endLine: Number(end) } : {}),
          ...(hash ? { hash } : {}),
        });

        return '';
      },
    )
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([.,;!?])/g, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .trim();

  return { text, sources };
}

// Deduplicate citations by file and line range.
function uniqueSources(sources: SourceLocation[]) {
  const seen = new Set();
  return sources.filter(
    // Keep the first occurrence of each source range.
    (source) => {
      const key = `${source.path}:${source.line}:${source.endLine || ''}`;
      if (seen.has(key)) return false;
      seen.add(key);

      return true;
    },
  );
}

// Normalize generated prose while preserving identifiers and source fields.
export function normalizeAnalysis(value: unknown, options: CitationOptions = {}): unknown {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value))
    return value.map(
      // Normalize each analysis record in an array.
      (entry: unknown) => normalizeAnalysis(entry, options),
    );
  if (!isRecord(value)) return value;
  if ('path' in value && 'line' in value) return structuredClone(value);
  const result: Record<string, unknown> = {};
  const sources = structuredClone((value.sources || []) as SourceLocation[]);

  // Clean a prose field and collect its extracted citations.
  const cleanTextField = (text: string, key: string) => {
    const content = extractCitations(text, options);
    sources.push(...content.sources);

    return LABELS.has(key) ? content.text.replace(/`([^`]+)`/g, '$1') : content.text;
  };

  for (const [key, entry] of Object.entries(value)) {
    if (key === 'sources') continue;
    if (PROTECTED_FIELDS.has(key) || options.literalFields?.has(key) ||
      key === 'source' || key === 'calls')
      result[key] = structuredClone(entry);
    else if (typeof entry === 'string') result[key] = cleanTextField(entry, key);
    else if (
      Array.isArray(entry) &&
      entry.every(
        // Recognize prose lists that can be cleaned as individual strings.
        (item: unknown) => typeof item === 'string',
      )
    )
      result[key] = entry
        .map(
          // Clean each list item using the enclosing field's formatting rules.
          (item) => cleanTextField(item, key),
        )
        .filter(Boolean);
    else result[key] = normalizeAnalysis(entry, options);
  }

  if (sources.length || Object.hasOwn(value, 'sources')) result.sources = uniqueSources(sources);

  return result;
}
