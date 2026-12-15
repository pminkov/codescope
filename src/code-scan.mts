import { extname } from 'node:path';
import { createHash } from 'node:crypto';
import { Lang, parse, registerDynamicLanguage, type SgNode } from '@ast-grep/napi';
import python from '@ast-grep/lang-python';
import swift from '@ast-grep/lang-swift';
import go from '@ast-grep/lang-go';
import rust from '@ast-grep/lang-rust';
import java from '@ast-grep/lang-java';
import c from '@ast-grep/lang-c';
import cpp from '@ast-grep/lang-cpp';
import csharp from '@ast-grep/lang-csharp';
import ruby from '@ast-grep/lang-ruby';
import kotlin from '@ast-grep/lang-kotlin';
import php from '@ast-grep/lang-php';
import bash from '@ast-grep/lang-bash';
import type {
  CodeScanInventory, DirectoryNode, FileScan, ScannedDirectory, ScannedFile, SourceSymbol,
} from '../shared/code-scan.js';
import type { CodeScanCache } from './code-scan-cache.mjs';
import {
  scanClassDeclaration, scanClassImports, scanClassReference, scanScriptModule, SCRIPT_LANGUAGES,
  type ClassDeclaration, type ClassFacts, type ParsedFile,
} from './class-references.mjs';

registerDynamicLanguage({ python, swift, go, rust, java, c, cpp, csharp, ruby, kotlin, php, bash });

const LANGUAGE_DEFINITIONS: [name: string, parser: string | null, extensions: string][] = [
  ['JavaScript', Lang.JavaScript, 'js jsx mjs cjs'],
  ['TypeScript', Lang.TypeScript, 'ts mts cts'],
  ['TypeScript', Lang.Tsx, 'tsx'],
  ['Python', 'python', 'py'], ['Swift', 'swift', 'swift'],
  ['Go', 'go', 'go'], ['Rust', 'rust', 'rs'], ['Java', 'java', 'java'],
  ['C', 'c', 'c'], ['C++', 'cpp', 'cpp cc cxx h hpp hh hxx'],
  ['C#', 'csharp', 'cs'], ['Ruby', 'ruby', 'rb'],
  ['Kotlin', 'kotlin', 'kt kts'], ['PHP', 'php', 'php'],
  ['Shell', 'bash', 'sh bash zsh'],
  ['Vue', Lang.TypeScript, 'vue'], ['Svelte', Lang.TypeScript, 'svelte'],
  // These source types contribute to the inventory without a symbol parser.
  ['Objective-C or MATLAB', null, 'm'], ['Objective-C++', null, 'mm'],
  ['F#', null, 'fs'], ['Elixir', null, 'ex exs'], ['Erlang', null, 'erl'],
  ['Lua', null, 'lua'], ['Dart', null, 'dart'], ['Clojure', null, 'clj'],
  ['ClojureScript', null, 'cljs'], ['Scala', null, 'scala'], ['Perl', null, 'pl'],
  ['PowerShell', null, 'ps1'], ['R', null, 'r'], ['SQL', null, 'sql'],
  ['GraphQL', null, 'graphql gql'], ['Protocol Buffers', null, 'proto'], ['HCL', null, 'tf'],
];
const LANGUAGES = new Map<string, { name: string; parser: string | null }>(
  LANGUAGE_DEFINITIONS.flatMap(
    // Share each language's grammar between its source extensions.
    ([name, parser, extensions]) => extensions.split(' ').map(
      // Index source suffixes without classifying markup or manifests as code.
      (extension) => [`.${extension}`, { name, parser }] as const,
    ),
  ),
);
type SyntaxKind = ReturnType<SgNode['kind']>;

const NAME_KINDS = new Set<SyntaxKind>(['identifier', 'field_identifier', 'qualified_identifier']);
const DIRECT_NAME_KINDS = new Set<SyntaxKind>([
  ...NAME_KINDS, 'type_identifier', 'simple_identifier',
]);
const ASSIGNED_FUNCTION_KINDS = new Set<SyntaxKind>([
  'variable_declarator', 'public_field_definition', 'field_definition', 'pair',
]);
const GO_TYPE_KINDS = new Set<SyntaxKind>(['struct_type', 'interface_type']);
const CLASS_KINDS = new Set<SyntaxKind>([
  'class_declaration', 'abstract_class_declaration', 'class_definition', 'class', 'class_specifier',
  'struct_specifier', 'struct_item', 'enum_item', 'trait_item',
  'interface_declaration', 'struct_declaration', 'record_declaration',
  'enum_declaration', 'object_declaration', 'trait_declaration',
]);
const FUNCTION_KINDS = new Set<SyntaxKind>([
  'function_declaration', 'function_signature', 'generator_function_declaration',
  'function_definition',
  'function_item', 'method_definition', 'method_declaration', 'method_signature',
  'constructor_declaration', 'constructor_signature', 'abstract_method_signature',
  'init_declaration', 'deinit_declaration', 'method', 'singleton_method',
  'local_function_statement', 'secondary_constructor',
]);
const FUNCTION_VALUES = new Set<SyntaxKind>([
  'arrow_function', 'function_expression', 'generator_function',
]);
const MAX_CACHED_FILES = 4096;
const MAX_CACHED_SOURCE_CHARS = 32 * 1024 * 1024;

