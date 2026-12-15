# CodeScope data directory layout

CodeScope keeps its data in `.codescope/` at the root of the CodeScope
installation by default. Set `CODESCOPE_DATA_DIR` to use another location.
The app's **Settings** shows the active data directory.

To find a project's files, open `projects.json` and look up its `id`. The
project's data lives in `projects/<project-id>/`. Its original source stays at
the absolute path recorded in `root`. Renaming the project in the app changes
its display name and keeps the same ID.

```text
.codescope/
├── projects.json
├── assistant.json
└── projects/
    └── <project-id>/
        ├── understanding.json
        ├── citations.json
        ├── .parser-cache.json
        └── last_jobs/
            ├── README.md
            └── <job-id>/
                ├── job.json
                ├── index.json
                ├── source/
                ├── <stage>.schema.json
                ├── <stage>.prompt.txt
                └── <stage>.result.json
```

## Shared files

| File | What it holds |
| --- | --- |
| `projects.json` | The project registry. Each entry records the ID, display name, source path, registration time, and latest analysis job once one has been queued. |
| `assistant.json` | The explicitly selected AI assistant, shared by all projects. The file is created when you select an assistant. |

## Files stored per project

| Path under `projects/<project-id>/` | What it holds |
| --- | --- |
| `understanding.json` | Saved analyses, including diagrams, flows, and presentations, plus source fingerprints and suggested follow-up prompts. CodeScope creates it with empty analysis collections at registration. |
| `citations.json` | Captured source excerpts referenced by saved analyses. The file is created when the first excerpts are saved. Keep it with `understanding.json` when moving saved analyses. |
| `.parser-cache.json` | Reusable Code Scan results, including parsed symbols, class references and line counts. CodeScope creates and refreshes it while scanning and can rebuild it from source. |
| `last_jobs/` | Analysis working files kept for debugging. CodeScope creates this directory when the first analysis starts or when it loads the registered project on server startup. Its `README.md` explains retention. |

### Inside each job folder

- `job.json` records the request, timing, status, and any recorded diagnostics.
- `index.json` records the source inventory, file fingerprints, and Code Scan data.
  Both graph types include the scanned classes and connections. A directory scan
  indexes only the chosen folder and its descendants. Local Class Graph jobs
  skip the assistant files below.
- `source/` holds the filtered, read-only copy of source files used for that run.
  Class Graph AI includes the scanned graph in the prompt or, for larger graphs,
  in a read-only `source/codescope-class-graph-<uuid>.txt` file. Only the original
  source files can be cited.
- `<stage>.schema.json` defines the expected assistant output, and
  `<stage>.prompt.txt` holds the prompt prepared for the assistant.
- `<stage>.result.json` holds the returned JSON before validation and can
  contain a result that CodeScope rejected. For Class Graph AI, `classes.result.json`
  holds just the IDs and descriptions of scanned classes and connections.
  CodeScope saves the annotated graph in `understanding.json`.

The stage name is the analysis kind, such as `directories` or `flow`. A job
that stops early may have only some of these files. CodeScope keeps the three
most recent started jobs per project, including any currently running job.
Failed, cancelled, and interrupted jobs count toward the limit. CodeScope
prunes whole job folders when a job starts and at server startup. Saved
analyses and citation excerpts live outside those folders.

## Temporary files

| Location | What it holds and when it goes away |
| --- | --- |
| Next to a saved JSON file, as `<filename>.<uuid>.tmp` | CodeScope writes the new contents here before renaming the file over the destination. It removes the temporary file on a handled write failure. An abrupt process exit can leave it behind. This applies to the registry, assistant preference, analyses, citations, parser cache, and job metadata and index. |
| The system temp directory, under `codescope-ask-<suffix>/` | Each Ask request stages a filtered `source/` snapshot and `answer.schema.json` here. CodeScope holds the prompt and answer in memory. It removes the directory when the request finishes, fails, or is cancelled. An abrupt process exit can leave it behind. |
| Next to the demo output, under `.<output-name>-export-<suffix>/` | The optional static exporter builds the new demo in `site/` and temporarily moves any existing demo to `previous/` while replacing it. It removes staging when the run finishes, including after a successful rollback. If restoring the previous demo fails, the staging directory is kept for recovery. |

For the JSON field definitions, see the [saved storage schemas](storage-schema.md).
