import test from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml } from '../public/content.js';
import {
  renderAnalysisControls, renderAnalysisMenu, renderAnalysisPrompts,
} from '../public/ui/analysis-controls.js';
import {
  renderAnalysisSidebarHeading, renderClassDirectoryOptions, renderNewAnalysisFormContent,
} from '../public/ui/new-analysis.js';
import { renderPickerLabel, renderProjectLinks } from '../public/ui/picker.js';
import { renderSavedAnalysisLinks } from '../public/ui/saved-analyses.js';
import { renderNewAnalysisView } from '../public/views/new-analysis.js';
import {
  ANALYSIS_TYPES, getNewAnalysisAction, getProjectTabCounts, resolveProjectTab,
  type AnalysisKind, type ProjectTab,
} from '../public/analysis-types.js';
import type { Architecture, ClassAnalysis, DirectoryProject, Flow, Sequence }
  from '../public/browser-types.js';
import type { AnalysisMetadata } from '../shared/analysis.js';
import type { DirectoryNode } from '../shared/code-scan.js';
import { createBrowserProjectFixture, createProgressJob } from './analysis-view-fixtures.mjs';
import { requireValue } from './test-assertions.mjs';
import { renderSourceButton, renderSourceDisclosure } from '../public/ui/source-links.js';
import { renderSourcePreview } from '../public/ui/source-preview.js';
import { renderDirectoriesView } from '../public/views/directories.js';
import {
  renderDirectoryTree,
  renderDirectorySearchResults,
} from '../public/ui/directory-navigation.js';
import { renderFlowsView } from '../public/views/flows.js';
import { renderAreasView } from '../public/views/areas.js';
import { renderPresentationsView } from '../public/views/presentations.js';
import { renderNounsView, renderNounDetails } from '../public/views/nouns.js';
import { renderSequencesView, renderSequenceDetails } from '../public/views/sequences.js';
import {
  renderArchitectureConnectionDetails, renderArchitectureDrillView, renderArchitectureView,
  renderNodeDetails,
} from '../public/views/architecture.js';
import {
  createClassCatalogSearch, formatClassCatalogCount,
  findClassSymbols, getClassCatalogConnections, getClassDiagram, renderClassCodeScan,
  renderClassConnectionActions, renderClassConnectionDetails, renderClassConnectionTitle,
  renderClassDetails, renderClassDetailsTrail, renderClassesView, renderClassRelationshipHelp,
} from '../public/views/classes.js';
import { renderAllAnalysesView } from '../public/views/all-analyses.js';
import { renderJobProgress, renderLastAnalysis } from '../public/views/job-progress.js';
import { renderWorkspaceLoadError } from '../public/views/workspace.js';

const REFERENCE = {
  citationId: 'cit_123', path: 'src/<entry>.js', line: 2, endLine: 4, symbol: 'main',
};

// Provide isolated rendering inputs without browser globals, fetching, or real analysis.
function createViewProject(): DirectoryProject {
  const child: DirectoryNode = {
    type: 'directory',
    path: 'src',
    name: 'src',
    title: 'Runtime source',
    kind: 'server',
    description: 'Runs `main()`.',
    children: [],
    fileCount: 0,
  };

  return {
    ...createBrowserProjectFixture({ id: 'demo', name: 'Demo <&>' }),
    description: 'Project **overview**.',
    tree: {
      type: 'directory',
      path: '',
      name: 'demo',
      title: 'Demo',
      kind: 'application',
      description: 'A project.',
      children: [child],
      fileCount: 0,
    },
    flows: [],
    architectures: [],
    nounAnalyses: [],
    sequences: [],
    hasDirectoryAnalysis: false,
    scope: 'Whole project.',
  };
}

// Supply deterministic project routes and view state shared by renderer examples.
function createViewOptions() {
  return {
    query: '',
    expanded: new Set(['']),
    detailState: new Map<string, boolean>(),
    sectionStates: new Map<string, boolean>(),
    actionsBusy: false,
    // Encode selection segments just as app.js does for project navigation.
    projectUrl: (tab: ProjectTab, selection = '') =>
      '/projects/demo/' +
      tab +
      (selection ? '/' + selection.split('/').map(encodeURIComponent).join('/') : ''),
  };
}

// Startup can fail before the browser knows which project to scan.
test('workspace errors escape server messages and retry from the picker', () => {
  const html = renderWorkspaceLoadError('Could not read <projects> & settings.');
  assert.match(html, /role="alert"/);
  assert.match(html, /Could not read &lt;projects&gt; &amp; settings\./);
  assert.match(html, /data-action="retry-startup">Try again/);
  assert.doesNotMatch(html, /Loading local projects|retry-load/);
});

// Keep actions in reading order, including direct inventory discovery.
test('Add Analysis lists aligned actions with plain New buttons for scoped results', () => {
  const expected = [
    'areas', 'presentations', 'nouns', 'sequences', 'architecture', 'architecture-drill',
    'class-graph', 'class-graph-ai', 'endpoints', 'json-schemas', 'disk-layout', 'database',
    'flows', 'directories',
  ];
  for (const busy of [false, true]) {
    const html = renderNewAnalysisView(getProjectTabCounts({ hasDirectoryAnalysis: false }), busy);
    const choices = [...html.matchAll(/<li class="analysis-choice">([\s\S]*?)<\/li>/g)];
    const kinds = [];
    for (const [, choice] of choices) {
      const [, button, label] = requireValue(
        choice.match(/(<button\b[^>]*>)\s*([^<]+?)\s*<\/button>/),
      );
      const kind = requireValue(button.match(/data-new-analysis="([^"]+)"/))[1];
      assert.match(choice, /<h3>[^<]+<\/h3>\s*<button/);
      assert.ok(button.includes(`aria-describedby="choice-description-${kind}"`));
      assert.ok(choice.includes(`id="choice-description-${kind}"`));
      kinds.push(kind);
      assert.equal(/\bdisabled\b/.test(button), busy);
      const direct = ['endpoints', 'database', 'directories'].includes(kind);
      assert.equal(button.includes('aria-controls="new-analysis-dialog"'), !direct);
      const expectedLabel = direct ? (kind === 'directories' ? 'Run' : 'Discover') : 'New';
      assert.equal(label, expectedLabel);
    }
    assert.deepEqual(kinds, expected);
    assert.match(html, /Run directory analysis/);
    assert.match(html, /Discover endpoints/);
  }

  const existing = renderNewAnalysisView({
    nouns: 2, 'class-graph-ai': 1, directories: 1, endpoints: 1,
  }, false);
  assert.match(existing, /New noun analysis/);
  assert.match(existing, /data-new-analysis="class-graph-ai"[^>]*>\s*New\s*<\/button>/);
  for (const kind of ['endpoints', 'directories']) {
    const pattern = new RegExp(`data-new-analysis="${kind}"[^>]*>\\s*Rerun\\s*</button>`);
    const button = existing.match(pattern);
    assert.ok(button);
    assert.match(button[0], /aria-controls="new-analysis-dialog"/);
  }
});

