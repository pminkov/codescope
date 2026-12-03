import type { JsonSchemaAnalysis, ViewActions } from '../browser-types.js';
import { escapeHtml as escape, formatText } from '../content.js';
import {
  renderAnalysisControls,
  renderAnalysisFreshness,
  renderAnalysisLabel,
} from '../ui/analysis-controls.js';
import { renderIcon } from '../ui/icons.js';
import { renderSourceButton, renderSourceList } from '../ui/source-links.js';

type SchemaEntry = JsonSchemaAnalysis['schemas'][number];
type JsonSchema = boolean | Record<string, unknown>;

interface SchemaField {
  name: string;
  schema: JsonSchema;
  pointer: string;
  required?: boolean;
  fallback?: string;
  isElementRule?: boolean;
}

const MAX_PREVIEW_DEPTH = 10;
const MAX_PREVIEW_FIELDS = 250;
const INLINE_ELEMENT_TYPES = new Set(['object', 'string', 'number', 'integer', 'boolean', 'null']);
const SCHEMA_MAPS = {
  patternProperties: 'Applies to properties with names matching this pattern.',
  $defs: 'Defines a reusable schema that can be referenced elsewhere.',
  definitions: 'Defines a reusable schema that can be referenced elsewhere.',
  dependentSchemas: 'Applies this rule when the named property is present.',
};
const SCHEMA_LISTS = {
  prefixItems: 'Defines what the array item at this position can contain.',
  items: 'Defines what the array item at this position can contain.',
  oneOf: 'The value must satisfy exactly one of these rules.',
  anyOf: 'The value must satisfy at least one of these rules.',
  allOf: 'The value must satisfy all of these rules.',
};
const SCHEMA_KEYWORDS = {
  items: 'Defines what array items can contain.',
  contains: 'Defines which array items count toward the containment requirement.',
  additionalProperties: 'Defines what values extra properties can contain.',
  propertyNames: 'Constrains the names of properties in the object.',
  not: 'Defines a rule the value must fail.',
  if: 'Tests the condition that selects the then or else rule.',
  then: 'Applies this rule when the if condition matches.',
  else: 'Applies this rule when the if condition fails.',
};

// Recognize a JSON Schema object without interpreting arbitrary values as schemas.
function isSchemaObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Accept both object and boolean schemas in field and root positions.
function isJsonSchema(value: unknown): value is JsonSchema {
  return typeof value === 'boolean' || isSchemaObject(value);
}

// A single-entry type list declares the same type as its scalar form.
function singleSchemaType(type: unknown): unknown {
  return Array.isArray(type) && type.length === 1 ? type[0] : type;
}

// Summarize uniform arrays whose element type fits on the array row.
function inlineArrayElements(schema: JsonSchema) {
  if (!isSchemaObject(schema) || singleSchemaType(schema.type) !== 'array') return;
  if (Array.isArray(schema.prefixItems) && schema.prefixItems.length) return;
  const items = schema.items;
  if (!isSchemaObject(items)) return;

  // Nested arrays retain a separate rule so each level can describe its own elements.
  const type = singleSchemaType(items.type);
  if (typeof type === 'string' && INLINE_ELEMENT_TYPES.has(type)) return { schema: items, type };
}

// Append escaped JSON Pointer segments so punctuation in property names stays unambiguous.
function appendSchemaPointer(pointer: string, ...segments: string[]) {
  return pointer + segments.map(
    // Escape tildes before slashes to preserve existing escape-like names.
    (segment) => `/${segment.replaceAll('~', '~0').replaceAll('/', '~1')}`,
  ).join('');
}

