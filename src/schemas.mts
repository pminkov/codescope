// Strict output contracts shared by the Codex CLI and server-side validation.
export const MAX_PROJECT_FILES = 40_000;
const STRING = { type: 'string', maxLength: 12000 } as const;
const TEXT = { ...STRING, minLength: 1 };

type SchemaKind = 'array' | 'object' | 'string' | 'integer' | 'boolean' | 'null';

export interface Schema {
  type: SchemaKind | readonly SchemaKind[];
  properties?: Record<string, Schema>;
  required?: readonly string[];
  items?: Schema;
  enum?: readonly (string | number | boolean)[];
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  additionalProperties?: boolean;
  description?: string;
}

// Derive the result contract from the schema sent to the assistant.
type SchemaMember<S, Kind> =
  Kind extends 'null' ? null :
  S extends { enum: readonly (infer T)[] } ? T :
  S extends { properties: infer P extends Record<string, Schema> }
    ? { -readonly [K in keyof P]: SchemaValue<P[K]> }
    : S extends { items: infer I extends Schema } ? SchemaValue<I>[] :
  Kind extends 'string' ? string :
  Kind extends 'integer' ? number :
  Kind extends 'boolean' ? boolean : never;

export type SchemaValue<S extends Schema> =
  SchemaMember<S, S['type'] extends readonly SchemaKind[] ? S['type'][number] : S['type']>;

// Build an array schema with an explicit item limit.
function arraySchema<const I extends Schema>(items: I, maxItems = 1000) {
  return { type: 'array', items, maxItems } as const;
}

// Build a strict object schema requiring every declared field.
function objectSchema<const P extends Record<string, Schema>>(properties: P) {
  return {
    type: 'object', properties, required: Object.keys(properties), additionalProperties: false,
  } as const;
}

// Allow an existing schema to accept null.
function nullableSchema<const S extends Schema & { type: SchemaKind }>(
  schema: S,
): Omit<S, 'type'> & { type: readonly [S['type'], 'null'] } {
  return { ...schema, type: [schema.type, 'null'] };
}

const SOURCE = objectSchema({ path: TEXT, line: { type: 'integer', minimum: 1 }, symbol: STRING });
const NODE = objectSchema({
  id: { type: 'string', pattern: '^[a-zA-Z0-9_-]+$', maxLength: 80 },
  title: TEXT,
  kind: TEXT,
  description: TEXT,
  sources: arraySchema(SOURCE, 12),
});
const ARCHITECTURE_EDGE = objectSchema({
  from: TEXT,
  to: TEXT,
  label: TEXT,
  description: { ...TEXT, description: 'Explain what connects the components and why.' },
  kind: { type: 'string', enum: ['request', 'data', 'event', 'redirect', 'uses'] },
  inferred: { type: 'boolean' },
  sources: arraySchema(SOURCE, 8),
});
const CLASS_DIAGRAM_ID = { ...TEXT, pattern: '^[a-zA-Z0-9_-]+$', maxLength: 80 };
const CLASS_DESCRIPTION = { ...TEXT, maxLength: 600, pattern: '\\S' };
const CLASS_ENTRY = objectSchema({
  id: CLASS_DIAGRAM_ID,
  name: { ...TEXT, maxLength: 200, pattern: '\\S' },
  description: CLASS_DESCRIPTION,
  sources: { ...arraySchema(SOURCE, 4), minItems: 1 },
});
const CLASS_RELATIONSHIP = objectSchema({
  id: CLASS_DIAGRAM_ID,
  from: CLASS_DIAGRAM_ID,
  to: CLASS_DIAGRAM_ID,
  kind: { type: 'string', enum: ['composition', 'association', 'dependency', 'inheritance'] },
  description: CLASS_DESCRIPTION,
  sources: { ...arraySchema(SOURCE, 4), minItems: 1 },
});
const CLASS_GRAPH = objectSchema({
  title: { ...TEXT, maxLength: 120 },
  description: { ...TEXT, maxLength: 1200 },
  scope: { ...TEXT, maxLength: 600 },
  classes: { type: 'array', items: CLASS_ENTRY },
  relationships: { type: 'array', items: CLASS_RELATIONSHIP },
});