// Every sidebar New must open a dialog, even for analyses without a prompt field.
test('New always opens a dialog for analyses that can save another result', () => {
  for (const kind of Object.keys(ANALYSIS_TYPES) as AnalysisKind[]) {
    const type = ANALYSIS_TYPES[kind];
    for (const busy of [false, true]) {
      const html = renderAnalysisSidebarHeading(kind, type.label, { busy });
      assert.doesNotMatch(renderAnalysisControls(kind, 'saved', { busy }), /data-new-analysis/);
      if (type.rerunTitle) {
        assert.doesNotMatch(html, /data-new-analysis/);
        continue;
      }

      const [, button] = requireValue(
        html.match(/(<button[^>]*data-new-analysis="[^"]+"[^>]*>)\s*New\s*<\/button>/),
      );
      assert.match(html, /<\/h2>\s*<button/);
      assert.ok(button.includes(`data-new-analysis="${kind}"`));
      assert.match(button, /aria-haspopup="dialog"/);
      assert.match(button, /aria-controls="new-analysis-dialog"/);
      assert.equal(/\bdisabled\b/.test(button), busy);
    }

    if (type.rerunTitle) continue;
    for (const count of [0, 1]) {
      const expected = type.field === 'directory' ? 'directory'
        : type.field ? 'prompt' : 'confirm';
      assert.equal(getNewAnalysisAction(type, kind, count), expected, kind);
      if (!type.shortAction)
        assert.equal(getNewAnalysisAction(type, 'new-analysis', count), expected, kind);
    }
  }
});

// A missing input field or custom message must never opt a new type into one-click jobs.
test('analysis types default to confirmation when New has no prompt', () => {
  const type = { label: 'Example', icon: 'file', description: 'Inspect files.', title: 'Example' };
  assert.equal(getNewAnalysisAction(type, 'new-analysis'), 'confirm');
  assert.equal(getNewAnalysisAction(type, 'database', 1), 'confirm');
});

// Each graph opens the same scope picker with no free-text prompt.
test('both class graph types default to the whole codebase and offer subdirectories', () => {
  for (const kind of ['class-graph', 'class-graph-ai'] as const) {
    const form = renderNewAnalysisFormContent(kind, 'Demo <&>');
    assert.match(form, /Demo &lt;&amp;&gt;/);
    assert.match(form, /value="all" checked [^>]*>\s*Entire codebase/);
    assert.match(form, /value="directory" [^>]*>\s*Specific directory/);
    assert.match(form, /<select[^>]+name="directory"[^>]+required[^>]+disabled/);
    assert.match(form, /Includes all subdirectories/);
    assert.doesNotMatch(form, /textarea|Open Class Graph|Enrich/);
    assert.ok(form.includes(`Create ${ANALYSIS_TYPES[kind].label}`));
  }
  const options = renderClassDirectoryOptions(['src', 'src/a<&"']);
  assert.match(options, /value="src\/a&lt;&amp;&quot;"/);
  assert.doesNotMatch(options, /src\/a</);
  assert.match(renderClassDirectoryOptions([]), /No subdirectories/);
});

// Existing bookmarks still resolve to the matching collection.
test('class diagram bookmarks keep the right graph type', () => {
  assert.equal(resolveProjectTab('classes', ''), 'class-graph');
  assert.equal(resolveProjectTab('classes', 'code-scan'), 'class-graph');
  assert.equal(resolveProjectTab('classes', 'saved'), 'class-graph-ai');
  assert.equal(resolveProjectTab('class-graph', ''), 'class-graph');
  assert.equal(resolveProjectTab('class-graph-ai', 'saved'), 'class-graph-ai');
});

// Explicit database discovery can run directly while sidebar creation requires confirmation.
test('Database describes how the separate result will be saved', () => {
  for (const count of [0, 1])
    assert.equal(getNewAnalysisAction(ANALYSIS_TYPES.database, 'new-analysis', count), 'run');

  const form = renderNewAnalysisFormContent('database', 'Demo <&>');
  assert.match(form, /Demo &lt;&amp;&gt;/);
  assert.match(form, /id="new-analysis-title">Discover databases<\/h2>/);
  assert.match(form, /whole project/);
  assert.match(form, /saved database analyses/);
  assert.doesNotMatch(form, /<textarea|replace|run again|undefined/);
  assert.match(form, /type="button"[^>]*data-close-new-analysis autofocus>\s*Cancel\s*</);
  assert.match(form, /type="submit" class="button primary">Start analysis</);
});

// Keep Code Scan and every saved view in the dropdown, ordered by their visible labels.
test('Saved lists Code Scan and analysis destinations in alphabetical order', () => {
  const options = renderSavedAnalysisLinks().matchAll(
    /<a\s+href="\/([a-z-]+)"[^>]*role="option"[^>]*aria-selected="false"/g,
  );
  const links = Array.from(options,
    // Compare the routes in display order.
    ([, tab]) => tab);
  assert.deepEqual(links, [
    'all', 'architecture', 'architecture-drill', 'areas', 'class-graph', 'class-graph-ai',
    'flows', 'code-scan',
    'database', 'directories', 'disk-layout', 'endpoints', 'json-schemas', 'nouns',
    'presentations', 'sequences',
  ]);
});

// Project menus use stable IDs and protect user-entered names when sorted or highlighted.
test('project choices sort by name without changing the default project', () => {
  const projects = [
    { id: 'first', name: 'Zebra' },
    { id: 'second', name: 'Alpha & <Beta>' },
  ];
  // Include query parameters used when navigating between demo snapshots.
  const links = renderProjectLinks(projects, (id) => `?project=${id}&mode=demo#/code-scan`);
  assert.equal(projects[0].id, 'first');
  assert.deepEqual(Array.from(links.matchAll(/data-project-id="([^"]+)"/g),
    // Verify that display order is independent of the project IDs.
    ([, id]) => id), ['second', 'first']);
  assert.match(links, /href="\?project=second&amp;mode=demo#\/code-scan"/);
  assert.match(links, /<span data-picker-label>Alpha &amp; &lt;Beta&gt;<\/span>/);
  assert.equal(renderPickerLabel(projects[1].name, 'be'),
    'Alpha &amp; &lt;<mark class="picker-match">Be</mark>ta&gt;');
});

// Cover later words, literal input, and the original label casing in highlights.
test('Project and Saved searches highlight prefixes at word starts', () => {
  assert.equal(
    renderPickerLabel('Code flows', 'F'),
    'Code <mark class="picker-match">f</mark>lows',
  );
  assert.equal(
    renderPickerLabel('Code flows', 'code fl'),
    '<mark class="picker-match">Code fl</mark>ows',
  );
  assert.equal(renderPickerLabel('Code flows', 'low'), null);
  assert.equal(renderPickerLabel('Code flows', 'f.*'), null);
  assert.equal(renderPickerLabel('Code flows', ''), 'Code flows');
  const highlightedPrefix = '<mark class="picker-match">Fi</mark>';
  assert.equal(
    renderPickerLabel('Find & Fix', 'fi'),
    `${highlightedPrefix}nd &amp; ${highlightedPrefix}x`,
  );
});

// Keep viewing a saved inventory independent from submitting a rerun.
test('saved inventories offer their project link and explicit rerun and cancel choices', () => {
  for (const [kind, name] of [
    ['endpoints', 'endpoint analysis'], ['directories', 'directory analysis'],
  ] as const) {
    const url = `/projects/demo/${kind}`;
    const form = renderNewAnalysisFormContent(kind, 'Demo', url);
    assert.ok(form.includes(`Run the ${name} again?`));
    assert.ok(form.includes(`href="${url}">View saved ${name}</a>`));
    assert.match(form, /type="button"[^>]*data-close-new-analysis autofocus>\s*No\s*</);
    assert.match(form, /type="submit"[^>]*>Yes, run again</);
    assert.doesNotMatch(form, /<textarea/);
    const fromResult = renderNewAnalysisFormContent(kind, 'Demo');
    assert.match(fromResult, /A new run will replace it when it finishes\./);
    assert.doesNotMatch(fromResult, /saved-analysis-link/);
  }
});

// Saved types and All appear only when their project has at least one result.
test('project tab counts follow saved results across creation and deletion', () => {
  const base = { 'code-scan': 0, 'new-analysis': 0 };
  const project = {
    tree: {}, job: { kind: 'nouns', status: 'running' }, hasDirectoryAnalysis: false,
    nounAnalyses: [] as { id: string }[], endpointAnalyses: [] as { id: string }[],
  };
  // Tab availability depends on the saved inventory's size, not the analysis payload.
  const counts = () =>
    getProjectTabCounts(project as unknown as Parameters<typeof getProjectTabCounts>[0]);
  assert.deepEqual(counts(), base);
  project.nounAnalyses = [{ id: 'first' }];
  assert.deepEqual(counts(), { ...base, nouns: 1, all: 1 });
  project.nounAnalyses.push({ id: 'second' });
  project.hasDirectoryAnalysis = true;
  project.endpointAnalyses = [{ id: 'old-inventory' }, { id: 'current-inventory' }];
  assert.deepEqual(counts(), {
    ...base, nouns: 2, endpoints: 1, directories: 1, all: 4,
  });
  project.nounAnalyses = [];
  assert.deepEqual(counts(), { ...base, endpoints: 1, directories: 1, all: 2 });
  project.hasDirectoryAnalysis = false;
  project.endpointAnalyses = [];
  assert.deepEqual(counts(), base);
});

// Keep each dialog's request format and let the analysis page open it on demand.
test('analysis forms retain their own request fields and scope rules', () => {
  const project = createViewProject();
  for (const [kind, renderView, field] of [
    ['architecture', renderArchitectureView, 'question'],
    ['architecture-drill', renderArchitectureDrillView, 'question'],
    ['areas', renderAreasView, 'scope'],
    ['flows', renderFlowsView, 'feature'],
    ['nouns', renderNounsView, 'scope'],
    ['sequences', renderSequencesView, 'question'],
    ['presentations', renderPresentationsView, 'topic'],
  ] as const) {
    const html = renderView(project, undefined, createViewOptions());
    assert.doesNotMatch(html, /<textarea|<form/);
    const [, sidebar] = requireValue(html.match(/<aside\b[^>]*>([\s\S]*?)<\/aside>/));
    assert.ok(sidebar.includes(`data-new-analysis="${kind}"`));

    const form = renderNewAnalysisFormContent(kind, project.name);
    assert.ok(form.includes(escapeHtml(project.name)));
    assert.match(form, /id="new-analysis-title">New /);
    const [input] = requireValue(form.match(/<textarea\b[^>]*><\/textarea>/));
    assert.ok(input.includes(`name="${field}"`));
    assert.match(input, /maxlength="4000"/);
    assert.match(input, /placeholder="[A-Z][^".!?]+\."/);
    const optional = field === 'scope' || kind === 'architecture' || kind === 'architecture-drill';
    assert.equal(/\brequired\b/.test(input), !optional);
    assert.equal(input.includes('aria-describedby="new-analysis-hint"'), optional);
    assert.equal(/Leave blank to (analyze|diagram) the whole project\./.test(form), optional);
  }
});

