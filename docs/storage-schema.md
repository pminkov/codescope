# Saved JSON schemas

CodeScope stores its registry in the data directory and each project's analyses and
source excerpts under its project ID. The default data directory is `.codescope/` in
the CodeScope installation. Set `CODESCOPE_DATA_DIR` to choose another location.

| File relative to the data directory | `schemaVersion` | Contents |
| --- | --- | --- |
| `projects.json` | `1` | Registered source directories and the latest job for each project |
| `projects/<id>/understanding.json` | `3` | Saved analyses and source fingerprints |
| `projects/<id>/citations.json` | `1` | Source excerpts keyed by the citation IDs used in that project's analyses |

To follow a citation, use the registry's project `id` to locate both project files.
Take the `citationId` from the analysis and look up `citations[citationId]` in
`citations.json`. The examples below follow a project named Hello from registration
through its first directory analysis. Timestamps are ISO 8601 strings in UTC.

## `projects.json`

A newly registered project, before its first job, looks like this.

```json
{
  "schemaVersion": 1,
  "projects": [
    {
      "id": "hello",
      "name": "Hello",
      "root": "/work/hello",
      "createdAt": "2026-01-01T12:00:00.000Z"
    }
  ]
}
```

`projects` is an array. Each entry has a stable string `id`, an editable display
`name`, the canonical absolute source path `root`, and its registration time
`createdAt`. New IDs come from the source directory name, with suffixes such as
`-01` to resolve collisions. Renaming a project changes its display name.

### `projects[].job`

Queuing a job adds or replaces the project's `job` object. On restart, CodeScope
marks a previously queued or running job as `interrupted`. Fields marked with
`?` can be absent.

| Field | Stored value |
| --- | --- |
| `id` | UUID string for this job |
| `kind` | `directories`, `architecture`, `architecture-drill`, `class-graph`, `classes`, `flow`, `nouns`, `areas`, `sequence`, `endpoints`, `json-schemas`, `disk-layout`, `database`, or `presentation` |
| `feature` | Request text, a project-relative directory for a scoped class graph, or `null` for an unscoped job |
| `status` | `queued`, `running`, `completed`, `failed`, `cancelled`, or `interrupted` |
| `stage` | `queued`, `indexing`, the requested analysis kind, or `ready`. |
| `message`, `messages` | Current progress text and up to four recent `{ "message": "…", "timestamp": "…" }` entries, oldest first. Consecutive identical messages share an entry. |
| `createdAt`, `updatedAt`, `startedAt?`, `finishedAt?` | Timestamps as the job moves through its lifecycle |
| `assistant?` | `"Codex"`, `"Claude Code"`, `"Antigravity"`, or `null` for a custom runner |
| `codexMetrics?` | Timing, command counts and available token counts for one Codex invocation |
| `diagnostics?` | On a CLI failure, the stage deadline in milliseconds, process exit code or signal, last observed CLI event type and timestamp, and bounded assistant error and stderr text. Codex also records counts of command start and completion events. |
| `coverage?` | Snapshot counts and byte size, as defined below |
| `analysisId?`, `modificationPrompt?` | ID of the saved analysis targeted by a rerun or modification, and the instruction supplied for a modification |
| `resultId?` | Saved result ID from a successful single-stage analysis, such as `directories`, `endpoints`, or a diagram UUID |

### `job.codexMetrics`

The registry and the job's `job.json` record the CLI launch time in `startedAt`,
elapsed milliseconds in `durationMs`, and counts in `commandsStarted` and
`commandsCompleted`. These fields cover the Codex process only. The job starts
earlier, before indexing, and finishes after the result is processed.

When observed, `turnStartedMs`, `firstCommandStartedMs`, `lastCommandCompletedMs`,
`answerReceivedMs` and `turnCompletedMs` are offsets in milliseconds from launch.
The time from the last command to the answer can include model and network time.

