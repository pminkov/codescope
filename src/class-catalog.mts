import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import type { GeneratedAnalysis } from '../shared/analysis.js';
import {
  SCRIPT_LANGUAGES, type ClassDeclaration, type ClassFacts, type ClassImport,
  type ModuleConstruction,
} from './class-references.mjs';

type Catalog = GeneratedAnalysis<'classes'>;
type Relationship = Catalog['relationships'][number];
export type ClassFile = ClassFacts & { path: string; language: string };
type SourceModule = ClassFile & {
  module: string;
  bindings: Map<string, ClassImport>;
};
type Declaration = ClassDeclaration & { id: string; file: SourceModule };
type Reference = ClassDeclaration['references'][number];
type Construction = ModuleConstruction & { path: string; declaration: Declaration };
type SymbolTable<T> = Map<string, T | null>;

const SCRIPT_EXTENSION = /\.(?:[cm]?[jt]sx?|vue|svelte)$/;
const MAX_EVIDENCE_LINES = 4;
const REFERENCE_VERBS = {
  base: 'inherits from',
  field: 'holds a reference to',
  construct: 'creates an instance of',
  type: 'uses the type',
  static: 'calls a method on',
  call: 'uses',
};

// Identify a declaration independently of edits that shift its line numbers.
function catalogId(prefix: string, ...parts: (string | number)[]) {
  const hash = createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  return `${prefix}-${hash.slice(0, 16)}`;
}

// Mark ambiguous keys explicitly so a later declaration cannot silently win.
function indexName<T>(table: SymbolTable<T>, key: string, declaration: T | null) {
  table.set(key, table.has(key) ? null : declaration);
}

// Normalize emitted JavaScript suffixes to match their TypeScript sources.
function modulePath(path: string, language: string) {
  if (language === 'Python') return path.replace(/\.py$/, '').replace(/\/__init__$/, '');
  return path.replace(SCRIPT_EXTENSION, '').replace(/\/index$/, '');
}

// Resolve imports only against scanned project files. Never follow a path on disk.
function resolveImport<T>(
  file: ClassFile, binding: ClassImport, member: string, modules: SymbolTable<T>,
) {
  let name = binding.imported === '*' ? member : binding.imported;
  if (!name || (member && binding.imported !== '*')) return;
  let path = binding.module;
  if (file.language === 'Python') {
    const depth = path.match(/^\.+/)?.[0].length ?? 0;
    const separator = name.lastIndexOf('.');
    const suffix = separator < 0 ? '' : '.' + name.slice(0, separator);
    name = name.slice(separator + 1);
    const module = (path.slice(depth) + suffix).replaceAll('.', '/');
    path = depth ? posix.join(posix.dirname(file.path), '../'.repeat(depth - 1), module) : module;
  } else {
    if (!path.startsWith('.')) return;
    path = posix.join(posix.dirname(file.path), path);
  }

  return modules.get(`${file.language}:${modulePath(path, file.language)}:${name}`);
}

// Prefer exact imports and same-file declarations. Never guess between duplicate names.
function resolveReference<T>(
  file: SourceModule, name: string, local: SymbolTable<T>, modules: SymbolTable<T>,
  global?: SymbolTable<T>,
) {
  const [root, ...members] = name.split('.');
  const binding = file.bindings.get(root);
  if (binding) return resolveImport(file, binding, members.join('.'), modules);

  const localName = `${file.path}:${name}`;
  if (local.has(localName)) return local.get(localName);
  return global?.get(`${file.language}:${name}`);
}

// Resolve module-level constructors against local and imported classes in the selected scope.
function indexConstructions(
  files: SourceModule[], local: SymbolTable<Declaration>, modules: SymbolTable<Declaration>,
) {
  const locals: SymbolTable<Construction> = new Map();
  const exported: SymbolTable<Construction> = new Map();
  const startups: SymbolTable<Construction> = new Map();
  for (const file of files) {
    for (const binding of file.constructions) {
      const declaration = resolveReference(file, binding.target, local, modules);
      const entry = declaration ? { ...binding, path: file.path, declaration } : null;
      if (binding.kind === 'startup') {
        // A fork targets an exact file URL. Also recognize TypeScript's emitted extension.
        indexName(startups, file.path, entry);
        const emitted = file.path.replace(/\.([cm]?)tsx?$/, '.$1js');
        if (emitted !== file.path) indexName(startups, emitted, entry);
        continue;
      }
      if (!entry) continue;
      indexName(locals, `${file.path}:${binding.local}`, entry);
      if (binding.exported) indexName(exported, `${file.module}:${binding.exported}`, entry);
    }
  }

  // Resolve a child process only when its module has a single identifiable startup class.
  return (file: SourceModule, { name, forkModule }: Reference) => {
    if (forkModule) return startups.get(posix.join(posix.dirname(file.path), forkModule));
    const fn = resolveReference(file, name, locals, exported);
    if (fn?.kind === 'function') return fn;
    const dot = name.lastIndexOf('.');
    if (dot < 0) return;
    const receiver = resolveReference(file, name.slice(0, dot), locals, exported);
    if (receiver?.kind === 'instance') return receiver;
  };
}