// The assistant can only explain existing IDs. Code Scan owns every structural field.
const CLASS_ANNOTATION = objectSchema({ id: CLASS_DIAGRAM_ID, description: CLASS_DESCRIPTION });
const CLASS_GRAPH_AI_SCHEMA = objectSchema({
  classes: { type: 'array', items: CLASS_ANNOTATION },
  relationships: { type: 'array', items: CLASS_ANNOTATION },
});

// Describe the complete analyses consumed by storage, the browser and demo exports.
export const RESULT_SCHEMAS = {
  'json-schemas': objectSchema({
    title: { ...TEXT, maxLength: 120 },
    description: { ...TEXT, maxLength: 1200 },
    schemas: arraySchema(objectSchema({
      name: { ...TEXT, maxLength: 200 },
      location: objectSchema({
        output: { ...TEXT, maxLength: 240, pattern: '\\S' },
        path: { ...TEXT, maxLength: 600, pattern: '^\\$' },
      }),
      provenance: { type: 'string', enum: ['declared', 'inferred'] },
      // Encode the schema as text so strict structured output permits arbitrary keywords.
      schemaJson: { ...TEXT, maxLength: 120_000 },
      fieldExplanations: arraySchema(objectSchema({
        pointer: { ...STRING, pattern: '^(?:/(?:[^~/]|~[01])*)*$' },
        description: { ...TEXT, maxLength: 240, pattern: '\\S' },
      }), 1000),
      sources: { ...arraySchema(SOURCE, 16), minItems: 1 },
    }), 100),
  }),
  'disk-layout': objectSchema({
    title: { ...TEXT, maxLength: 120 },
    description: { ...TEXT, maxLength: 1200 },
    sources: arraySchema(SOURCE, 16),
    groups: arraySchema(objectSchema({
      name: { ...TEXT, maxLength: 160 },
      description: { ...TEXT, maxLength: 800 },
      destinations: { ...arraySchema(objectSchema({
        backend: { ...TEXT, maxLength: 120 },
        rootPath: nullableSchema({ ...TEXT, maxLength: 1000 }),
        entries: { ...arraySchema(objectSchema({
          path: nullableSchema({ ...TEXT, maxLength: 1000 }),
          kind: { type: 'string', enum: ['directory', 'file', 'prefix', 'object'] },
          description: { ...TEXT, maxLength: 800 },
          sources: { ...arraySchema(SOURCE, 12), minItems: 1 },
        })), minItems: 1 },
      }), 100), minItems: 1 },
    }), 100),
    notes: arraySchema({ ...TEXT, maxLength: 600 }, 12),
  }),
  database: objectSchema({
    title: { ...TEXT, maxLength: 120 },
    description: { ...TEXT, maxLength: 1200 },
    sources: arraySchema(SOURCE, 16),
    databases: arraySchema(objectSchema({
      name: { ...TEXT, maxLength: 200, pattern: '\\S' },
      type: nullableSchema({ ...TEXT, maxLength: 120, pattern: '\\S' }),
      description: { ...TEXT, maxLength: 800 },
      sources: {
        ...arraySchema(SOURCE, 8), minItems: 1,
        description: 'Evidence of a database schema, connection, binding, or direct operation.',
      },
      tables: arraySchema(objectSchema({
        name: { ...TEXT, maxLength: 300, pattern: '\\S' },
        kind: { type: 'string', enum: ['table', 'collection'] },
        description: { ...TEXT, maxLength: 800 },
        sources: { ...arraySchema(SOURCE, 8), minItems: 1 },
        fields: arraySchema(objectSchema({
          name: { ...TEXT, maxLength: 200, pattern: '\\S' },
          type: nullableSchema({ ...TEXT, maxLength: 240, pattern: '\\S' }),
          description: { ...TEXT, maxLength: 600, pattern: '\\S' },
          sources: { ...arraySchema(SOURCE, 4), minItems: 1 },
        })),
      })),
    }), 100),
    notes: arraySchema({ ...TEXT, maxLength: 600 }, 12),
  }),
  areas: objectSchema({
    title: { ...TEXT, maxLength: 120 },
    description: { ...TEXT, maxLength: 1200 },
    scope: { ...TEXT, maxLength: 600 },
    sources: arraySchema(SOURCE, 16),
    areas: arraySchema(objectSchema({
      id: { ...TEXT, pattern: '^[a-zA-Z0-9_-]+$', maxLength: 80 },
      parentId: nullableSchema({ ...TEXT, maxLength: 80 }),
      name: { ...TEXT, maxLength: 80 },
      description: { ...TEXT, maxLength: 800 },
      sources: { ...arraySchema(SOURCE, 12), minItems: 1 },
    }), 100),
    notes: arraySchema({ ...TEXT, maxLength: 600 }, 8),
  }),
  presentation: objectSchema({
    formatVersion: { type: 'integer', enum: [1] },
    title: { ...TEXT, maxLength: 100 },
    description: { ...TEXT, maxLength: 500 },
    slides: { ...arraySchema(objectSchema({
      id: { ...TEXT, pattern: '^[a-zA-Z0-9_-]+$', maxLength: 80 },
      layout: { type: 'string', enum: ['title', 'content', 'diagram'] },
      title: { ...TEXT, maxLength: 80 },
      subtitle: { ...STRING, maxLength: 200 },
      bullets: arraySchema({ ...TEXT, maxLength: 160 }, 4),
      notes: { ...STRING, maxLength: 1600 },
      sources: { ...arraySchema(SOURCE, 8), minItems: 1 },
      diagram: nullableSchema(objectSchema({
        type: { type: 'string', enum: ['system-map', 'request-journey', 'module-detail'] },
        title: { ...TEXT, maxLength: 80 },
        nodes: { ...arraySchema(objectSchema({
          id: { ...TEXT, pattern: '^[a-zA-Z0-9_-]+$', maxLength: 80 },
          title: { ...TEXT, maxLength: 36 },
          description: { ...STRING, maxLength: 90 },
          group: { ...STRING, maxLength: 24 },
          layer: { type: 'integer', minimum: 0, maximum: 2 },
        }), 6), minItems: 1 },
        edges: arraySchema(objectSchema({
          from: TEXT,
          to: TEXT,
          label: { ...STRING, maxLength: 32 },
          inferred: { type: 'boolean' },
        }), 8),
      })),
    }), 14), minItems: 3 },
  }),
  endpoints: objectSchema({
    title: { ...TEXT, maxLength: 120 },
    description: { ...TEXT, maxLength: 1200 },
    scope: { ...TEXT, maxLength: 600 },
    sources: arraySchema(SOURCE, 16),
    servers: arraySchema(objectSchema({
      id: { type: 'string', pattern: '^[a-zA-Z0-9_-]+$', minLength: 1, maxLength: 80 },
      name: { ...TEXT, maxLength: 120 },
      description: { ...TEXT, maxLength: 800 },
      address: nullableSchema({ ...TEXT, maxLength: 300 }),
      sources: { ...arraySchema(SOURCE, 12), minItems: 1 },
      endpoints: arraySchema(objectSchema({
        id: { type: 'string', pattern: '^[a-zA-Z0-9_-]+$', minLength: 1, maxLength: 80 },
        method: { type: 'string', enum: [
          'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'CONNECT', 'TRACE', 'ANY',
        ] },
        path: { ...TEXT, maxLength: 600, pattern: '^/' },
        description: { ...TEXT, maxLength: 800 },
        handler: { ...STRING, maxLength: 200 },
        request: { ...TEXT, maxLength: 1000 },
        response: { ...TEXT, maxLength: 1000 },
        sources: { ...arraySchema(SOURCE, 12), minItems: 1 },
      }), 2000),
    }), 100),
    notes: arraySchema({ ...TEXT, maxLength: 600 }, 12),
  }),
  sequence: objectSchema({
    title: { ...TEXT, maxLength: 120 },
    description: { ...TEXT, maxLength: 1200 },
    precondition: { ...TEXT, maxLength: 600 },
    outcome: { ...TEXT, maxLength: 600 },
    sources: arraySchema(SOURCE, 16),
    participants: arraySchema(objectSchema({
      id: { type: 'string', pattern: '^[a-zA-Z0-9_-]+$', maxLength: 80 },
      name: { ...TEXT, maxLength: 60 },
      description: { ...TEXT, maxLength: 600 },
      sources: arraySchema(SOURCE, 8),
    }), 10),
    messages: arraySchema(objectSchema({
      from: TEXT,
      to: TEXT,
      label: { ...TEXT, maxLength: 120 },
      description: { ...TEXT, maxLength: 800 },
      kind: { type: 'string', enum: ['call', 'return', 'event'] },
      condition: nullableSchema({ ...TEXT, maxLength: 160 }),
      inferred: { type: 'boolean' },
      sources: arraySchema(SOURCE, 8),
    }), 60),
    notes: arraySchema({ ...TEXT, maxLength: 600 }, 8),
  }),
  nouns: objectSchema({
    title: { ...TEXT, maxLength: 120 },
    description: { ...TEXT, maxLength: 1200 },
    scope: { ...TEXT, maxLength: 600 },
    sources: arraySchema(SOURCE, 16),
    nouns: arraySchema(
      objectSchema({
        id: { type: 'string', pattern: '^[a-zA-Z0-9_-]+$', maxLength: 80 },
        name: { ...TEXT, maxLength: 80 },
        description: { ...TEXT, maxLength: 800 },
        responsibilities: arraySchema({ ...TEXT, maxLength: 300 }, 6),
        sources: { ...arraySchema(SOURCE, 12), minItems: 1 },
      }),
      40,
    ),
    relationships: arraySchema(
      objectSchema({
        from: TEXT,
        to: TEXT,
        description: { ...TEXT, maxLength: 400 },
        sources: { ...arraySchema(SOURCE, 8), minItems: 1 },
      }),
      80,
    ),
    notes: arraySchema({ ...TEXT, maxLength: 600 }, 8),
  }),
  directories: objectSchema({
    summary: { ...TEXT, maxLength: 1200 },
    sources: arraySchema(SOURCE, 16),
    directories: arraySchema(
      objectSchema({
        path: STRING,
        title: { ...TEXT, maxLength: 96 },
        kind: { ...TEXT, maxLength: 64 },
        description: { ...TEXT, maxLength: 500 },
        detail: { ...TEXT, maxLength: 900 },
        entry: nullableSchema(STRING),
        highlights: arraySchema({ ...TEXT, maxLength: 240 }, 6),
        sources: arraySchema(SOURCE, 24),
      }),
      5000,
    ),
    files: arraySchema(
      objectSchema({
        path: TEXT,
        description: { ...TEXT, maxLength: 600 },
        sources: arraySchema(SOURCE, 12),
      }),
      MAX_PROJECT_FILES,
    ),
  }),
  architecture: objectSchema({
    title: TEXT,
    description: TEXT,
    scope: TEXT,
    nodes: { ...arraySchema(NODE, 24), minItems: 1 },
    edges: arraySchema(ARCHITECTURE_EDGE, 60),
    notes: arraySchema(objectSchema({ title: TEXT, description: TEXT }), 8),
  }),
  'architecture-drill': objectSchema({
    title: { ...TEXT, maxLength: 120 },
    description: { ...TEXT, maxLength: 1200 },
    scope: { ...TEXT, maxLength: 600 },
    sources: arraySchema(SOURCE, 16),
    nodes: arraySchema(objectSchema({
      id: NODE.properties.id,
      parentId: nullableSchema(NODE.properties.id),
      title: { ...TEXT, maxLength: 80 },
      kind: { ...TEXT, maxLength: 40 },
      description: { ...TEXT, maxLength: 800 },
      sources: { ...arraySchema(SOURCE, 12), minItems: 1 },
    }), 100),
    edges: arraySchema(ARCHITECTURE_EDGE, 150),
  }),
  'class-graph': CLASS_GRAPH,
  classes: CLASS_GRAPH,
  flow: objectSchema({
    title: TEXT,
    description: TEXT,
    precondition: TEXT,
    outcome: TEXT,
    insight: TEXT,
    branches: arraySchema(objectSchema({ title: TEXT, text: TEXT }), 12),
    phases: {
      ...arraySchema(
        objectSchema({
          title: TEXT,
          route: TEXT,
          transition: nullableSchema(STRING),
          steps: {
            ...arraySchema(
              objectSchema({
                id: { type: 'string', pattern: '^[a-zA-Z0-9_-]+$', maxLength: 80 },
                name: TEXT,
                className: nullableSchema({ ...STRING, maxLength: 200 }),
                title: TEXT,
                description: TEXT,
                source: nullableSchema(SOURCE),
                calls: arraySchema(SOURCE, 16),
                depth: { type: 'integer', minimum: 0, maximum: 3 },
                effect: nullableSchema(STRING),
                tables: arraySchema(STRING, 12),
              }),
              60,
            ),
            minItems: 1,
          },
        }),
        12,
      ),
      minItems: 1,
    },
  }),
};

