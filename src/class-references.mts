import type { SgNode } from '@ast-grep/napi';
import type { FileScan, SourceSymbol } from '../shared/code-scan.js';

type SyntaxKind = ReturnType<SgNode['kind']>;
type ReferenceUse = 'base' | 'field' | 'construct' | 'type' | 'static' | 'call';

interface ClassReference {
  name: string;
  line: number;
  use: ReferenceUse;
  forkModule?: string;
}

export interface ClassDeclaration {
  name: string;
  qualifiedName: string;
  line: number;
  defaultExport: boolean;
  references: ClassReference[];
}

export interface ClassImport {
  local: string;
  imported: string;
  module: string;
}

export type ModuleConstruction = {
  target: string;
  line: number;
} & (
  { kind: 'startup' } |
  { kind: 'instance' | 'function'; local: string; exported?: string }
);

export interface ClassFacts {
  declarations: ClassDeclaration[];
  imports: ClassImport[];
  constructions: ModuleConstruction[];
}

export type ParsedFile = FileScan & { classFacts?: ClassFacts };

const CLASS_NODES = new Set<SyntaxKind>([
  'class', 'class_declaration', 'abstract_class_declaration', 'class_definition', 'class_specifier',
]);
const BASE_NODES = new Set<SyntaxKind>([
  'class_heritage', 'superclass', 'base_list', 'base_clause', 'base_class_clause',
  'inheritance_specifier', 'delegation_specifier',
]);
const NAME_NODES = new Set<SyntaxKind>([
  'identifier', 'type_identifier', 'simple_identifier', 'constant', 'name', 'dotted_name',
  'nested_type_identifier', 'member_expression', 'attribute', 'qualified_identifier',
  'scoped_type_identifier', 'qualified_name', 'scope_resolution',
]);
const WRAPPER_NODES = new Set<SyntaxKind>([
  'type_annotation', 'type', 'named_type', 'generic_type', 'user_type', 'template_type',
  'constructor_invocation', 'subscript', 'optional_type', 'nullable_type', 'array_type',
  'parenthesized_expression', 'extends_clause',
]);
const FIELD_NODES = new Set<SyntaxKind>([
  'field_definition', 'public_field_definition', 'field_declaration', 'property_declaration',
]);
const PARAMETER_NODES = new Set<SyntaxKind>([
  'required_parameter', 'optional_parameter', 'formal_parameter', 'parameter_declaration',
  'parameter', 'simple_parameter', 'typed_parameter', 'class_parameter',
]);
const FIELD_MODIFIERS = new Set<SyntaxKind>([
  'accessibility_modifier', 'readonly', 'binding_pattern_kind',
]);
export const SCRIPT_LANGUAGES = new Set(['JavaScript', 'TypeScript', 'Vue', 'Svelte']);
const SCRIPT_SCOPES = new Set<SyntaxKind>([
  'statement_block', 'function_declaration', 'function_expression', 'arrow_function',
  'generator_function', 'generator_function_declaration', 'method_definition',
  'catch_clause', 'for_in_statement', 'for_statement',
]);
const QUALIFIED_NAME = /^[\p{L}_$][\p{L}\p{N}_$]*(?:(?:\.|::|\\)[\p{L}_$][\p{L}\p{N}_$]*)*$/u;

// Record the actual reference line, including multiline class headers and field initializers.
function addReference(
  owner: ClassDeclaration, target: SgNode | null | undefined, use: ReferenceUse,
) {
  while (target && WRAPPER_NODES.has(target.kind())) {
    target = target.namedChildren().find(
      // Comments before the base or type name have no role in resolution.
      (child) => child.kind() !== 'comment',
    );
  }
  if (!target || !NAME_NODES.has(target.kind())) return;
  const name = target.text();
  if (QUALIFIED_NAME.test(name))
    owner.references.push({ name, use, line: target.range().start.line + 1 });
}

// Separate real classes from the interfaces, structs and other types shown in file outlines.
export function scanClassDeclaration(
  node: SgNode, symbol: SourceSymbol, language: string, outer?: ClassDeclaration,
): ClassDeclaration | undefined {
  if (!CLASS_NODES.has(node.kind())) return;
  if (language === 'Swift' && node.field('declaration_kind')?.kind() !== 'class') return;
  if (language === 'Kotlin' && node.children().some(
    // Kotlin uses class_declaration for interfaces and enums as well.
    (child) => child.kind() === 'interface' || child.kind() === 'enum',
  )) return;
  if (node.kind() === 'class_specifier' && !node.field('body')) return;

  const parent = node.parent();
  const declaration: ClassDeclaration = {
    name: symbol.name,
    qualifiedName: outer ? `${outer.qualifiedName}.${symbol.name}` : symbol.name,
    line: symbol.line,
    defaultExport: parent?.kind() === 'export_statement' && parent.children().some(
      // A default import may use a different local name from its declaration.
      (child) => child.kind() === 'default',
    ),
    references: [],
  };

  const superclasses = node.field('superclasses')?.id();
  for (const child of node.namedChildren()) {
    if (!BASE_NODES.has(child.kind()) && child.id() !== superclasses) continue;
    for (const base of child.namedChildren()) addReference(declaration, base, 'base');
  }

  return declaration;
}

