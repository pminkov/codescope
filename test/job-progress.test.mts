import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createJobDismissals, formatJobElapsed, formatJobMessageTime, getJobMessages,
  getJobDismissalDelay, getJobAnalysisTargets,
} from '../public/job-progress.js';
import type { BrowserJob } from '../public/browser-types.js';
import { createProgressJob } from './analysis-view-fixtures.mjs';

type JobTargetFixture = {
  id?: string;
  job: BrowserJob;
  hasDirectoryAnalysis?: boolean;
} & Partial<Record<'architectures' | 'flows' | 'nounAnalyses' | 'sequences' | 'endpointAnalyses',
  { id: string }[]>>;

// Navigation reads result IDs from both complete projects and partial loading data.
function getFixtureTargets(project: JobTargetFixture | null) {
  return getJobAnalysisTargets(project as Parameters<typeof getJobAnalysisTargets>[0]);
}

// Preserve manual closure without hiding new jobs, another project, or active work.
test('finished progress can be closed manually and closure survives reloads', () => {
  const values = new Map<string, string>();
  const host = { localStorage: {
    // Read saved browser preferences shared by successive page instances.
    getItem(key: string) { return values.get(key) ?? null; },

    // Retain only the dismissed job ID rather than copying analysis content.
    setItem(key: string, value: string) { values.set(key, value); },
  } as Storage };
  const job = createProgressJob({ id: 'directory-job', kind: 'directories', status: 'running' });
  const progress = createJobDismissals(host);
  assert.equal(progress.isDismissed('project', job), false);
  assert.equal(progress.dismiss('project', job), false);
  job.status = 'completed';
  assert.equal(progress.isDismissed('project', job), false);
  assert.equal(createJobDismissals(host).isDismissed('project', job), false);
  assert.equal(progress.dismiss('project', job), true);
  assert.equal(progress.isDismissed('project', job), true);
  assert.equal(progress.isDismissed('other-project', job), false);
  const reloaded = createJobDismissals(host);
  assert.equal(reloaded.isDismissed('project', job), true);

  for (const kind of [
    'directories', 'architecture', 'flow', 'nouns', 'sequence', 'endpoints',
  ] as const) {
    const statuses = [
      'queued', 'running', 'completed', 'failed', 'cancelled', 'interrupted',
    ] as const;
    for (const status of statuses) {
      const next = createProgressJob({ id: `${kind}-${status}`, kind, status });
      assert.equal(reloaded.isDismissed('project', next), false);
      assert.equal(reloaded.dismiss('project', next), !['queued', 'running'].includes(status));
    }
  }
  assert.equal(progress.isDismissed('project', { ...job, status: 'running' }), false);
  const index = createProgressJob({ id: 'index', kind: 'index' });
  assert.equal(progress.dismiss('project', index), false);
  assert.equal(progress.dismiss('project', null), false);
});

// Use execution time so reopening yesterday's analysis never revives its progress.
test('finished progress expires five minutes after execution, including on reload', () => {
  const finished = Date.parse('2026-11-19T12:00:00Z');
  for (const status of ['completed', 'failed', 'cancelled', 'interrupted'] as const) {
    const job = createProgressJob({
      id: status, status, finishedAt: new Date(finished).toISOString(),
    });
    const progress = createJobDismissals({});
    assert.equal(getJobDismissalDelay(job, finished), 300000);
    assert.equal(getJobDismissalDelay(job, finished + 299999), 1);
    assert.equal(progress.isDismissed('project', job, finished + 299999), false);
    assert.equal(getJobDismissalDelay(job, finished + 300000), 0);
    assert.equal(progress.isDismissed('project', job, finished + 300000), true);
    assert.equal(createJobDismissals({}).isDismissed(
      'project', job, finished + 24 * 60 * 60 * 1000,
    ), true);
    assert.equal(job.status, status);
  }
});

// Never expire active work or guess a missing completion time from later updates.
test('progress expiration respects active jobs and requires a completion timestamp', () => {
  const now = Date.parse('2026-11-20T12:00:00Z');
  const finishedAt = '2026-11-19T12:00:00Z';
  const job = createProgressJob({ id: 'finished', kind: 'flow', finishedAt });
  assert.equal(getJobDismissalDelay(job, now), 0);
  assert.equal(createJobDismissals({}).isDismissed('project', job, now), true);

  for (const next of [null, { ...job, status: 'queued' }, { ...job, status: 'running' },
    { ...job, kind: 'index' }, { ...job, finishedAt: undefined },
    { ...job, finishedAt: 'invalid' },
    { ...job, finishedAt: undefined, updatedAt: finishedAt },
  ] as const) {
    assert.equal(getJobDismissalDelay(next, now), null);
    assert.equal(createJobDismissals({}).isDismissed('project', next, now), false);
  }
});

