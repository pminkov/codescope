import type { AnalysisCollections } from '../shared/analysis.js';
import type { CodexMetrics } from '../shared/project.js';
import type { ProjectTab } from './analysis-types.js';
import type { BrowserJob, BrowserProject, ProjectSummary } from './browser-types.js';

type JobProject = ProjectSummary &
  Partial<Pick<BrowserProject, keyof AnalysisCollections | 'hasDirectoryAnalysis'>>;

interface JobAnalysisTarget {
  tab: ProjectTab;
  selection: string;
  label: string;
}

const RESULT_TABS = {
  architecture: ['architectures', 'architecture'],
  'architecture-drill': ['architectureDrills', 'architecture-drill'],
  'class-graph': ['classGraphs', 'class-graph'],
  classes: ['classAnalyses', 'class-graph-ai'],
  flow: ['flows', 'flows'],
  nouns: ['nounAnalyses', 'nouns'],
  areas: ['areaAnalyses', 'areas'],
  sequence: ['sequences', 'sequences'],
  presentation: ['presentations', 'presentations'],
  'json-schemas': ['jsonSchemaAnalyses', 'json-schemas'],
  'disk-layout': ['diskLayoutAnalyses', 'disk-layout'],
  database: ['databaseAnalyses', 'database'],
} as const;

// Identify work that can still be cancelled.
export function isActiveJob(job?: BrowserJob | null): boolean {
  return job?.status === 'queued' || job?.status === 'running';
}

// Link progress to an available type tab or the exact saved result of a completed job.
export function getJobAnalysisTargets(project?: JobProject): JobAnalysisTarget[] {
  const job = project?.job;
  if (!project || !job || !['queued', 'running', 'completed'].includes(job.status)) return [];
  const active = isActiveJob(job);
  if (job.kind === 'endpoints')
    return (project.endpointAnalyses?.length ?? (active && job.analysisId))
      ? [{ tab: 'endpoints', selection: '', label: 'Open analysis' }] : [];
  if (job.kind === 'directories')
    return (project.hasDirectoryAnalysis ?? (active && job.analysisId === 'directories'))
      ? [{ tab: 'directories', selection: '', label: 'Open directories' }] : [];

  if (job.kind === 'index' || !Object.hasOwn(RESULT_TABS, job.kind)) return [];
  const [collection, tab] = RESULT_TABS[job.kind];
  const id = job.resultId || job.analysisId;
  const analyses = project[collection];
  const exists = id && analyses?.some(
    // Deleted results must not link to an unrelated default selection.
    (analysis) => analysis.id === id,
  );
  // A running revision already identifies its saved result before the source scan returns.
  const hasTarget = exists || (active && !analyses && job.analysisId);
  // A first run has no type tab until it saves a result.
  if (hasTarget || (active && analyses?.length)) return [{
    tab, selection: hasTarget ? id ?? '' : '',
    label: 'Open analysis',
  }];

  return [];
}

// Allow dismissal only after a real analysis job has reached a terminal state.
function canDismissJob(job?: BrowserJob | null): job is BrowserJob {
  return Boolean(job?.id && job.kind !== 'index' &&
    ['completed', 'failed', 'cancelled', 'interrupted'].includes(job.status));
}

// Keep finished progress visible for five minutes after execution ends.
export function getJobDismissalDelay(job?: BrowserJob | null, now = Date.now()) {
  if (!canDismissJob(job)) return null;
  const finished = Date.parse(job.finishedAt ?? '');

  return Number.isFinite(finished) ? Math.max(0, finished + 5 * 60 * 1000 - now) : null;
}