// Find named fields, definitions, and common applicators without resolving references.
function schemaFields(
  schema: JsonSchema, parentPointer: string, inlineItems?: Record<string, unknown>,
): SchemaField[] {
  if (typeof schema === 'boolean') return [];

  const properties = isSchemaObject(schema.properties) ? schema.properties : {};
  const requiredNames = Array.isArray(schema.required) ? schema.required : [];
  const required = new Set(requiredNames);
  const fields: SchemaField[] = [];
  for (const [name, value] of Object.entries(properties)) {
    if (isJsonSchema(value)) fields.push({
      name, schema: value, pointer: appendSchemaPointer(parentPointer, 'properties', name),
      required: required.has(name),
    });
  }
  for (const [index, name] of requiredNames.entries()) {
    if (typeof name === 'string' && !Object.hasOwn(properties, name)) fields.push({
      name, schema: true, pointer: `${parentPointer}/required/${index}`, required: true,
      fallback: 'A required property of the object.',
    });
  }
  for (const [keyword, fallback] of Object.entries(SCHEMA_MAPS)) {
    const entries = schema[keyword];
    if (!isSchemaObject(entries)) continue;
    for (const [name, value] of Object.entries(entries)) {
      if (isJsonSchema(value)) fields.push({
        name: `${keyword}.${name}`, schema: value,
        pointer: appendSchemaPointer(parentPointer, keyword, name), fallback,
      });
    }
  }
  for (const [keyword, fallback] of Object.entries(SCHEMA_LISTS)) {
    const entries = schema[keyword];
    if (!Array.isArray(entries)) continue;
    const isElementRule = keyword === 'items' || keyword === 'prefixItems';
    for (const [index, value] of entries.entries()) {
      if (isJsonSchema(value)) fields.push({
        name: isElementRule ? `Element ${index + 1}` : `${keyword}[${index}]`,
        schema: value, pointer: `${parentPointer}/${keyword}/${index}`, fallback, isElementRule,
      });
    }
  }
  const elementName = Array.isArray(schema.prefixItems) && schema.prefixItems.length
    ? 'Remaining elements' : 'Each element';
  for (const [keyword, fallback] of Object.entries(SCHEMA_KEYWORDS)) {
    const value = schema[keyword];
    if (!isJsonSchema(value)) continue;

    const pointer = `${parentPointer}/${keyword}`;
    const isElementRule = keyword === 'items';
    if (isElementRule && inlineItems) {
      // Keep the original /items path for saved explanations on promoted fields.
      fields.push(...schemaFields(inlineItems, pointer));
      continue;
    }

    fields.push({
      name: isElementRule ? elementName : keyword, schema: value, pointer, isElementRule,
      fallback: keyword === 'additionalProperties' && value === false
        ? 'Allows only named properties and properties that match a pattern.' : fallback,
    });
  }

  return fields;
}

// Summarize a schema without assigning a type the producer never specified.
function schemaTypeLabel(schema: JsonSchema) {
  if (schema === true) return 'any value';
  if (schema === false) return 'no values';
  if (typeof schema.type === 'string') return schema.type;
  if (Array.isArray(schema.type)) return schema.type.filter(
    // Display only valid text labels from the declared union.
    (type): type is string => typeof type === 'string',
  ).join(' | ');
  if (typeof schema.$ref === 'string') return schema.$ref;
  if (typeof schema.$dynamicRef === 'string') return schema.$dynamicRef;
  if (Array.isArray(schema.enum)) return `enum · ${schema.enum.length} values`;
  if (Object.hasOwn(schema, 'const')) return 'constant';

  return '';
}

// Render array brackets as a distinct suffix on the type label.
function renderSchemaType(type: string, inlineArray: boolean, className: string) {
  if (!type) return '';
  const suffix = inlineArray ? '<span class="json-schema-array-brackets">[]</span>' : '';
  return `<code class="${className}">${escape(type)}${suffix}</code>`;
}

// Show a single-line description with a separate popover for the full text.
function renderFieldDescription(
  name: string, description: string, id: string, elementDescription?: string,
) {
  const html = formatText(description);
  const preview = html.replaceAll('<br>', ' ');
  const elementHtml = elementDescription
    ? `<br><br><strong>Each element</strong><br>${formatText(elementDescription)}` : '';

  return /* HTML */ `
    <button
      type="button"
      class="json-schema-description-preview"
      popovertarget="${id}"
    >${preview}</button>
    <div
      class="json-schema-description-popover"
      id="${id}"
      popover
      tabindex="0"
      role="group"
      aria-label="${escape(name)} description"
    >${html}${elementHtml}</div>
  `;
}