// Browser storage failures should leave manual closure usable in the current page.
test('job dismissal falls back to memory when browser storage is blocked', () => {
  const blockedHost = {
    // Model browsers that throw before the storage object can be read.
    get localStorage(): Storage { throw new Error('Storage blocked'); },
  };
  const job = createProgressJob({ id: 'finished', kind: 'directories' });
  for (const host of [blockedHost, {}, { localStorage: {
    // Model browsers whose storage methods fail rather than their getter.
    getItem(_key: string): string | null { throw new Error('Storage read blocked'); },

    // Quota limits can block writes even when a storage object exists.
    setItem(_key: string, _value: string): void { throw new Error('Storage write blocked'); },
  } as Storage }]) {
    const progress = createJobDismissals(host);
    assert.equal(progress.isDismissed('project', job), false);
    assert.equal(progress.dismiss('project', job), true);
    assert.equal(progress.isDismissed('project', job), true);
    assert.equal(progress.isDismissed('project', { ...job, id: 'new-job' }), false);
  }
});

// Exercise minute boundaries, clock skew, and jobs that have not started.
test('elapsed time shows execution minutes and seconds from the original start', () => {
  const start = Date.parse('2026-11-19T12:00:00Z');
  const startedAt = new Date(start).toISOString();
  const job = createProgressJob({ status: 'running', startedAt });

  for (const [offset, expected] of [
    [-1000, '00:00'], [0, '00:00'], [999, '00:00'], [1000, '00:01'],
    [59000, '00:59'], [60000, '01:00'], [125000, '02:05'], [3661000, '61:01'],
  ] as const)
    assert.equal(formatJobElapsed(job, start + offset), expected);
  const queued = createProgressJob({ status: 'queued', createdAt: startedAt });
  assert.equal(formatJobElapsed(queued, start + 60000), '00:00');
  const invalid = createProgressJob({ status: 'running', startedAt: 'invalid' });
  assert.equal(formatJobElapsed(invalid, start), '00:00');
  assert.equal(formatJobElapsed(null, start), '00:00');
});

// Terminal jobs retain their duration as time advances or the browser reloads.
test('elapsed time freezes on completion, failure, cancellation, and interruption', () => {
  for (const status of ['completed', 'failed', 'cancelled', 'interrupted'] as const) {
    const job = createProgressJob({
      status, startedAt: '2026-11-19T12:00:00Z', finishedAt: '2026-11-19T12:02:03Z',
    });
    assert.equal(formatJobElapsed(job, Date.parse('2026-11-20T12:00:00Z')), '02:03');
  }
  assert.equal(formatJobElapsed(createProgressJob({
    status: 'failed', startedAt: '2026-11-19T12:00:00Z', updatedAt: '2026-11-19T12:00:45Z',
  })), '00:00');
});

// Keep chronological order and bound displayed history without mutating saved records.
test('job message presentation preserves the latest four without mutating saved history', () => {
  const timestamp = '2026-11-19T23:07:09.123Z';
  const job = createProgressJob({ messages: [
    { message: 'One', timestamp }, { message: 'Two', timestamp },
    { message: 'Three', timestamp }, { message: 'Four', timestamp },
    { message: 'Five', timestamp },
  ], message: 'Five' });
  const saved = structuredClone(job);
  assert.deepEqual(getJobMessages(job), [
    { message: 'Two', timestamp }, { message: 'Three', timestamp },
    { message: 'Four', timestamp }, { message: 'Five', timestamp },
  ]);
  assert.deepEqual(job, saved);
  assert.notEqual(getJobMessages(job), job.messages);
  assert.deepEqual(getJobMessages(createProgressJob({ messages: [] })), []);
  assert.deepEqual(getJobMessages(null), []);
});

// Preserve recorded instants through reloads and visibly distinguish missing history.
test('message timestamps retain recorded seconds and handle invalid display values', () => {
  const timestamp = '2026-11-19T23:07:09.123Z';
  const job = createProgressJob({
    messages: [{ message: 'Recorded', timestamp }], message: 'Recorded',
  });
  assert.deepEqual(getJobMessages(job), [
    { message: 'Recorded', timestamp },
  ]);
  assert.match(formatJobMessageTime(timestamp), /^\d{2}:\d{2}:09$/);
  // @ts-expect-error Older records can contain null timestamps.
  assert.equal(formatJobMessageTime(null), '--:--:--');
  assert.equal(formatJobMessageTime('invalid'), '--:--:--');
});