// Remember each project's dismissed job across reloads, with an in-memory fallback.
export function createJobDismissals(storageHost: { localStorage?: Storage } = globalThis) {
  const dismissed = new Map<string, string | null | undefined>();

  return {
    // Hide expired progress on reload while keeping active and recent jobs visible.
    isDismissed(projectId: string, job?: BrowserJob | null, now = Date.now()) {
      if (!canDismissJob(job)) return false;
      if (getJobDismissalDelay(job, now) === 0) return true;
      if (!dismissed.has(projectId)) {
        let jobId: string | null | undefined = null;
        try {
          jobId = storageHost.localStorage?.getItem(`codescope-dismissed-job:${projectId}`);
        } catch {
          // Blocked browser storage must not prevent progress from rendering.
        }
        dismissed.set(projectId, jobId);
      }

      return dismissed.get(projectId) === job.id;
    },

    // Hide only the selected terminal job, retaining its saved result and history.
    dismiss(projectId: string, job?: BrowserJob | null) {
      if (!canDismissJob(job)) return false;
      dismissed.set(projectId, job.id);
      try {
        storageHost.localStorage?.setItem(`codescope-dismissed-job:${projectId}`, job.id);
      } catch {
        // Continue remembering the dismissal for this page when storage is blocked.
      }

      return true;
    },
  };
}

// Format elapsed execution time without resetting it on navigation or browser reload.
export function formatJobElapsed(job?: BrowserJob | null, now = Date.now()) {
  const start = Date.parse(job?.startedAt ?? '');
  const end = isActiveJob(job) ? now : Date.parse(job?.finishedAt ?? '');
  const seconds = Number.isFinite(start) && Number.isFinite(end)
    ? Math.max(0, Math.floor((end - start) / 1000)) : 0;

  const minutes = String(Math.floor(seconds / 60)).padStart(2, '0');
  const remainder = String(seconds % 60).padStart(2, '0');
  return `${minutes}:${remainder}`;
}

// Keep short CLI intervals visible alongside multi-minute runs.
function formatInterval(ms: number) {
  if (ms < 1000) return `${ms} ms`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = (ms % 60_000) / 1000;
  return minutes ? `${minutes} min ${seconds} s` : `${seconds} s`;
}

// Show observed CLI milestones and token counts for both analysis jobs and Ask.
export function getCodexMetricFields(metrics: CodexMetrics) {
  const { commandsStarted, commandsCompleted, lastCommandCompletedMs, answerReceivedMs } = metrics;
  const fields: [string, string][] = [
    ['Codex time', formatInterval(metrics.durationMs)],
    ['Commands reported', `${commandsStarted} started, ${commandsCompleted} completed`],
  ];

  // This interval can include thinking and network delays as well as writing the answer.
  if (lastCommandCompletedMs != null && answerReceivedMs != null &&
      answerReceivedMs >= lastCommandCompletedMs)
    fields.push([
      'Last command to answer', formatInterval(answerReceivedMs - lastCommandCompletedMs),
    ]);

  const usage = metrics.usage;
  if (usage?.inputTokens != null) fields.push(['Input tokens', usage.inputTokens.toLocaleString()]);
  if (usage?.cachedInputTokens != null)
    fields.push(['Cached input tokens', usage.cachedInputTokens.toLocaleString()]);
  if (usage?.cacheWriteInputTokens != null)
    fields.push(['Cache write tokens', usage.cacheWriteInputTokens.toLocaleString()]);
  if (usage?.outputTokens != null)
    fields.push(['Output tokens', usage.outputTokens.toLocaleString()]);
  if (usage?.reasoningOutputTokens != null)
    fields.push(['Reasoning tokens', usage.reasoningOutputTokens.toLocaleString()]);

  return fields;
}

// Present the latest four structured progress messages without changing saved history.
export function getJobMessages(job?: BrowserJob | null) {
  return job?.messages?.slice(-4) ?? [];
}

// Show each message's recorded local clock time with hours, minutes, and seconds.
export function formatJobMessageTime(timestamp?: string) {
  if (!timestamp || !Number.isFinite(Date.parse(timestamp))) return '--:--:--';

  return new Date(timestamp).toLocaleTimeString('en-GB', {
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
}
