# Adding a saved-analysis migration

Version 3 of `understanding.json` requires a `citationId` for each saved citation.
To upgrade a project with legacy path and line references, recover their excerpts
from the matching historical source and store them in `citations.json` first.
Suppose a future version 4 renames `flows` to `flowAnalyses`.

1. In [the storage format module](../src/storage-format.mjs), bump only the saved-analysis
   schema version to 4. Keep treating an absent version as v1.
2. In `readUnderstandingDocument`, apply each migration in order before checking the current
   version.
   Move the entire `flows` array to `flowAnalyses`, remove the old key, and set
   `schemaVersion` to 4. Use `[]` if `flows` is absent. Reject a malformed value
   or an unsupported version before writing. The app and demo exporter share this reader.
3. Update new-project defaults and analysis edits to use `flowAnalyses`. The project
   view can still expose `flows` to the browser and exporter. The app saves the migrated
   document atomically when it loads the project. The demo exporter uses the migrated
   data in memory and leaves the saved project files untouched.
4. Test each supported earlier version with a saved flow and excerpt IDs.
   Export each project and verify the file is byte-for-byte intact. Then open the
   project and check that the file is v4 and the original ID and citation survived.
   Duplicate the flow and reopen the project to verify that both flows are present.