// Completed jobs link to their own saved result even when another result is listed first.
test('completed job targets preserve exact new, rerun, and modified result selections', () => {
  for (const [kind, collection, tab] of [
    ['architecture', 'architectures', 'architecture'], ['flow', 'flows', 'flows'],
    ['nouns', 'nounAnalyses', 'nouns'], ['sequence', 'sequences', 'sequences'],
  ] as const) {
    const project = {
      [collection]: [{ id: 'other-result' }, { id: 'completed-result' }],
      job: createProgressJob({ kind, resultId: 'completed-result' }),
    };
    const expected = [{ tab, selection: 'completed-result', label: 'Open analysis' }];
    assert.deepEqual(getFixtureTargets(project), expected);
    project.job = createProgressJob({ kind, analysisId: 'completed-result' });
    assert.deepEqual(getFixtureTargets(project), expected);
    project.job.modificationPrompt = 'Simplify the explanation.';
    assert.deepEqual(getFixtureTargets(project), expected);
  }
});

// A directory job links to its guide even when the project has saved diagrams.
test('completed directory jobs link to the directory guide when available', () => {
  const project = {
    hasDirectoryAnalysis: true,
    architectures: [{ id: 'other' }, { id: 'overview' }],
    job: createProgressJob({ kind: 'directories' }),
  };
  const directories = { tab: 'directories', selection: '', label: 'Open directories' };
  assert.deepEqual(getFixtureTargets(project), [directories]);
  project.hasDirectoryAnalysis = false;
  assert.deepEqual(getFixtureTargets(project), []);
});

// Missing IDs, deleted results, and failed jobs never point to another saved analysis.
test('completed job targets omit unavailable results and unsuccessful jobs', () => {
  const project = {
    architectures: [{ id: 'other' }], hasDirectoryAnalysis: true,
    job: createProgressJob({ resultId: 'deleted' }),
  };
  assert.deepEqual(getFixtureTargets(project), []);
  delete project.job.resultId;
  assert.deepEqual(getFixtureTargets(project), []);
  for (const status of ['failed', 'cancelled', 'interrupted'] as const) {
    project.job = createProgressJob({ kind: 'directories', status });
    assert.deepEqual(getFixtureTargets(project), []);
  }
  assert.deepEqual(getFixtureTargets({ job: createProgressJob({ kind: 'index' }) }), []);
  assert.deepEqual(getFixtureTargets(null), []);
});

// Active runs link only to available tabs and retain exact saved targets for reruns.
test('queued and running jobs expose navigation once a result is saved', () => {
  for (const status of ['queued', 'running'] as const) {
    for (const [kind, collection, tab] of [
      ['architecture', 'architectures', 'architecture'], ['flow', 'flows', 'flows'],
      ['nouns', 'nounAnalyses', 'nouns'], ['sequence', 'sequences', 'sequences'],
    ] as const) {
      const results: { id: string }[] = [];
      const project = { job: createProgressJob({ kind, status }), [collection]: results };
      assert.deepEqual(getFixtureTargets(project), []);
      results.push({ id: 'other-result' });
      assert.deepEqual(getFixtureTargets(project), [{
        tab, selection: '', label: 'Open analysis',
      }]);
      project.job.analysisId = 'other-result';
      assert.deepEqual(getFixtureTargets(project), [{
        tab, selection: 'other-result', label: 'Open analysis',
      }]);
      project.job.modificationPrompt = 'Simplify this result.';
      assert.equal(getFixtureTargets(project)[0].selection, 'other-result');
      results.push({ id: 'new-result' });
      project.job.resultId = 'new-result';
      assert.equal(getFixtureTargets(project)[0].selection, 'new-result');
    }
    const project: JobTargetFixture = { job: createProgressJob({ kind: 'directories', status }) };
    const directories = { tab: 'directories', selection: '', label: 'Open directories' };
    assert.deepEqual(getFixtureTargets(project), []);
    project.hasDirectoryAnalysis = true;
    assert.deepEqual(getFixtureTargets(project), [directories]);
  }
});

// Keep a rerun linked to its saved result while returning to a project with a slow source scan.
test('active progress links use the same revision target before and after a project loads', () => {
  const project = {
    id: 'project-a',
    job: createProgressJob({ kind: 'flow', status: 'running', analysisId: 'revised-flow' }),
  };
  const expected = [{ tab: 'flows', selection: 'revised-flow', label: 'Open analysis' }];
  assert.deepEqual(getFixtureTargets(project), expected);
  assert.deepEqual(getFixtureTargets({
    ...project, flows: [{ id: 'first-flow' }, { id: 'revised-flow' }],
  }), expected);
});

// Endpoint discovery always opens the single inventory rather than a numbered result URL.
test('endpoint jobs open the project-wide inventory during and after discovery', () => {
  const expected = [{ tab: 'endpoints', selection: '', label: 'Open analysis' }];
  for (const status of ['queued', 'running', 'completed'] as const) {
    const project = {
      endpointAnalyses: [{ id: 'endpoints' }],
      job: createProgressJob({ kind: 'endpoints', status, resultId: 'endpoints' }),
    };
    assert.deepEqual(getFixtureTargets(project), expected);
    project.endpointAnalyses = [];
    assert.deepEqual(getFixtureTargets(project), []);
  }
});