// Keep the project name at the root and the directory title below its path.
test('directory views retain titles, filtering, and expansion state', () => {
  const project = createViewProject();
  const options = createViewOptions();
  const root = renderDirectoriesView(project, project.tree, options);
  const childNode = project.tree.children[0];
  assert.ok(childNode?.type === 'directory');
  const child = renderDirectoriesView(project, childNode, options);
  assert.doesNotMatch(root, /Repository structure|\bDIRS\b/);
  assert.match(root, /<h2>Directories<\/h2>/);
  assert.doesNotMatch(root, /data-new-analysis/);
  assert.match(root, /<h2 class="directory-overview-title">Demo &lt;&amp;&gt;<\/h2>/);
  assert.doesNotMatch(root, /Directory overview|directory-breadcrumb|directory-bar/i);
  assert.doesNotMatch(root, /data-analysis-action="run"/);
  assert.doesNotMatch(child, /Directory overview|server/i);
  assert.match(child, /<\/nav>\s*<\/div>\s*<h2>Runtime source<\/h2>/);
  assert.match(root, /href="\/projects\/demo\/directories\/src"/);
  assert.match(root, /src<span class="slash">\/<\/span>/);
  const analyzedProject = { ...project, hasDirectoryAnalysis: true };
  const savedRoot = renderDirectoriesView(analyzedProject, project.tree, options);
  assert.doesNotMatch(savedRoot, /directory-bar/);
  assert.match(savedRoot, /<\/h2>\s*<div class="analysis-header-controls">/);
  const saved = renderDirectoriesView(analyzedProject, childNode, options);
  assert.doesNotMatch(saved, /data-new-analysis/);
  assert.match(saved, /data-analysis-action="rerun"/);
  const expanded = new Set<string>();
  const treeOptions = {
    expanded,
    query: 'Runtime',
    projectName: project.name,
    // Provide directory URLs independently of app.js state.
    directoryUrl: (path: string) => options.projectUrl('directories', path),
  };
  assert.match(renderDirectoryTree(project.tree, 'src', treeOptions), /aria-current="page"/);
  assert.deepEqual([...expanded], []);
  const noMatches = renderDirectoryTree(project.tree, '', { ...treeOptions, query: 'missing' });
  assert.match(renderDirectorySearchResults(noMatches), /No directories match/);
});

// Keep the path and analysis controls together above the selected folder's title.
test('the directory bar links each ancestor and marks the selected folder', () => {
  const project = createViewProject();
  project.hasDirectoryAnalysis = true;
  const src = project.tree.children[0];
  assert.ok(src?.type === 'directory');
  const folder: DirectoryNode = {
    type: 'directory', path: 'src/UI & UX/tabs', name: 'tabs', title: 'Tab controls',
    children: [], fileCount: 0,
  };
  src.children.push({
    type: 'directory', path: 'src/UI & UX', name: 'UI & UX', children: [folder], fileCount: 0,
  });

  const html = renderDirectoriesView(project, folder, createViewOptions());
  const bar = requireValue(
    html.match(/<div class="directory-bar">([\s\S]*?)<\/div>\s*<h2>Tab controls<\/h2>/),
  )[1];
  const trail = requireValue(
    bar.match(/<nav class="directory-breadcrumb"[^>]*>([\s\S]*?)<\/nav>/),
  )[1];
  assert.match(trail, /<a href="\/projects\/demo\/directories">\s*<svg/);
  const labels = trail.replace(/\s*<svg[\s\S]*?<\/svg>\s*/g, '');
  assert.deepEqual(labels.match(/<a [^>]+>[^<]*<\/a>/g), [
    '<a href="/projects/demo/directories">Demo &lt;&amp;&gt;</a>',
    '<a href="/projects/demo/directories/src">src</a>',
    '<a href="/projects/demo/directories/src/UI%20%26%20UX">UI &amp; UX</a>',
    '<a href="/projects/demo/directories/src/UI%20%26%20UX/tabs" aria-current="page">tabs</a>',
  ]);
  assert.doesNotMatch(bar, /<h2>/);
  assert.match(bar, /<\/nav>\s*<div class="analysis-header-controls">/);
  assert.match(bar, /aria-label="Analysis actions"/);
});

