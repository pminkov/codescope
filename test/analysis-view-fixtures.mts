import type { BrowserJob, BrowserProject } from '../public/browser-types.js';
import type { DisplayCitation, SourceLocation } from '../shared/analysis.js';
import { projectView } from '../src/analysis.mjs';
import { UNDERSTANDING_SCHEMA_VERSION } from '../src/storage-format.mjs';

// Use the normal project defaults for render tests without reading a source tree.
export function createBrowserProjectFixture(
  project: Pick<BrowserProject, 'id' | 'name'>,
): BrowserProject {
  const understanding = { schemaVersion: UNDERSTANDING_SCHEMA_VERSION };
  return projectView({ ...project, root: '' }, {}, understanding, null);
}

// Give a fixture source location the citation ID used by its rendered links.
export function citeFixtureSource(source: SourceLocation): DisplayCitation {
  return { ...source, citationId: 'main' };
}

// Supply job fields that are unrelated to progress rendering and navigation.
export function createProgressJob(overrides: Partial<BrowserJob> = {}): BrowserJob {
  return {
    id: 'job', kind: 'architecture', feature: null, status: 'completed', stage: 'ready',
    message: '', createdAt: '', updatedAt: '', ...overrides,
  };
}
