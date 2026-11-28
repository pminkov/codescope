# Adding a saved-analysis migration

Version 2 of `understanding.json` adds references to excerpts in `citations.json`.
Version 1 and unversioned analyses retain their live-file citations.
Suppose a future version 3 renames `flows` to `flowAnalyses`.

1. In [the storage format module](../src/storage-format.mjs), bump only the saved-analysis
   schema version to 3. Keep treating an absent version as v1.
2. In `readUnderstandingDocument`, apply each migration in order before checking the current
   version.
   Move the entire `flows` array to `flowAnalyses`, remove the old key, and set
   `schemaVersion` to 3. Use `[]` if `flows` is absent. Reject a malformed value
   or an unsupported version before writing. The app and demo exporter share this reader.
3. Update new-project defaults and analysis edits to use `flowAnalyses`. The project
   view can still expose `flows` to the browser and exporter. The app saves the migrated
   document atomically when it loads the project. The demo exporter uses the migrated
   data in memory and leaves the saved project files untouched.
4. Test an unversioned file and explicit v1 and v2 files containing a saved flow.
   Export each project and verify the file is byte-for-byte intact. Then open the
   project and check that the file is v3 and the original ID and citation survived.
   Duplicate the flow and reopen the project to verify that both flows are present.
