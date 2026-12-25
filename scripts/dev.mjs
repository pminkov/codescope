import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const WATCH_COMMANDS = [
  [
    'node_modules/typescript/bin/tsc', '--watch', '--preserveWatchOutput',
    '--project', 'tsconfig.dev.json',
  ],
  ['--watch', '.dev-dist/src/server.mjs'],
];
const children = WATCH_COMMANDS.map(
  // Run the compiler and server together after the initial build succeeds.
  (args) => spawn(process.execPath, args, { cwd: ROOT, stdio: 'inherit' }),
);
let stopping = false;

// Stop both watchers when either one exits or the dev command is interrupted.
function stopWatchers(exitCode) {
  if (stopping) return;
  stopping = true;
  process.exitCode = exitCode;
  for (const child of children) child.kill();
}

for (const child of children) {
  // Report a failed watcher launch before releasing the other process.
  child.once('error', (error) => {
    console.error(error.message);
    stopWatchers(1);
  });

  // A watcher should stay up for the duration of the development session.
  child.once('exit', (code) => stopWatchers(code ?? 1));
}

// Forward a terminal interrupt to both watchers.
process.once('SIGINT', () => stopWatchers(130));

// Shut down child processes when a supervisor stops the dev command.
process.once('SIGTERM', () => stopWatchers(143));
