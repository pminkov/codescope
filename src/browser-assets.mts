import { REPOSITORY_DIRECTORY } from './runtime-paths.mjs';

const PUBLIC_SOURCE_DIRECTORY = new URL('public/', REPOSITORY_DIRECTORY);
const PUBLIC_BUILD_DIRECTORY = new URL('../public/', import.meta.url);

// List the browser files shared by the local server and static demo exporter.
export const ASSETS = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/analysis-notification-worker.js': ['analysis-notification-worker.js', 'text/javascript'],
  '/content.js': ['content.js', 'text/javascript'],
  '/job-progress.js': ['job-progress.js', 'text/javascript'],
  '/sequence-diagram.js': ['sequence-diagram.js', 'text/javascript'],
  '/graph-routing.js': ['graph-routing.js', 'text/javascript'],
  '/hierarchy.js': ['hierarchy.js', 'text/javascript'],
  '/analysis-list.js': ['analysis-list.js', 'text/javascript'],
  '/analysis-types.js': ['analysis-types.js', 'text/javascript'],
  '/code-scan.js': ['code-scan.js', 'text/javascript'],
  '/views/code-scan.js': ['views/code-scan.js', 'text/javascript'],
  '/views/scan-languages.js': ['views/scan-languages.js', 'text/javascript'],
  '/ask.js': ['ask.js', 'text/javascript'],
  '/dialog-stack.js': ['dialog-stack.js', 'text/javascript'],
  '/ui/dom.js': ['ui/dom.js', 'text/javascript'],
  '/ui/icons.js': ['ui/icons.js', 'text/javascript'],
  '/ui/blueprint.js': ['ui/blueprint.js', 'text/javascript'],
  '/ui/directory-navigation.js': ['ui/directory-navigation.js', 'text/javascript'],
  '/ui/source-links.js': ['ui/source-links.js', 'text/javascript'],
  '/ui/source-preview.js': ['ui/source-preview.js', 'text/javascript'],
  '/ui/analysis-controls.js': ['ui/analysis-controls.js', 'text/javascript'],
  '/ui/new-analysis.js': ['ui/new-analysis.js', 'text/javascript'],
  '/ui/picker.js': ['ui/picker.js', 'text/javascript'],
  '/ui/saved-analyses.js': ['ui/saved-analyses.js', 'text/javascript'],
  '/views/directories.js': ['views/directories.js', 'text/javascript'],
  '/views/flows.js': ['views/flows.js', 'text/javascript'],
  '/views/architecture.js': ['views/architecture.js', 'text/javascript'],
  '/views/classes.js': ['views/classes.js', 'text/javascript'],
  '/views/areas.js': ['views/areas.js', 'text/javascript'],
  '/views/nouns.js': ['views/nouns.js', 'text/javascript'],
  '/views/endpoints.js': ['views/endpoints.js', 'text/javascript'],
  '/views/json-schemas.js': ['views/json-schemas.js', 'text/javascript'],
  '/views/disk-layout.js': ['views/disk-layout.js', 'text/javascript'],
  '/views/database.js': ['views/database.js', 'text/javascript'],
  '/views/sequences.js': ['views/sequences.js', 'text/javascript'],
  '/views/presentations.js': ['views/presentations.js', 'text/javascript'],
  '/ui/presentation-diagram.js': ['ui/presentation-diagram.js', 'text/javascript'],
  '/presentation.css': ['presentation.css', 'text/css'],
  '/views/all-analyses.js': ['views/all-analyses.js', 'text/javascript'],
  '/views/new-analysis.js': ['views/new-analysis.js', 'text/javascript'],
  '/views/job-progress.js': ['views/job-progress.js', 'text/javascript'],
  '/views/workspace.js': ['views/workspace.js', 'text/javascript'],
  '/theme.css': ['theme.css', 'text/css'],
  '/styles.css': ['styles.css', 'text/css'],
  '/project-blueprint.svg': ['project-blueprint.svg', 'image/svg+xml'],
  '/project-blueprint-light.svg': ['project-blueprint-light.svg', 'image/svg+xml'],
} as const;

// Use emitted browser modules and serve HTML, styles, and images from their original files.
export function browserAssetUrl(file: string) {
  return new URL(file, file.endsWith('.js') ? PUBLIC_BUILD_DIRECTORY : PUBLIC_SOURCE_DIRECTORY);
}