// Identify executable and declarative source files, excluding HTML and configuration.
export function isCodeFile(path: string) {
  const extension = extname(path).toLowerCase();

  return LANGUAGES.has(extension);
}

// Find declaration names without mistaking parameters or body identifiers for names.
function declarationName(node: SgNode): string | undefined {
  if (NAME_KINDS.has(node.kind())) return node.text();
  const name = node.field('name');
  if (name) return name.text();
  if (node.kind() === 'deinit_declaration') return 'deinit';
  if (node.kind() === 'secondary_constructor') return 'constructor';
  const declarator = node.field('declarator');
  if (declarator) return declarationName(declarator);
  const parent = node.parent();
  if (parent?.kind() === 'variable_declarator') return parent.field('name')?.text();
  if (parent?.kind() === 'export_statement') return 'default';

  return node.children().find(
    // Some grammars expose names as direct identifiers instead of named fields.
    (child) => DIRECT_NAME_KINDS.has(child.kind()),
  )?.text();
}

// Extract named declarations while retaining lexical class and function ownership.
function collectSymbols(root: SgNode, language: string) {
  const symbols: SourceSymbol[] = [];
  const classFacts: ClassFacts = { declarations: [], imports: [], constructions: [] };
  const scanModuleCall = SCRIPT_LANGUAGES.has(language)
    ? scanScriptModule(root, classFacts) : undefined;
  const typeSymbols = new Map<string, SourceSymbol>();
  const pendingMethods: { owner?: string; methods: SourceSymbol[]; line: number }[] = [];
  const stack: { node: SgNode; target: SourceSymbol[]; owner?: ClassDeclaration }[] = [
    { node: root, target: symbols },
  ];

  // Walk iteratively so deeply nested expressions cannot overflow the JS stack.
  for (let item = stack.pop(); item; item = stack.pop()) {
    const { node, target } = item;
    const kind = node.kind();
    let owner = item.owner;
    if (!scanModuleCall && (kind === 'import_statement' || kind === 'import_from_statement'))
      scanClassImports(node, classFacts.imports, language);
    if (owner) scanClassReference(node, owner, language, scanModuleCall);
    let symbolKind: SourceSymbol['kind'] | null =
      CLASS_KINDS.has(kind) ? 'class' : FUNCTION_KINDS.has(kind) ? 'function' : null;
    if (FUNCTION_VALUES.has(kind) && node.parent()?.kind() === 'export_statement')
      symbolKind = 'function';
    let name = symbolKind ? declarationName(node) : undefined;
    if (ASSIGNED_FUNCTION_KINDS.has(kind) &&
        FUNCTION_VALUES.has(node.field('value')?.kind() ?? '')) {
      symbolKind = 'function';
      name = node.field('name')?.text() || node.field('key')?.text();
    }
    // Go methods and Rust impl blocks live outside the type's lexical declaration.
    if (kind === 'type_spec' && GO_TYPE_KINDS.has(node.field('type')?.kind() ?? '')) {
      symbolKind = 'class';
      name = declarationName(node);
    }
    if (kind === 'impl_item') {
      const owner = node.field('type')?.text();
      const methods: SourceSymbol[] = [];
      pendingMethods.push({ owner, methods, line: node.range().start.line + 1 });
      for (const child of node.children().reverse()) stack.push({ node: child, target: methods });
      continue;
    }
    // References inside an anonymous class do not belong to its enclosing class.
    if (symbolKind === 'class' && !name) owner = undefined;
    let children = target;
    if (symbolKind && name) {
      const range = node.range();
      const symbol: SourceSymbol = { name, kind: symbolKind, line: range.start.line + 1,
        endLine: range.end.line + (range.end.column ? 1 : 0), children: [] };
      const receiver = kind === 'method_declaration' ? node.field('receiver') : null;
      if (receiver) {
        const owner = receiver.find({ rule: { kind: 'type_identifier' } })?.text();
        pendingMethods.push({ owner, methods: [symbol], line: symbol.line });
      } else target.push(symbol);
      if (symbolKind === 'class') {
        typeSymbols.set(name, symbol);
        owner = scanClassDeclaration(node, symbol, language, owner);
        if (owner) classFacts.declarations.push(owner);
      }
      children = symbol.children;
    }
    for (const child of node.children().reverse()) {
      if (child.isNamed()) stack.push({ node: child, target: children, owner });
    }
  }

  for (const { owner, methods, line } of pendingMethods) {
    if (!owner) {
      symbols.push(...methods);
      continue;
    }
    let symbol = typeSymbols.get(owner);
    if (!symbol) {
      symbol = { name: owner, kind: 'class', line, endLine: line, children: [] };
      typeSymbols.set(owner, symbol);
      symbols.push(symbol);
    }
    symbol.children.push(...methods);
  }

  const includeFacts = classFacts.declarations.length || classFacts.constructions.length;
  return includeFacts ? { symbols, classFacts } : { symbols };
}