`usage` contains only counts reported by
[Codex CLI events](https://developers.openai.com/codex/noninteractive/).
The possible fields are `inputTokens`, `cachedInputTokens`, `cacheWriteInputTokens`,
`outputTokens` and `reasoningOutputTokens`. A cancelled or failed job can have
timings without token counts. Missing counts are unknown.

## `understanding.json`

Every new project starts with `updatedAt: null`, `directoryAnalysis: null`,
and empty analysis collections. Here is the same project after
a directory analysis. Its summary cites the return statement in `main.js`.

```json
{
  "schemaVersion": 3,
  "updatedAt": "2026-01-01T12:01:00.000Z",
  "directoryAnalysis": {
    "summary": "The module exports a function that returns a greeting.",
    "sources": [
      { "citationId": "cit_02990d56a139073e390a1585d0d5425a931e50f099a7bfa014facae787138242" }
    ],
    "directories": [
      {
        "path": "",
        "title": "Hello",
        "kind": "Project root",
        "description": "Contains the greeting module.",
        "detail": "Start with the exported greet function.",
        "entry": "main.js",
        "highlights": [],
        "sources": []
      }
    ],
    "files": [
      { "path": "main.js", "description": "Defines greet().", "sources": [] }
    ],
    "baseline": {
      "files": { "main.js": "f403bec11facbaf3e58d64a45f16aa7667c020253886d0519a017e4f73e83218" },
      "analyzedAt": "2026-01-01T12:01:00.000Z"
    },
    "coverage": { "included": 1, "total": 1, "bytes": 46, "limited": false }
  },
  "architectures": [],
  "architectureDrills": [],
  "classGraphs": [],
  "classAnalyses": [],
  "flows": [],
  "nounAnalyses": [],
  "areaAnalyses": [],
  "sequences": [],
  "endpointAnalyses": [],
  "presentations": [],
  "jsonSchemaAnalyses": [],
  "diskLayoutAnalyses": [],
  "databaseAnalyses": []
}
```

### Shared fields

- `updatedAt` records the last saved analysis or edit.
- Every newly generated analysis has its own `baseline`. Its `analyzedAt` is the
  analysis timestamp. Its `files` object maps every indexed file's project-relative
  path to a SHA-256 hex digest, or `null` if hashing failed. For files supplied to
  the assistant, the digest covers the exact snapshot content.
- For assistant jobs, `coverage` describes that snapshot. `included` counts files
  supplied to the assistant, `total` counts indexed readable text files, and
  `bytes` counts the bytes supplied. All three are integers. The boolean `limited`
  equals `included < total`. For a default Disk Layout snapshot, `excludedTestFiles`
  counts readable files omitted by the test and fixture path filters when any match.
- Each analysis in a top-level array has a stable string `id`. New entries have a `createdAt`
  timestamp except generated flows, which use `baseline.analyzedAt`. Duplicating
  an analysis assigns a new ID and `createdAt`, including for a flow. A modified
  analysis can also carry `modificationPrompts`, an ordered array of prior
  modification instructions. A whole-project analysis created without a user
  request stores the original task text in `builtInPrompt` when available.
- Source evidence uses `{ "citationId": "…" }`. A reference can also carry a
  string `symbol` to override the excerpt's display label. `sources` and `calls`
  hold arrays of references. A flow step's `source` holds one reference or `null`.
  When CodeScope extracts an inline citation from prose, it can add a `sources`
  array to the record containing that prose.

When a project opens, CodeScope builds the live directory tree and Code Scan from
the current files. It compares those files with each analysis's baseline and includes
the result as `sourceComparison` on the analysis or `directorySourceComparison` on
the project for the directory analysis. The comparison's `analyzedAt` comes from
the saved baseline. [Project view](../src/analysis.mts)

### Analysis records

The fields below describe the saved content in addition to the shared metadata.
In the field lists, `[]` means an array. Scalar text fields are strings.

#### `directoryAnalysis`

One directory guide, replaced on each directory analysis. Its action ID is
`directories`. It contains `summary`, `sources[]`, `directories[]`, and `files[]`.

- Each directory has `path`, `title`, `kind`, `description`, `detail`, `entry`
  (a project-relative file path or `null`), `highlights[]` (strings), and `sources[]`.
  The root directory has the empty path `""`.
- Each file has `path`, `description`, and `sources[]`.

#### `architectures[]`

Each diagram has `title`, `description`, `scope`, `nodes[]`, `edges[]`, and
`notes[]`. New diagrams have a UUID and store the question in `requestedQuestion`.
Older saved overviews can have `id: "overview"` and `requestedQuestion: null`.
Architecture and sequence diagrams can also have a user-set `customTitle`.
CodeScope displays it in place of the generated `title` and retains it on reruns.

- A node has `id`, `title`, `kind`, `description`, and `sources[]`.
- An edge has `from` and `to` (node IDs), `label`, `description`, `kind`
  (`request`, `data`, `event`, `redirect`, or `uses`), boolean `inferred`, and
  `sources[]`. An edge with `inferred: false` needs source evidence.
- Each note is an object with `title` and `description`.

#### `architectureDrills[]`

Each drill has `title`, `description`, `scope`, `sources[]`, `nodes[]`, and `edges[]`.
`requestedQuestion` is the original question or `null` for the whole project.
Older projects without this collection start with an empty list.

- Each node has the Architecture fields plus `parentId`. Top-level nodes have
  `parentId: null`. Every other node points to its enclosing component. IDs are
  unique throughout the drill, and each component cites at least one source.
- Edges use the Architecture format and connect distinct nodes with the same
  parent. Each diagram contains up to eight components and twelve arrows.
- The saved hierarchy has no fixed depth. A drill can contain up to 100 nodes
  and 150 edges across all levels.

#### `classGraphs[]` and `classAnalyses[]`

Class Graph (`class-graph` jobs) saves local Code Scan results in `classGraphs`.
Class Graph AI (`classes` jobs) saves annotated scans in `classAnalyses`, alongside
older Classes results. Each run creates a new, independent record. Both default
to the entire project. For a directory scan, `baseline.directory` stores the
project-relative directory and `baseline.files` includes only its subtree.
Changes elsewhere leave the comparison for this graph unchanged.

Each result contains `title`, `description`, `scope`, `classes[]`, and
`relationships[]`. A class has `id`, `name`, `description`, and `sources[]`.
A relationship has `id`, `from` and `to` class IDs, `kind` (`composition`,
`association`, `dependency`, or `inheritance`), `description`, and `sources[]`.

The assistant returns `classes[]` and `relationships[]`, each containing exactly
one `{ id, description }` for every scanned entry in that list. CodeScope rejects
extra fields, duplicate or unknown IDs, and missing annotations. It assigns
descriptions by ID and preserves the scanned order, names, connection types,
endpoints and evidence. The source snapshot limits what the assistant can
inspect. CodeScope captures evidence for the entire scan.

New results open in the catalog with no `diagram` field. Pinning a class creates
the diagram with `expandedClassIds[]`, `hiddenClassIds[]`, and `hiddenRelationshipIds[]`.
The diagram shows pinned classes and their connections, excluding hidden entries.
Reset clears the diagram and returns to the catalog. Catalog searches leave the
saved result unchanged.

#### `flows[]`

Each walkthrough has `requestedFeature`, `title`, `description`, `precondition`,
`outcome`, `insight`, `branches[]`, and ordered `phases[]`.

- A branch has `title` and `text`.
- A phase has `title`, `route`, `transition` (string or `null`), and `steps[]`.
  A generated flow has at least one phase, and each phase has at least one step.
- A step has `id` (unique within the flow), `name`, `className` (string or `null`),
  `title`, `description`, `source` (reference or `null`), `calls[]`, `depth`
  (integer 0–3), `effect` (string or `null`), and `tables[]` (strings). Older saved
  flows can omit `className`.

#### `nounAnalyses[]` and `areaAnalyses[]`

Both records have `title`, `description`, `scope`, `sources[]`, and `notes[]`
(strings). `requestedScope` holds the user's request or `null` for the whole
project. `scope` describes the scope the analysis actually covered.

- A noun analysis adds `nouns[]` and `relationships[]`. Each noun has `id`,
  `name`, `description`, `responsibilities[]` (strings), and `sources[]`.
  A relationship has `from` and `to` (noun IDs), `description`, and `sources[]`.
- An area analysis adds a flat `areas[]` array. Each area has `id`, `parentId`,
  `name`, `description`, and `sources[]`. Roots have `parentId: null`. Other
  entries point to a parent in the same map, up to three levels deep.
- Each noun, relationship, and area carries at least one source reference.

#### `sequences[]`

Each sequence has `requestedQuestion`, `title`, `description`, `precondition`,
`outcome`, `sources[]`, `participants[]`, ordered `messages[]`, and `notes[]` (strings).

- A participant has `id`, `name`, `description`, and `sources[]`.
- A message has `from` and `to` (participant IDs), `label`, `description`, `kind`
  (`call`, `return`, or `event`), `condition` (string or `null`), boolean `inferred`,
  and `sources[]`. A message with `inferred: false` needs source evidence.

#### `endpointAnalyses[]`

Discovery writes one project-wide inventory, replacing the previous entry and
retaining its ID (initially `endpoints`) and `createdAt`. An empty array means no
saved inventory. The inventory contains `title`, `description`, `scope`, `sources[]`,
`servers[]`, and `notes[]` (strings). A completed discovery can have zero servers.

- A server has `id`, `name`, `description`, `address` (string or `null`),
  `sources[]`, and `endpoints[]`.
- An endpoint has `id`, `method`, `path` (starts with `/`), `description`, `handler`,
  `request`, `response`, and `sources[]`. Methods are `GET`, `POST`, `PUT`, `PATCH`,
  `DELETE`, `HEAD`, `OPTIONS`, `CONNECT`, `TRACE`, and `ANY`. IDs and method/path
  pairs are unique within a server. Each server and endpoint carries source evidence.

#### `presentations[]`

Each deck has `requestedTopic`, `formatVersion: 1`, `title`, `description`, and
3–14 ordered `slides[]`. The deck format has its own version.

- A slide has `id`, `layout` (`title`, `content`, or `diagram`), `title`, `subtitle`,
  `bullets[]` (strings), `notes` (speaker notes as one string), `sources[]` (at least
  one reference), and `diagram`. Diagram slides carry an object. Other layouts use `null`.
- A diagram has `type` (`system-map`, `request-journey`, or `module-detail`),
  `title`, `nodes[]`, and `edges[]`. A node has `id`, `title`, `description`, `group`,
  and `layer` (integer 0–2). An edge has `from` and `to` (node IDs), `label`, and
  boolean `inferred`.

#### `jsonSchemaAnalyses[]`

Each analysis has a `requestedQuestion`, `title`, `description`, and `schemas[]`.
Each schema has a `name`, `location`, `provenance` (`declared` or `inferred`),
`schemaJson`, `fieldExplanations[]`, and `sources[]`. The location names the parent
JSON in `output` and the JSONPath into it in `path` (`$` for the whole output).
Each explanation has a `pointer` into `schemaJson` and a short `description`.
The `schemaJson` string preserves the schema document and its keywords. Sources
point to the schema declaration or producer.
Older analyses can omit the location and explanations.

#### `diskLayoutAnalyses[]`

Each analysis has a `requestedQuestion` (`null` for the whole project), a title,
description, `sources[]`, `groups[]`, and `notes[]`. A completed analysis can
have zero groups.

- A group has a `name`, `description`, and one or more `destinations[]`.
- A destination has a `backend`, a `rootPath` (`null` when unknown), and
  one or more `entries[]`.
- An entry has a relative `path` (`null` for a write at the root),
  a `kind` (`directory`, `file`, `prefix`, or `object`), a `description`,
  and at least one source reference in `sources[]`. New entries have descriptions
  of up to 200 characters and at most two citations, one for the writer and an
  optional one for the path definition.

#### `databaseAnalyses[]`

Each analysis has a `title`, `description`, `sources[]`, `databases[]`, and `notes[]`.
A database has a `name`, engine `type`, `description`, `sources[]`, and `tables[]`.
Tables and collections carry a `name`, `kind`, `description`, `sources[]`, and
`fields[]`. Each field has its stored `name`, `type`, `description`, and `sources[]`.
An unknown database engine or field type is stored as `null`.

Generated results pass field, relationship, and citation checks before the storage
writer saves them with analysis metadata. The generation schemas give the full text
and array limits for each stage. [Generation schemas](../src/schemas.mts) ·
[Stage validation](../src/runner.mts) · [Storage writer](../src/storage.mts)

## `citations.json`

The `citations` object maps a project-local ID to a captured excerpt. Here is the
entry referenced by the directory summary above.

```json
{
  "schemaVersion": 1,
  "citations": {
    "cit_02990d56a139073e390a1585d0d5425a931e50f099a7bfa014facae787138242": {
      "path": "main.js",
      "line": 2,
      "symbol": "greet",
      "excerptStartLine": 1,
      "hasMoreAfter": false,
      "lines": ["export function greet() {", "  return \"Hello\";", "}"]
    }
  }
}
```

| Excerpt field | Meaning |
| --- | --- |
| `path` | Source file path relative to the project root |
| `line`, `endLine?` | One-based, inclusive line numbers in the analyzed snapshot. A single-line citation stores only `line`. |
| `symbol` | Default display label, possibly an empty string |
| `method?` | Class and method names for excerpts that identify a class method in the analyzed source |
| `excerptStartLine` | One-based file line number corresponding to `lines[0]` |
| `lines` | Array of source lines with indentation and interior blank lines preserved, without line terminators |
| `hasMoreAfter` | Boolean indicating that the snapshot file continued beyond the last captured line |

The cited line is `lines[line - excerptStartLine]`, so the example highlights
`lines[1]`. An excerpt includes up to 10 lines before the cited range and 20
after it. Generated IDs use `cit_` followed by a SHA-256 hex digest. References
can share an excerpt across analyses, including when their display labels differ.
The project view adds `hash` from the analysis baseline and computes `stale` by
comparing it with the current file. [Citation capture and lookup](../src/citation-store.mts)

CodeScope writes new excerpts before saving the analysis that references them.
Every saved reference must resolve in the same project's citation map. Unreferenced
excerpts can remain until the next successful analysis job prunes them. Before
the first excerpt is captured, the reader treats a missing file as an empty map.

## Reading older files

- The registry reader also accepts the original bare array of projects. The next
  registry write uses the versioned object. Older entries may carry
  `"idFormat": "directory"` from an earlier writer.
- An unversioned citation file with a `citations` object is read as version 1.
- An understanding with no version, version 1, or version 2 can be read as version 3
  when every saved source reference already has a resolvable `citationId`. The app
  saves the upgrade on project load. The static exporter applies it in memory.
  Older records can omit collections, prompt metadata, or per-analysis baselines.
- The readers reject unsupported versions and unresolved citations. Upgrading
  path-and-line-only references requires recovering excerpts from the matching
  historical source. [Storage readers](../src/storage-format.mts) · [Migration guide](storage-migrations.md)
