import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { basename, resolve } from 'node:path';

const ROOT = realpathSync(new URL('../', import.meta.url));
const PROJECTS = resolve(ROOT, process.env.CODESCOPE_DATA_DIR || '.codescope', 'projects');
const PROCESS_FIELDS = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/;
const WORKSPACE_ROLES = [
  [/^npm (?:run )?dev(?:\s|$)/, 'npm run dev'],
  [/^npm (?:run )?start(?:\s|$)/, 'npm run start'],
  [/^\S*sh -c npm run build .*\bnode /, 'Launcher shell'],
  [/\bnode (?:.*\/)?scripts\/dev\.mjs(?:\s|$)/, 'Dev script'],
  [/\bnode .*typescript\/bin\/tsc --watch(?:\s|$)/, 'TypeScript watcher'],
  [/\bnode --watch (?:.*\/)?(?:\.dev-)?dist\/src\/server\.mjs(?:\s|$)/, 'Node server watcher'],
  [/\bnode (?:.*\/)?(?:\.dev-)?dist\/src\/server\.mjs(?:\s|$)/, 'CodeScope server'],
  [/\bnode (?:.*\/)?(?:\.dev-)?dist\/src\/scan-worker\.mjs(?:\s|$)/, 'Project scan worker'],
];
const CODEX_EXEC = /(?:^|\/)codex exec(?:\s|$)/;
const DEMO_PREVIEW = /\s-m http\.server\b.*\/codescope-demo-preview-[^/]+\/site(?:\s|\/|$)/;
const PROCESS_ROLES = [
  ...WORKSPACE_ROLES,
  [CODEX_EXEC, 'Codex analysis'],
  [/^npm exec xcodebuildmcp(?:@\S+)? mcp(?:\s|$)/, 'XcodeBuildMCP launcher'],
  [/\/xcodebuildmcp mcp(?:\s|$)/, 'XcodeBuildMCP server'],
  [/(?:^|\/)codex-code-mode-host(?:\s|$)/, 'Codex code-mode host'],
  [DEMO_PREVIEW, 'Python demo preview'],
];
const HEADERS = ['#', 'Process', 'PID', 'PPID', 'PGID'];

// Read process IDs and commands in the order returned by ps.
function readProcesses() {
  const output = execFileSync('ps', ['-axo', 'pid=,ppid=,pgid=,command='], { encoding: 'utf8' });
  const processes = new Map();

  for (const line of output.split('\n')) {
    const fields = line.match(PROCESS_FIELDS);
    if (!fields) continue;
    const [, pid, ppid, pgid, command] = fields;
    processes.set(pid, { pid, ppid, pgid, command: command.trimEnd() });
  }

  return processes;
}

// Read working directories so similarly named commands in other repos stay out of the table.
function readWorkingDirectories() {
  const args = ['-nP', '-a', '-u', String(process.getuid()), '-d', 'cwd', '-Fpn'];
  const output = execFileSync('lsof', args, { encoding: 'utf8' });
  const directories = new Map();
  let pid;

  for (const line of output.split('\n')) {
    if (line.startsWith('p')) pid = line.slice(1);
    if (line.startsWith('n') && pid) directories.set(pid, line.slice(1));
  }

  return directories;
}

// Look up a short label for a recognized command.
function findProcessRole(command, roles) {
  for (const [pattern, label] of roles) {
    if (pattern.test(command)) return label;
  }
}

// Identify workspace services and analysis jobs that may outlive their parent.
function isCodeScopeRoot({ command }, directory) {
  const workspaceRole = directory === ROOT && findProcessRole(command, WORKSPACE_ROLES);
  if (workspaceRole || (directory === ROOT && DEMO_PREVIEW.test(command))) {
    return true;
  }

  // A detached Codex command names its job directory in its arguments.
  const jobPath = CODEX_EXEC.test(command) ? command.split(' --cd ')[1] ?? directory : directory;
  return jobPath?.startsWith(`${PROJECTS}/`) && jobPath.includes('/last_jobs/');
}

// Keep each CodeScope process and its descendants, including workers with their own groups.
function findCodeScopeProcesses(processes, directories) {
  const roots = new Set();
  for (const entry of processes.values()) {
    if (isCodeScopeRoot(entry, directories.get(entry.pid))) roots.add(entry.pid);
  }

  const matches = [];
  for (const entry of processes.values()) {
    let ancestor = entry;
    while (ancestor && ancestor.pid !== '0') {
      if (roots.has(ancestor.pid)) {
        matches.push(entry);
        break;
      }
      ancestor = processes.get(ancestor.ppid);
    }
  }

  // Keep roots and siblings in PID order when laying out the tree.
  return matches.sort((left, right) => Number(left.pid) - Number(right.pid));
}

// Arrange matching processes in parent-first order, with branches based on PPID.
function buildProcessTree(processes) {
  // Any parent outside the listing leaves its process at the top level.
  const listedPids = new Set(processes.map(({ pid }) => pid));
  const childrenByParent = Map.groupBy(
    processes,
    // Collect independent roots under the same key.
    ({ ppid }) => listedPids.has(ppid) ? ppid : null,
  );
  const tree = [];

  // Carry the ancestor guides down until their last sibling has been printed.
  function addProcessBranch(entry, prefix, indent) {
    tree.push({ ...entry, prefix });

    const children = childrenByParent.get(entry.pid) ?? [];
    for (const [index, child] of children.entries()) {
      const last = index === children.length - 1;
      const branch = last ? '└─ ' : '├─ ';
      const guide = last ? '   ' : '│  ';
      addProcessBranch(child, indent + branch, indent + guide);
    }
  }

  for (const root of childrenByParent.get(null) ?? []) addProcessBranch(root, '', '');
  return tree;
}

// Print the process table with row references for listed parents and group leaders.
function printProcessTree(processes) {
  const tree = buildProcessTree(processes);
  const rowByPid = new Map();
  // Store table row numbers before formatting cross-references.
  tree.forEach(({ pid }, index) => rowByPid.set(pid, index + 1));

  // Keep the real ID visible even when its process has a table row.
  function formatProcessId(pid) {
    const row = rowByPid.get(pid);
    return row ? `${pid} (${row})` : pid;
  }

  const rows = [HEADERS];
  for (const { pid, ppid, pgid, command, prefix } of tree) {
    const role = findProcessRole(command, PROCESS_ROLES) ?? basename(command.split(/\s+/, 1)[0]);
    rows.push([
      String(rowByPid.get(pid)), prefix + role, pid, formatProcessId(ppid), formatProcessId(pgid),
    ]);
  }

  // Size the columns using the header and every row.
  const widths = HEADERS.map((_, index) => {
    // Measure the same column in each row.
    return Math.max(...rows.map((row) => row[index].length));
  });
  for (const row of rows) {
    // Align each column and leave the last column unpadded in the output.
    console.log(row.map((cell, index) => cell.padEnd(widths[index])).join('  ').trimEnd());
  }
}

try {
  const processes = findCodeScopeProcesses(readProcesses(), readWorkingDirectories());
  if (processes.length > 0) {
    printProcessTree(processes);
  } else {
    console.log('No CodeScope processes are running.');
  }
} catch (error) {
  console.error(`Unable to list CodeScope processes: ${error.message}`);
  process.exitCode = 1;
}
