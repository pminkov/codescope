import { resolve } from 'node:path';
import { fail } from './analysis.mjs';
import { checkAssistants, runClaude, runCodex } from './runner.mjs';
import { readJson, writeJson } from './storage-format.mjs';

// Resolve and persist the assistant choice shared by analysis jobs and Ask.
export class AssistantSelection {
  #preferencePath;

  // Locate the app-wide preference in the configured data directory.
  constructor(dataDirectory) {
    this.#preferencePath = resolve(dataDirectory, 'assistant.json');
  }

  // Resolve the saved preference against the currently signed-in CLIs.
  async getAssistantStatus() {
    const [checks, saved] = await Promise.all([
      checkAssistants(),
      readJson(this.#preferencePath, null),
    ]);

    const ready = [];
    for (const check of checks) {
      if (check.ready) ready.push(check.id);
    }
    const selected = ready.length === 1 ? ready[0] : ready.includes(saved) ? saved : null;
    const message = selected ? 'Assistant ready.' : ready.length
      ? 'Choose an AI assistant for analyses and Ask.'
      : 'Install and sign in to Codex or Claude Code.';

    return { ready, selected, message, checks };
  }

  // Save an explicit choice after confirming that the selected CLI is ready.
  async selectAssistant(id, getStatus = this.getAssistantStatus.bind(this)) {
    const status = await getStatus();
    if (!status.ready.includes(id)) throw fail('Assistant is unavailable.');

    await writeJson(this.#preferencePath, id);
    return { ...status, selected: id, message: 'Assistant ready.' };
  }

  // Use an injected runner when present, or resolve the current assistant choice.
  async resolveRunner(run, getStatus = this.getAssistantStatus.bind(this)) {
    if (run) return run;

    const { selected, message } = await getStatus();
    if (!selected) throw fail(message + ' Open Settings to choose an assistant.');
    return selected === 'claude' ? runClaude : runCodex;
  }
}
