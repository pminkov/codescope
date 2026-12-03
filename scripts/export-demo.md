# Export a static demo

From the repository root, select a saved project by its ID (the segment after
`/projects/` in its local URL). Include `--full-source` to let visitors open
every readable file and jump from a Code Scan symbol to its declaration.

```sh
npm run export-demo -- --project codescope --out ./drafts/demo --full-source
```

Repeat `--project` to include several projects in the same picker. The first
project opens by default and keeps existing fragment links. Selecting another
project adds its ID to the URL, for example `?project=typesense#/architecture`.
The browser downloads only the selected project's snapshot.

```sh
npm run export-demo -- --project codescope --project typesense --out ./drafts/demo --full-source
```

Upload the contents of the output directory to a static host, or preview it with
`python3 -m http.server 8000 --directory ./drafts/demo` and open
[localhost:8000](http://localhost:8000/). The demo opens on Code Scan.
Tabs, diagrams, and slides work in the browser. Fragment
links support direct visits and refreshes even when hosted under a subdirectory.

The snapshot includes the project's directory and symbol inventories and saved
analysis text. Full-source exports store the text that CodeScope can preview
under `sources/`. The browser loads each file when a visitor opens it. The
project's ignore rules and the app's 1 MB per-file preview limit apply.

For a smaller export, omit `--full-source`. You can repeat `--source` with a
project-relative path to include saved citation excerpts for that path in each
selected project where it occurs.
Visitors can open those excerpts from analysis citations. A `--full-source`
export also includes full-file and Code Scan previews.

```sh
npm run export-demo -- --project codescope --out ./drafts/demo --source src/server.mts
```

Visitors can open analysis forms and type questions in Ask. Submitting either
shows a read-only notice and keeps their draft available. The exporter reads
the same `CODESCOPE_DATA_DIR` as the app and leaves the registry and jobs alone.
Rerun the command to refresh a dedicated demo directory. Each export replaces
the previous snapshot and its source previews. Reload an open demo tab to see
the new export.

## Google Analytics

Set `CODESCOPE_GA_MEASUREMENT_ID` in your publishing shell or CI environment to
your GA4 web stream's measurement ID (`G-` followed by uppercase letters and
digits). Add `--google-analytics` to each export you want to track.

```sh
npm run export-demo -- --project codescope --out ./drafts/demo \
  --full-source --google-analytics
```

Visitors can read the ID in the generated `index.html`. Omitting the flag
produces an untagged demo, including when refreshing a previously tagged export.
