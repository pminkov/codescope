import { resolve } from 'node:path';
import type { ProjectUnderstanding } from '../shared/analysis.js';
import type { ProjectRecord } from '../shared/project.js';
import type { ProjectCitationStore } from './citation-store.mjs';
import { fail } from './project-index.mjs';
import {
  readAnalysisFiles, readCitations, readUnderstanding, writeCitations, writeJson,
  UNDERSTANDING_FILENAME, UNDERSTANDING_SCHEMA_VERSION,
} from './storage-format.mjs';

interface AnalysisFiles {
  understanding: ProjectUnderstanding;
  citations: ProjectCitationStore;
}

// Create empty analysis collections for a newly registered project.
function createEmptyUnderstanding(): ProjectUnderstanding {
  return {
    schemaVersion: UNDERSTANDING_SCHEMA_VERSION,
    directoryAnalysis: null,
    architectures: [],
    architectureDrills: [],
    classGraphs: [],
    classAnalyses: [],
    flows: [],
    nounAnalyses: [],
    areaAnalyses: [],
    sequences: [],
    endpointAnalyses: [],
    presentations: [],
    jsonSchemaAnalyses: [],
    diskLayoutAnalyses: [],
    databaseAnalyses: [],
  };
}

// Persist a project's saved analyses and their citation excerpts.
export class ProjectAnalysisStore {
  #projectDirectory: (id: string) => string;

  // Locate saved results and citations through the caller's project storage paths.
  constructor(projectDirectory: (id: string) => string) {
    this.#projectDirectory = projectDirectory;
  }

  // Write the empty analysis document for a newly registered project.
  initialize(id: string) {
    return this.saveUnderstanding(id, createEmptyUnderstanding());
  }

  // Read the analysis document and the citations it references together.
  load(id: string) {
    return readAnalysisFiles(this.#projectDirectory(id), createEmptyUnderstanding());
  }

  // Re-read under the caller's edit lock and save any upgrade that is still needed.
  async migrate(id: string) {
    const latest = await this.load(id);
    if (latest.migrated) await this.saveUnderstanding(id, latest.understanding);
    return latest;
  }

  // Read the analysis document for an edit that only changes saved results.
  loadUnderstanding(id: string) {
    const path = resolve(this.#projectDirectory(id), UNDERSTANDING_FILENAME);
    return readUnderstanding(path, createEmptyUnderstanding());
  }

  // Save project metadata before the analysis collections in the document.
  saveUnderstanding(id: string, understanding: ProjectUnderstanding) {
    const { schemaVersion, updatedAt = null, ...analyses } = understanding;
    const path = resolve(this.#projectDirectory(id), UNDERSTANDING_FILENAME);

    return writeJson(path, { schemaVersion, updatedAt, ...analyses });
  }

  // Save new excerpts before publishing an analysis that references them.
  async saveResult(
    id: string, { understanding, citations }: AnalysisFiles, addedCitations: boolean,
  ) {
    if (addedCitations) await writeCitations(this.#projectDirectory(id), citations);
    await this.saveUnderstanding(id, understanding);
  }

  // Remove unused excerpts after the caller has published the saved result.
  async pruneCitations(id: string, { understanding, citations }: AnalysisFiles) {
    if (citations.pruneUnreferenced(understanding))
      await writeCitations(this.#projectDirectory(id), citations);
  }

  // Recover a captured excerpt even when its source file is unavailable.
  async getCitation(id: string, citationId: string | null) {
    const citations = await readCitations(this.#projectDirectory(id));
    const excerpt = citationId === null ? undefined : citations.get(citationId);
    if (excerpt === undefined) throw fail('Saved citation not found.', 404);

    return excerpt;
  }

  // Read an exportable deck with its citations and display title.
  async getPresentation(project: Pick<ProjectRecord, 'id' | 'name'>, deckId: string) {
    const { understanding, citations } = await this.load(project.id);
    const deck = understanding.presentations?.find(
      // Downloads always target the explicitly requested saved result.
      (entry) => entry.id === deckId,
    );
    if (!deck) throw fail('Presentation not found.', 404);

    const { baseline, coverage, customTitle, ...content } = deck;
    const exportDeck = { ...content, title: customTitle ?? content.title };

    return {
      projectName: project.name,
      deck: citations.expandReferences(exportDeck, baseline?.files),
    };
  }
}