// Render a bounded field tree with separate controls for branches and descriptions.
function renderSchemaFields(schema: JsonSchema, entry: SchemaEntry, index: number) {
  const explanations = new Map((entry.fieldExplanations || []).map(
    // Key explanations by structural position, since a name can appear in several objects.
    ({ pointer, description }) => [pointer, description],
  ));
  let remaining = MAX_PREVIEW_FIELDS;
  let truncated = false;

  // Older saved analyses can still supply their schema's built-in description annotations.
  function savedFieldDescription(pointer: string, schema: JsonSchema) {
    const annotation = isSchemaObject(schema) && typeof schema.description === 'string'
      ? schema.description.trim() : '';
    return explanations.get(pointer) || annotation;
  }

  // Fill in an explanation when the saved result and schema both omit one.
  function fieldDescription(pointer: string, schema: JsonSchema, fallback?: string) {
    const description = savedFieldDescription(pointer, schema) || fallback;
    if (description) return description;
    if (schema === true) return 'Allows any value.';
    if (schema === false) return 'Disallows every value.';
    return 'Rerun the analysis to explain this field.';
  }

  // Combine an inline array's type and documentation with its display children.
  function prepareSchemaRow(schema: JsonSchema, pointer: string) {
    const elements = inlineArrayElements(schema);
    return {
      type: elements?.type ?? schemaTypeLabel(schema),
      inlineArray: Boolean(elements),
      elementDescription: elements && savedFieldDescription(`${pointer}/items`, elements.schema),
      fields: schemaFields(schema, pointer, elements?.schema),
    };
  }

  // Render a row and defer its children behind a disclosure when present.
  function renderField(field: SchemaField, depth: number): string {
    const { name, schema, pointer, required, fallback, isElementRule } = field;
    remaining--;
    const id = `schema-field-${index}-${remaining}`;
    const { type, inlineArray, elementDescription, fields } = prepareSchemaRow(schema, pointer);
    const description = renderFieldDescription(
      name, fieldDescription(pointer, schema, fallback), id, elementDescription,
    );
    const children = renderFieldList(fields, depth + 1);
    const label = isElementRule ? escape(name) : `<code>${escape(name)}</code>`;

    return /* HTML */ `
      <li>
        <div class="json-schema-field-row">
          ${children ? /* HTML */ `
            <button
              type="button"
              class="json-schema-field-name json-schema-field-toggle"
              data-schema-field-toggle
              aria-expanded="false"
              aria-controls="${id}-children"
            >
              ${renderIcon('chevron')}${label}
            </button>
          ` : `<span class="json-schema-field-name">${label}</span>`}
          ${type || required ? /* HTML */ `
            <span class="json-schema-field-meta">
              ${renderSchemaType(type, inlineArray, 'json-schema-field-type')}
              ${required ? '<span class="json-schema-required">Required</span>' : ''}
            </span>
          ` : ''}
          ${description}
        </div>
        ${children ? /* HTML */ `
          <div class="json-schema-branch" id="${id}-children" hidden>${children}</div>
        ` : ''}
      </li>
    `;
  }

  // Limit rendered rows while keeping the full schema available as raw JSON.
  function renderFieldList(fields: SchemaField[], depth: number): string {
    const rows: string[] = [];
    for (const field of fields) {
      if (!remaining || depth > MAX_PREVIEW_DEPTH) {
        truncated = true;
        break;
      }
      rows.push(renderField(field, depth));
    }

    return rows.length ? `<ul class="json-schema-fields">${rows.join('')}</ul>` : '';
  }

  const { type, inlineArray, elementDescription, fields } = prepareSchemaRow(schema, '');

  return /* HTML */ `
    <div class="json-schema-field-row json-schema-root-type">
      ${renderSchemaType(type || 'Schema', inlineArray, 'json-schema-field-name')}
      ${renderFieldDescription(
        entry.name, fieldDescription('', schema), `schema-field-${index}-root`, elementDescription,
      )}
    </div>
    ${renderFieldList(fields, 0)}
    ${truncated ? '<p class="json-schema-preview-note">See Raw JSON for the full schema.</p>' : ''}
  `;
}