// Most assistant responses are complete results. Class Graph AI returns annotations.
export const SCHEMAS = { ...RESULT_SCHEMAS, classes: CLASS_GRAPH_AI_SCHEMA };

// Validate generated JSON against the supported schema constraints.
export function validateSchema<S extends Schema>(
  value: unknown, schema: S, path = 'result',
): asserts value is SchemaValue<S> {
  const type =
    value === null
      ? 'null'
      : Array.isArray(value)
        ? 'array'
        : typeof value === 'number' && Number.isInteger(value)
          ? 'integer'
          : typeof value;
  const accepted: readonly string[] = typeof schema.type === 'string' ? [schema.type] : schema.type;
  if (!accepted.includes(type)) throw new Error(`${path}: expected ${accepted.join(' or ')}.`);
  if (value === null) return;
  if (schema.enum && !schema.enum.some(
    // Match enum values without coercing the assistant's response.
    (option) => option === value,
  )) throw new Error(`${path}: unsupported value.`);
  if (
    typeof value === 'string' &&
    (value.length < (schema.minLength || 0) ||
      value.length > (schema.maxLength || Infinity) ||
      (schema.pattern && !new RegExp(schema.pattern).test(value)))
  )
    throw new Error(`${path}: invalid text.`);
  if (
    type === 'integer' && typeof value === 'number' &&
    (value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity))
  )
    throw new Error(`${path}: invalid number.`);
  if (Array.isArray(value)) {
    if (value.length < (schema.minItems || 0) || value.length > (schema.maxItems || Infinity))
      throw new Error(`${path}: invalid array length.`);
    // Validate each array item with its precise result path.
    value.forEach((entry: unknown, index) => {
      if (!schema.items) throw new Error(`${path}: missing item schema.`);
      validateSchema(entry, schema.items, `${path}[${index}]`);
    });
  }

  if (type === 'object' && value && typeof value === 'object') {
    for (const key of schema.required || [])
      if (!Object.hasOwn(value, key)) throw new Error(`${path}.${key}: missing field.`);

    for (const [key, entry] of Object.entries(value)) {
      if (!schema.properties || !Object.hasOwn(schema.properties, key))
        throw new Error(`${path}.${key}: unexpected field.`);
      validateSchema(entry, schema.properties[key], `${path}.${key}`);
    }
  }
}