// Capture explicit imports so aliases and external names cannot bind to unrelated local classes.
export function scanClassImports(node: SgNode, imports: ClassImport[], language: string) {
  if (language === 'Python') {
    const module = node.field('module_name')?.text();
    for (const specifier of node.fieldChildren('name')) {
      const name = specifier.field('name')?.text() ?? specifier.text();
      const alias = specifier.field('alias')?.text();
      if (module) imports.push({ module, imported: name, local: alias ?? name });
      else {
        const local = alias ?? name.split('.')[0];
        imports.push({ module: alias ? name : local, imported: '*', local });
      }
    }
    return;
  }

  const module = node.field('source')?.text().slice(1, -1);
  if (!module) return;
  const clause = node.namedChildren().find(
    // Ignore side-effect imports, which introduce no local binding.
    (child) => child.kind() === 'import_clause',
  );
  for (const child of clause?.namedChildren() ?? []) {
    if (child.kind() === 'identifier')
      imports.push({ module, imported: 'default', local: child.text() });
    if (child.kind() === 'namespace_import') {
      const local = child.namedChildren()[0]?.text();
      if (local) imports.push({ module, imported: '*', local });
    }
    if (child.kind() !== 'named_imports') continue;
    for (const specifier of child.namedChildren()) {
      const imported = specifier.field('name')?.text();
      if (!imported) continue;
      const local = specifier.field('alias')?.text() ?? imported;
      imports.push({ module, imported, local });
    }
  }
}

// Find the object constructed by a helper with a single explicit return.
function returnedConstruction(fn: SgNode) {
  let value = fn.field('body');
  if (value?.kind() === 'statement_block') {
    const returns = value.namedChildren().filter(
      // A constructor in an unrelated statement or a nested function is not a return value.
      (child) => child.kind() === 'return_statement',
    );
    if (returns.length !== 1) return;
    value = returns[0].namedChildren().find(
      // Ignore a comment between return and the expression.
      (child) => child.kind() !== 'comment',
    ) ?? null;
  }

  return constructedReceiver(value);
}

// Follow the receiver of "new Task().run()" without collecting constructors in arguments.
function constructedReceiver(value: SgNode | null) {
  while (value) {
    const kind = value.kind();
    if (kind === 'new_expression') return value;
    if (kind === 'call_expression') value = value.field('function');
    else if (kind === 'member_expression') value = value.field('object');
    else if (kind === 'await_expression' || kind === 'parenthesized_expression')
      value = value.namedChildren()[0];
    else return;
  }
}

// A URL relative to this module is independent of the parent process's working directory.
function forkModulePath(call: SgNode) {
  const url = call.parent()?.field('arguments')?.namedChildren().find(
    // Inspect only the module argument, ignoring comments ahead of it.
    (child) => child.kind() !== 'comment',
  );
  if (url?.kind() !== 'new_expression' || url.field('constructor')?.text() !== 'URL') return;
  const [path, base] = url.field('arguments')?.namedChildren().filter(
    // Comments between arguments do not change the URL base.
    (child) => child.kind() !== 'comment',
  ) ?? [];
  if (path?.kind() !== 'string' || base?.text() !== 'import.meta.url') return;
  const module = path.text().slice(1, -1);
  if (module.startsWith('./') || module.startsWith('../')) return module;
}

// Collect names introduced by a parameter, local variable or destructuring pattern.
function addBindingNames(pattern: SgNode | null, names: Set<string>) {
  if (!pattern) return;
  const kind = pattern.kind();
  if (kind === 'identifier' || kind === 'shorthand_property_identifier_pattern')
    names.add(pattern.text());
  else if (kind === 'pair_pattern') addBindingNames(pattern.field('value'), names);
  else if (kind === 'assignment_pattern' || kind === 'object_assignment_pattern')
    addBindingNames(pattern.field('left'), names);
  else if (kind === 'required_parameter' || kind === 'optional_parameter')
    addBindingNames(pattern.field('pattern'), names);
  else if (kind === 'object_pattern' || kind === 'array_pattern' ||
    kind === 'formal_parameters' || kind === 'rest_pattern')
    for (const child of pattern.namedChildren()) addBindingNames(child, names);
}