// Render the summary, source evidence, field tree, and exact schema text for one output.
function renderSchemaEntry(entry: SchemaEntry, index: number, open: boolean) {
  const { name, provenance, sources, schemaJson } = entry;
  const [source, ...otherSources] = sources;
  let schema: unknown;
  try {
    schema = JSON.parse(schemaJson);
  } catch {
    // A damaged saved result can still show its raw text and evidence.
  }

  return /* HTML */ `
    <details class="json-schema-card" ${open ? 'open' : ''}>
      <summary class="json-schema-summary">
        ${renderIcon('chevron')}
        <strong class="json-schema-name">${escape(name)}</strong>
        <span class="json-schema-tools">
          <span class="json-schema-origin ${provenance === 'declared' ? 'is-declared' : ''}">
            ${provenance === 'declared' ? 'Declared' : 'Inferred from code'}
          </span>
          <button type="button" class="button json-schema-copy" data-copy-schema="${index}">
            ${renderIcon('duplicate')}
            Copy JSON
          </button>
        </span>
        <span class="json-schema-copy-status" role="status"></span>
      </summary>
      <div class="json-schema-body">
        ${isJsonSchema(schema) ? renderSchemaFields(schema, entry, index) : ''}
        <details class="json-schema-disclosure json-schema-raw">
          <summary>${renderIcon('chevron')}Raw JSON</summary>
          <pre><code>${escape(schemaJson)}</code></pre>
        </details>
        ${source ? /* HTML */ `
          <details class="json-schema-disclosure">
            <summary>${renderIcon('chevron')}Relevant source code</summary>
            <div class="json-schema-source-links">
              ${renderSourceButton(source)}
              ${renderSourceList(otherSources)}
            </div>
          </details>
        ` : ''}
      </div>
    </details>
  `;
}

// Show saved queries alongside the schemas returned for the selected query.
export function renderJsonSchemasView(
  analyses: JsonSchemaAnalysis[], selected: JsonSchemaAnalysis,
  { projectUrl, actionsBusy }: ViewActions,
) {
  const { schemas, title, description, id, sourceComparison } = selected;

  return /* HTML */ `
    <div class="workspace json-schemas-workspace">
      <aside class="sidebar" aria-label="JSON Schema analyses">
        <div class="sidebar-heading"><h2>JSON Schemas</h2></div>
        <nav class="flow-options json-schemas-saved" aria-label="Saved queries">
          ${analyses.map(
            // Link to each saved query independently of the outputs it matched.
            (analysis, index) => /* HTML */ `
              <a
                class="flow-option ${analysis.id === id ? 'active' : ''}"
                href="${projectUrl('json-schemas', analysis.id)}"
                ${analysis.id === id ? 'aria-current="page"' : ''}
              >
                <span class="flow-option-number">${String(index + 1).padStart(2, '0')}</span>
                <strong>${escape(analysis.title)}</strong>
              </a>
            `,
          ).join('')}
        </nav>
      </aside>
      <article>
        <div class="content-heading">
          <div>
            ${renderAnalysisLabel('JSON SCHEMAS', analyses, id)}
            <h2>${escape(title)}</h2>
            <p class="lead">${formatText(description)}</p>
          </div>
          ${renderAnalysisControls('json-schemas', id, { busy: actionsBusy, sourceComparison })}
        </div>
        ${renderAnalysisFreshness(sourceComparison)}
        ${schemas.length ? /* HTML */ `
          <div class="section-label">
            <h3>${schemas.length} ${schemas.length === 1 ? 'schema' : 'schemas'}</h3>
          </div>
          <div class="json-schema-list">
            ${schemas.map(
              // Open a single result immediately and let multi-result queries start compact.
              (entry, index) => renderSchemaEntry(entry, index, schemas.length === 1),
            ).join('')}
          </div>
        ` : '<p class="json-schema-empty">No matching JSON schemas found.</p>'}
      </article>
    </div>
  `;
}
