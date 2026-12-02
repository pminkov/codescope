<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/images/logo-light.svg">
    <img src="docs/images/logo-dark.svg" alt="CodeScope" width="448" height="96">
  </picture>
</h1>

<p align="center">
  CodeScope uses Codex or Claude Code to turn a local repository into diagrams and walkthroughs.
  Follow a request across components, then open the source lines behind each step in your browser.
</p>

**[Explore the CodeScope demo][codescope-demo]**

See how CodeScope analyzes the open-source [Typesense search engine][typesense-repo] in the
[Typesense demo][typesense-demo], or jump to the [showcase](#typesense-showcase) for individual analyses.

<p align="center">
  <a href="package.json">
    <img
      src="https://img.shields.io/badge/version-0.1.0-527a60?style=flat-square"
      alt="Version 0.1.0"
    >
  </a>
  <a href="#run">
    <img
      src="https://img.shields.io/badge/node-%E2%89%A522-527a60?style=flat-square"
      alt="Node.js 22 or newer"
    >
  </a>
  <a href="LICENSE">
    <img
      src="https://img.shields.io/badge/license-MIT-527a60?style=flat-square"
      alt="License: MIT"
    >
  </a>
</p>

## Analyses

![Architecture diagram 02 showing ProjectStore, the project registry, saved analyses, and job history][ui]

| View | What you can explore |
| --- | --- |
| [Code Scan][code-scan] | Browse indexed folders and files, see source file counts by folder, and jump to functions and methods in supported languages. |
| [Directories][directories] | Browse the folder tree to learn what each directory contains and which file to read first. |
| [Architecture][architecture] | Map the components of a system or subsystem and select one to inspect its dependencies and source. |
| [Areas][areas] | Break a feature or service into smaller responsibilities and find the source files that implement each one. |
| [Code flows][flows] | Trace a single action from its entry point through function calls, branches, and side effects. |
| [Nouns][nouns] | Look up the project's domain concepts to see what each one means, what it does, and how it relates to the others. |
| [Sequences][sequences] | Follow the order of calls, replies, and asynchronous handoffs between participants in an interaction. |
| [Endpoints][endpoints] | Look up REST routes by server, HTTP method, and path, then inspect each route's handler, request, and response. |
| [Presentation][presentations] | Turn a topic into a slide deck with diagrams, speaker notes, and references to the code. |

Choose a saved type to open its results, or [All analyses][all] to browse newest first.
When the tabs fill the row, **More** lists the remaining views. In the local app, use
**Ask** for follow-up questions about the current view, such as “Where is a
completed analysis saved?” Answers link to the relevant lines of code.

## Run

Install Node.js 22 or later.

```sh
git clone https://github.com/pminkov/codescope.git
cd codescope
npm ci
npm start
```

Open [127.0.0.1:4310](http://127.0.0.1:4310) and choose **Add project**. Enter
the absolute path to the `codescope` folder you just cloned or to another project. It opens in **Code Scan**, which reads source locally without using AI.
Open **New Analysis** beside **Code Scan** to choose an analysis type. For example,
choose **Run directory analysis** for folder explanations or **New architecture diagram**
to diagram a subsystem. Each type appears in the navigation when it has a saved result.

For AI analyses and **Ask**, install the [Codex CLI](https://developers.openai.com/codex/cli/) or
[Claude Code](https://code.claude.com/docs/en/overview) with support for `--restricted`.
Put the CLI on your `PATH` and sign in with `codex login` or `claude auth login`.
CodeScope uses the only signed-in CLI automatically. When both are ready,
choose an **AI assistant** in **Settings**. The choice is
saved across restarts and applies to analyses and Ask in every project.


## Working with saved analyses

Open a citation to see the code the analysis read, with up to 10 lines above
and 20 below the cited line or range.
Each project keeps the excerpts in `citations.json`, alongside `understanding.json`.
Analyses share identical excerpts by ID. Each successful analysis job removes
excerpts that no saved analysis still references.

In **New Analysis**, choose **New area map**, enter a feature or subsystem (or leave the
scope blank for the whole project), and choose **Map areas**. Open an area to
explore up to three levels of detail. Use the breadcrumb to return to its parent.

In **New Analysis**, choose **New presentation** and enter a topic. Use the arrow
keys to advance slides, **F** to present fullscreen, and **Escape** to exit.
Download a deck as versioned JSON or as standalone HTML with embedded diagrams,
speaker notes, and source references. The HTML deck works offline and prints one
slide per page.

Use **Actions** to rerun, modify, duplicate, or delete a saved map or deck.
To share a project like the live demo, choose which source files to include and
[export the saved analyses as a static site](scripts/export-demo.md).

## Configuration

Set environment variables when starting the server.

```sh
CODESCOPE_DATA_DIR="/path/to/data" PORT=4311 npm start
```

- `CODESCOPE_DATA_DIR` sets the folder for saved projects and analyses (default `.codescope/`).
- `CODESCOPE_CLAUDE_BIN` selects the Claude Code executable (default `claude`).
- `CODESCOPE_CODEX_BIN` selects the Codex executable (default `codex`).
- `PORT` sets the local port (default `4310`).

Open **Settings** in the toolbar to see and copy the active data folder.
CodeScope records each project's source path in `<data directory>/projects.json`.
Code Scan saves parsed symbols and line counts in `projects/<id>/.parser-cache.json`
under that data directory. After a restart it checks current file contents and reuses
matching results. A change to the parser or its locked dependencies triggers a fresh scan.
To move your saved projects and analyses, copy the data folder's contents to the
new location when changing `CODESCOPE_DATA_DIR`.

## Source and privacy

CodeScope treats the selected project's source files as read-only. Scanning
respects `.gitignore` and `.codescopeignore` and skips hidden files and common
key files. When you generate an analysis or use **Ask**, the selected CLI sends
filtered source to its configured model provider.

Saved job history includes source snapshots and prompts. The default
`.codescope/` data directory is gitignored.

## Development

```sh
npm run dev    # Restart on server changes
npm run check  # Syntax checks
npm test       # Tests use a simulated Codex CLI
```

## Typesense showcase

| Saved analysis | Type of analysis | What to explore |
| --- | --- | --- |
| [Life of a search query][typesense-query-deck] | Presentation | Follow a keyword query from the HTTP route to ranked JSON results in seven slides. |
| [Single-collection search query execution][typesense-query-sequence] | Sequence diagram | Trace the calls between the HTTP event loop, a worker, and the collection index in a sequence diagram. |
| [Typesense server startup][typesense-startup-deck] | Presentation | See how HTTP and Raft start up and when the server is ready to accept requests. |
| [Typesense responsibility map][typesense-areas] | Areas | Explore the code behind indexing, search, storage, and replication. |
| [Typesense domain concepts][typesense-nouns] | Nouns | See how collections, documents, field schemas, and indexes fit together. |
| [Typesense HTTP endpoint inventory][typesense-endpoints] | Endpoints | Browse the server’s 102 application routes and open the C++ handlers behind them. |

[ui]: docs/images/codescope-architecture.png
[typesense-repo]: https://github.com/typesense/typesense
[typesense-demo]: https://pminkov.github.io/codescope-demo/?project=typesense#/all
[codescope-demo]: https://pminkov.github.io/codescope-demo/?project=codescope#/code-scan
[typesense-query-deck]: https://pminkov.github.io/codescope-demo/?project=typesense#/presentations/b11ac462-1812-4a9e-bdbc-8ef4b35b69d8
[typesense-query-sequence]: https://pminkov.github.io/codescope-demo/?project=typesense#/sequences/b585d0a4-5399-408d-a3cb-b95c9384b881
[typesense-startup-deck]: https://pminkov.github.io/codescope-demo/?project=typesense#/presentations/d27f614c-04a5-435e-a839-da4a40d9728d
[typesense-areas]: https://pminkov.github.io/codescope-demo/?project=typesense#/areas/5b42017c-0aa6-4462-bd82-dacacebe3284
[typesense-nouns]: https://pminkov.github.io/codescope-demo/?project=typesense#/nouns/09de472d-1f55-4d9c-8b7f-008533ffe7c9
[typesense-endpoints]: https://pminkov.github.io/codescope-demo/?project=typesense#/endpoints
[directories]: https://pminkov.github.io/codescope-demo/#/directories
[code-scan]: https://pminkov.github.io/codescope-demo/#/code-scan
[architecture]: https://pminkov.github.io/codescope-demo/#/architecture
[areas]: https://pminkov.github.io/codescope-demo/#/areas
[flows]: https://pminkov.github.io/codescope-demo/#/flows
[nouns]: https://pminkov.github.io/codescope-demo/#/nouns
[sequences]: https://pminkov.github.io/codescope-demo/#/sequences
[endpoints]: https://pminkov.github.io/codescope-demo/#/endpoints
[presentations]: https://pminkov.github.io/codescope-demo/#/presentations
[all]: https://pminkov.github.io/codescope-demo/#/all