// Avoid attributing a call on a parameter or a local variable to a module binding.
function localBindings(scope: SgNode) {
  const names = new Set<string>();
  const kind = scope.kind();
  addBindingNames(scope.field('parameters') ?? scope.field('parameter'), names);
  if (kind === 'function_expression') addBindingNames(scope.field('name'), names);
  if (kind === 'for_in_statement' && scope.field('kind'))
    addBindingNames(scope.field('left'), names);

  if (kind !== 'statement_block' && kind !== 'for_statement' && kind !== 'program') return names;
  for (const statement of scope.namedChildren()) {
    const child = statement.kind() === 'export_statement'
      ? statement.field('declaration') : statement;
    if (!child) continue;
    if (child.kind() === 'lexical_declaration' || child.kind() === 'variable_declaration') {
      for (const entry of child.namedChildren()) addBindingNames(entry.field('name'), names);
    } else if (child.kind() === 'function_declaration' || child.kind() === 'class_declaration') {
      const name = child.field('name');
      if (name) names.add(name.text());
    }
  }
  return names;
}

// Cache lexical bindings once per scope for all the calls in this script.
function moduleScopeLookup() {
  const scopes = new Map<number, Set<string>>();

  // A local parameter or variable takes precedence over the enclosing module's binding.
  return (node: SgNode, name: string) => {
    for (const scope of node.ancestors()) {
      if (scope.kind() === 'program') break;
      if (!SCRIPT_SCOPES.has(scope.kind())) continue;
      let names = scopes.get(scope.id());
      if (!names) {
        names = localBindings(scope);
        scopes.set(scope.id(), names);
      }
      if (names.has(name)) return false;
    }
    return true;
  };
}

// Extract a direct construction from a named helper or a constant module binding.
function moduleConstruction(
  entry: SgNode, statement: SgNode, inModuleScope: (node: SgNode, name: string) => boolean,
): ModuleConstruction | undefined {
  const local = entry.field('name');
  const fn = entry.kind() === 'function_declaration';
  const value = fn ? entry : entry.field('value');
  if (local?.kind() !== 'identifier' || !value) return;
  const instance = value.kind() === 'new_expression';
  if (!instance && !fn && value.kind() !== 'arrow_function' &&
    value.kind() !== 'function_expression') return;

  const construction = instance ? value : returnedConstruction(value);
  const target = construction?.field('constructor');
  if (!target || !QUALIFIED_NAME.test(target.text()) ||
    !inModuleScope(target, target.text().split('.')[0])) return;

  const exported = statement.kind() === 'export_statement';
  const defaultExport = exported && statement.children().some(
    // Default imports can use any local alias.
    (child) => child.kind() === 'default',
  );
  const name = local.text();
  return {
    local: name, exported: exported ? (defaultExport ? 'default' : name) : undefined,
    kind: instance ? 'instance' : 'function',
    target: target.text(), line: target.range().start.line + 1,
  };
}

// Index JS/TS helpers, shared instances and module startup code without running the script.
export function scanScriptModule(root: SgNode, facts: ClassFacts) {
  const inModuleScope = moduleScopeLookup();

  for (const statement of root.namedChildren()) {
    if (statement.kind() === 'import_statement') {
      scanClassImports(statement, facts.imports, 'JavaScript');
      continue;
    }
    // An entry module can start a class without exporting it or declaring a variable.
    if (statement.kind() === 'expression_statement') {
      const target = constructedReceiver(statement.namedChildren()[0])?.field('constructor');
      if (target && QUALIFIED_NAME.test(target.text())) {
        facts.constructions.push({
          kind: 'startup', target: target.text(), line: target.range().start.line + 1,
        });
      }
      continue;
    }
    const exported = statement.kind() === 'export_statement';
    const declaration = exported ? statement.field('declaration') : statement;
    if (!declaration) continue;
    const fn = declaration.kind() === 'function_declaration';
    if (!fn && declaration.field('kind')?.kind() !== 'const') continue;
    for (const entry of fn ? [declaration] : declaration.namedChildren()) {
      const binding = moduleConstruction(entry, statement, inModuleScope);
      if (binding) facts.constructions.push(binding);
    }
  }

  const candidates = new Set<string>();
  for (const binding of facts.constructions) {
    if (binding.kind !== 'startup') candidates.add(binding.local);
  }
  const forks = new Set<string>();
  let customUrl = false;
  for (const { local, module, imported } of facts.imports) {
    if (module.startsWith('.')) candidates.add(local);
    if (local === 'URL' && (imported !== 'URL' || (module !== 'node:url' && module !== 'url')))
      customUrl = true;
    if (module !== 'node:child_process' && module !== 'child_process') continue;
    if (imported === 'fork') forks.add(local);
    if (imported === '*' || imported === 'default') forks.add(`${local}.fork`);
  }
  if (forks.size && (customUrl || localBindings(root).has('URL'))) forks.clear();

  // Record calls through known bindings, keeping relative paths portable in cached facts.
  return (call: SgNode, owner: ClassDeclaration) => {
    const name = call.text();
    const receiver = name.split('.')[0];
    if (forks.has(name) && inModuleScope(call, receiver) && inModuleScope(call, 'URL')) {
      const forkModule = forkModulePath(call);
      if (forkModule) owner.references.push({
        name, use: 'call', line: call.range().start.line + 1, forkModule,
      });
    } else if (candidates.has(receiver) && inModuleScope(call, receiver)) {
      addReference(owner, call, 'call');
    }
  };
}