// Shared controls link directly to saved evidence and honor action availability.
test('shared controls escape saved citations and gate actions', () => {
  assert.match(renderSourceButton(REFERENCE), /data-path="src\/&lt;entry&gt;\.js"/);
  const disclosure = renderSourceDisclosure([REFERENCE, REFERENCE]);
  assert.equal((disclosure.match(/class="line-reference/g) || []).length, 1);
  assert.match(disclosure, /L2–4/);
  const saved = { ...REFERENCE, stale: true };
  for (const control of [renderSourceButton(saved), renderSourceDisclosure([saved])]) {
    assert.match(control, /data-citation-id="cit_123"/);
    assert.doesNotMatch(control, /data-source=/);
    assert.match(control, /Open saved excerpt \(source changed\)/);
  }
  const sameLine = renderSourceDisclosure([REFERENCE, { ...REFERENCE, citationId: 'other' }]);
  assert.equal((sameLine.match(/class="line-reference/g) || []).length, 2);
  const directoriesMenu = renderAnalysisMenu('directories', 'directories', { busy: false });
  assert.doesNotMatch(directoriesMenu, /data-analysis-action="(?:run|duplicate|modify|rename)"/);
  assert.match(directoriesMenu, /data-analysis-action="rerun"/);
  for (const kind of [
    'architecture', 'architecture-drill', 'class-graph', 'class-graph-ai', 'sequences',
    'areas', 'presentations',
    'nouns', 'json-schemas', 'disk-layout', 'database', 'flows',
  ]) {
    const menu = renderAnalysisMenu(kind, 'saved', { busy: false });
    const busyMenu = renderAnalysisMenu(kind, 'saved', { busy: true });
    assert.match(menu, /data-analysis-action="rename"[^>]*aria-controls="rename-analysis-dialog"/);
    assert.match(busyMenu, /data-analysis-action="rename"[^>]*\bdisabled\b/);
  }
  const classesMenu = renderAnalysisMenu('class-graph-ai', 'saved', { busy: false });
  assert.doesNotMatch(classesMenu, /data-analysis-action="(?:rerun|modify)"/);
});

// Every saved result offers read-only history, including while new changes are pending.
test('analysis prompt history expands the original and collapses the newest-first list', () => {
  const original = 'Trace **jobs**\r\n  <queue> & workers.';
  const escapedOriginal = 'Trace **jobs**&#13;\n  &lt;queue&gt; &amp; workers.';
  const REQUEST_FIELDS: Partial<Record<string, keyof AnalysisMetadata>> = {
    areas: 'requestedScope', nouns: 'requestedScope', presentations: 'requestedTopic',
    architecture: 'requestedQuestion', sequences: 'requestedQuestion', flows: 'requestedFeature',
    'disk-layout': 'requestedQuestion', 'architecture-drill': 'requestedQuestion',
  };
  for (const kind of Object.keys(ANALYSIS_TYPES)) {
    const menu = renderAnalysisMenu(kind, 'selected', { busy: true });
    assert.match(menu, /<summary[^>]*class="overflow-trigger"[^>]*aria-label="Analysis actions"/);
    if (kind === 'class-graph') {
      assert.doesNotMatch(menu, /data-analysis-action="prompts"/);
      continue;
    }
    const button = requireValue(
      menu.match(/<button\s+[^>]*data-analysis-action="prompts"[^>]*>/),
    )[0];
    assert.doesNotMatch(button, /disabled/);
    assert.match(button, /aria-controls="analysis-prompts-dialog"/);
    const field = REQUEST_FIELDS[kind];
    const analysis: AnalysisMetadata = {
      ...(field ? { [field]: original } : { builtInPrompt: original }),
      modificationPrompts: ['Explain <scope>.', 'Use fewer words.'],
    };
    const history = renderAnalysisPrompts(kind, analysis);
    const originalLabel = field ? 'Original prompt' : 'Original prompt (built-in)';
    const sections = [...history.matchAll(/<details([^>]*)>([\s\S]*?)<\/details>/g)];
    assert.equal(sections.length, 2);
    const [[, originalAttributes, originalSection], [, modificationAttributes, modifications]] =
      sections;
    assert.match(originalAttributes, /\bopen\b/);
    assert.ok(originalSection.includes(`>${originalLabel}</summary>`));
    assert.ok(originalSection.includes(`>${escapedOriginal}</blockquote>`));
    assert.match(originalSection, /data-copy-prompt>\s*Copy prompt\s*<\/button>/);
    assert.match(originalSection, /role="status"/);
    assert.doesNotMatch(modificationAttributes, /\bopen\b/);
    assert.match(modifications, /<summary[^>]*>\s*Modifications <span>\(2\)<\/span>\s*<\/summary>/);
    assert.match(modifications, /<ol class="prompt-modification-list" reversed>/);
    const entries = [...modifications.matchAll(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/g)];
    assert.equal((modifications.match(/data-copy-prompt>/g) || []).length, 2);
    assert.deepEqual(
      entries.map(
        // Read the quoted text in the order it will appear after expansion.
        ([, text]) => text,
      ),
      ['Use fewer words.', 'Explain &lt;scope&gt;.'],
    );
    assert.deepEqual(analysis.modificationPrompts, ['Explain <scope>.', 'Use fewer words.']);
  }
  const legacyAnalysis = {
    title: 'Generated title', modificationPrompts: ['Clarify the return value.'],
  };
  const legacy = renderAnalysisPrompts('flows', legacyAnalysis);
  assert.match(legacy, /original prompt is unavailable/);
  assert.doesNotMatch(legacy, /Generated title/);
  assert.match(legacy, /Clarify the return value/);
  const unscoped = renderAnalysisPrompts('areas', { requestedScope: null });
  assert.match(unscoped, /whole-project default/);
  assert.equal((unscoped.match(/<details\b/g) || []).length, 1);
  assert.doesNotMatch(unscoped, /<blockquote|data-copy-prompt/);
  const demo = renderAnalysisPrompts('flows', { requestedFeature: original }, true);
  assert.match(demo, /private to the local project/);
  assert.doesNotMatch(demo, /data-copy-prompt/);
});

// Preserve continuous step numbering and caller-owned expansion preferences.
test('flow templates default to collapsed steps and preserve explicit expansion state', () => {
  const project = createViewProject();
  const step: Flow['phases'][number]['steps'][number] = {
    id: 'first',
    name: 'main()',
    className: null,
    title: 'Begin',
    description: 'Read **source**.',
    source: REFERENCE,
    calls: [],
    tables: ['jobs'], depth: 0, effect: null,
  };
  const flow: Flow = {
    id: 'flow',
    sourceComparison: { available: false, analyzedAt: null },
    title: 'Walkthrough',
    description: 'Description.',
    precondition: 'Start.',
    insight: 'Direct call.',
    outcome: 'Done.',
    branches: [],
    phases: [
      { title: 'First', route: 'start', transition: null, steps: [step] },
      {
        title: 'Second', route: 'finish', transition: null,
        steps: [{ ...step, id: 'last', relatedFlow: 'a/b c' }],
      },
    ],
  };
  const legacyFlow = { ...flow, id: 'legacy', subtitle: 'Obsolete subtitle' };
  project.flows = [
    flow,
    { ...legacyFlow, tag: 'Source-linked walkthrough' },
    { ...flow, id: 'tagged', tag: 'Startup <trace>' },
  ];
  const options = createViewOptions();
  options.detailState.set('flow:first', true);
  const html = renderFlowsView(project, flow, options);
  assert.match(html, /<h2>Code flows<\/h2>\s*<button[^>]*data-new-analysis="flows"/);
  const savedCount = html.indexOf('3 SAVED');
  const firstEntry = html.indexOf('class="flow-option active"');
  assert.ok(savedCount >= 0 && savedCount < firstEntry);
  assert.doesNotMatch(html, /source-linked walkthrough|Obsolete subtitle/i);
  assert.match(html, /<span>Startup &lt;trace&gt;<\/span>/);

  assert.match(html, /class="step-number">01<\/span>/);
  assert.match(html, /class="step-number">02<\/span>/);
  assert.match(html, /<span class="function-name">main\(\)<\/span>/);
  assert.doesNotMatch(html, /class="step-class-name"/);
  const firstStep = requireValue(html.match(/<details[^>]*data-detail="flow:first"[^>]*>/))[0];
  const lastStep = requireValue(html.match(/<details[^>]*data-detail="flow:last"[^>]*>/))[0];
  assert.match(firstStep, /\bopen\b/);
  assert.doesNotMatch(lastStep, /\bopen\b/);
  assert.match(html, /id="toggle-details"[^>]*>\s*Expand details\s*<\/button>/);
  assert.match(html, /href="\/projects\/demo\/flows\/a\/b%20c"/);
  assert.deepEqual([...options.detailState], [['flow:first', true]]);

  const allExpandedState = new Map<string, boolean>([
    ['flow:first', true],
    ['flow:last', true],
  ]);
  const expandedHtml = renderFlowsView(project, flow, { ...options, detailState: allExpandedState });
  assert.match(expandedHtml, /id="toggle-details"[^>]*>\s*Collapse details\s*<\/button>/);

  const legacyStep = { ...step, id: 'legacy-step', name: 'legacyFn' };
  Reflect.deleteProperty(legacyStep, 'className');
  const classFlow: Flow = {
    ...flow,
    phases: [
      {
        title: 'Methods',
        route: 'internal',
        transition: null,
        steps: [
          { ...step, id: 'method', name: 'view', className: 'ProjectStore' },
          { ...step, id: 'dotted', name: 'ProjectStore.load', className: 'ProjectStore' },
          { ...step, id: 'scoped', name: 'Cache<Item>::get', className: 'Cache<Item>' },
          { ...step, id: 'standalone', name: 'helper', className: null },
          legacyStep,
        ],
      },
    ],
  };
  const classHtml = renderFlowsView({ ...project, flows: [classFlow] }, classFlow, options);
  assert.match(
    classHtml,
    /<span class="function-name"><span class="step-class-name">ProjectStore\.<\/span>view<\/span>/,
  );
  assert.match(
    classHtml,
    /<span class="function-name"><span class="step-class-name">ProjectStore\.<\/span>load<\/span>/,
  );
  assert.match(
    classHtml,
    /<span class="function-name"><span class="step-class-name">Cache&lt;Item&gt;\.<\/span>get<\/span>/,
  );
  assert.match(classHtml, /<span class="function-name">helper<\/span>/);
  assert.match(classHtml, /<span class="function-name">legacyFn<\/span>/);
});

// Keep sequence disclosures in reading order and match the opening and closing callouts.
test('sequence sections share a disclosure, with only the diagram open by default', () => {
  const project = createViewProject();
  const analysis: Sequence = {
    id: 'sequence',
    sourceComparison: { available: false, analyzedAt: null },
    title: 'Process job',
    description: 'Run queued work.',
    precondition: 'A job is queued.',
    outcome: 'The job **finishes**.',
    sources: [{ ...REFERENCE, citationId: 'cit_overall' }],
    participants: [{
      id: 'worker', name: 'Worker', description: 'Processes jobs.', sources: [REFERENCE],
    }],
    messages: [
      {
        from: 'worker', to: 'worker', kind: 'call', label: 'Process',
        description: 'Runs the job.', condition: null, inferred: false, sources: [REFERENCE],
      },
      {
        from: 'worker', to: 'worker', kind: 'call', label: 'Retry',
        description: 'Retries the job.', condition: 'Attempts < 3 & work remains', inferred: false,
        sources: [REFERENCE],
      },
    ],
    notes: ['The worker retries on failure.'],
  };
  project.sequences = [analysis];
  const options = createViewOptions();
  const html = renderSequencesView(project, analysis, options);
  assert.match(html, /class="eyebrow">\s*SEQUENCE DIAGRAMS\s*<span>\/<\/span>\s*01/);
  const sections = [...html.matchAll(
    /class="analysis-disclosure sequence-section"\s+data-sequence-section="(\w+)"([^>]*)>/g,
  )];
  const sectionStates = sections.map(
    // Read the initial expansion state for each section in document order.
    ([, id, attributes]) => [id, attributes.trim()],
  );
  assert.deepEqual(sectionStates, [
    ['diagram', 'open'], ['participants', ''], ['messages', ''], ['sources', ''], ['notes', ''],
  ]);
  const timeline = html.slice(sections[2].index, sections[3].index);
  assert.match(timeline, /Events timeline · 2\s*<\/summary>/);
  const eventSummaries = [...timeline.matchAll(
    /<details class="edge-row" id="sequence-message-\d+">\s*<summary>([\s\S]*?)<\/summary>/g,
  )];
  const [[, processSummary], [, retrySummary]] = eventSummaries;
  assert.doesNotMatch(processSummary, /sequence-branch/);
  assert.match(retrySummary, /<strong>Retry<\/strong>\s*<span class="sequence-branch">/);
  assert.ok(retrySummary.includes('[Attempts &lt; 3 &amp; work remains]'));
  assert.equal(timeline.match(/class="sequence-branch"/g)?.length, 1);
  const sourceSection = html.slice(sections[3].index, sections[4].index);
  assert.match(sourceSection, /Relevant source code\s*<\/summary>/);
  assert.match(sourceSection, /<ul class="source-list">/);
  assert.match(sourceSection, /data-citation-id="cit_overall"/);
  assert.doesNotMatch(sourceSection, /source-disclosure/);
  assert.equal((html.match(/data-citation-id="cit_overall"/g) || []).length, 1);
  assert.match(html, /<div class="precondition">\s*<span>STARTS WITH<\/span>/);
  assert.match(
    html.slice(requireValue(sections.at(-1)).index),
    /<div class="precondition">\s*<span>OUTCOME<\/span>\s*<p>The job <strong>finishes<\/strong>/,
  );

  options.sectionStates = new Map([['diagram', false], ['notes', true]]);
  const refreshed = renderSequencesView(project, analysis, options);
  assert.match(refreshed, /data-sequence-section="diagram"\s*>/);
  assert.match(refreshed, /data-sequence-section="notes"\s+open\s*>/);
});

// Detail renderers keep safe inline formatting and readable participant endpoints.
test('noun and sequence dialogs render escaped model text and source-linked details', () => {
  const noun = {
    id: 'job',
    name: 'Job',
    description: 'Tracks **work** <script>',
    responsibilities: ['Save `status` & state.'],
    sources: [REFERENCE],
  };
  const nounHtml = renderNounDetails(noun);
  assert.match(nounHtml, /<strong>work<\/strong> &lt;script&gt;/);
  assert.match(nounHtml, /Save <code class="inline-code">status<\/code> &amp; state\./);
  const analysis: Sequence = {
    id: 'saved', title: 'Write state', description: '', precondition: '', outcome: '',
    notes: [], sources: [], messages: [],
    sourceComparison: { available: false, analyzedAt: null },
    participants: [
      { id: 'a', name: 'Caller <&>', description: '', sources: [] },
      { id: 'b', name: 'Storage', description: '', sources: [] },
    ],
  };
  const message: Sequence['messages'][number] = {
    kind: 'call', label: 'Write', inferred: false,
    from: 'a',
    to: 'b',
    condition: 'Has <work>',
    description: 'Writes `status`.',
    sources: [REFERENCE],
  };
  const html = renderSequenceDetails(analysis, message);
  assert.match(html, /Caller &lt;&amp;&gt; → Storage/);
  assert.match(html, /When: Has &lt;work&gt;/);
  assert.match(renderSequenceDetails(analysis, undefined, noun), /Tracks <strong>work<\/strong>/);
});

// Diagrams keep the identifiers and connection attributes used by app.js event handlers.
test('architecture templates retain graph controls, related components, and empty states', () => {
  const project = createViewProject();
  const graph: Architecture = {
    id: 'overview',
    sourceComparison: { available: false, analyzedAt: null },
    title: 'System',
    description: 'Summary.',
    scope: 'All source.',
    notes: [],
    nodes: [
      { id: 'a', title: 'Caller <Core>', kind: 'module', description: 'Starts.', sources: [] },
      { id: 'b', title: 'Store', kind: 'module', description: 'Saves.', sources: [REFERENCE] },
    ],
    edges: [
      { from: 'b', to: 'a', label: 'Returns', inferred: false, kind: 'data', sources: [] },
      {
        from: 'a', to: 'b', label: 'Save', description: 'Calls `save()` with <data>.',
        inferred: true, kind: 'uses', sources: [REFERENCE],
      },
    ],
  };
  project.architectures = [graph];
  const html = renderArchitectureView(project, graph, createViewOptions());
  assert.match(html, /id="graph-node-a"/);
  assert.match(html, /id="graph-edge-0"[^>]*marker-end="url\(#graph-arrow\)"/);
  assert.match(html, /id="graph-edge-1"/);
  assert.match(html, /marker-end="url\(#graph-arrow-inferred\)"/);
  assert.match(
    html,
    /data-architecture-edge\s+data-edge="1"[^>]*aria-controls="architecture-connection-dialog"/,
  );
  assert.match(html, /aria-label="Caller &lt;Core&gt; to Store, Save\. View connection details\."/);
  assert.match(html, /id="graph-edge-hit-1"/);
  assert.doesNotMatch(html, /id="graph-edge-hit-0"/);

  const details = renderArchitectureConnectionDetails(graph.edges[1]);
  assert.match(details, /Calls <code class="inline-code">save\(\)<\/code> with &lt;data&gt;\./);
  assert.match(details, /class="effect external">Inferred/);
  assert.match(details, /class="analysis-disclosure source-disclosure"/);
  assert.equal(renderArchitectureConnectionDetails(graph.edges[0]), '');
  assert.equal(renderArchitectureConnectionDetails({ ...graph.edges[0], description: null }), '');
  assert.equal(renderArchitectureConnectionDetails({ ...graph.edges[0], description: '  ' }), '');

  const nodeDetails = renderNodeDetails(graph, graph.nodes[1]);
  assert.match(nodeDetails, /<h3>Sources<\/h3>\s*<ul class="source-list">/);
  assert.match(nodeDetails, /data-citation-id="cit_123"/);
  assert.match(nodeDetails, /L2–4/);
  assert.doesNotMatch(nodeDetails, /<details|<summary|aria-expanded|source-disclosure/);
  assert.match(nodeDetails, /data-node="a"/);
  assert.doesNotMatch(renderNodeDetails(graph, graph.nodes[0]), /Sources|source-list/);

  assert.match(
    renderArchitectureView(project, { ...graph, nodes: [], edges: [] }, createViewOptions()),
    /No components in this diagram/,
  );
  assert.match(
    renderAllAnalysesView(createViewProject(), createViewOptions().projectUrl),
    /No saved analyses yet/,
  );
});

// Keep the help sample's marker direction and line style consistent with its UML type.
test('class relationship help renders A and B with each UML connector and explanation', () => {
  for (const [kind, side, marker, meaning] of [
    ['composition', 'start', 'diamond', 'owns Class B'],
    ['association', 'end', 'arrow', 'keeps a reference to Class B'],
    ['dependency', 'end', 'arrow', 'relies on Class B'],
    ['inheritance', 'end', 'triangle', 'more specific kind of Class B'],
  ]) {
    const html = renderClassRelationshipHelp(kind);
    assert.match(html, /<span>Class A<\/span>[\s\S]*<span>Class B<\/span>/);
    assert.ok(html.includes(`id="class-help-${marker}"`));
    assert.ok(html.includes(`marker-${side}="url(#class-help-${marker})"`));
    assert.ok(html.includes(meaning));
    assert.equal(html.includes('class-dependency-edge'), kind === 'dependency');
  }
  assert.equal(renderClassRelationshipHelp('__proto__'), '');
});

// Keep graph arrows interactive with wide hit targets and a modal showing their description.
test('class diagram arrows link to the connection modal with descriptions and remove actions', () => {
  const project = createViewProject();
  const analysis: ClassAnalysis = {
    id: 'classes', title: 'Classes', description: '', scope: 'All source.',
    sourceComparison: { available: false, analyzedAt: null },
    classes: [
      { id: 'app', name: 'App <Core>', description: 'Entrypoint.', sources: [REFERENCE] },
      { id: 'store', name: 'Store', description: 'Persistence.', sources: [REFERENCE] },
    ],
    relationships: [
      {
        id: 'rel-1',
        from: 'app',
        to: 'store',
        kind: 'dependency',
        description: 'Calls `save()` to persist changes.',
        sources: [REFERENCE],
      },
      {
        id: 'rel-2',
        from: 'store',
        to: 'app',
        kind: 'composition',
        description: 'Owns callbacks.',
        sources: [],
      },
    ],
    diagram: { expandedClassIds: ['app', 'store'], hiddenClassIds: [], hiddenRelationshipIds: [] },
  };
  project.classAnalyses = [analysis];
  const graph = getClassDiagram(analysis);
  const viewHtml = renderClassesView(project, analysis, graph, false, {
    ...createViewOptions(), kind: 'class-graph-ai',
  });

  assert.doesNotMatch(viewHtml, /class="graph-connections"/);
  assert.doesNotMatch(viewHtml, /<svg[^>]*class="graph-edges class-lines"[^>]*aria-hidden="true"/);
  assert.match(
    viewHtml,
    new RegExp(
      'class="class-graph-edge"[^>]*href="#class-connection-dialog"[^>]*' +
      'data-class-edge="rel-1"[^>]*data-edge="0"[^>]*aria-controls="class-connection-dialog"' +
      '[^>]*aria-label="App &lt;Core&gt; to Store, Dependency\\. View connection details\\."',
    ),
  );
  assert.match(viewHtml, /<title>App &lt;Core&gt; → Store · Dependency<\/title>/);
  assert.match(viewHtml, /<path id="graph-edge-hit-0" class="class-graph-edge-hit" \/>/);
  assert.match(
    viewHtml,
    /id="graph-edge-0"[^>]*class="class-graph-edge-line class-dependency-edge"[^>]*marker-end="url\(#class-arrow\)"/,
  );
  assert.match(
    viewHtml,
    /id="graph-edge-1"[^>]*class="class-graph-edge-line"[^>]*marker-start="url\(#class-diamond\)"/,
  );

  const title = renderClassConnectionTitle(
    analysis.classes[0].name, analysis.classes[1].name, analysis.relationships[0].kind,
  );
  assert.match(
    title, /<span>App &lt;Core&gt;<\/span>\s*<button[\s\S]*<\/button>\s*<span>Store<\/span>/,
  );
  assert.match(title, /data-class-relationship="dependency"/);
  assert.match(title, /aria-controls="class-relationship-dialog"/);
  assert.match(title, /aria-label="Explain dependency"/);
  assert.doesNotMatch(title, /data-class-edge/);
  assert.match(title, /id="class-connection-arrow"/);
  assert.match(title, /marker-end="url\(#class-connection-arrow\)"/);
  const association = renderClassConnectionTitle(
    'ProjectStore', 'ProjectAnalysisStore', 'association', true,
  );
  assert.match(association, /Project<wbr>Store[\s\S]*Project<wbr>Analysis<wbr>Store/);
  assert.match(association, /data-class-relationship="association"/);
  assert.match(association, /aria-label="Explain association"/);
  assert.match(association, /title="Association"[^>]*>\s*<svg/);
  assert.doesNotMatch(association, /data-class-edge|>\s*Association\s*</);
  const composition = renderClassConnectionTitle('Store', 'App', 'composition');
  assert.match(composition, /marker-start="url\(#class-connection-diamond\)"/);

  const details = renderClassConnectionDetails(analysis.relationships[0]);
  assert.doesNotMatch(details, /data-class-relationship/);
  assert.match(
    details,
    /id="class-connection-description"[^>]*>\s*Calls <code class="inline-code">save\(\)<\/code> to persist changes\./,
  );
  assert.match(details, /<ul class="source-list">/);

  const withoutSources = renderClassConnectionDetails(analysis.relationships[1]);
  assert.doesNotMatch(withoutSources, /class-detail-sources/);
  assert.match(withoutSources, /Owns callbacks\./);

  const actions = renderClassConnectionActions(analysis.relationships[0], false);
  assert.match(
    actions,
    /data-class-action="remove-relationship"[^>]*data-class-target="rel-1"[^>]*>Remove connection<\/button>/,
  );
  assert.match(renderClassConnectionActions(analysis.relationships[0], true), /\sdisabled\b/);
});

// Match literal substrings of names or directories, even for duplicate class names.
test('class catalog search matches names and directories without using filenames', () => {
  const entries = [
    ['api', 'PaymentService', 'src/Checkout/API/service.ts'],
    ['worker', 'PaymentService', 'src/jobs/worker.ts'],
    ['model', 'Order', 'src/Checkout/Models/record.ts'],
    ['root', 'Item', 'checkout.ts'],
  ].map(
    // Use different source paths so searches can isolate either copy of PaymentService.
    ([id, name, path]) => ({
      id, name, description: 'Description only', sources: [{ ...REFERENCE, path }],
    }),
  );
  const search = createClassCatalogSearch(entries);
  assert.deepEqual([...search('  yMeNtSeR  ')], ['api', 'worker']);
  assert.deepEqual([...search('ECKou')], ['api', 'model']);
  assert.deepEqual([...search('out/mOd')], ['model']);
  assert.deepEqual([...search('jobs')], ['worker']);
  assert.deepEqual([...search('tem')], ['root']);
  for (const term of ['record', 'checkout.ts', '.ts', 'description', '.*'])
    assert.equal(search(term).size, 0);
  assert.deepEqual([...search('  ')], ['api', 'worker', 'model', 'root']);
  assert.equal(formatClassCatalogCount(4, 2), '2 of 4 classes');
  assert.equal(formatClassCatalogCount(4, 0), '0 of 4 classes');
  assert.equal(formatClassCatalogCount(1), '1 class');
});

// Catalog highlights and detail badges count the same neighbors, regardless of diagram edits.
test('class catalog and details count distinct incoming and outgoing classes by ID', () => {
  const classes = ['client', 'service', 'store', 'peer', 'isolated'].map(
    // Two declarations share a name but have different connections.
    (id) => ({ id, name: id === 'isolated' ? 'store' : id, description: '', sources: [] }),
  );
  const links = [
    ['client', 'service', 'dependency'],
    ['service', 'store', 'association'],
    ['service', 'store', 'dependency'],
    ['peer', 'service', 'association'],
    ['service', 'peer', 'dependency'],
    ['service', 'service', 'dependency'],
  ] as const;
  const analysis: ClassAnalysis = {
    id: 'catalog', title: 'Classes', description: '', scope: '', classes,
    sourceComparison: { available: false, analyzedAt: null },
    relationships: links.map(
      // Include a hidden relationship, parallel types, a reverse link and a self-reference.
      ([from, to, kind], index) => ({
        id: String(index), from, to, kind, description: '', sources: [],
      }),
    ),
    diagram: {
      expandedClassIds: ['client', 'service'],
      hiddenClassIds: ['peer'], hiddenRelationshipIds: ['0'],
    },
  };
  const connections = getClassCatalogConnections(analysis);

  assert.deepEqual(connections.get('service'), {
    incoming: new Set(['client', 'peer']), outgoing: new Set(['store', 'peer']),
  });
  assert.deepEqual(connections.get('client'), {
    incoming: new Set(), outgoing: new Set(['service']),
  });
  assert.deepEqual(connections.get('store'), {
    incoming: new Set(['service']), outgoing: new Set(),
  });
  assert.deepEqual(connections.get('isolated'), { incoming: new Set(), outgoing: new Set() });

  // Multiple relationships and a self-reference still have individual detail rows.
  const graph = getClassDiagram(analysis);
  const service = renderClassDetails(analysis, classes[1], graph, false);
  assert.match(service, /<h3 class="class-detail-column-heading">From 2<\/h3>/);
  assert.match(service, /<h3 class="class-detail-column-heading">To 2<\/h3>/);
  assert.equal(service.match(/data-class-connection-details=/g)?.length, links.length);

  const isolated = renderClassDetails(analysis, classes[4], graph, false);
  assert.match(isolated, /<h3 class="class-detail-column-heading">From 0<\/h3>/);
  assert.match(isolated, /<h3 class="class-detail-column-heading">To 0<\/h3>/);
  assert.match(isolated, /No incoming connections\./);
  assert.match(isolated, /No outgoing connections\./);
});

// Keep the inspected class separate from its neighbors and their individual controls.
test('class details show the current class with incoming and outgoing UML connections', () => {
  const classes = ['App', 'Store', 'Service'].map(
    // Supply three related declarations for the connection rows.
    (name) => ({ id: name.toLowerCase(), name, description: name, sources: [] }),
  );
  const relationships = [
    ['owns', 'app', 'service', 'composition'],
    ['keeps', 'app', 'store', 'association'],
    ['uses', 'store', 'app', 'dependency'],
  ] as const;
  const connections = relationships.map(
    // Include reciprocal relationships with distinct evidence controls.
    ([id, from, to, kind]) => ({ id, from, to, kind, description: id, sources: [REFERENCE] }),
  );
  const analysis: ClassAnalysis = {
    id: 'classes', title: 'Classes', description: '', scope: '',
    sourceComparison: { available: false, analyzedAt: null },
    classes, relationships: connections,
    diagram: { expandedClassIds: ['app', 'store'], hiddenClassIds: [], hiddenRelationshipIds: [] },
  };
  const graph = getClassDiagram(analysis);
  const html = renderClassDetails(analysis, classes[0], graph, false, {
    kind: 'class-graph', expanded: new Set(['uses']),
  });

  assert.doesNotMatch(html, /data-class-edge/);
  assert.doesNotMatch(html, /name="class-connection-direction"/);
  assert.match(html, /id="class-detail-diamond"/);
  assert.match(html, /id="class-connections-from"[\s\S]*id="class-connections-to"/);
  const [current, incoming, outgoing] = html.split(/id="class-connections-(?:from|to)"/);

  assert.match(current, /<article class="class-detail-current">/);
  assert.match(current, /<h2 id="class-details-title">App<\/h2>/);
  assert.match(current, /aria-label="Unpin App"[^>]*>Unpin<\/button>/);
  assert.doesNotMatch(current, /data-class-details-back|data-class-code-scan/);

  // From rows place pin and class name on the left with the UML arrow on the right.
  assert.match(incoming, /<h3 class="class-detail-column-heading">From 1<\/h3>/);
  assert.doesNotMatch(html, /class-detail-connection-toggle|class-detail-connection-kind/);
  assert.match(
    incoming,
    new RegExp(
      'data-class-connection-details="uses"[^>]*aria-expanded="true"[\\s\\S]*' +
      'aria-pressed="true"[^>]*>Pinned<\\/button>[\\s\\S]*' +
      'data-class-id="store"[^>]*aria-label="From Store"[\\s\\S]*' +
      'data-class-relationship="dependency"[\\s\\S]*' +
      'class-dependency-edge[\\s\\S]*url\\(#class-detail-arrow\\)',
    ),
  );
  assert.doesNotMatch(incoming, /id="class-connection-details-uses"[^>]*\shidden/);
  assert.match(incoming, /<ul class="source-list">/);
  assert.match(incoming, /data-class-action="remove-class"[^>]*data-class-target="store"/);

  // To rows place the UML arrow on the left followed by the class name and pin.
  assert.match(outgoing, /<h3 class="class-detail-column-heading">To 2<\/h3>/);
  assert.match(
    outgoing,
    new RegExp(
      'data-class-connection-details="owns"[^>]*aria-expanded="false"[\\s\\S]*' +
      'data-class-relationship="composition"[\\s\\S]*' +
      'marker-start="url\\(#class-detail-diamond\\)"[\\s\\S]*' +
      'data-class-id="service"[^>]*aria-label="To Service"[\\s\\S]*' +
      'data-class-action="pin"[^>]*data-class-target="service"[\\s\\S]*' +
      'aria-pressed="false"[^>]*>Pin<\\/button>',
    ),
  );
  assert.match(outgoing, /data-class-relationship="association"[\s\S]*url\(#class-detail-arrow\)/);
  assert.match(outgoing, /data-class-connection-details="keeps"[^>]*aria-expanded="false"/);
  assert.match(outgoing, /id="class-connection-details-keeps"[^>]*\shidden/);
  assert.doesNotMatch(html, /class="icon "[^>]*>\s*<path d="M5 12h14/);

  // AI arrows distinguish both directions and can inspect a class that isn't pinned.
  const ai = renderClassDetails(analysis, classes[0], graph, false, { kind: 'class-graph-ai' });
  assert.doesNotMatch(ai, /data-class-relationship=|aria-controls="class-relationship-dialog"/);
  assert.equal(ai.match(/aria-controls="class-connection-dialog"/g)?.length, connections.length);
  assert.match(ai, /data-class-edge="uses"[^>]*aria-label="View connection from Store /);
  assert.match(ai, /data-class-edge="keeps"[^>]*aria-label="View connection to Store /);
  assert.match(ai, /data-class-edge="owns"[^>]*aria-label="View connection to Service /);

  const incomingOnly = { ...analysis, relationships: connections.slice(-1) };
  const incomingView = renderClassDetails(incomingOnly, classes[0], graph, false);
  assert.match(incomingView, /<h3 class="class-detail-column-heading">From 1<\/h3>/);
  assert.match(incomingView, /<h3 class="class-detail-column-heading">To 0<\/h3>/);
  assert.match(incomingView, /No outgoing connections\./);

  const sourced = {
    ...classes[2], name: 'JobService<T>', description: 'Runs `jobs`.', sources: [REFERENCE],
  };
  const [summary] = renderClassDetails(analysis, sourced, graph, false).split('</article>');
  assert.match(summary, /<h2 id="class-details-title">Job<wbr>Service&lt;T&gt;<\/h2>/);
  assert.match(summary, /aria-label="Pin JobService&lt;T&gt;"/);
  assert.match(summary, /data-class-action="pin"[^>]*data-class-target="service"/);
  assert.match(summary, /Runs <code class="inline-code">jobs<\/code>/);
  assert.match(summary, /data-citation-id="cit_123"/);
  assert.match(
    summary,
    /data-class-code-scan="service"[^>]*aria-controls="class-code-scan-dialog"[\s\S]*Code Scan/,
  );

  assert.equal(renderClassDetailsTrail([], 'App'), '');
  const trail = renderClassDetailsTrail([
    { id: 'app', name: 'App', connection: { kind: 'composition', reversed: false } },
    { id: 'store', name: 'Store', connection: { kind: 'dependency', reversed: true } },
  ], sourced.name);
  assert.match(trail, /data-class-details-back[\s\S]*Back/);
  assert.match(trail, /aria-current="location">\s*Job<wbr>Service&lt;T&gt;\s*<\/li>/);
  assert.match(trail, /id="class-trail-diamond"/);
  assert.match(
    trail,
    new RegExp(
      'data-class-trail-index="0"[^>]*>App<\\/button>[\\s\\S]*' +
      'data-class-relationship="composition"[\\s\\S]*d="M2 8H36"[\\s\\S]*' +
      'marker-start="url\\(#class-trail-diamond\\)"[\\s\\S]*' +
      'data-class-trail-index="1"[^>]*>Store<\\/button>[\\s\\S]*' +
      'data-class-relationship="dependency"[\\s\\S]*d="M36 8H2"[\\s\\S]*' +
      'class="class-dependency-edge"[\\s\\S]*marker-end="url\\(#class-trail-arrow\\)"',
    ),
  );
});

// Reuse scanned file symbols to focus the class Code Scan modal on the class and its methods.
test('class Code Scan locates the matching declaration and renders its starting line and methods', () => {
  const entry: ClassAnalysis['classes'][number] = {
    id: 'store',
    name: 'ProjectStore',
    description: 'Persists projects.',
    sources: [
      { citationId: 'c1', path: 'src/storage.mts', line: 20, symbol: 'ProjectStore' },
      { citationId: 'c2', path: 'src/server.mts', line: 5, symbol: 'ProjectStore' },
    ],
  };
  const symbols = [
    {
      name: 'Helper', kind: 'class' as const, line: 2, endLine: 10, children: [],
    },
    {
      name: 'ProjectStore',
      kind: 'class' as const,
      line: 20,
      endLine: 45,
      children: [
        { name: 'constructor', kind: 'function' as const, line: 22, endLine: 26, children: [] },
        { name: 'view', kind: 'function' as const, line: 28, endLine: 44, children: [] },
      ],
    },
  ];

  assert.deepEqual(
    findClassSymbols(entry, 'src/storage.mts', symbols).map(
      // Check that only the matching class declaration is selected.
      (symbol) => symbol.name,
    ),
    ['ProjectStore'],
  );

  const html = renderClassCodeScan(entry, [
    {
      path: 'src/storage.mts',
      scan: { language: 'TypeScript', lines: 50, nonBlankLines: 42, symbols, status: 'complete' },
    },
    {
      path: 'src/server.mts',
      scan: { language: 'TypeScript', lines: 20, nonBlankLines: 18, symbols: [], status: 'complete' },
    },
  ]);

  assert.match(html, /data-source="src\/storage\.mts"[^>]*data-line="20"/);
  assert.match(html, /TypeScript · L20–L45 · 26 lines/);
  assert.match(html, /<strong>2 methods<\/strong>/);
  assert.match(html, /<code>ProjectStore<\/code><span class="scan-line">L20<\/span>/);
  assert.match(html, /<code>constructor<\/code><span class="scan-line">L22<\/span>/);
  assert.match(html, /<code>view<\/code><span class="scan-line">L28<\/span>/);
  assert.doesNotMatch(html, /src\/server\.mts|Helper/);

  const unmatched = renderClassCodeScan(entry, [
    {
      path: 'src/storage.mts',
      scan: { language: 'TypeScript', lines: 50, nonBlankLines: 42, symbols: [], status: 'complete' },
    },
  ]);
  assert.match(unmatched, /No matching class declaration found for ProjectStore/);
  assert.match(unmatched, /data-source="src\/storage\.mts"[^>]*data-line="20"/);
});

// Keep the analysis and parser branches in order even when their destinations arrive reversed.
test('architecture arranges adjacent rows to avoid crossing independent branches', () => {
  const project = createViewProject();
  const graph: Architecture = {
    id: 'overview',
    sourceComparison: { available: false, analyzedAt: null },
    title: 'Scan and analysis',
    description: 'Two independent branches.',
    scope: 'Backend.',
    notes: [],
    nodes: ['queue', 'scanner', 'executor', 'worker', 'cache', 'assistant'].map(
      // Create a card for each part of the scan and analysis branches.
      (id) => ({ id, title: id, kind: 'module', description: '', sources: [] }),
    ),
    edges: [
      ['queue', 'executor'],
      ['scanner', 'worker'],
      ['worker', 'cache'],
      ['executor', 'assistant'],
    ].map(
      // Connect each branch to its own cards in the next row.
      ([from, to]) => ({
        from, to, label: 'Uses', description: 'Uses.', kind: 'uses', inferred: false, sources: [],
      }),
    ),
  };
  const html = renderArchitectureView(project, graph, createViewOptions());
  const rows = [...html.matchAll(/<div class="graph-level">([\s\S]*?)<\/div>/g)].map(
    // Read the card identifiers in the order they appear in each row.
    ([, row]) => [...row.matchAll(/id="graph-node-([^"]+)"/g)].map(
      // Keep each card identifier without the DOM prefix.
      ([, id]) => id,
    ),
  );

  assert.deepEqual(rows, [['queue', 'scanner'], ['executor', 'worker'], ['assistant', 'cache']]);
});

// Whitespace inside source code must remain exact even though its tags span several lines.
test('source previews preserve indentation and empty lines while escaping source markup', () => {
  const lines = ['  const html = "<div>";', '', '\treturn html;'];
  const html = renderSourcePreview(lines, 2, 3);
  const text = [...html.matchAll(/class="line-text"\s*>([\s\S]*?)<\/span>/g)];
  assert.deepEqual(
    text.map(
      // Read source payloads without trimming the whitespace under test.
      (match) => match[1],
    ),
    ['  const html = &quot;&lt;div&gt;&quot;;', ' ', '\treturn html;'],
  );
  assert.equal((html.match(/source-line highlight/g) || []).length, 2);
  assert.doesNotMatch(html, /<div>/);
  assert.doesNotMatch(html, /source-omission/);
});

// Show each omission only when the excerpt skips that part of the file.
test('source preview marks omitted lines before and after an excerpt', () => {
  const lines = ['const value = 1;'];
  const middle = renderSourcePreview(lines, 200, 200, 200, true);
  assert.match(middle, /More lines above">···<\/span>[\s\S]*id="source-line-200"/);
  assert.match(middle, /id="source-line-200"[\s\S]*More lines below">···<\/span>/);

  const end = renderSourcePreview(lines, 200, 200, 200, false);
  assert.match(end, /More lines above/);
  assert.doesNotMatch(end, /More lines below/);

  const beginning = renderSourcePreview(lines, 1, 1, 1, true);
  assert.doesNotMatch(beginning, /More lines above/);
  assert.match(beginning, /More lines below/);
});

// Progress markup keeps terminal controls, recorded times, and the newest-message animation.
test('progress cards retain retry, close, cancellation, and message presentation', () => {
  const messages = [
    { message: 'Read <source>', timestamp: '2026-11-19T12:00:09Z' },
    { message: 'Stopped', timestamp: '2026-11-19T12:00:10Z' },
  ];
  const options = {
    busy: false,
    completed: false,
    messages,
    newMessage: true,
    jobTypeLabels: { flow: 'Code flow' },
  };
  const failed = renderJobProgress(createProgressJob({ kind: 'flow', status: 'failed' }), options);
  assert.match(failed, /Read &lt;source&gt;/);
  assert.match(failed, /datetime="2026-11-19T12:00:09Z"/);
  assert.match(failed, /datetime="2026-11-19T12:00:10Z"/);
  assert.equal((failed.match(/class="job-message-new"/g) || []).length, 1);
  assert.match(failed, /data-action="retry"/);
  assert.match(failed, /data-action="dismiss-job"/);
  const running = renderJobProgress(
    createProgressJob({ kind: 'flow', status: 'running', assistant: 'Claude Code' }),
    {
      ...options,
      busy: true,
    },
  );
  assert.match(running, /Using Claude Code/);
  const codexJob = createProgressJob({ kind: 'flow', status: 'running', assistant: 'Codex' });
  const codex = renderJobProgress(codexJob, options);
  assert.match(codex, /Using Codex/);
  assert.match(running, /data-action="cancel"/);
  assert.doesNotMatch(running, /data-action="retry"|data-action="dismiss-job"/);
});

// Distinguish the local scan from the assistant annotation job in progress and history.
test('class graph job controls only offer prompts for AI runs', () => {
  const options = {
    busy: true, completed: false, messages: [], newMessage: false,
    jobTypeLabels: { 'class-graph': 'Class Graph', classes: 'Class Graph AI' },
  };
  const local = createProgressJob({ kind: 'class-graph', status: 'running', feature: null });
  const progress = renderJobProgress(local, options);
  assert.doesNotMatch(progress, /view-prompt|actions-divider/);
  assert.match(progress, /data-action="cancel"/);
  assert.match(renderLastAnalysis(local, options.jobTypeLabels), /Entire codebase/);
  const ai = createProgressJob({ kind: 'classes', status: 'running', feature: 'src/a & b' });
  assert.match(renderJobProgress(ai, options), /view-prompt/);
  assert.match(renderLastAnalysis(ai, options.jobTypeLabels), /Source scope[\s\S]+src\/a &amp; b/);
});

// Explain failures using their recorded messages and optional process evidence.
test('last analysis displays saved stage history and escapes optional CLI diagnostics', () => {
  const job = createProgressJob({
    kind: 'directories', assistant: 'Codex', status: 'failed', stage: 'directories',
    message: 'Analysis timed out.',
    coverage: { included: 600, total: 699, bytes: 0, limited: true },
    messages: [
      { message: 'Inspecting source…', timestamp: '2026-11-30T18:29:57Z' },
      { message: 'Analysis timed out.', timestamp: '2026-11-30T18:39:50Z' },
    ],
  });
  const labels = { directories: 'Directories' };
  const legacy = renderLastAnalysis(job, labels);
  assert.match(legacy, /Analysis timed out\./);
  assert.match(legacy, /600 of 699/);
  assert.match(legacy, /Inspecting source/);
  assert.doesNotMatch(legacy, /Last CLI event|Exit signal|CLI error output/);
  const html = renderLastAnalysis({ ...job, diagnostics: {
    timeoutMs: 600000, exitCode: null, exitSignal: 'SIGTERM', assistantError: '',
    stderr: 'upstream <error>', commandsStarted: 3, commandsCompleted: 2,
    lastEvent: {
      type: 'item.started', itemType: 'command_execution', timestamp: '2026-11-30T18:29:57Z',
    },
  } }, labels);
  assert.match(html, /SIGTERM/);
  assert.match(html, /3 started, 2 completed/);
  assert.match(html, /upstream &lt;error&gt;/);
  assert.match(html, /item.started · command_execution/);
  const card = renderJobProgress(job, {
    busy: false, completed: false, newMessage: false,
    messages: requireValue(job.messages), jobTypeLabels: labels,
  });
  assert.doesNotMatch(card, /last-analysis-fields|Failure details/);
  // @ts-expect-error Legacy job records can contain the retired initial kind.
  const retired = renderJobProgress({ ...job, kind: 'initial' }, {
    messages: requireValue(job.messages), jobTypeLabels: labels,
  });
  assert.doesNotMatch(retired, /data-action="retry"/);
});

// Preserve exact CLI intervals and distinguish omitted counts from a reported zero.
test('last analysis shows Codex metrics without duplicating failure diagnostics', () => {
  const metrics = {
    startedAt: '2026-12-26T16:15:51.857Z', durationMs: 197043,
    lastCommandCompletedMs: 30000, answerReceivedMs: 196500,
    commandsStarted: 3, commandsCompleted: 3,
    usage: { inputTokens: 885, cachedInputTokens: 0, outputTokens: 200, reasoningOutputTokens: 8 },
  };
  const job = createProgressJob({
    kind: 'disk-layout', assistant: 'Codex', codexMetrics: metrics,
    coverage: { included: 38, total: 43, bytes: 130148, excludedTestFiles: 3, limited: true },
  });
  const html = renderLastAnalysis(job, {});
  assert.match(html, /Codex time<\/dt>\s*<dd>3 min 17\.043 s/);
  assert.match(html, /Last command to answer<\/dt>\s*<dd>2 min 46\.5 s/);
  assert.match(html, /Input tokens<\/dt>\s*<dd>885/);
  assert.match(html, /Cached input tokens<\/dt>\s*<dd>0/);
  assert.match(html, /Output tokens<\/dt>\s*<dd>200/);
  assert.match(html, /Reasoning tokens<\/dt>\s*<dd>8/);
  assert.match(html, /Test files skipped<\/dt>\s*<dd>3/);
  assert.doesNotMatch(html, /Cache write tokens/);
  const card = renderJobProgress(job, {
    completed: true, busy: false, messages: [], newMessage: false, jobTypeLabels: {},
  });
  assert.match(card, /Skipped 3 test or fixture files/);
  assert.match(card, /Large files and instruction files/);
  assert.doesNotMatch(card, /Codex time|Input tokens/);

  const failed = renderLastAnalysis({
    ...job, status: 'failed', message: 'CLI failed',
    codexMetrics: { ...metrics, answerReceivedMs: undefined, usage: undefined },
    diagnostics: {
      timeoutMs: 600000, exitCode: 1, exitSignal: null, assistantError: '', stderr: '',
      commandsStarted: 3, commandsCompleted: 3,
    },
  }, {});
  assert.equal(failed.match(/Commands reported/g)?.length, 1);
  assert.doesNotMatch(failed, /tokens|Last command to answer|undefined/);
});

// Keep the project action meaningful before, during, and after an analysis.
test('last analysis reports each job status and handles projects without an analysis', () => {
  const labels = { flow: 'Code flow' };
  for (const status of ['queued', 'running', 'completed', 'cancelled', 'interrupted'] as const) {
    const job = createProgressJob({ kind: 'flow', status, feature: 'Read <files>' });
    const html = renderLastAnalysis(job, labels);
    assert.ok(html.includes(`<dd>${status}</dd>`));
    assert.match(html, /Code flow/);
    assert.match(html, /Read &lt;files&gt;/);
    assert.doesNotMatch(html, /undefined|Invalid Date/);
  }
  for (const job of [null, createProgressJob({ kind: 'index' })])
    assert.match(renderLastAnalysis(job, labels), /No analysis run is recorded/);
});

// Progress actions share a dropdown with result navigation during and after a run.
test('progress dropdowns expose escaped result links and state-appropriate controls', () => {
  const options = {
    messages: [], newMessage: false, jobTypeLabels: { sequence: 'Sequence diagram' },
    resultLinks: [{ href: '/projects/demo/sequences/result?x=1&y=2', label: 'Open <analysis>' }],
  };
  for (const status of ['queued', 'running', 'completed'] as const) {
    const html = renderJobProgress(createProgressJob({ kind: 'sequence', status }), {
      ...options, busy: status !== 'completed', completed: status === 'completed',
    });
    const dropdown = html.match(/<details class="job-actions actions-dropdown"[\s\S]*?<\/details>/);
    assert.ok(dropdown);
    assert.match(dropdown[0], /<summary\s+class="overflow-trigger"/);
    assert.match(dropdown[0], /aria-label="Analysis progress actions"/);
    assert.match(dropdown[0], /href="\/projects\/demo\/sequences\/result\?x=1&amp;y=2"/);
    assert.match(dropdown[0], /Open &lt;analysis&gt;/);
    assert.match(dropdown[0], /data-action="view-prompt"/);
    assert.doesNotMatch(dropdown[0], /data-action="dismiss-job"/);
    const card = html.replace(dropdown[0], '');
    if (status === 'completed') {
      assert.doesNotMatch(dropdown[0], /data-action="cancel"|class="actions-divider"/);
      assert.match(
        card,
        /<button\s+type="button"\s+class="job-close"\s+data-action="dismiss-job"/,
      );
      assert.match(card, /<a class="job-status" href="[^"]+">[\s\S]*?Analysis complete<\/a>/);
      assert.match(card, /href="\/projects\/demo\/sequences\/result\?x=1&amp;y=2"/);
    } else {
      assert.match(dropdown[0], /data-action="cancel"/);
      assert.doesNotMatch(card, /href=|data-action=/);
    }
  }
  for (const status of ['failed', 'cancelled', 'interrupted'] as const) {
    const html = renderJobProgress(createProgressJob({ kind: 'sequence', status }), {
      ...options, resultLinks: [], busy: false, completed: false,
    });
    assert.doesNotMatch(html, /href=/);
    assert.match(html, /data-action="retry"/);
    assert.match(html, /<\/details>\s*<button[^>]+data-action="dismiss-job"/);
  }
  const running = createProgressJob({ kind: 'sequence', status: 'running' });
  const refreshed = renderJobProgress(running, {
    ...options, busy: true, completed: false, actionsOpen: true,
  });
  assert.match(refreshed, /<details class="job-actions actions-dropdown" open>/);
});
