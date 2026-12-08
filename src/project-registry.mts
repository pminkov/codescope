import { readdir } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import type { ProjectRecord } from '../shared/project.js';
import { hasErrorCode } from './json-record.mjs';
import { fail, validateRoot } from './project-index.mjs';
import { readRegistry, REGISTRY_SCHEMA_VERSION, writeJson } from './storage-format.mjs';

const MAX_PROJECT_ID_BASE_LENGTH = 80;
const MAX_PROJECT_NAME_LENGTH = 100;

// Normalize a source directory name for use in storage paths and project URLs.
function projectIdBase(root: string) {
  return (
    basename(root)
      .normalize('NFKD')
      .replace(/\p{Mark}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, MAX_PROJECT_ID_BASE_LENGTH)
      .replace(/^-+|-+$/g, '') || 'project'
  );
}

// Allocate a readable ID without colliding with registered or on-disk names.
function allocateProjectId(root: string, usedNames: ReadonlySet<string>) {
  const base = projectIdBase(root);
  let id = base;
  let suffix = 0;

  while (usedNames.has(id.toLowerCase()))
    id = `${base}-${String(++suffix).padStart(2, '0')}`;

  return id;
}

// Own registered project records and their serialized writes to projects.json.
export class ProjectRegistry {
  #registryPath: string;
  #projectsDirectory: string;
  #projects: ProjectRecord[] = [];
  #writes = Promise.resolve();

  // Locate the registry and the project directories that can reserve IDs.
  constructor(dataDirectory: string) {
    this.#registryPath = resolve(dataDirectory, 'projects.json');
    this.#projectsDirectory = resolve(dataDirectory, 'projects');
  }

  // Load the live records so the caller can reconcile job state at startup.
  async load(): Promise<readonly ProjectRecord[]> {
    this.#projects = await readRegistry(this.#registryPath, []);
    return this.#projects;
  }

  // Return a snapshot for the project picker.
  list() {
    return structuredClone(this.#projects);
  }

  // Find a live registration by its stable identifier.
  find(id: string) {
    return this.#projects.find(
      // Match the stable ID independently of the display name.
      (project) => project.id === id,
    );
  }

  // Check whether this exact registration survived an asynchronous operation.
  contains(project: ProjectRecord) {
    return this.#projects.includes(project);
  }

  // Reserve a registration while its caller initializes the project's saved files.
  async register({ path, name }: { path?: unknown; name?: unknown }) {
    const root = await validateRoot(path);
    this.#assertUnregisteredRoot(root);
    if (
      name !== undefined &&
      (typeof name !== 'string' || name.trim().length > MAX_PROJECT_NAME_LENGTH)
    )
      throw fail(`Project names must be ${MAX_PROJECT_NAME_LENGTH} characters or fewer.`);

    const usedNames = await this.#readStoredProjectNames();
    // Recheck live records after reading disk so concurrent registrations cannot collide.
    for (const project of this.#projects) usedNames.add(project.id.toLowerCase());
    const project: ProjectRecord = {
      id: allocateProjectId(root, usedNames),
      name: this.#validateProjectName(name?.trim() || basename(root)),
      root,
      createdAt: new Date().toISOString(),
    };
    this.#assertUnregisteredRoot(root);
    this.#projects.push(project);

    return project;
  }

  // Save a display-name change while preserving the project's stable ID and source root.
  async rename(project: ProjectRecord, name: unknown) {
    // Reserve the name synchronously so concurrent additions and renames see it.
    project.name = this.#validateProjectName(name, project.id);
    await this.save();

    return structuredClone(project);
  }

  // Remove the registration after its caller has deleted the project's saved files.
  remove(project: ProjectRecord) {
    this.#projects = this.#projects.filter(
      // Preserve every other registration.
      (entry) => entry !== project,
    );
    return this.save();
  }

  // Serialize registry writes so concurrent updates preserve their order.
  save() {
    this.#writes = this.#writes
      .catch(
        // Allow later writes to proceed after an earlier write failed.
        () => {},
      )
      .then(
        // Capture the latest records after preceding writes finish.
        () => writeJson(this.#registryPath, {
          schemaVersion: REGISTRY_SCHEMA_VERSION, projects: this.#projects,
        }),
      );
    return this.#writes;
  }

  // Wait for registry writes to finish during shutdown.
  flush() {
    return this.#writes;
  }

  // Collect names reserved by storage entries, including abandoned project directories.
  async #readStoredProjectNames() {
    try {
      return new Set((await readdir(this.#projectsDirectory)).map(
        // Avoid case-only collisions on case-insensitive filesystems.
        (name) => name.toLowerCase(),
      ));
    } catch (error) {
      if (hasErrorCode(error, 'ENOENT')) return new Set<string>();
      throw error;
    }
  }

  // Reject another registration of the same canonical source directory.
  #assertUnregisteredRoot(root: string) {
    const duplicate = this.#projects.some(
      // Compare roots after they have been resolved to their canonical paths.
      (project) => project.root === root,
    );
    if (duplicate) throw fail('This directory is already in your project picker.', 409);
  }

  // Validate a display name while excluding the project being renamed.
  #validateProjectName(name: unknown, projectId?: string) {
    if (typeof name !== 'string' || !name.trim()) throw fail('Enter a project name.');
    const trimmed = name.trim();
    if (trimmed.length > MAX_PROJECT_NAME_LENGTH)
      throw fail(`Project names must be ${MAX_PROJECT_NAME_LENGTH} characters or fewer.`);

    const duplicate = this.#projects.some(
      // Display-name uniqueness is independent of stable directory-based IDs.
      (entry) => entry.id !== projectId &&
        entry.name.trim().toLowerCase() === trimmed.toLowerCase(),
    );
    if (duplicate)
      throw fail(
        'A project with this name is already in your project picker. Choose a different name.',
        409,
      );

    return trimmed;
  }
}
