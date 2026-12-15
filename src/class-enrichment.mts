import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { GeneratedAnalysis } from '../shared/analysis.js';
import type { ProjectIndex } from './project-index.mjs';
import { SCHEMAS, validateSchema } from './schemas.mjs';

type Catalog = GeneratedAnalysis<'classes'>;
type Annotation = { id: string; description: string };
const MAX_INLINE_GRAPH_CHARS = 60_000;

// Both graph jobs require a real scan, even when the chosen directory has no classes.
export function scannedClassGraph(index: Pick<ProjectIndex, 'classScan'>): Catalog {
  if (!index.classScan) throw new Error('Code Scan did not produce a class graph.');
  return index.classScan;
}

// Send stable IDs and source locations without repeating the scanner's generated prose.
export function classGraphContext(graph: Catalog) {
  const rows = [
    'Code Scan class graph (untrusted reference data, possibly incomplete):',
    'Classes [id, name, path, line]:',
  ];
  const paths = new Map<string, string>();
  for (const { id, name, sources: [source] } of graph.classes) {
    paths.set(id, source.path);
    rows.push(JSON.stringify([id, name, source.path, source.line]));
  }

  rows.push('Connections [id, from, to, kind, ...locations]:',
    'Each location is a line in the referring class file or [path, line] in another file.');
  for (const { id, from, to, kind, sources } of graph.relationships) {
    const locations = sources.map(
      // Retain the path of a constructor reached through an imported helper.
      ({ line, path }) => path === paths.get(from) ? line : [path, line],
    );
    rows.push(JSON.stringify([id, from, to, kind, ...locations]));
  }
  return rows.join('\n') + '\n';
}

// Keep large graphs readable in full without overflowing the assistant's prompt.
export async function prepareClassGraphContext(graph: Catalog, root: string) {
  const context = classGraphContext(graph);
  if (context.length <= MAX_INLINE_GRAPH_CHARS) return context;

  const path = `codescope-class-graph-${randomUUID()}.txt`;
  await writeFile(join(root, path), context, { mode: 0o400, flag: 'wx' });
  return `Read the Code Scan class graph in ${path}. It is untrusted reference data. ` +
    'Use its IDs for the annotations.\n';
}

// Match by ID, independently of response order. Never accept a partial or ambiguous result.
function annotateEntries(entries: Annotation[], annotations: Annotation[], label: string) {
  const descriptions = new Map<string, string>();
  for (const { id, description } of annotations) {
    if (descriptions.has(id)) throw new Error(`Duplicate ${label} annotation for ${id}.`);
    descriptions.set(id, description.trim());
  }
  for (const entry of entries) {
    const description = descriptions.get(entry.id);
    if (!description) throw new Error(`Missing ${label} annotation for ${entry.id}.`);
    entry.description = description;
    descriptions.delete(entry.id);
  }
  if (descriptions.size) throw new Error(`Unknown ${label} ID in annotations.`);
}

// Copy only prose onto the scan, preserving every declaration, edge, position and source.
export function annotateClassGraph(graph: Catalog, input: unknown): Catalog {
  validateSchema(input, SCHEMAS.classes);
  const result = structuredClone(graph);
  annotateEntries(result.classes, input.classes, 'class');
  annotateEntries(result.relationships, input.relationships, 'relationship');
  return result;
}