// Describe how an indirect call reaches the target, including process boundaries.
function describeConnection(
  from: string, to: string, { name, use }: Reference, via?: Construction,
) {
  if (via?.kind === 'startup')
    return `${from} starts ${to} in a child process using ${name}().`;
  if (via?.kind === 'function') return `${from} calls ${name}(), which creates ${to}.`;
  if (via?.kind === 'instance') return `${from} calls ${name}() on an instance of ${to}.`;
  return `${from} ${REFERENCE_VERBS[use]} ${to}.`;
}

// Combine repeated evidence and prefer a retained field over a temporary use of the same class.
function connectClasses(
  owner: Declaration, target: Declaration, reference: Reference,
  edges: Map<string, Relationship>, via?: Construction,
) {
  if (owner.id === target.id) return;
  const { line, use } = reference;
  const kind = use === 'base' ? 'inheritance' : use === 'field' ? 'association' : 'dependency';
  const key = `${owner.id}:${target.id}:${use === 'base' ? 'base' : 'use'}`;
  let edge = edges.get(key);
  if (edge?.kind === 'association' && kind === 'dependency') return;

  if (edge?.kind !== kind) {
    edge = {
      id: catalogId('r', owner.id, target.id, kind), from: owner.id, to: target.id, kind,
      description: describeConnection(owner.qualifiedName, target.qualifiedName, reference, via),
      sources: [],
    };
    edges.set(key, edge);
  }

  // Include the call site and the actual construction, even when they live in separate files.
  const sources = [{ path: owner.file.path, line, symbol: reference.name }];
  if (via) sources.push({ path: via.path, line: via.line, symbol: via.target });
  for (const source of sources) {
    if (edge.sources.length >= MAX_EVIDENCE_LINES) break;
    if (!edge.sources.some(
      // Keep each physical line once, including repeated references to a shared instance.
      (entry) => entry.path === source.path && entry.line === source.line,
    )) edge.sources.push(source);
  }
}

// Link cached, path-independent syntax facts only after all eligible files have been scanned.
export function buildClassCatalog(files: ClassFile[], incomplete: number): Catalog {
  const declarations: Declaration[] = [];
  const global: SymbolTable<Declaration> = new Map();
  const modules: SymbolTable<Declaration> = new Map();
  const local: SymbolTable<Declaration> = new Map();
  const sources: SourceModule[] = [];

  for (const input of files) {
    const language = SCRIPT_LANGUAGES.has(input.language) ? 'JavaScript' : input.language;
    const module = `${language}:${modulePath(input.path, language)}`;
    const occurrences = new Map<string, number>();
    const bindings = new Map<string, ClassImport>();
    for (const binding of input.imports) bindings.set(binding.local, binding);
    const file = { ...input, language, module, bindings };
    sources.push(file);

    for (const declaration of file.declarations) {
      const { name, qualifiedName, defaultExport } = declaration;
      const ordinal = occurrences.get(qualifiedName) ?? 0;
      occurrences.set(qualifiedName, ordinal + 1);
      const id = catalogId('c', file.path, qualifiedName, ordinal);
      const entry = { ...declaration, id, file };
      declarations.push(entry);
      indexName(local, `${file.path}:${name}`, entry);
      if (qualifiedName !== name) {
        indexName(local, `${file.path}:${qualifiedName}`, entry);
        continue;
      }

      indexName(global, `${language}:${name}`, entry);
      indexName(modules, `${module}:${name}`, entry);
      if (defaultExport && name !== 'default') indexName(modules, `${module}:default`, entry);
    }
  }

  const classes: Catalog['classes'] = [];
  const edges = new Map<string, Relationship>();
  const resolveCall = indexConstructions(sources, local, modules);
  for (const owner of declarations) {
    const { id, file, line, name, qualifiedName, references } = owner;
    classes.push({
      id, name: qualifiedName, description: `Declared in ${file.path} on line ${line}.`,
      sources: [{ path: file.path, line, symbol: name }],
    });
    for (const reference of references) {
      if (reference.use === 'call') {
        const via = resolveCall(file, reference);
        if (via) connectClasses(owner, via.declaration, reference, edges, via);
      } else {
        const target = resolveReference(file, reference.name, local, modules, global);
        if (target) connectClasses(owner, target, reference, edges);
      }
    }
  }

  const count = classes.length;
  const filesLabel = incomplete === 1 ? 'file was' : 'files were';
  const skipped = incomplete
    ? ` ${incomplete} source ${filesLabel} incomplete or unsupported.` : '';
  return {
    title: 'Class Graph',
    description: `${count} ${count === 1 ? 'class' : 'classes'} · ${edges.size} ` +
      `${edges.size === 1 ? 'connection' : 'connections'}`,
    scope: 'Code Scan links base classes, fields and direct uses. In JavaScript and TypeScript ' +
      'it also follows constructor helpers, shared instances and Node.js fork calls. ' +
      'Dynamic or ambiguous references may be missing.' + skipped,
    classes, relationships: [...edges.values()],
  };
}
