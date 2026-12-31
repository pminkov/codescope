<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/images/logo-light.svg">
    <img src="docs/images/logo-dark.svg" alt="CodeScope" width="448" height="96">
  </picture>
</h1>

<p align="center">
  CodeScope uses Codex, Claude Code, or Antigravity to turn a local repository into diagrams and walkthroughs.
  CodeScope keeps your data private, storing it only locally.
  When you run an analysis or use Ask, your AI service (OpenAI, Anthropic, or Google) receives prompts
  and some of your code.
</p>

<p align="center">
  <a href="package.json">
    <img
      src="https://img.shields.io/badge/version-0.1.0-527a60?style=flat-square"
      alt="Version 0.1.0"
    >
  </a>
  <a href="#install-and-run">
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

**[Explore the CodeScope demo][codescope-demo]**

See how CodeScope analyzes the open-source [Typesense search engine][typesense-repo] in the
[Typesense demo][typesense-demo], or jump to the [showcase](#typesense-showcase) for individual analyses.

![Architecture diagram 02 showing ProjectStore, the project registry, saved analyses, and job history][ui]

## Available analyses

| View | What you can explore |
| --- | --- |
| [Code Scan][code-scan] | Browse indexed folders and files, see source file counts by folder, and jump to functions and methods in supported languages. |
| Class Graph | Explore classes and connections found locally by Code Scan and follow them to source. |
| Class Graph AI | Run the same scan and have your assistant explain each class and connection. |
| [Directories][directories] | Browse the folder tree to learn what each directory contains and which file to read first. |
| [Architecture][architecture] | Map the components of a system or subsystem and select one to inspect its dependencies and source. |
| Architecture Drill | Open a component to diagram its parts and their connections. Use the trail to return to any earlier level. |
| [Areas][areas] | Break a feature or service into smaller responsibilities and find the source files that implement each one. |
| [Code flows][flows] | Trace a single action from its entry point through function calls, branches, and side effects. |
| [Nouns][nouns] | Look up the project's domain concepts to see what each one means, what it does, and how it relates to the others. |
| [Sequences][sequences] | Follow the order of calls, replies, and asynchronous handoffs between participants in an interaction. |
| [Endpoints][endpoints] | Look up REST routes by server, HTTP method, and path, then inspect each route's handler, request, and response. |
| [JSON Schemas][json-schemas] | Ask for one or more JSON outputs, inspect schemas derived from their producers, and copy the raw JSON. |
| [Disk Layout][disk-layout] | Explore where the code writes files and objects, grouped by purpose or storage backend. Test-only writes and fixtures are excluded unless you ask for them. |
| [Database][database] | Discover databases, tables, and collections from source and look up field types, explanations, and citations. |
| [Presentation][presentations] | Turn a topic into a slide deck with diagrams, speaker notes, and references to the code. |

Choose **Add Analysis → Architecture Drill** and leave the question blank for the whole
project, or name a subsystem. Boxes with a component count open another diagram.
**View details** opens a component's description and sources. Each level has its own
URL, so you can bookmark it or use your browser's Back and Forward buttons.

Leave the **Disk Layout** query blank to cover the project and skip common test
and fixture files. To include those writes, enter a query such as “Include the
temporary files created by tests” or add that request with **Modify**.

Choose **Add Analysis → Class Graph** for a local scan or **Class Graph AI** for
the same scan with explanations. Both default to **Entire codebase**. Choose
**Specific directory** to include only classes in that folder and its subfolders,
along with connections between those classes. Each run saves its own diagram.
Use **New** to create another one, even for the same scope.

Class Graph runs without an assistant. Class Graph AI starts its own scan and
gives the assistant the extracted graph and a filtered source snapshot. The
assistant explains what each class does and what each connection means. Code
Scan determines all classes, relationships and source references. The graph
keeps every scanned entry even if the snapshot reaches its file or byte limit.

Each new graph opens in the class catalog with no pins. Search for part of a
class name or directory path, ignoring case. Select a class and choose **Pin**
to start the diagram. **Browse classes** returns to the catalog so you can pin
more classes. Connections appear when both ends are pinned. **Reset diagram**
clears the pins and returns to the catalog. Edits affect only that saved analysis.

Code Scan looks for class declarations, inheritance, fields and direct uses in
JavaScript, TypeScript, Python, Swift, Java, C#, C++, Ruby, Kotlin and PHP. It also
reads script blocks in Vue and Svelte files. In JavaScript and TypeScript, Code
Scan follows calls to a helper that returns a new instance or the result of
calling a method on it. It also tracks calls on shared instances created at
module scope. For Node.js `fork()` calls with a fixed URL relative to
`import.meta.url`, Code Scan links the caller to the class started at the top
level of the child module. These connections cite both the call and the constructor.
Ambiguous names, dynamic references and longer chains of calls can leave gaps.

Open **Saved** for Code Scan and the project's saved analysis views in alphabetical
order. The badge shows the total number of saved results. Choose [All analyses][all]
to browse results newest first.
In the local app, use **Ask** for follow-up questions about the current view, such as
“Where is a completed analysis saved?” Answers link to the relevant lines of code.

## Install and run

Install Node.js 22 or later.

```sh
git clone https://github.com/pminkov/codescope.git
cd codescope
npm ci
npm start
```

Open [127.0.0.1:4310](http://127.0.0.1:4310) and add a project using its absolute path.

<img
  src="docs/images/fresh-install-architecture.png"
  alt="CodeScope fresh install architecture showing the local web server on 127.0.0.1:4310 saving data to ./.codescope/, reading local repositories read-only, and calling Codex, Claude, or Antigravity via your selected CLI"
  width="824"
  height="541">

For AI analyses and **Ask**, install the [Codex CLI](https://developers.openai.com/codex/cli/),
[Claude Code](https://code.claude.com/docs/en/overview) with support for `--restricted`, or the
[Antigravity CLI](https://antigravity.google/docs/cli/reference) (`agy`).
Put the CLI on your `PATH` and sign in (`codex login`, `claude auth login`, or run `agy`).
If more than one CLI is signed in, choose an **AI assistant** in **Settings**.

To get a desktop alert while working elsewhere, open **Settings → Desktop notifications**
and check **Notify me when an analysis finishes**. Allow notifications in your browser
and leave a CodeScope tab open while the analysis runs. Use **Send test notification** to check
whether a banner appears. Open **Notification help** for browser and desktop settings.
Click an analysis completion alert to open the result.

To investigate a slow Codex run, open **Project actions → Last analysis**.
Compare elapsed time with Codex time, the interval from the last command to the
answer, and any token counts the CLI reported. Each project's three most recent
jobs keep these details in [job history](docs/directory-layout.md#inside-each-job-folder).
For **Ask**, expand the activity under a question. Those details stay in the chat
until you start a new one or reload the page.

## Configuration

Set environment variables when starting the server.

```sh
CODESCOPE_DATA_DIR="/path/to/data" PORT=4311 npm start
```

- `CODESCOPE_DATA_DIR` sets the folder for saved projects and analyses (default `.codescope/`).
- `CODESCOPE_CLAUDE_BIN` selects the Claude Code executable (default `claude`).
- `CODESCOPE_CODEX_BIN` selects the Codex executable (default `codex`).
- `CODESCOPE_ANTIGRAVITY_BIN` selects the Antigravity CLI executable (default `agy`).
- `PORT` sets the local port (default `4310`).

Open **Settings** in the toolbar to see and copy the active data folder.
CodeScope records each project's source path in `<data directory>/projects.json`.
Code Scan saves parsed symbols, class references and line counts in `projects/<id>/.parser-cache.json`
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
npm run dev    # Recompile on edits and restart on server changes
npm run check  # TypeScript and JavaScript syntax checks
npm test       # Tests use a simulated Codex CLI
```

`npm start`, `npm test`, and `npm run export-demo` build the JavaScript in `dist/`,
including the TypeScript browser modules used by the local app and exported demos.
`npm run dev` watches a separate build in `.dev-dist/` so those commands leave the
development server running. Use one server at a time on port 4310.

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
[typesense-demo]: https://pminkov.github.io/codescope-demo-01/?project=typesense#/all
[codescope-demo]: https://pminkov.github.io/codescope-demo-01/?project=codescope#/code-scan
[typesense-query-deck]: https://pminkov.github.io/codescope-demo-01/?project=typesense#/presentations/b11ac462-1812-4a9e-bdbc-8ef4b35b69d8
[typesense-query-sequence]: https://pminkov.github.io/codescope-demo-01/?project=typesense#/sequences/b585d0a4-5399-408d-a3cb-b95c9384b881
[typesense-startup-deck]: https://pminkov.github.io/codescope-demo-01/?project=typesense#/presentations/d27f614c-04a5-435e-a839-da4a40d9728d
[typesense-areas]: https://pminkov.github.io/codescope-demo-01/?project=typesense#/areas/5b42017c-0aa6-4462-bd82-dacacebe3284
[typesense-nouns]: https://pminkov.github.io/codescope-demo-01/?project=typesense#/nouns/09de472d-1f55-4d9c-8b7f-008533ffe7c9
[typesense-endpoints]: https://pminkov.github.io/codescope-demo-01/?project=typesense#/endpoints
[directories]: https://pminkov.github.io/codescope-demo-01/#/directories
[code-scan]: https://pminkov.github.io/codescope-demo-01/#/code-scan
[architecture]: https://pminkov.github.io/codescope-demo-01/#/architecture
[areas]: https://pminkov.github.io/codescope-demo-01/#/areas
[flows]: https://pminkov.github.io/codescope-demo-01/#/flows
[nouns]: https://pminkov.github.io/codescope-demo-01/#/nouns
[sequences]: https://pminkov.github.io/codescope-demo-01/#/sequences
[endpoints]: https://pminkov.github.io/codescope-demo-01/#/endpoints
[json-schemas]: https://pminkov.github.io/codescope-demo-01/#/json-schemas
[disk-layout]: https://pminkov.github.io/codescope-demo-01/#/disk-layout
[database]: https://pminkov.github.io/codescope-demo-01/#/new-analysis "Database in Add Analysis"
[presentations]: https://pminkov.github.io/codescope-demo-01/#/presentations
[all]: https://pminkov.github.io/codescope-demo-01/#/all
