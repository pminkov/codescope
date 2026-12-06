import { resolve } from 'node:path';
import type { AssistantId, AssistantStatus } from '../shared/project.js';
import { fail } from './project-index.mjs';
import {
  checkAssistants, runAntigravity, runClaude, runCodex, type AssistantRunner,
} from './runner.mjs';
import { readJson, writeJson } from './storage-format.mjs';

const ASSISTANT_RUNNERS: Record<AssistantId, AssistantRunner> = {
  codex: runCodex,
  claude: runClaude,
  antigravity: runAntigravity,
};

// Resolve and persist the assistant choice shared by analysis jobs and Ask.
export class AssistantSelection {
  #preferencePath;

  // Locate the app-wide preference in the configured data directory.
  constructor(dataDirectory: string) {
    this.#preferencePath = resolve(dataDirectory, 'assistant.json');
  }

  // Resolve the saved preference against the currently signed-in CLIs.
  async getAssistantStatus(): Promise<AssistantStatus> {
    const [checks, saved] = await Promise.all([
      checkAssistants(),
      readJson(this.#preferencePath, null),
    ]);

    const ready: AssistantId[] = [];
    for (const check of checks) {
      if (check.ready) ready.push(check.id);
    }
    const selected = ready.length === 1 ? ready[0] : ready.find(
      // Use a saved preference only if its assistant is currently ready.
      (id) => id === saved,
    ) ?? null;
    const message = selected ? 'Assistant ready.' : ready.length
      ? 'Choose an AI assistant for analyses and Ask.'
      : 'Install and sign in to Codex, Claude Code, or Antigravity.';

    return { ready, selected, message, checks };
  }

  // Save an explicit choice after confirming that the selected CLI is ready.
  async selectAssistant(id: unknown, getStatus = this.getAssistantStatus.bind(this)) {
    const status = await getStatus();
    const selected = status.ready.find(
      // Match an incoming request to one of the configured ready assistant IDs.
      (readyId) => readyId === id,
    );
    if (!selected) throw fail('Assistant is unavailable.');

    await writeJson(this.#preferencePath, selected);
    return { ...status, selected, message: 'Assistant ready.' };
  }

  // Use an injected runner when present, or resolve the current assistant choice.
  async resolveRunner(run?: AssistantRunner, getStatus = this.getAssistantStatus.bind(this)) {
    if (run) return run;

    const { selected, message } = await getStatus();
    if (!selected) throw fail(message + ' Open Settings to choose an assistant.');
    return ASSISTANT_RUNNERS[selected];
  }
}
