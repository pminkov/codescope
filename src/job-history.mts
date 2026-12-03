import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { isRecord } from './json-record.mjs';
import { readJson } from './storage-format.mjs';

const RETAINED_JOB_COUNT = 3;
const HISTORY_README = `# Recent jobs for debugging

This directory is for debugging purposes only. It contains the last three
jobs started for this project, including the current job while it runs.
Completed, failed, cancelled, and interrupted jobs all count toward this limit.

Each job keeps all of its working files, including its filtered source snapshot,
index, output schemas, prompts, and any returned stage results. job.json records
the job's status and original request. Files available before a failure or
interruption are preserved. Older index-only jobs have no snapshot or stages.

When another job starts, older job directories are removed in their entirety.
Saved diagrams and flows live in the project's understanding.json, outside this
debugging history, and are unaffected by this retention limit.

Jobs are ordered by the startedAt timestamp recorded in job.json.
`;

// Create the job history directory and describe its retention policy.
export async function prepareJobHistory(projectDirectory: string) {
  const directory = resolve(projectDirectory, 'last_jobs');
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, 'README.md'), HISTORY_README, { mode: 0o600 });

  return directory;
}

// Keep the current job and the newest remaining jobs, deleting only whole directories.
export async function pruneJobHistory(directory: string, currentJobId?: string) {
  const jobs = [];

  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = resolve(directory, entry.name);
    const job = await readJson(resolve(path, 'job.json'));
    // Older jobs could fail assistant selection before the worker recorded a start time.
    const timestamp = isRecord(job) ? job.startedAt ?? job.createdAt : undefined;
    const startedAt = typeof timestamp === 'string' ? Date.parse(timestamp) : NaN;
    if (!Number.isFinite(startedAt))
      throw new Error(`Job history record has an invalid start time: ${entry.name}.`);
    jobs.push({ id: entry.name, path, startedAt });
  }

  jobs.sort(
    // Always protect the latest registered job, including timestamp ties.
    (a, b) =>
      Number(b.id === currentJobId) - Number(a.id === currentJobId) ||
      b.startedAt - a.startedAt ||
      a.id.localeCompare(b.id),
  );

  for (const job of jobs.slice(RETAINED_JOB_COUNT))
    await rm(job.path, { recursive: true, force: true });
}