// Decide whether a declaration introduces a field or just a method parameter.
function isField(node: SgNode) {
  if (node.kind() === 'assignment') {
    const left = node.field('left');
    return left?.field('object')?.text() === 'self' ||
      node.parent()?.parent()?.parent()?.kind() === 'class_definition';
  }
  if (node.kind() === 'property_declaration') return node.parent()?.kind() === 'class_body';
  if (FIELD_NODES.has(node.kind())) return true;
  if (node.kind() === 'variable_declaration') return node.parent()?.kind() === 'field_declaration';
  if (!PARAMETER_NODES.has(node.kind())) return false;
  return node.children().some(
    // Parameter properties declare a retained field in TypeScript and Kotlin.
    (child) => FIELD_MODIFIERS.has(child.kind()),
  );
}

// Distinguish storing a constructed object from using it temporarily inside a method.
function constructionUse(node: SgNode): ReferenceUse {
  const parent = node.parent();
  if (!parent) return 'construct';
  if (isField(parent) || (parent.kind() === 'variable_declarator' &&
    parent.parent()?.kind() === 'field_declaration')) return 'field';
  if (parent.kind() === 'assignment_expression' || parent.kind() === 'assignment') {
    const left = parent.field('left');
    if (left?.kind() === 'instance_variable' ||
      ['this', 'self', '$this'].includes(left?.field('object')?.text() ?? '')) return 'field';
  }
  return 'construct';
}

// Read only explicit syntax for construction, class calls, field types and signature types.
export function scanClassReference(
  node: SgNode, owner: ClassDeclaration, language: string,
  scanModuleCall?: ReturnType<typeof scanScriptModule>,
) {
  const kind = node.kind();
  if (kind === 'new_expression' || kind === 'object_creation_expression') {
    const target = node.field('constructor') ?? node.field('type') ?? node.namedChildren()[0];
    addReference(owner, target, constructionUse(node));
  } else if (kind === 'call' || kind === 'call_expression' || kind === 'method_invocation' ||
    kind === 'invocation_expression') {
    const call = node.field('function') ?? node.namedChildren()[0];
    const receiver = node.field('receiver') ?? node.field('object') ?? call?.field('object');
    if (call && NAME_NODES.has(call.kind())) scanModuleCall?.(call, owner);
    // A Python module alias can qualify a constructor as well as a static method.
    if (language === 'Python' && receiver) addReference(owner, call, constructionUse(node));
    if (language === 'Ruby' && node.field('method')?.text() === 'new')
      addReference(owner, receiver, constructionUse(node));
    else if (receiver) addReference(owner, receiver, 'static');
    else if (['Python', 'Swift', 'Kotlin'].includes(language))
      addReference(owner, call, constructionUse(node));
  } else if (FIELD_NODES.has(kind) || PARAMETER_NODES.has(kind) ||
    kind === 'assignment' || kind === 'variable_declaration' || kind === 'method_declaration' ||
    kind === 'method_definition' || kind === 'function_definition') {
    const type = node.field('type') ?? node.field('return_type') ??
      node.namedChildren().find(
        // Some grammars expose a type annotation without a field name.
        (child) => child.kind() === 'type_annotation' || child.kind() === 'user_type',
      );
    if (type) addReference(owner, type, isField(node) ? 'field' : 'type');
  }
}
