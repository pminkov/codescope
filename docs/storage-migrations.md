# Adding a saved-analysis migration

Version 2 of `understanding.json` adds references to excerpts in `citations.json`.
Version 1 and unversioned analyses retain their live-file citations.
Suppose a future version 3 renames `flows` to `flowAnalyses`.

1. In [the storage format module](../src/storage-format.mjs), bump only the saved-analysis
   schema version to 3. Keep treating an absent version as v1.
2. In `readUnderstanding`, apply each migration in order before checking the current version.
   Move the entire `flows` array to `flowAnalyses`, remove the old key, and set
   `schemaVersion` to 3. Use `[]` if `flows` is absent. Reject a malformed value
   or an unsupported version before writing. The app and demo exporter share this reader.
3. Update new-project defaults and analysis edits to use `flowAnalyses`. The project
   view can still expose `flows` to the browser and exporter. The next normal analysis
   save writes the converted document atomically.
4. Test an unversioned file and explicit v1 and v2 files containing a saved flow.
   Open and export each project and verify the file is byte-for-byte intact. Then
   duplicate the flow, reopen the project, and check that the file is v3, both flows
   are present, and the original ID and citation survived.
