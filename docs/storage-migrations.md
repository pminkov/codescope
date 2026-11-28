# Adding a saved-analysis migration

Suppose version 2 of `understanding.json` renames `flows` to `flowAnalyses`.

1. In [the storage format module](../src/storage-format.mjs), bump only the saved-analysis
   schema version to 2. Keep treating an absent version as v1.
2. In `readUnderstanding`, convert v1 in memory before checking the current version.
   Move the entire `flows` array to `flowAnalyses`, remove the old key, and set
   `schemaVersion` to 2. Use `[]` if `flows` is absent. Reject a malformed value
   or an unsupported version before writing. The app and demo exporter share this reader.
3. Update new-project defaults and analysis edits to use `flowAnalyses`. The project
   view can still expose `flows` to the browser and exporter. The next normal analysis
   save writes the converted document atomically.
4. Test both an unversioned file and an explicit v1 file containing a saved flow.
   Open and export each project and verify the file is byte-for-byte intact. Then
   duplicate the flow, reopen the project, and check that the file is v2, both flows
   are present, and the original ID and citation survived.