// Keep component script line numbers aligned with their original source file.
function componentScript(content: string) {
  let result = '';
  let position = 0;
  for (const match of content.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    const start = match.index + match[0].indexOf('>') + 1;
    result += content.slice(position, start).replace(/[^\r\n]/g, ' ') + match[1];
    position = start + match[1].length;
  }

  return result + content.slice(position).replace(/[^\r\n]/g, ' ');
}

// Count physical lines and extract declarations for previously unseen source text.
function parseCodeSource(extension: string, content: string): ParsedFile {
  const language = LANGUAGES.get(extension);
  const lines = content ? content.replace(/\r?\n$/, '').split(/\r?\n/) : [];
  const result: ParsedFile = { language: language?.name || extension.slice(1).toUpperCase(),
    lines: lines.length, nonBlankLines: lines.filter(
      // Nonblank counts include comments and are labeled explicitly in the UI.
      (line) => line.trim(),
    ).length, symbols: [], status: language?.parser ? 'complete' : 'unsupported' };

  if (language?.parser) {
    try {
      const source = ['.vue', '.svelte'].includes(extension) ? componentScript(content) : content;
      const root = parse(language.parser, source).root();
      Object.assign(result, collectSymbols(root, language.name));
      if (root.find({ rule: { kind: 'ERROR' } })) result.status = 'partial';
    } catch {
      result.status = 'unavailable';
    }
  }
  return result;
}

// Scan source files and retain a bounded cache of outlines across project scans.
export class CodeScanner {
  #cachedScans = new Map<string, { result: ParsedFile; size: number }>();
  #cachedSourceChars = 0;

  // Reuse outlines by extension and the hash of the exact text supplied to the parser.
  scanFile(path: string, content: string, parserCache?: CodeScanCache): ParsedFile {
    const extension = extname(path).toLowerCase();
    const key = `${extension}:${createHash('sha256').update(content).digest('hex')}`;
    const cached = this.#cachedScans.get(key);
    const result = cached?.result ?? parserCache?.get(key) ?? parseCodeSource(extension, content);
    parserCache?.record(key, result);

    if (!cached) this.#cacheScan(key, result, content.length);

    return result;
  }

  // Evict the oldest outlines to bound both entry count and source volume.
  #cacheScan(key: string, result: ParsedFile, size: number) {
    if (size > MAX_CACHED_SOURCE_CHARS) return;

    while (this.#cachedScans.size >= MAX_CACHED_FILES ||
      this.#cachedSourceChars + size > MAX_CACHED_SOURCE_CHARS) {
      const oldest = this.#cachedScans.entries().next();
      if (oldest.done) break;
      const [oldestKey, scan] = oldest.value;
      this.#cachedSourceChars -= scan.size;
      this.#cachedScans.delete(oldestKey);
    }

    this.#cachedScans.set(key, { result, size });
    this.#cachedSourceChars += size;
  }
}

// List only directories with direct source files, preserving their full relative paths.
export function buildCodeScan(tree: DirectoryNode): CodeScanInventory {
  const directories: ScannedDirectory[] = [];
  const stack = [tree];
  for (let directory = stack.pop(); directory; directory = stack.pop()) {
    const files: ScannedFile[] = [];
    for (const node of directory.children || []) {
      if (node.type === 'directory') {
        stack.push(node);
        continue;
      }

      const language = LANGUAGES.get(extname(node.path).toLowerCase());
      if (!language) continue;
      const scan: FileScan = node.codeScan || {
        language: language.name,
        lines: null,
        nonBlankLines: null,
        symbols: [],
        status: 'unavailable',
      };
      files.push({ path: node.path, name: node.name, readable: node.readable, ...scan });
    }
    if (files.length) directories.push({ path: directory.path, name: directory.name, files });
  }
  // Keep directory navigation predictable regardless of filesystem enumeration order.
  directories.sort((left, right) => left.path.localeCompare(right.path));

  return { directories };
}
