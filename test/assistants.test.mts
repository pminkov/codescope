import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Exercise real subprocess dispatch and preference persistence with local CLI stand-ins.
test('assistant selection follows readiness and persists an explicit choice', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'codescope-assistants-'));
  // Remove only this test's isolated executables and saved settings.
  context.after(() => rm(root, { recursive: true, force: true }));
  const codex = join(root, 'codex');
  const claude = join(root, 'claude');
  const antigravity = join(root, 'agy');
  process.env.CODESCOPE_CODEX_BIN = codex;
  process.env.CODESCOPE_CLAUDE_BIN = claude;
  process.env.CODESCOPE_ANTIGRAVITY_BIN = antigravity;
  const { ProjectStore } = await import('../src/storage.mjs');
  const { assistantName } = await import('../src/runner.mjs');
  const store = new ProjectStore({ dataDirectory: root });
  await store.initializing;
  const missing = await store.assistantStatus();
  assert.deepEqual(missing.ready, []);
  assert.deepEqual(missing.checks, [
    { id: 'codex', command: [codex, 'login', 'status'], ready: false,
      result: 'Executable not found.' },
    { id: 'claude', command: [claude, 'auth', 'status', '--json'], ready: false,
      result: 'Executable not found.' },
    { id: 'antigravity', command: [antigravity, 'usage', '--json'], ready: false,
      result: 'Executable not found.' },
  ]);

  await writeFile(claude, `#!/bin/sh
if [ "$1" = auth ]; then
  echo '{"loggedIn":true}'
else
  cat >/dev/null
  echo '{"type":"result","structured_output":{"answer":"ok"}}'
fi
`, { mode: 0o700 });
  assert.equal((await store.assistantStatus()).selected, 'claude');
  const run = await store.resolveAssistantRunner();
  assert.equal(assistantName(run), 'Claude Code');
  const schemaPath = join(root, 'schema.json');
  await writeFile(schemaPath, '{}');
  assert.deepEqual(await run({ root, schemaPath, prompt: 'test' }), { answer: 'ok' });

  await writeFile(codex, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  assert.equal((await store.assistantStatus()).selected, null);
  await assert.rejects(store.resolveAssistantRunner(), /Choose an AI assistant/);
  await store.selectAssistant('claude');
  const reopened = new ProjectStore({ dataDirectory: root });
  await reopened.initializing;
  assert.equal((await reopened.assistantStatus()).selected, 'claude');

  const stdinCapture = join(root, 'agy-stdin.txt');
  const argsCapture = join(root, 'agy-args.txt');
  await writeFile(antigravity, `#!/bin/sh
if [ "$1" = usage ]; then
  echo '{"status":"SUCCESS"}'
  exit 0
fi
printf '%s\n' "$@" > "${argsCapture}"
cat > "${stdinCapture}"
echo '{"event":"init","conversation_id":"c1","init":{"cwd":"."}}'
echo '{"event":"step_update","step_update":{"step_type":"tool","state":"ACTIVE","tool_name":"read_file"}}'
echo '{"event":"step_update","step_update":{"step_type":"tool","state":"DONE","tool_name":"read_file"}}'
echo '{"event":"result","result":{"status":"SUCCESS","structured_output":{"answer":"from-agy"}}}'
`, { mode: 0o700 });

  assert.deepEqual((await reopened.assistantStatus()).ready, ['codex', 'claude', 'antigravity']);
  await reopened.selectAssistant('antigravity');
  const agyRun = await reopened.resolveAssistantRunner();
  assert.equal(assistantName(agyRun), 'Antigravity');

  const progress: string[] = [];
  const agyResult = await agyRun({
    root,
    schemaPath,
    prompt: 'Explain the project',
    // Collect progress updates emitted by stream-json events.
    onProgress: (message) => { progress.push(message); },
  });
  assert.deepEqual(agyResult, { answer: 'from-agy' });
  assert.deepEqual(progress, [
    'Antigravity is inspecting the source snapshot…',
    'Inspecting relevant source files…',
    'Reading and tracing source files…',
  ]);
  assert.deepEqual(JSON.parse(await readFile(stdinCapture, 'utf8')), {
    event: 'user',
    message: { content: 'Explain the project' },
  });
  const capturedArgs = (await readFile(argsCapture, 'utf8')).trim().split('\n');
  assert.ok(capturedArgs.includes('--input-format'));
  assert.ok(capturedArgs.includes('--output-format'));
  assert.ok(capturedArgs.includes('--json-schema'));
  assert.ok(capturedArgs.includes('--sandbox'));
  assert.ok(capturedArgs.includes('--disable-slash-commands'));
  const settingsIndex = capturedArgs.indexOf('--settings');
  assert.ok(settingsIndex >= 0);
  const settings = JSON.parse(capturedArgs[settingsIndex + 1]);
  assert.equal(settings.allowNonWorkspaceAccess, false);
  assert.ok(settings.permissions.deny.includes('write_file(*)'));
  assert.ok(settings.permissions.deny.includes('command(*)'));

  await writeFile(antigravity, `#!/bin/sh
if [ "$1" = usage ]; then
  echo '{"status":"ERROR","error":"authentication required"}'
  exit 0
fi
cat >/dev/null
echo '{"event":"result","result":{"status":"ERROR","error":"model unavailable"}}'
`, { mode: 0o700 });
  const unready = await reopened.assistantStatus();
  const agyCheck = unready.checks.find(
    // Locate the Antigravity check entry to verify its non-success status message.
    (check) => check.id === 'antigravity',
  );
  assert.equal(agyCheck?.ready, false);
  assert.equal(agyCheck?.result, 'authentication required');
  await assert.rejects(agyRun({ root, schemaPath, prompt: 'fail' }), /model unavailable/);

  await rm(claude);
  await rm(antigravity);
  assert.equal((await reopened.assistantStatus()).selected, 'codex');
});
