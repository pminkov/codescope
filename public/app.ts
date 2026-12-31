import type {
  AnalysisMetadata, ClassDiagramAction, ClassDiagramState, SourceExcerpt,
} from '../shared/analysis.js';
import type { DirectoryNode, FileNode, FileScan, ScanProgress } from '../shared/code-scan.js';
import type {
  AssistantId, AssistantName, AssistantStatus, JobPromptFile, JobPrompts, StorageSettings,
} from '../shared/project.js';
import type {
  Architecture, AreaAnalysis, BrowserComparison, BrowserJob, BrowserProject, ClassAnalysis,
  JsonSchemaAnalysis, NounAnalysis, Presentation, ProjectSummary, Sequence,
} from './browser-types.js';
import { errorMessage, findElement, requireElement } from './ui/dom.js';

import { renderIcon } from './ui/icons.js';
import {
  renderAnalysisChanges, renderAnalysisFreshness, renderAnalysisPrompts, renderFileCheckBadge,
  formatAnalysisDate,
} from './ui/analysis-controls.js';
import { sourcePreviewTitle } from './ui/source-links.js';
import { renderClassDirectoryOptions, renderNewAnalysisFormContent } from './ui/new-analysis.js';
import { renderPickerLabel, renderProjectLinks } from './ui/picker.js';
import { renderSavedAnalysisLinks } from './ui/saved-analyses.js';
import { renderSourcePreview } from './ui/source-preview.js';
import {
  renderEmptyProjectWorkspace, renderProjectLoadError, renderScanProgress, renderWorkspaceLoadError,
} from './views/workspace.js';
import { renderDirectoriesView } from './views/directories.js';
import {
  renderDirectoryTree, renderDirectorySearchResults, type DirectoryNavigationOptions,
} from './ui/directory-navigation.js';
import { renderFlowsView } from './views/flows.js';
import { renderNounsView, renderNounDetails } from './views/nouns.js';
import { renderAreasView } from './views/areas.js';
import { renderEndpointInfo, renderEndpointsView } from './views/endpoints.js';
import { renderJsonSchemasView } from './views/json-schemas.js';
import {
  getDiskLayoutPath, renderDiskLayoutPathDetails, renderDiskLayoutView,
} from './views/disk-layout.js';
import { renderDatabaseInfo, renderDatabaseView } from './views/database.js';
import { renderSequencesView, renderSequenceDetails } from './views/sequences.js';
import {
  renderPresentationsView,
  renderPresentationSlide,
  renderPresentationNotes,
} from './views/presentations.js';
import {
  renderArchitectureConnectionDetails, renderArchitectureDrillView, renderArchitectureView,
  renderNodeDetails,
} from './views/architecture.js';
import { getArchitectureDrillLevel } from './hierarchy.js';
import {
  createClassCatalogSearch, formatClassCatalogCount,
  getClassCatalogConnections, getClassDiagram, renderClassCodeScan, renderClassConnectionActions,
  renderClassConnectionDetails, renderClassConnectionTitle, renderClassDetails,
  renderClassDetailsTrail, renderClassesView, renderClassRelationshipHelp,
  type ClassCodeScanFile, type ClassDetailsTrailStep,
} from './views/classes.js';
import { renderAllAnalysesView } from './views/all-analyses.js';
import { renderNewAnalysisView } from './views/new-analysis.js';
import { renderJobProgress, renderLastAnalysis } from './views/job-progress.js';
import { escapeHtml as escape } from './content.js';
import {
  createJobDismissals,
  formatJobElapsed,
  getJobMessages,
  getJobDismissalDelay,
  getJobAnalysisTargets,
  isActiveJob,
} from './job-progress.js';
import { setupSequenceZoom, type SequenceZoomPreference } from './sequence-diagram.js';
import { routeGraphEdges, type RoutedGraph } from './graph-routing.js';
import {
  ANALYSIS_TYPES, DEFAULT_PROJECT_TAB, MAX_ANALYSIS_TITLE_LENGTH, PROJECT_TABS, getProjectTabCounts,
  getNewAnalysisAction, isAnalysisKind, isProjectTab, resolveProjectTab,
  type AnalysisKind, type ClassGraphKind, type ProjectTab, type TabCounts,
} from './analysis-types.js';
import { buildScanDirectoryView } from './code-scan.js';
import { renderCodeScan } from './views/code-scan.js';
import { renderScanLanguageRows } from './views/scan-languages.js';
import { setupAsk } from './ask.js';
import { setupDialogStack } from './dialog-stack.js';

interface DirectoryState {
  expanded: Set<string>;
  query: string;
  selection?: string;
}

interface ClassDetailsVisit {
  id: string;
  expanded: ReadonlySet<string>;
  scrollPositions: ReadonlyMap<string, number>;
  connection?: ClassDetailsTrailStep['connection'];
}

interface DemoSnapshot {
  project: BrowserProject;
  citations?: Record<string, SourceExcerpt>;
  sourceFiles?: Record<string, string>;
}

type AnalysisAction = 'run' | 'rerun' | 'modify' | 'rename' | 'duplicate' | 'delete';
type SelectedAnalysis = AnalysisMetadata & {
  id: string;
  title: string;
  sourceComparison?: BrowserComparison;
};
type AnalysisActionResult = BrowserJob | { kind: AnalysisKind; analysisId: string };

// Populate static icon placeholders when the page loads.
document.querySelectorAll<HTMLElement>('[data-icon]').forEach((element) => {
  element.innerHTML = renderIcon(element.dataset.icon);
});

const IS_DEMO = document.documentElement.hasAttribute('data-demo');
const STORAGE_SIZE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
const BYTES_PER_STORAGE_UNIT = 1000;
const DEMO_PROJECTS = JSON.parse(
  findElement('#demo-projects')?.textContent || '[]',
) as ProjectSummary[];
const DEMO_SNAPSHOT_URL = getDemoSnapshotUrl();
let demoCitations: Record<string, SourceExcerpt> = {};
let demoSourceFiles = new Map<string, string>();
let data: BrowserProject | undefined;
let directoryNavigation: DirectoryState = { expanded: new Set(['']), query: '' };
let scanNavigation: DirectoryState = { expanded: new Set(['']), query: '' };
let folderLayout = 'grid';
const hiddenScanLanguages = new Set<string>();
let sourceRequest = 0;
let classCodeScanRequest = 0;
const detailState = new Map<string, boolean>();
let diagramObserver: ResizeObserver | undefined;
let openClassCatalogId: string | undefined;
const classCatalogQueries = new Map<string, string>();
const classDetailsHistory: ClassDetailsVisit[] = [];
let disposeSequenceZoom: (() => void) | undefined;
const sequenceZoomPreferences = new Map<string, SequenceZoomPreference>();
let projects: ProjectSummary[] = [];
let pollTimer: ReturnType<typeof setTimeout> | undefined;
const ANALYSIS_NOTIFICATION_INTERVAL_MS = 2000;
const ANALYSIS_NOTIFICATION_PREFERENCE = 'codescope-analysis-notifications';
const ANALYSIS_NOTIFICATION_WORKER = '/analysis-notification-worker.js';
const notificationJobs = new Map<string, string>();
let notificationPollTimer: ReturnType<typeof setTimeout> | undefined;
let notificationPollPending = false;
let desktopNotificationsEnabled = false;
let notificationRegistration: Promise<ServiceWorkerRegistration | void> | undefined;
let notificationPermissionPending = false;
let notificationTestPending = false;
let jobElapsedTimer: ReturnType<typeof setTimeout> | undefined;
let jobDismissalTimer: ReturnType<typeof setTimeout> | undefined;
let jobPromptRequest = 0;
let jobPromptFiles: JobPromptFile[] = [];
let jobInputKind: 'prompt' | 'schema' = 'prompt';
const jobDismissals = createJobDismissals();
let loadSequence = 0;
let projectRequest: AbortController | undefined;
const REGISTRY_TIMEOUT_MS = 5_000;
const STARTUP_RETRY_DELAY_MS = 500;
const SCAN_PROGRESS_DELAY_MS = 1000;
const SCAN_PROGRESS_INTERVAL_MS = 500;
let isAddingProject = false;
let settingsRequest = 0;
let deletingNode = false;
let deletingProject = false;
let renamingProject = false;
let analysisActionPending = false;
const analysisDrafts = new Map<string, Map<AnalysisKind, string>>();
const newAnalysisDialog = requireElement<HTMLDialogElement>('#new-analysis-dialog');
const newAnalysisForm = requireElement<HTMLFormElement>('#new-analysis-form');
const architectureConnectionDialog =
  requireElement<HTMLDialogElement>('#architecture-connection-dialog');
const projectTabBar = requireElement('.tabs');
const projectPicker = bindPicker('project-picker', 'No matching projects');
const savedPicker = bindPicker('saved-analyses', 'No matching types');
savedPicker.results.insertAdjacentHTML('afterbegin', renderSavedAnalysisLinks());
const projectTabLinks = PROJECT_TABS.map(
  // Keep each destination's link in place when counts or routes change.
  (tab) => [tab, requireElement<HTMLAnchorElement>(`#tab-${tab}`)] as const,
);
const scanLanguagesDialog = requireElement<HTMLDialogElement>('#scan-languages-dialog');
const scanLanguageRows = requireElement('#scan-language-rows', scanLanguagesDialog);
const analysisPromptsDialog = requireElement<HTMLDialogElement>('#analysis-prompts-dialog');
const renameAnalysisDialog = requireElement<HTMLDialogElement>('#rename-analysis-dialog');
const databaseInfoDialog = requireElement<HTMLDialogElement>('#database-info-dialog');
const endpointInfoDialog = requireElement<HTMLDialogElement>('#endpoint-info-dialog');
const diskLayoutPathDialog = requireElement<HTMLDialogElement>('#disk-layout-path-dialog');
let analysisPromptsMarkup: string | undefined;
const presentationSlides = new Map<string, number>();
const modificationDrafts = new Map<string, string>();
const JOB_TYPE_LABELS: Partial<Record<BrowserJob['stage'], string>> = {
  directories: 'Directories',
  architecture: 'Architecture',
  'architecture-drill': 'Architecture Drill',
  'class-graph': 'Class Graph',
  classes: 'Class Graph AI',
  flow: 'Code flow',
  nouns: 'Nouns',
  areas: 'Areas',
  sequence: 'Sequence diagram',
  endpoints: 'Endpoints',
  'json-schemas': 'JSON Schemas',
  'disk-layout': 'Disk Layout',
  database: 'Database',
  presentation: 'Presentation',
};
const JOB_TABS: Partial<Record<BrowserJob['kind'], AnalysisKind>> = {
  classes: 'class-graph-ai', flow: 'flows', sequence: 'sequences', presentation: 'presentations',
};
const CLASS_DETAILS_BACK = '[data-class-details-back]';
const CLASS_DETAILS_SCROLL_AREAS = [
  '#class-details-body', '.class-detail-current',
  '#class-connections-from > ul', '#class-connections-to > ul',
];
const dialogStack = setupDialogStack();

// Describe the actual selected result, including the UI's default selections.
function currentAskContext() {
  if (!data || currentRoute().id !== data.id || deletingProject) return null;
  const { tab, selection } = currentRoute();
  const drill = tab === 'architecture-drill' ? getSelectedArchitectureDrill() : undefined;
  const selected = drill ?? getSelectedAnalysis();
  let selectedPath: string | undefined;
  let selectedTitle = selected?.title;
  if (tab === 'directories' || tab === 'code-scan') {
    if (!data.tree) return null;
    const folder = flattenTree(data.tree).find(
      // Both directory browsers display the root when a selected folder disappears.
      (entry) => entry.type === 'directory' && entry.path === selection,
    ) || data.tree;
    selectedPath = folder.path;
    selectedTitle = tab === 'directories' && folder.type === 'directory' ? folder.title : undefined;
  }
  const viewLabel = isAnalysisKind(tab) ? ANALYSIS_TYPES[tab].label : {
    'code-scan': 'Code Scan', 'new-analysis': 'Add Analysis', all: 'All analyses',
  }[tab];
  const detailDialog = dialogStack.latestDialog();
  const detail = detailDialog?.querySelector('h2')?.textContent;
  const area = tab === 'areas' ? getSelectedAreasAnalysis()?.areas.find(
    // Keep Ask focused on the same responsibility as the visible drill-down level.
    (entry) => entry.id === selection.split('/')[1],
  ) : null;
  const box = area ?? drill?.current;
  if (box && selected) selectedPath = `${selected.id}/${box.id}`;
  const title = selectedTitle || selectedPath || viewLabel;

  const contextLabel = `${data.name} · ${viewLabel}`;
  const selectionLabel = title !== viewLabel ? ` · ${title}` : '';
  const activeDetail = detail || area?.name || drill?.current?.title;
  const detailLabel = activeDetail ? ` · ${activeDetail}` : '';

  return {
    projectId: data.id,
    view: tab,
    selection: selectedPath ?? selected?.id ?? '',
    label: `${contextLabel}${selectionLabel}${detailLabel}`.slice(0, 500),
  };
}

const ask = setupAsk(currentAskContext, openSource, dialogStack, blockDemoAction);

// Return every node in the browser's directory tree.
function flattenTree(node: DirectoryNode | FileNode): (DirectoryNode | FileNode)[] {
  return [node, ...(node.type === 'directory' ? node.children.flatMap(flattenTree) : [])];
}

// Build a project route with safely encoded selection segments.
function projectUrl(tab: ProjectTab, selection = '', id = data?.id) {
  const path = selection.split('/').map(encodeURIComponent).join('/');

  const prefix = IS_DEMO ? '#' : `/projects/${id}`;
  return `${prefix}/${tab}${selection ? `/${path}` : ''}`;
}

// Build the directory view URL for a source path.
function directoryUrl(path: string) {
  return projectUrl('directories', path);
}

// Compare routes by fragment on a static host and by pathname on the local server.
function currentRouteLocation() {
  return IS_DEMO ? location.hash : location.pathname;
}

// Read the selected project, view, and item from the current URL.
function currentRoute() {
  const parts = currentRouteLocation().slice(IS_DEMO ? 2 : 1).split('/');
  const id = IS_DEMO ? data?.id : parts[0] === 'projects' ? parts.splice(0, 2)[1] : null;
  const [tab, ...selection] = parts;
  let path = '';

  try {
    path = decodeURIComponent(selection.join('/'));
  } catch {
    /* Invalid selections fall back to the root. */
  }

  return {
    id,
    tab: resolveProjectTab(tab, path),
    selection: path,
  };
}

// Load current source state whenever navigation opens an analysis or directory.
async function navigate(url: string, replace = false) {
  if (replace) history.replaceState(null, '', url);
  else if (url !== currentRouteLocation()) history.pushState(null, '', url);
  await loadCurrentProject({ showCachedRoute: true });
  if (url !== currentRouteLocation() || document.activeElement === savedPicker.trigger) return;
  const trail = findElement('.area-breadcrumb');
  if (trail) {
    findElement('[aria-current="page"]', trail)?.focus({ preventScroll: true });
    if (currentRoute().tab === 'architecture-drill') trail.scrollIntoView({ block: 'nearest' });
  }
}

// Apply the chosen theme and remember the browser preference.
function setTheme(theme: 'light' | 'dark') {
  document.documentElement.dataset.theme = theme;
  syncPresentationDownloadTheme();
  const toggle = requireElement<HTMLButtonElement>('#theme-toggle');
  toggle.innerHTML = renderIcon(theme === 'dark' ? 'sun' : 'moon');
  toggle.setAttribute(
    'aria-label',
    `Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`,
  );

  try {
    localStorage.setItem('codescope-theme', theme);
  } catch {
    /* A blocked store should not block the app. */
  }
}

let savedTheme;
try {
  savedTheme = localStorage.getItem('codescope-theme');
} catch {
  /* Use the default theme. */
}
setTheme(savedTheme === 'light' ? 'light' : 'dark');
// Switch between the light and dark themes.
requireElement<HTMLButtonElement>('#theme-toggle').addEventListener('click', () =>
  setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'),
);

// Resolve the saved result shared by the visible analysis controls and Ask context.
function getSelectedAnalysis(): SelectedAnalysis | undefined {
  const { tab, selection } = currentRoute();
  if (tab === 'directories' && data?.hasDirectoryAnalysis) return {
    id: 'directories', title: 'Directory analysis',
    sourceComparison: data.directorySourceComparison,
    builtInPrompt: data.directoryBuiltInPrompt,
  };
  if (tab === 'areas') return getSelectedAreasAnalysis();
  if (tab === 'architecture-drill') return getSelectedArchitectureDrill();
  if (tab === 'endpoints') return getSelectedEndpointsAnalysis();
  const collection = isAnalysisKind(tab) ? ANALYSIS_TYPES[tab].collection : undefined;
  const analyses = collection ? data?.[collection] : undefined;
  return analyses?.find(
    // Unselected and obsolete URLs display the first saved result in the collection.
    (analysis) => analysis.id === selection,
  ) || analyses?.[0];
}

// Show the request history for the selected result and refresh it after an applied edit.
function showAnalysisPrompts(id?: string) {
  const analysis = getSelectedAnalysis();
  if (!analysis || analysis.id !== id || currentRoute().id !== data?.id) {
    analysisPromptsDialog.close();
    return;
  }

  requireElement('#analysis-prompts-name').textContent = analysis.title;
  const body = requireElement('#analysis-prompts-body');
  const markup = renderAnalysisPrompts(currentRoute().tab, analysis, IS_DEMO);
  const isOpen = analysisPromptsDialog.open;

  // Leave selection and scroll position alone when a project refresh has no new prompts.
  if (!isOpen || markup !== analysisPromptsMarkup) {
    const sectionStates = new Map<string, boolean>();
    if (isOpen) {
      for (const summary of body.querySelectorAll('.prompt-section > summary')) {
        if (summary.parentElement instanceof HTMLDetailsElement)
          sectionStates.set(summary.id, summary.parentElement.open);
      }
    }
    const scrollTop = body.scrollTop;
    const focused = document.activeElement;
    const focusedId = focused && body.contains(focused) ? focused.id : '';
    body.innerHTML = markup;
    analysisPromptsMarkup = markup;

    for (const [summaryId, expanded] of sectionStates) {
      const summary = document.getElementById(summaryId);
      if (summary?.parentElement instanceof HTMLDetailsElement)
        summary.parentElement.open = expanded;
    }
    if (focusedId) document.getElementById(focusedId)?.focus({ preventScroll: true });
    body.scrollTop = scrollTop;
  }

  analysisPromptsDialog.dataset.route = currentRouteLocation();
  analysisPromptsDialog.dataset.analysis = id;
  if (!isOpen) {
    analysisPromptsDialog.showModal();
    body.scrollTop = 0;
  }
}

// Copy the chosen prompt verbatim, or select the text for manual copying.
async function copyAnalysisPrompt(event: MouseEvent) {
  const target = event.target;
  if (!(target instanceof Element)) return;

  const button = target.closest<HTMLButtonElement>('[data-copy-prompt]');
  const row = button?.closest('.prompt-copy-row');
  if (!row) return;

  const quote = requireElement('.prompt-quote', row);
  const status = requireElement('.prompt-copy-status', row);
  status.textContent = '';
  try {
    await navigator.clipboard.writeText(quote.textContent);
    status.textContent = 'Prompt copied.';
  } catch {
    if (!analysisPromptsDialog.open || !row.isConnected) return;

    const range = document.createRange();
    range.selectNodeContents(quote);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    status.textContent = selection ? 'Copy the selected text.' : 'Select text to copy.';
  }
}

// Show the selected analysis's timestamp and full source comparison without changing results.
function openAnalysisChanges() {
  const analysis = getSelectedAnalysis();
  const comparison = analysis?.sourceComparison;
  if (!analysis || !comparison?.available) return;
  const { analyzedAt, changedFiles, newFiles } = comparison;
  const paths = [...new Set([...(changedFiles ?? []), ...(newFiles ?? [])])].sort();
  const dialog = requireElement<HTMLDialogElement>('#analysis-changes-dialog');
  const date = requireElement<HTMLTimeElement>('#analysis-changes-date');
  date.hidden = !analyzedAt;
  date.dateTime = analyzedAt || '';
  date.textContent = analyzedAt ? `Analyzed ${formatAnalysisDate(analyzedAt)}` : '';

  requireElement('#analysis-changes-name').textContent = analysis.title;
  requireElement('#analysis-changes-title').textContent =
    `${paths.length} ${paths.length === 1 ? 'file' : 'files'} changed since this analysis`;
  requireElement('#analysis-changes-list').innerHTML = renderAnalysisChanges(paths, comparison);
  dialog.dataset.route = currentRouteLocation();
  if (!dialog.open) dialog.showModal();
}

// Expand a deep-linked directory's ancestors so its row is visible in the tree.
function revealDirectoryAncestors(path: string, expanded: Set<string>) {
  const segments = path.split('/');
  for (let index = 0; index < segments.length; index++)
    expanded.add(segments.slice(0, index).join('/'));
}

// Filter or expand the current tree without replacing the folder contents or search input.
function bindDirectoryNavigation(
  root: Parameters<typeof renderDirectoryTree>[0], selected: string, state: DirectoryState,
  makeUrl: DirectoryNavigationOptions['directoryUrl'], projectName: string,
) {
  const container = requireElement('#tree-container');

  // Preserve the chosen layout across directory selections and language updates.
  const layoutButtons = document.querySelectorAll<HTMLButtonElement>('.folder-layout button');

  // Update the existing buttons in place so keyboard focus stays on the control.
  function reflectFolderLayout() {
    for (const button of layoutButtons)
      button.setAttribute('aria-pressed', String(button.dataset.layout === folderLayout));
  }

  reflectFolderLayout();
  for (const button of layoutButtons) {
    // Use this preference in both directory browsers for the session.
    button.addEventListener('click', () => {
      folderLayout = button.dataset.layout ?? 'grid';
      reflectFolderLayout();
    });
  }

  // Update only the list so typing or toggling a folder keeps its place in the view.
  function refreshTree() {
    const tree = renderDirectoryTree(root, selected, {
      ...state, projectName, directoryUrl: makeUrl,
    });
    container.innerHTML = renderDirectorySearchResults(tree);
  }

  // Filter both matching directories and their ancestors while the query is active.
  const search = requireElement<HTMLInputElement>('#directory-search');
  search.addEventListener('input', () => {
    state.query = search.value;
    refreshTree();
  });

  // Keep branch expansion independent of selecting a folder.
  container.addEventListener('click', (event) => {
    const toggle = (event.target as Element | null)?.closest<HTMLButtonElement>('[data-expand]');
    const path = toggle?.dataset.expand;
    if (path === undefined) return;
    if (state.expanded.has(path)) state.expanded.delete(path);
    else state.expanded.add(path);
    refreshTree();
    findElement(`[data-expand="${CSS.escape(path)}"]`, container)?.focus({ preventScroll: true });
  });
}

// Render the selected directory and attach its navigation.
function renderDirectories(project: BrowserProject) {
  const { tree } = project;
  if (!tree) return;
  const node =
    flattenTree(tree).find(
      // A missing directory falls back to the project root.
      (entry) => entry.type === 'directory' && entry.path === currentRoute().selection,
    ) || tree;
  if (node.type !== 'directory') return;
  revealDirectoryAncestors(node.path, directoryNavigation.expanded);

  requireElement('#view').innerHTML = renderDirectoriesView({ ...project, tree }, node, {
    ...directoryNavigation,
    projectUrl,
    actionsBusy: isAnalysisBusy(),
  });
  bindDirectoryNavigation(tree, node.path, directoryNavigation, directoryUrl, project.name);
}

// Render the filtered source view and refresh the language inventory when the project updates.
function renderCodeScanView(project: BrowserProject, { refreshLanguageRows = true } = {}) {
  if (!project.tree) return;
  const view = buildScanDirectoryView(
    { tree: project.tree, codeScan: project.codeScan }, currentRoute().selection,
    hiddenScanLanguages,
  );
  const { root, selected, totals } = view;
  if (scanNavigation.selection !== selected.path) {
    revealDirectoryAncestors(selected.path, scanNavigation.expanded);
    scanNavigation.expanded.add(selected.path);
    scanNavigation.selection = selected.path;
  }
  // Link tree rows and subdirectory cards to the same bookmarkable Code Scan route.
  const scanUrl = (path: string) => projectUrl('code-scan', path);
  const workspace = requireElement('#view');
  const keepSidebarOpen = scanLanguagesDialog.open &&
    findElement('.sidebar-toggle', workspace)?.getAttribute('aria-expanded') === 'true';
  workspace.innerHTML = renderCodeScan(view, {
    ...scanNavigation, projectName: project.name, directoryUrl: scanUrl,
  });
  if (keepSidebarOpen)
    requireElement('.sidebar-toggle', workspace).setAttribute('aria-expanded', 'true');
  bindDirectoryNavigation(root, selected.path, scanNavigation, scanUrl, project.name);
  if (IS_DEMO) updateDemoSourceControls(workspace);

  if (!refreshLanguageRows) return;
  const focusedLanguage =
    scanLanguageRows.querySelector<HTMLInputElement>('[data-scan-language]:focus')?.value;
  scanLanguageRows.innerHTML = renderScanLanguageRows(totals.languages, hiddenScanLanguages);
  if (!totals.languages.length && scanLanguagesDialog.open) scanLanguagesDialog.close();
  else if (focusedLanguage !== undefined) {
    const checkbox = findElement(
      `[data-scan-language][value="${CSS.escape(focusedLanguage)}"]`, scanLanguageRows,
    );
    (checkbox ?? findElement('.icon-button', scanLanguagesDialog))?.focus({ preventScroll: true });
  }
}

// Resolve a saved deck using the same default as its navigation and Ask context.
function getSelectedPresentation(): Presentation | undefined {
  const decks = data?.presentations || [];
  return decks.find(
    // Stable IDs preserve independent presentations across reloads and browser history.
    (deck) => deck.id === currentRoute().selection,
  ) || decks[0];
}

// Restore slide position per deck while accommodating shorter regenerated presentations.
function selectedPresentationIndex(deck: Presentation) {
  return Math.min(presentationSlides.get(`${data?.id}:${deck.id}`) || 0, deck.slides.length - 1);
}

// Keep the portable deck in the theme currently shown in the workspace.
function syncPresentationDownloadTheme() {
  const link = findElement<HTMLAnchorElement>('#presentation-html-download');
  if (!link) return;

  const url = new URL(link.href);
  url.searchParams.set('theme', document.documentElement.dataset.theme ?? 'dark');
  link.search = url.search;
}

// Render the selected presentation at its current slide.
function renderPresentations(project: BrowserProject) {
  const deck = getSelectedPresentation();
  requireElement('#view').innerHTML = renderPresentationsView(project, deck, {
    projectUrl,
    actionsBusy: isAnalysisBusy(),
    slideIndex: deck ? selectedPresentationIndex(deck) : 0,
  });
  syncPresentationDownloadTheme();
}

// Change only the slide and its supporting UI so fullscreen survives navigation.
function changePresentationSlide(index: number) {
  const deck = getSelectedPresentation();
  if (!data || !deck || !Number.isInteger(index)) return;
  const position = Math.max(0, Math.min(index, deck.slides.length - 1));
  presentationSlides.set(`${data.id}:${deck.id}`, position);
  requireElement('#presentation-slide').innerHTML = renderPresentationSlide(
    deck.slides[position], position, deck.slides.length, data.name,
  );
  requireElement('.presentation-notes').innerHTML = renderPresentationNotes(deck.slides[position]);
  if (IS_DEMO) updateDemoSourceControls(requireElement('.presentation-notes'));
  requireElement('[data-slide-position]').textContent =
    `Slide ${position + 1} of ${deck.slides.length}`;
  const previous = requireElement<HTMLButtonElement>('[data-presentation-action="previous"]');
  const next = requireElement<HTMLButtonElement>('[data-presentation-action="next"]');
  previous.disabled = position === 0;
  next.disabled = position === deck.slides.length - 1;
  // Keep the outline's accessible selection in sync without moving the page scroll position.
  document.querySelectorAll<HTMLButtonElement>('[data-presentation-slide]').forEach((button) => {
    if (Number(button.dataset.presentationSlide) === position)
      button.setAttribute('aria-current', 'step');
    else button.removeAttribute('aria-current');
  });
  requireElement('.presentation-stage').focus({ preventScroll: true });
}

// Enter native fullscreen when supported, retaining a usable in-page fallback.
async function runPresentationAction(action?: string) {
  const deck = getSelectedPresentation();
  const stage = findElement('.presentation-stage');
  if (!deck || !stage) return;
  const index = selectedPresentationIndex(deck);
  if (action === 'previous' || action === 'next') {
    changePresentationSlide(index + (action === 'next' ? 1 : -1));
    return;
  }
  if (action === 'exit') {
    stage.classList.remove('is-presenting');
    if (document.fullscreenElement === stage) await document.exitFullscreen();
    stage.focus({ preventScroll: true });
    return;
  }
  if (action !== 'present') return;
  try {
    if (!stage.requestFullscreen) throw new Error('Fullscreen unavailable.');
    await stage.requestFullscreen();
  } catch {
    stage.classList.add('is-presenting');
  }
  stage.focus({ preventScroll: true });
}

// Render the selected flow and attach expansion tracking to its steps.
function renderFlows(project: BrowserProject) {
  const selected =
    project.flows.find(
      // Restore a saved flow URL or select the first walkthrough.
      (flow) => flow.id === currentRoute().selection,
    ) || project.flows[0];
  requireElement('#view').innerHTML = renderFlowsView(project, selected, {
    detailState,
    projectUrl,
    actionsBusy: isAnalysisBusy(),
  });
  if (!selected) return;
  const steps = selected.phases.flatMap(
    // Track every step across the entire walkthrough.
    (phase) => phase.steps,
  );
  // Expand or collapse all steps based on their current state.
  requireElement<HTMLButtonElement>('#toggle-details').addEventListener('click', () => {
    const currentlyOpen = [...document.querySelectorAll<HTMLDetailsElement>('[data-detail]')].every(
      // Check the visible step controls before toggling them together.
      (detail) => detail.open,
    );

    for (const step of steps) detailState.set(`${selected.id}:${step.id}`, !currentlyOpen);

    render();
  });
  // Register expansion tracking for each rendered step.
  document.querySelectorAll<HTMLDetailsElement>('[data-detail]').forEach((element) => {
    // Remember a step's open state and update the group toggle label.
    element.addEventListener('toggle', () => {
      if (!element.isConnected) return;
      if (element.dataset.detail) detailState.set(element.dataset.detail, element.open);
      const open = [...document.querySelectorAll<HTMLDetailsElement>('[data-detail]')].every(
        // Check whether all remaining step disclosures are open.
        (detail) => detail.open,
      );
      const toggle = findElement<HTMLButtonElement>('#toggle-details');
      if (toggle) toggle.textContent = `${open ? 'Collapse' : 'Expand'} details`;
    });
  });
}

// Disable analysis actions while a request or worker is active.
function isAnalysisBusy() {
  return analysisActionPending || isActiveJob(data?.job);
}

// Resolve a saved map independently of its selected nested area.
function getSelectedAreasAnalysis(): AreaAnalysis | undefined {
  const id = currentRoute().selection.split('/')[0];
  const analyses = data?.areaAnalyses || [];

  return analyses.find(
    // The first selection segment identifies the saved map; the second identifies a box.
    (analysis) => analysis.id === id,
  ) || analyses[0];
}

// Render only the selected map level while keeping its hierarchy in the URL.
function renderAreas(project: BrowserProject) {
  requireElement('#view').innerHTML = renderAreasView(project, getSelectedAreasAnalysis(), {
    areaId: currentRoute().selection.split('/')[1] || '',
    projectUrl,
    actionsBusy: isAnalysisBusy(),
  });
}

// Resolve the active nouns analysis consistently for cards and their detail dialog.
function getSelectedNounsAnalysis(): NounAnalysis | undefined {
  const analyses = data?.nounAnalyses || [];

  return (
    analyses.find(
      // Saved URLs select an analysis before falling back to the first available result.
      (analysis) => analysis.id === currentRoute().selection,
    ) || analyses[0]
  );
}

// Show the complete concept card, including responsibilities and source evidence.
function openNounDetails(id?: string) {
  if (currentRoute().tab !== 'nouns') return;
  const analysis = getSelectedNounsAnalysis();
  const noun = analysis?.nouns.find(
    // Resolve IDs only inside the analysis currently visible in the inventory.
    (entry) => entry.id === id,
  );
  if (!analysis || !noun) return;
  const dialog = requireElement<HTMLDialogElement>('#noun-details-dialog');
  dialog.dataset.route = currentRouteLocation();
  dialog.dataset.analysis = analysis.id;
  dialog.dataset.nounId = noun.id;
  requireElement('#noun-details-title').textContent = noun.name;
  requireElement('#noun-details-body').innerHTML = renderNounDetails(noun);
  // Show the complete evidence immediately, retaining the shared source-preview controls.
  dialog.querySelectorAll<HTMLDetailsElement>('.source-disclosure').forEach((disclosure) => {
    disclosure.open = true;
  });
  if (IS_DEMO) updateDemoSourceControls(dialog);
  requireElement('#noun-details-body').scrollTop = 0;
  if (!dialog.open) dialog.showModal();
}

// Render the selected noun inventory and its saved scopes.
function renderNouns(project: BrowserProject) {
  requireElement('#view').innerHTML = renderNounsView(project, getSelectedNounsAnalysis(), {
    projectUrl,
    actionsBusy: isAnalysisBusy(),
  });
}

// Resolve the single project-wide inventory for rendering, Ask, and saved-result actions.
function getSelectedEndpointsAnalysis() {
  return data?.endpointAnalyses?.at(-1);
}

// Open the current inventory's details or the details of one server.
function openEndpointInfo(serverId: string) {
  const analysis = getSelectedEndpointsAnalysis();
  if (!analysis || currentRoute().tab !== 'endpoints' || endpointInfoDialog.open) return;
  const server = analysis.servers.find(
    // Match the clicked server inside the visible inventory.
    (entry) => entry.id === serverId,
  );
  if (serverId && !server) return;

  endpointInfoDialog.dataset.route = currentRouteLocation();
  endpointInfoDialog.dataset.analysis = analysis.id;
  endpointInfoDialog.dataset.analyzedAt = analysis.sourceComparison?.analyzedAt ?? '';
  endpointInfoDialog.dataset.serverId = serverId;
  requireElement('#endpoint-info-title').textContent = server?.name ?? analysis.title;
  const body = requireElement('#endpoint-info-body');
  body.innerHTML = renderEndpointInfo(analysis, server);
  if (IS_DEMO) updateDemoSourceControls(endpointInfoDialog);
  body.scrollTop = 0;
  endpointInfoDialog.showModal();
}

// Show the saved endpoint inventory with its freshness and rerun controls.
function renderEndpoints(project: BrowserProject) {
  requireElement('#view').innerHTML = renderEndpointsView(project, getSelectedEndpointsAnalysis(), {
    actionsBusy: isAnalysisBusy(),
  });
}

// Resolve the saved query that owns the visible schema list and its copy controls.
function getSelectedJsonSchemaAnalysis(): JsonSchemaAnalysis | undefined {
  const analyses = data?.jsonSchemaAnalyses || [];
  const { selection } = currentRoute();
  return analyses.find(
    // Use the selected query ID before falling back to the first saved query.
    (analysis) => analysis.id === selection,
  ) || analyses[0];
}

// Render the schemas produced for the current saved query.
function renderJsonSchemas(project: BrowserProject) {
  const selected = getSelectedJsonSchemaAnalysis();
  if (!selected) return;

  requireElement('#view').innerHTML = renderJsonSchemasView(project.jsonSchemaAnalyses, selected, {
    projectUrl,
    actionsBusy: isAnalysisBusy(),
  });
}

// Resolve the layout used by the tree and its path details.
function getSelectedDiskLayout() {
  const analyses = data?.diskLayoutAnalyses || [];
  const { selection } = currentRoute();

  return analyses.find(
    // Fall back to the first saved layout when no specific result is selected.
    (analysis) => analysis.id === selection,
  ) || analyses[0];
}

// Show the saved layout selected in the project's Disk Layout tab.
function renderDiskLayout(project: BrowserProject) {
  const selected = getSelectedDiskLayout();
  if (!selected) return;

  requireElement('#view').innerHTML = renderDiskLayoutView(
    project.diskLayoutAnalyses, selected, { projectUrl, actionsBusy: isAnalysisBusy() },
  );
}

// Resolve the same saved inventory for the view and its info buttons.
function getSelectedDatabaseAnalysis(project: BrowserProject) {
  const analyses = project.databaseAnalyses || [];
  const { selection } = currentRoute();
  return analyses.find(
    // Keep explicit result links independent from the default inventory.
    (analysis) => analysis.id === selection,
  ) || analyses[0];
}

// Open details without toggling the surrounding table disclosure.
function openDatabaseInfo(button: HTMLButtonElement, pointerOpened: boolean) {
  if (!data || currentRoute().tab !== 'database' || databaseInfoDialog.open) return;
  const analysis = getSelectedDatabaseAnalysis(data);
  const { databaseInfo, tableIndex } = button.dataset;
  const database = analysis?.databases[Number(databaseInfo)];
  const item = tableIndex === undefined ? database : database?.tables[Number(tableIndex)];
  if (!item) return;

  databaseInfoDialog.dataset.route = currentRouteLocation();
  databaseInfoDialog.dataset.analysis = analysis.id;
  databaseInfoDialog.dataset.analyzedAt = analysis.sourceComparison?.analyzedAt ?? '';
  requireElement('#database-info-title').textContent = item.name;
  requireElement('#database-info-kind').textContent = 'kind' in item
    ? item.kind === 'collection' ? 'Collection' : 'Table'
    : 'Database';
  const body = requireElement('#database-info-body');
  body.innerHTML = renderDatabaseInfo(item);
  if (IS_DEMO) updateDemoSourceControls(databaseInfoDialog);
  if (pointerOpened) hideDatabaseFocusRing();
  databaseInfoDialog.showModal();
  body.scrollTop = 0;
}

// Show the database inventory that owns the selected saved result.
function renderDatabase(project: BrowserProject) {
  const analyses = project.databaseAnalyses || [];
  const selected = getSelectedDatabaseAnalysis(project);
  if (!selected) return;

  requireElement('#view').innerHTML = renderDatabaseView(analyses, selected, {
    projectUrl,
    actionsBusy: isAnalysisBusy(),
  });
}

// Open the clicked path with its description and source references already visible.
function openDiskLayoutPathDetails(selection: string) {
  const { tab, id } = currentRoute();
  if (tab !== 'disk-layout' || id !== data?.id) return;
  const analysis = getSelectedDiskLayout();
  if (!analysis) return;
  const details = getDiskLayoutPath(analysis, selection);
  if (!details) return;

  diskLayoutPathDialog.dataset.route = currentRouteLocation();
  diskLayoutPathDialog.dataset.analysis = analysis.id;
  diskLayoutPathDialog.dataset.path = selection;
  requireElement('#disk-layout-path-title').textContent = details.title;
  requireElement('#disk-layout-path-context').textContent = details.context;
  const body = requireElement('#disk-layout-path-body');
  body.innerHTML = renderDiskLayoutPathDetails(details.node);
  if (IS_DEMO) updateDemoSourceControls(diskLayoutPathDialog);
  body.scrollTop = 0;
  if (!diskLayoutPathDialog.open) diskLayoutPathDialog.showModal();
}

// Copy the schema text verbatim, or select it in the raw view if clipboard access fails.
async function copyJsonSchema(button: HTMLButtonElement) {
  const index = Number(button.dataset.copySchema);
  const entry = getSelectedJsonSchemaAnalysis()?.schemas[index];
  const card = button.closest<HTMLDetailsElement>('.json-schema-card');
  if (!entry || !card) return;

  const status = requireElement('.json-schema-copy-status', card);
  try {
    await navigator.clipboard.writeText(entry.schemaJson);
    status.textContent = 'Copied.';
  } catch {
    if (!button.isConnected) return;
    card.open = true;
    requireElement<HTMLDetailsElement>('.json-schema-raw', card).open = true;
    const range = document.createRange();
    range.selectNodeContents(requireElement('.json-schema-raw code', card));
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    status.textContent = 'Copy the selected JSON.';
  }
}

// Restore the selected sequence diagram using the same fallback as its navigation.
function getSelectedSequence(): Sequence | undefined {
  const analyses = data?.sequences || [];
  return (
    analyses.find(
      // Resolve saved bookmarks before falling back to the first diagram.
      (analysis) => analysis.id === currentRoute().selection,
    ) || analyses[0]
  );
}

// Show a message or participant's evidence without moving the diagram viewport.
function openSequenceDetails(
  { messageNumber, participantId }: { messageNumber?: number; participantId?: string },
) {
  if (currentRoute().tab !== 'sequences') return;
  const analysis = getSelectedSequence();
  if (!analysis) return;
  const message = messageNumber !== undefined && Number.isInteger(messageNumber)
    ? analysis.messages[messageNumber - 1] : undefined;
  const participant = analysis.participants.find(
    // Resolve only participants belonging to the selected diagram.
    (entry) => entry.id === participantId,
  );
  if (!message && !participant) return;
  const dialog = requireElement<HTMLDialogElement>('#sequence-details-dialog');
  dialog.dataset.route = currentRouteLocation();
  dialog.dataset.analysis = analysis.id;
  dialog.dataset.messageNumber = message ? String(messageNumber) : '';
  requireElement('#sequence-details-title').textContent = message?.label ?? participant?.name ?? '';
  const messageLabel = message
    ? `MESSAGE ${String(messageNumber).padStart(2, '0')} · ${message.kind}`
    : '';
  requireElement('#sequence-details-kind').textContent = message
    ? `${messageLabel}${message.inferred ? ' · Inferred' : ''}`
    : 'PARTICIPANT';
  requireElement('#sequence-message-navigation').hidden = !message;
  requireElement<HTMLButtonElement>('#sequence-message-previous').disabled =
    !message || messageNumber === 1;
  requireElement<HTMLButtonElement>('#sequence-message-next').disabled =
    !message || messageNumber === analysis.messages.length;
  requireElement('#sequence-message-position').textContent = message
    ? `Message ${messageNumber} of ${analysis.messages.length}`
    : '';

  requireElement('#sequence-details-body').innerHTML = renderSequenceDetails(
    analysis,
    message,
    participant,
  );

  if (IS_DEMO) updateDemoSourceControls(dialog);
  requireElement('#sequence-details-body').scrollTop = 0;
  if (!dialog.open) dialog.showModal();
}

// Step through this diagram's messages while retaining the open modal and its focus.
function stepSequenceMessage(direction: number) {
  const dialog = requireElement<HTMLDialogElement>('#sequence-details-dialog');
  const analysis = getSelectedSequence();
  if (
    !dialog.open ||
    !dialog.dataset.messageNumber ||
    dialog.dataset.route !== currentRouteLocation() ||
    dialog.dataset.analysis !== analysis?.id
  )
    return;
  const messageNumber = Number(dialog.dataset.messageNumber) + direction;
  if (!analysis || !Number.isInteger(messageNumber) || !analysis.messages[messageNumber - 1])
    return;
  const focusedControl = document.activeElement;
  openSequenceDetails({ messageNumber });

  // Keep keyboard focus usable when the pressed button reaches a sequence boundary.
  if (focusedControl instanceof HTMLButtonElement && focusedControl.disabled)
    requireElement(direction > 0 ? '#sequence-message-previous' : '#sequence-message-next').focus({
      preventScroll: true,
    });
}

// Render the selected sequence while keeping open sections and zoom on a refresh.
function renderSequences(project: BrowserProject) {
  const selected = getSelectedSequence();
  const view = requireElement('#view');
  const sections = findElement('.sequence-sections', view);
  const sectionStates = new Map<string, boolean>();
  if (selected && sections?.dataset.sequenceAnalysis === selected.id) {
    const disclosures = sections.querySelectorAll<HTMLDetailsElement>('[data-sequence-section]');
    for (const section of disclosures) {
      if (section.dataset.sequenceSection)
        sectionStates.set(section.dataset.sequenceSection, section.open);
    }
  }

  view.innerHTML = renderSequencesView(project, selected, {
    projectUrl,
    actionsBusy: isAnalysisBusy(),
    sectionStates,
  });
  const figure = findElement('.sequence-figure', view);
  if (figure && selected) {
    const key = `${project.id}:${selected.id}`;
    const preference = sequenceZoomPreferences.get(key) ?? { mode: 'fit', scale: 1 };
    sequenceZoomPreferences.set(key, preference);
    disposeSequenceZoom = setupSequenceZoom(figure, preference);
    setupSequenceParticipantHighlighting(figure, selected.messages);
  }
}

// Track one highlight target, falling back to keyboard focus when the pointer leaves.
function trackHighlightTarget<T extends Element>(
  targets: NodeListOf<T>, onChange: (active?: T, previous?: T) => void,
) {
  let hovered: T | undefined;
  let focused: T | undefined;

  // Ignore touch taps so opening a dialog doesn't leave a persistent hover.
  const updateTarget = (event: Event) => {
    const target = event.currentTarget as T;
    const previous = hovered ?? focused;
    if ('pointerType' in event) {
      if (event.pointerType === 'touch') return;
      hovered = event.type === 'pointerenter' ? target : undefined;
    } else {
      focused = event.type === 'focus' && target.matches(':focus-visible') ? target : undefined;
    }

    const active = hovered ?? focused;
    if (active !== previous) onChange(active, previous);
  };

  // Moving between children of a single target should keep its highlights in place.
  for (const target of targets) {
    for (const event of ['pointerenter', 'pointerleave', 'focus', 'blur'])
      target.addEventListener(event, updateTarget);
  }
}

// Highlight the participant cards for the active message in this diagram.
function setupSequenceParticipantHighlighting(figure: HTMLElement, messages: Sequence['messages']) {
  const headers = figure.querySelectorAll<SVGAElement>('[data-sequence-participant]');
  const links = figure.querySelectorAll<SVGAElement>('[data-sequence-message]');

  // Match the message's endpoints to the participant headers.
  trackHighlightTarget(links, (link) => {
    const activeMessage = link && messages[Number(link.dataset.sequenceMessage) - 1];
    for (const header of headers) {
      const id = header.dataset.sequenceParticipant;
      const isParticipant = activeMessage && (id === activeMessage.from || id === activeMessage.to);
      header.classList.toggle('is-message-participant', Boolean(isParticipant));
    }
  });
}

// Find the selected architecture view or fall back to the first.
function getSelectedArchitecture(): Architecture | undefined {
  const views = data?.architectures || [];
  return (
    views.find(
      // Match a saved diagram to the URL selection.
      (graph) => graph.id === currentRoute().selection,
    ) || views[0]
  );
}

// Only honor a nested component ID within the saved drill named by the URL.
function getSelectedArchitectureDrill() {
  const [id, componentId] = currentRoute().selection.split('/');
  const views = data?.architectureDrills || [];
  const drill = views.find(
    // A deleted drill falls back to the first available overview.
    (entry) => entry.id === id,
  ) ?? views[0];
  return drill && getArchitectureDrillLevel(drill, drill.id === id ? componentId : undefined);
}

// Resolve card and arrow actions against exactly the components drawn on screen.
function getVisibleArchitecture() {
  const { id, tab } = currentRoute();
  if (id !== data?.id) return;
  if (tab === 'architecture-drill') return getSelectedArchitectureDrill();
  if (tab === 'architecture') return getSelectedArchitecture();
}

// Measure diagram cards and update SVG connection paths.
function drawGraphEdges(canvas: HTMLElement, graph: RoutedGraph) {
  if (!canvas.isConnected) return;
  const bounds = canvas.getBoundingClientRect();
  const svg = requireElement<SVGSVGElement>('.graph-edges', canvas);
  svg.setAttribute('viewBox', `0 0 ${bounds.width} ${bounds.height}`);
  const nodes = graph.nodes.map(
    // Convert each component's DOM bounds into canvas coordinates.
    (node) => {
      const card = requireElement(`#graph-node-${CSS.escape(node.id)}`, canvas);
      const rect = card.getBoundingClientRect();
      return {
        id: node.id,
        x: rect.left - bounds.left,
        y: rect.top - bounds.top,
        width: rect.width,
        height: rect.height,
      };
    },
  );

  for (const edge of routeGraphEdges(nodes, graph.edges, bounds)) {
    document.getElementById(`graph-edge-${edge.index}`)?.setAttribute('d', edge.path);
    document.getElementById(`graph-edge-hit-${edge.index}`)?.setAttribute('d', edge.path);
  }
}

// Render the selected graph and attach measurement and highlighting behavior.
function renderArchitecture(project: BrowserProject) {
  const graph = getVisibleArchitecture();
  const options = { projectUrl, actionsBusy: isAnalysisBusy() };
  requireElement('#view').innerHTML = graph && 'trail' in graph
    ? renderArchitectureDrillView(project, graph, options)
    : renderArchitectureView(project, graph, options);
  if (graph?.nodes.length) observeGraph(graph);
}

// Measure and highlight graph connections within the active view.
function observeGraph(graph: RoutedGraph) {
  const view = requireElement('#view');
  const canvas = requireElement('.graph-canvas', view);
  diagramObserver = new ResizeObserver(
    // Redraw against the mounted cards after layout or resize.
    () => drawGraphEdges(canvas, graph),
  );
  diagramObserver.observe(canvas);

  for (const target of view.querySelectorAll('.graph-node, [data-edge]')) {
    for (const event of ['mouseenter', 'mouseleave', 'focusin', 'focusout'])
      // Update connection highlighting when hover or keyboard focus changes.
      target.addEventListener(event, () => highlightGraphEdges(graph));
  }
}

// Highlight connections belonging to active components or connection rows.
function highlightGraphEdges(graph: RoutedGraph) {
  const active = new Set(
    graph.nodes
      .filter(
        // Select components currently hovered or focused.
        (node) =>
          document.getElementById(`graph-node-${node.id}`)?.matches(':hover, :focus-within'),
      )
      .map(
        // Collect the identifiers of active components.
        (node) => node.id,
      ),
  );
  let highlighted = false;
  // Update each connection's active state and track whether any are highlighted.
  graph.edges.forEach((edge, index) => {
    const enabled =
      active.has(edge.from) ||
      active.has(edge.to) ||
      Boolean(findElement(`[data-edge="${index}"]:is(:hover, :focus-within)`));
    document.getElementById(`graph-edge-${index}`)?.classList.toggle('highlight-edge', enabled);
    highlighted ||= enabled;
  });
  findElement('.graph-canvas')?.classList.toggle('is-highlighting', highlighted);
}

// Both graph types support the same diagram controls.
function isClassGraphTab(tab: ProjectTab): tab is ClassGraphKind {
  return tab === 'class-graph' || tab === 'class-graph-ai';
}

// Resolve a diagram only from the active graph collection.
function getSelectedClassesAnalysis(): ClassAnalysis | undefined {
  const { tab, selection } = currentRoute();
  if (!isClassGraphTab(tab)) return;
  const analyses = (tab === 'class-graph' ? data?.classGraphs : data?.classAnalyses) ?? [];
  return analyses.find(
    // Keep separate saved catalogs addressable by ID.
    (analysis) => analysis.id === selection,
  ) ?? analyses[0];
}

// Show the starting catalog or attach graph behavior to the edited diagram.
function renderClasses(project: BrowserProject, kind: ClassGraphKind) {
  const analysis = getSelectedClassesAnalysis();
  const graph = analysis && getClassDiagram(analysis);
  const showCatalog = openClassCatalogId === analysis?.id;
  requireElement('#view').innerHTML = renderClassesView(project, analysis, graph, showCatalog, {
    kind, projectUrl, actionsBusy: isAnalysisBusy(),
  });
  if (graph?.nodes.length && !showCatalog) observeGraph(graph);
  else if (analysis?.classes.length) setupClassCatalog(analysis);
}

// Filter existing cards in place so typing keeps focus and leaves pins and connections intact.
function bindClassCatalogSearch(analysis: ClassAnalysis, cards: Map<string, HTMLButtonElement>) {
  const search = requireElement<HTMLInputElement>('#class-catalog-search');
  const count = requireElement('#class-catalog-count');
  const empty = requireElement('#class-catalog-empty');
  const findMatches = createClassCatalogSearch(analysis.classes);

  // Only update rows whose visibility has changed since the last keystroke.
  const filterCatalog = () => {
    const matches = findMatches(search.value);
    for (const [id, card] of cards) {
      const row = card.parentElement;
      const hidden = !matches.has(id);
      if (row && row.hidden !== hidden) row.hidden = hidden;
    }
    count.textContent = formatClassCatalogCount(analysis.classes.length, matches.size);
    empty.hidden = matches.size > 0;
  };

  // Remember the filter when switching between this diagram and its catalog.
  search.value = classCatalogQueries.get(analysis.id) ?? '';
  if (search.value) filterCatalog();

  // Search each keystroke locally without re-rendering the catalog.
  search.addEventListener('input', () => {
    classCatalogQueries.set(analysis.id, search.value);
    filterCatalog();
  });
}

// Share the catalog's card index between search and incoming and outgoing highlights.
function setupClassCatalog(analysis: ClassAnalysis) {
  const connections = getClassCatalogConnections(analysis);
  const cards = document.querySelectorAll<HTMLButtonElement>('.class-catalog-entry');
  const cardsById = new Map<string, HTMLButtonElement>();
  for (const card of cards) {
    const id = card.dataset.classId ?? '';
    const neighbors = connections.get(id);
    if (!neighbors) continue;
    cardsById.set(id, card);

    const { incoming, outgoing } = neighbors;
    card.dataset.incoming = String(incoming.size);
    card.dataset.outgoing = String(outgoing.size);
    card.ariaDescription = `${incoming.size} incoming, ${outgoing.size} outgoing`;
  }
  bindClassCatalogSearch(analysis, cardsById);

  // Only touch direct neighbors, allowing reciprocal links to carry both accents.
  const highlightConnections = (card: HTMLButtonElement, enabled: boolean) => {
    const neighbors = connections.get(card.dataset.classId ?? '');
    if (!neighbors) return;
    card.classList.toggle('is-active', enabled);
    for (const id of neighbors.incoming)
      cardsById.get(id)?.classList.toggle('is-incoming', enabled);
    for (const id of neighbors.outgoing)
      cardsById.get(id)?.classList.toggle('is-outgoing', enabled);
  };

  // Clear the previous class before applying a new direction to any shared neighbors.
  trackHighlightTarget(cards, (active, previous) => {
    if (previous) highlightConnections(previous, false);
    if (active) highlightConnections(active, true);
  });
}

// Remember the open disclosures and each independently scrollable part of the dialog.
function captureClassDetailsVisit(id: string, dialog: HTMLDialogElement): ClassDetailsVisit {
  const expanded = new Set<string>();
  const disclosures = dialog.querySelectorAll<HTMLElement>(
    '[data-class-connection-details][aria-expanded="true"]',
  );
  for (const disclosure of disclosures) {
    const relationshipId = disclosure.dataset.classConnectionDetails;
    if (relationshipId) expanded.add(relationshipId);
  }

  const scrollPositions = new Map<string, number>();
  for (const selector of CLASS_DETAILS_SCROLL_AREAS) {
    const top = findElement(selector, dialog)?.scrollTop;
    if (top) scrollPositions.set(selector, top);
  }

  return { id, expanded, scrollPositions };
}

// Show the latest step in long trails and restore each column or the stacked mobile view.
function restoreClassDetailsScroll(dialog: HTMLDialogElement, visit?: ClassDetailsVisit) {
  const trail = findElement('.class-details-trail-list', dialog);
  if (trail) trail.scrollTop = trail.scrollHeight;

  for (const selector of CLASS_DETAILS_SCROLL_AREAS) {
    const area = findElement(selector, dialog);
    if (area) area.scrollTop = visit?.scrollPositions.get(selector) ?? 0;
  }
}

// Resolve the relationship and direction used when navigating between two classes.
function resolveClassConnection(
  analysis: ClassAnalysis, currentId: string, nextId: string, connectionId?: string,
): ClassDetailsTrailStep['connection'] {
  const relationship = analysis.relationships.find(
    // Match the clicked relationship ID first, or fall back to any link between the pair.
    (item) => connectionId
      ? item.id === connectionId
      : (item.from === currentId && item.to === nextId) ||
        (item.from === nextId && item.to === currentId),
  );
  if (!relationship) return undefined;

  return { kind: relationship.kind, reversed: relationship.from !== currentId };
}

// Open a class's relationships and remember visits made within this dialog.
function openClassDetails(
  id?: string,
  { focusConnectionPin, backVisit, connectionId }: {
    focusConnectionPin?: string;
    backVisit?: ClassDetailsVisit;
    connectionId?: string;
  } = {},
) {
  const { tab } = currentRoute();
  if (!isClassGraphTab(tab)) return;
  const analysis = getSelectedClassesAnalysis();
  const entry = analysis?.classes.find(
    // Resolve cards and relationship links against the selected catalog.
    (item) => item.id === id,
  );
  if (!analysis || !entry) return;

  const dialog = requireElement<HTMLDialogElement>('#class-details-dialog');
  const body = requireElement('#class-details-body');
  const route = currentRouteLocation();
  const currentId = dialog.open && dialog.dataset.route === route &&
    dialog.dataset.analysisId === analysis.id ? dialog.dataset.classId : undefined;
  let visit = backVisit;
  if (!currentId) classDetailsHistory.length = 0;
  else if (!backVisit) {
    // Refreshes preserve the current view without becoming a separate visit.
    const current = captureClassDetailsVisit(currentId, dialog);
    if (currentId === entry.id) visit = current;
    else {
      current.connection = resolveClassConnection(analysis, currentId, entry.id, connectionId);
      classDetailsHistory.push(current);
    }
  }

  const graph = getClassDiagram(analysis);
  const busy = isAnalysisBusy();
  const classesById = new Map(analysis.classes.map(
    // Resolve visited class IDs to their display names in the trail.
    (item) => [item.id, item.name],
  ));
  const trail = classDetailsHistory.map(
    // Preserve the connection taken out of each previously visited class.
    (item) => ({
      id: item.id,
      name: classesById.get(item.id) ?? item.id,
      connection: item.connection,
    }),
  );
  dialog.dataset.route = route;
  dialog.dataset.analysisId = analysis.id;
  dialog.dataset.classId = entry.id;
  const trailElement = requireElement('#class-details-trail');
  trailElement.innerHTML = renderClassDetailsTrail(trail, entry.name);
  trailElement.hidden = trail.length === 0;
  requireElement('#class-diagram-error').textContent = '';
  body.innerHTML = renderClassDetails(analysis, entry, graph, busy, {
    kind: tab, expanded: visit?.expanded,
  });
  if (IS_DEMO) updateDemoSourceControls(dialog);
  restoreClassDetailsScroll(dialog, visit);

  if (dialog.open) {
    const pin = focusConnectionPin && findElement<HTMLElement>(
      `[data-class-connection-pin="${CSS.escape(focusConnectionPin)}"]`, body,
    );
    const back = backVisit && findElement(CLASS_DETAILS_BACK, trailElement);
    const returnLink = backVisit && currentId && findElement<HTMLElement>(
      `[data-class-id="${CSS.escape(currentId)}"]`, body,
    );
    const focusTarget = pin || back || returnLink ||
      requireElement<HTMLElement>('#close-class-details');
    focusTarget.focus({ preventScroll: true });
  } else dialog.showModal();
}

// Jump back to a previously visited class in this dialog's history trail.
function jumpToClassDetailsVisit(index: number) {
  const dialog = requireElement<HTMLDialogElement>('#class-details-dialog');
  if (!dialog.open || dialog.dataset.route !== currentRouteLocation() ||
    dialog.dataset.analysisId !== getSelectedClassesAnalysis()?.id) return;
  if (!Number.isInteger(index) || index < 0 || index >= classDetailsHistory.length) return;

  const backVisit = classDetailsHistory[index];
  classDetailsHistory.length = index;
  openClassDetails(backVisit.id, { backVisit });
}

// Scan one source file via the server API, or reuse the bundled snapshot in demo mode.
async function fetchClassFileCodeScan(projectId: string, path: string): Promise<ClassCodeScanFile> {
  if (IS_DEMO) {
    const file = data?.codeScan?.directories.flatMap(
      // Collect scanned files from the static snapshot.
      (directory) => directory.files,
    ).find(
      // Locate the class's source file in the snapshot inventory.
      (candidate) => candidate.path === path,
    );
    return file
      ? { path, scan: file }
      : { path, error: 'Code Scan is not available for this file in demo mode.' };
  }

  try {
    const scan = await fetchJson<FileScan & { path: string }>(
      projectApiUrl(`code-scan?path=${encodeURIComponent(path)}`, projectId),
    );
    return { path, scan };
  } catch (error) {
    return { path, error: errorMessage(error) };
  }
}

// Open the Code Scan modal above class details to inspect the class definition and methods.
async function openClassCodeScan(id?: string) {
  const { id: projectId, tab } = currentRoute();
  const analysis = getSelectedClassesAnalysis();
  const entry = analysis?.classes.find(
    // Resolve the selected class against the active catalog.
    (item) => item.id === id,
  );
  if (!projectId || !isClassGraphTab(tab) || !analysis || !entry) return;

  const dialog = requireElement<HTMLDialogElement>('#class-code-scan-dialog');
  const body = requireElement('#class-code-scan-body');
  const route = currentRouteLocation();
  const requestId = ++classCodeScanRequest;
  dialog.dataset.route = route;
  dialog.dataset.analysisId = analysis.id;
  dialog.dataset.classId = entry.id;
  requireElement('#class-code-scan-title').textContent = entry.name;
  body.innerHTML = '<div class="loading"><span class="loading-dot"></span>Scanning class…</div>';
  body.scrollTop = 0;
  if (!dialog.open) dialog.showModal();

  const paths = [...new Set(entry.sources.map(
    // Deduplicate source file paths when a class has multiple citations in one file.
    (source) => source.path,
  ))];
  const files = await Promise.all(paths.map(
    // Scan each cited file in parallel using the server's CodeScanner.
    (path) => fetchClassFileCodeScan(projectId, path),
  ));
  if (requestId !== classCodeScanRequest || !dialog.open ||
    dialog.dataset.route !== currentRouteLocation()) return;

  body.innerHTML = renderClassCodeScan(entry, files);
  if (IS_DEMO) updateDemoSourceControls(dialog);
}

// Class rows include unpinned and hidden relationships that have no arrow on the diagram.
function findClassConnection(
  analysis: ClassAnalysis, relationshipId: string | undefined, fromDetails: boolean,
) {
  if (!fromDetails && openClassCatalogId === analysis.id) return;
  const connections = fromDetails ? analysis.relationships : getClassDiagram(analysis).edges;
  return connections.find(
    // Separate parallel relationships between the same two classes.
    (edge) => edge.id === relationshipId,
  );
}

// Inspect a saved connection without offering diagram edits over the class details dialog.
function openClassConnectionDetails(relationshipId?: string) {
  if (!isClassGraphTab(currentRoute().tab) || !relationshipId) return;
  const analysis = getSelectedClassesAnalysis();
  if (!analysis) return;
  const fromDetails = requireElement<HTMLDialogElement>('#class-details-dialog').open;
  const relationship = findClassConnection(analysis, relationshipId, fromDetails);
  if (!relationship) return;

  const names = new Map(analysis.classes.map(
    // Resolve endpoint identifiers to readable class names for the dialog title.
    (entry) => [entry.id, entry.name],
  ));
  const fromName = names.get(relationship.from) ?? relationship.from;
  const toName = names.get(relationship.to) ?? relationship.to;
  const dialog = requireElement<HTMLDialogElement>('#class-connection-dialog');
  const title = requireElement('#class-connection-title');
  const body = requireElement('#class-connection-body');

  dialog.dataset.route = currentRouteLocation();
  dialog.dataset.analysisId = analysis.id;
  dialog.dataset.relationshipId = relationship.id;
  dialog.classList.toggle('from-class-details', fromDetails);
  title.innerHTML = renderClassConnectionTitle(fromName, toName, relationship.kind, fromDetails);
  requireElement('#class-connection-error').textContent = '';
  body.innerHTML = renderClassConnectionDetails(relationship);
  body.scrollTop = 0;
  requireElement('.node-dialog-footer', dialog).hidden = fromDetails;
  requireElement('#class-connection-actions').innerHTML = fromDetails
    ? '' : renderClassConnectionActions(relationship, isAnalysisBusy());
  if (IS_DEMO) updateDemoSourceControls(dialog);
  if (!dialog.open) dialog.showModal();
  title.scrollLeft = 0;
}

// Show the notation guide above the diagram or the already open class details dialog.
function openClassRelationshipHelp(kind?: string) {
  if (!isClassGraphTab(currentRoute().tab)) return;
  const dialog = requireElement<HTMLDialogElement>('#class-relationship-dialog');
  const markup = renderClassRelationshipHelp(kind);
  if (!markup || dialog.open) return;

  dialog.dataset.route = currentRouteLocation();
  dialog.innerHTML = markup;
  dialog.showModal();
}

// Browse a saved catalog while retaining the current diagram.
function toggleClassCatalog() {
  const analysis = getSelectedClassesAnalysis();
  if (!analysis || !isClassGraphTab(currentRoute().tab)) return;
  openClassCatalogId = analysis.id === openClassCatalogId ? undefined : analysis.id;
  render();
  findElement('[data-toggle-class-catalog]')?.focus({ preventScroll: true });
}

// Save one diagram action and redraw it only for the project and result that initiated it.
async function editClassDiagram(
  action: ClassDiagramAction, targetId?: string, connectionId?: string,
) {
  const { id, tab } = currentRoute();
  const analysis = getSelectedClassesAnalysis();
  if (!id || !isClassGraphTab(tab) || !analysis || data?.id !== id || isAnalysisBusy() ||
    deletingProject || blockDemoAction()) return;

  const route = currentRouteLocation();
  if (action === 'reset') {
    const confirmed = await showActionConfirmation({
      title: 'Reset diagram?',
      description: 'This clears all pins and diagram edits and returns you to the class catalog.',
      confirmLabel: 'Reset diagram',
      cancelLabel: 'Cancel',
    });
    if (!confirmed || currentRouteLocation() !== route || data?.id !== id ||
      getSelectedClassesAnalysis()?.id !== analysis.id || isAnalysisBusy() || deletingProject)
      return;
  }

  const dialog = requireElement<HTMLDialogElement>('#class-details-dialog');
  const connectionDialog = requireElement<HTMLDialogElement>('#class-connection-dialog');
  const detailsClassId = dialog.open ? dialog.dataset.classId : undefined;
  // Keep the dialog open when a connection row changes diagram membership.
  const keepClassDetails = Boolean(detailsClassId && connectionId);
  const buttons = document.querySelectorAll<HTMLButtonElement>('[data-class-action]:enabled');
  for (const button of buttons) button.disabled = true;
  requireElement('#class-diagram-error').textContent = '';
  requireElement('#class-connection-error').textContent = '';
  analysisActionPending = true;
  let saved = false;

  try {
    const path = `classes/${encodeURIComponent(analysis.id)}/diagram`;
    const { diagram } = await postJson<{ diagram: ClassDiagramState | null }>(
      projectApiUrl(path, id), { action, targetId },
    );
    if (data?.id !== id || currentRoute().id !== id) return;
    const analyses = tab === 'class-graph' ? data.classGraphs : data.classAnalyses;
    const current = analyses.find(
      // Apply only the edit belonging to the captured result.
      (entry) => entry.id === analysis.id,
    );
    if (current) current.diagram = diagram ?? undefined;
    if (currentRouteLocation() === route) {
      if (action === 'pin' || action === 'reset') openClassCatalogId = undefined;
      if (action === 'reset') classCatalogQueries.delete(analysis.id);
      if (!keepClassDetails) dialog.close();
      connectionDialog.close();
    }
    saved = true;
    await loadCurrentProject({ quiet: true });
  } catch (error) {
    if (currentRouteLocation() !== route) return;
    if (connectionDialog.open)
      requireElement('#class-connection-error').textContent = errorMessage(error);
    else if (dialog.open) requireElement('#class-diagram-error').textContent = errorMessage(error);
    else showError(errorMessage(error));
  } finally {
    analysisActionPending = false;
    for (const button of buttons) button.disabled = isAnalysisBusy();
    if (saved && currentRoute().id === id) {
      render();
      if (currentRouteLocation() === route) {
        if (keepClassDetails && dialog.open) {
          const focus = dialog.dataset.classId === detailsClassId ? connectionId : undefined;
          openClassDetails(dialog.dataset.classId, { focusConnectionPin: focus });
        } else {
          const pin = action === 'pin' && targetId
            ? findElement<HTMLElement>(`#graph-node-${CSS.escape(targetId)}`) : undefined;
          (pin || findElement<HTMLElement>('#class-diagram-title, #class-catalog-title'))?.focus();
        }
      }
    }
  }
}

// Open the clicked architecture arrow's explanation and source evidence.
function openArchitectureConnectionDetails(trigger: SVGAElement) {
  if (architectureConnectionDialog.open) return;
  const graph = getVisibleArchitecture();
  const edge = graph?.edges[Number(trigger.dataset.edge)];
  if (!graph || !edge) return;
  const details = renderArchitectureConnectionDetails(edge);
  if (!details) return;

  const from = graph.nodes.find(
    // Resolve the origin component's display name.
    (node) => node.id === edge.from,
  );
  const to = graph.nodes.find(
    // Resolve the destination component's display name.
    (node) => node.id === edge.to,
  );
  const body = requireElement('#architecture-connection-body');
  requireElement('#architecture-connection-title').textContent =
    `${from?.title ?? edge.from} → ${to?.title ?? edge.to}`;
  body.innerHTML = details;
  if (IS_DEMO) updateDemoSourceControls(architectureConnectionDialog);
  body.scrollTop = 0;

  // Let the native dialog return focus to the arrow when it closes.
  trigger.focus({ preventScroll: true });
  architectureConnectionDialog.showModal();
}

// Open the selected component's details and related connections.
function openNodeDetails(id?: string) {
  if (deletingNode) return;
  const graph = getVisibleArchitecture();
  const node = graph?.nodes.find(
    // Find the component requested by the card or connection control.
    (entry) => entry.id === id,
  );
  if (!graph || !node || !data) return;
  const dialog = requireElement<HTMLDialogElement>('#node-dialog');
  if (dialog.open) dialog.close();
  dialog.dataset.project = data.id;
  dialog.dataset.route = currentRouteLocation();
  dialog.dataset.graph = graph.id;
  dialog.dataset.nodeId = node.id;
  requireElement('.node-dialog-footer', dialog).hidden = 'trail' in graph;
  requireElement('#node-delete-error').textContent = '';
  requireElement<HTMLButtonElement>('#delete-node').disabled = isActiveJob(data.job);
  requireElement<HTMLButtonElement>('#delete-node').textContent = 'Delete node';
  requireElement('#node-kind').textContent = node.kind;
  requireElement('#node-title').textContent = node.title;
  requireElement('#node-body').innerHTML = renderNodeDetails(graph, node);
  if (IS_DEMO) updateDemoSourceControls(dialog);
  requireElement('#node-body').scrollTop = 0;
  dialog.showModal();
}

// Confirm and delete the selected diagram node while guarding against stale UI state.
async function deleteCurrentNode() {
  const details = requireElement<HTMLDialogElement>('#node-dialog'),
    confirmation = requireElement<HTMLDialogElement>('#delete-node-dialog');
  if (deletingNode || confirmation.open || !details.open || currentRoute().tab !== 'architecture')
    return;
  const graph = getSelectedArchitecture();
  const node = graph?.nodes.find(
    // Find the component still selected in the details dialog.
    (entry) => entry.id === details.dataset.nodeId,
  );
  if (!graph || !node || !data) return;
  const projectId = data.id,
    diagramId = graph.id;
  const connections = graph.edges.filter(
    // Count the connections that deletion would remove.
    (edge) => edge.from === node.id || edge.to === node.id,
  ).length;
  const connectionLabel = connections === 1 ? 'its connection' : `its ${connections} connections`;
  const lastNodeNotice =
    graph.nodes.length === 1 ? ' This is the last node, so the diagram will be empty.' : '';
  requireElement('#delete-node-description').textContent =
    `Delete “${node.title}”${connections ? ` and ${connectionLabel}` : ''}` +
    ` from “${graph.title}”?${lastNodeNotice}`;
  confirmation.returnValue = '';
  const confirmed = await new Promise(
    // Wait for the deletion confirmation dialog to close.
    (resolve) => {
      // Resolve deletion confirmation only for an explicit yes response.
      confirmation.addEventListener('close', () => resolve(confirmation.returnValue === 'yes'), {
        once: true,
      });
      confirmation.showModal();
    },
  );
  if (
    !confirmed ||
    !details.open ||
    data?.id !== projectId ||
    details.dataset.graph !== diagramId ||
    details.dataset.nodeId !== node.id
  )
    return;
  deletingNode = true;
  requireElement<HTMLButtonElement>('#delete-node').disabled = true;
  requireElement<HTMLButtonElement>('#delete-node').textContent = 'Deleting…';
  requireElement('#node-delete-error').textContent = '';

  const links = details.querySelectorAll<HTMLButtonElement>('.node-connection');
  for (const link of links) link.disabled = true;

  try {
    const graphUrl = `/api/projects/${projectId}/architecture/${encodeURIComponent(diagramId)}`;
    await postJson(`${graphUrl}/nodes/${encodeURIComponent(node.id)}/delete`);
    if (data?.id === projectId) {
      details.close();
      await loadCurrentProject();
    }
  } catch (error) {
    if (details.open && details.dataset.project === projectId && details.dataset.nodeId === node.id)
      requireElement('#node-delete-error').textContent = errorMessage(error);
    else showError(errorMessage(error));
  } finally {
    deletingNode = false;
    requireElement<HTMLButtonElement>('#delete-node').disabled = isActiveJob(data?.job);
    requireElement<HTMLButtonElement>('#delete-node').textContent = 'Delete node';

    for (const link of details.querySelectorAll<HTMLButtonElement>('.node-connection'))
      link.disabled = false;
  }
}

// Show saved results in analysis date order.
function renderAllAnalyses(project: BrowserProject) {
  requireElement('#view').innerHTML = renderAllAnalysesView(project, projectUrl);
}

// Share focus, filtering and keyboard navigation between the two header pickers.
function bindPicker(id: string, noMatches: string) {
  const menu = requireElement<HTMLDetailsElement>(`#${id}`);
  const trigger = requireElement('summary', menu);
  const search = requireElement<HTMLInputElement>('input[type="search"]', menu);
  const results = requireElement('[role="listbox"]', menu);
  const status = requireElement('[role="status"]', menu);
  let highlighted: HTMLAnchorElement | null = null;
  let emptyMessage = '';

  // Show the keyboard target without moving focus out of the search field.
  function highlightOption(link: HTMLAnchorElement | null) {
    if (highlighted === link) return;
    highlighted?.setAttribute('aria-selected', 'false');
    highlighted = link;

    if (!link) {
      search.removeAttribute('aria-activedescendant');
      return;
    }

    link.setAttribute('aria-selected', 'true');
    search.setAttribute('aria-activedescendant', link.id);
    link.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  // Retain the current query and focus when background updates refresh the available links.
  function filterOptions() {
    const query = search.value.trim();
    let hasMatch = false;
    for (const link of results.querySelectorAll<HTMLAnchorElement>('a')) {
      const label = requireElement('[data-picker-label]', link);
      const match = link.hasAttribute('data-unavailable')
        ? null : renderPickerLabel(label.textContent ?? '', query);
      if (match === null && link === document.activeElement) trigger.focus({ preventScroll: true });
      if (match !== null && label.innerHTML !== match) label.innerHTML = match;
      link.hidden = match === null;
      hasMatch ||= !link.hidden;
    }

    if (highlighted && (highlighted.hidden || !highlighted.isConnected)) highlightOption(null);
    results.hidden = !hasMatch;
    const message = query ? (hasMatch ? '' : noMatches) : emptyMessage;
    if (status.textContent !== message) status.textContent = message;
    status.hidden = !message;
  }

  // An empty Saved collection can still offer the permanent Code Scan link.
  function refreshOptions(message = '') {
    emptyMessage = message;
    filterOptions();
  }

  // Start each query at the top of the matching results.
  function resetMatches() {
    highlightOption(null);
    filterOptions();
    results.scrollTop = 0;
  }

  // Reopen with every available option and focus ready for typing.
  menu.addEventListener('toggle', () => {
    if (!menu.open) return highlightOption(null);
    search.value = '';
    resetMatches();
    search.focus({ preventScroll: true });
  });

  search.addEventListener('input', resetMatches);

  // Cycle through the visible links, using the first match by default on Enter.
  search.addEventListener('keydown', (event) => {
    const { key } = event;
    if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(key) || event.isComposing ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;

    event.preventDefault();
    const matches = Array.from(results.querySelectorAll<HTMLAnchorElement>('a:not([hidden])'));
    if (!matches.length) return;

    const index = highlighted ? matches.indexOf(highlighted) : -1;
    if (key === 'Enter') {
      (matches[index] ?? matches[0]).click();
      return;
    }

    const next = key === 'ArrowDown'
      ? (index + 1) % matches.length
      : index > 0 ? index - 1 : matches.length - 1;
    highlightOption(matches[next]);
  });

  // Tab or a pointer can move focus from the field to a result.
  search.addEventListener('blur', () => highlightOption(null));

  // Dismiss the list once keyboard focus leaves the disclosure.
  menu.addEventListener('focusout', (event) => {
    if (event.relatedTarget instanceof Node && !menu.contains(event.relatedTarget))
      menu.open = false;
  });

  return { menu, trigger, results, refreshOptions };
}

// Search visible titles, types, and descriptions without changing the saved order.
function filterAnalysisCollection(query: string) {
  const items = document.querySelectorAll<HTMLElement>(
    '.analysis-list > li, .analysis-choice-list > li',
  );
  const term = query.trim().toLowerCase();
  let matches = 0;
  for (const item of items) {
    const text = Array.from(item.querySelectorAll('.analysis-type, h3, p'),
      // Exclude button actions and timestamps from the searchable text.
      (part) => part.textContent).join(' ');
    item.hidden = !text.toLowerCase().includes(term);
    if (!item.hidden) matches++;
  }
  requireElement('#collection-empty').hidden = !items.length || matches > 0;
}

// Filter either collection directly in the current workspace.
requireElement('#view').addEventListener('input', (event) => {
  if (event.target instanceof HTMLInputElement && event.target.id === 'collection-search')
    filterAnalysisCollection(event.target.value);
});

// Keep project links, saved counts, and the active route in sync as results appear or disappear.
function updateProjectTabs(counts: TabCounts) {
  let { tab } = currentRoute();
  const missingTab = !Object.hasOwn(counts, tab);
  if (missingTab) {
    tab = DEFAULT_PROJECT_TAB;
    history.replaceState(null, '', projectUrl(tab));
  }

  for (const [name, link] of projectTabLinks) {
    const active = tab === name;
    link.href = projectUrl(name);
    link.toggleAttribute('data-unavailable', !Object.hasOwn(counts, name));
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
    const counter = link.querySelector('.count');
    if (counter) counter.textContent = String(counts[name] ?? 0);
  }

  const total = counts.all ?? 0;
  savedPicker.refreshOptions(total ? '' : 'No saved analyses yet');
  requireElement('#saved-analyses-count').textContent = String(total);
  const currentLabel = isAnalysisKind(tab) ? ANALYSIS_TYPES[tab].label : {
    'code-scan': 'Code Scan', 'new-analysis': '', all: 'All analyses',
  }[tab];
  const countLabel = `${total} ${total === 1 ? 'analysis' : 'analyses'}`;
  const currentView = currentLabel ? `, current view: ${currentLabel}` : '';
  savedPicker.trigger.setAttribute('aria-label', `Saved, ${countLabel}${currentView}`);

  projectTabBar.hidden = false;
  if (missingTab) savedPicker.trigger.focus({ preventScroll: true });
  return tab;
}

// Render the current project view and close dialogs tied to an obsolete selection.
function render() {
  if (!data || currentRoute().id !== data.id) return;
  disposeSequenceZoom?.();
  disposeSequenceZoom = undefined;
  diagramObserver?.disconnect();
  diagramObserver = undefined;
  const counts = getProjectTabCounts(data);
  const tab = updateProjectTabs(counts);
  if (!IS_DEMO && !canRenderProjectTab(data, tab)) return;
  if (newAnalysisDialog.open && newAnalysisDialog.dataset.route !== currentRouteLocation())
    newAnalysisDialog.close();
  const changesDialog = requireElement<HTMLDialogElement>('#analysis-changes-dialog');
  if (analysisPromptsDialog.open) {
    if (analysisPromptsDialog.dataset.route === currentRouteLocation())
      showAnalysisPrompts(analysisPromptsDialog.dataset.analysis);
    else analysisPromptsDialog.close();
  }
  if (changesDialog.open && changesDialog.dataset.route !== currentRouteLocation())
    changesDialog.close();
  const sequenceDialog = requireElement<HTMLDialogElement>('#sequence-details-dialog');
  if (sequenceDialog.open && sequenceDialog.dataset.route !== currentRouteLocation()) {
    requireElement<HTMLDialogElement>('#source-dialog').close();
    sequenceDialog.close();
  }
  const nounDialog = requireElement<HTMLDialogElement>('#noun-details-dialog');
  const nounsAnalysis = getSelectedNounsAnalysis();
  if (
    nounDialog.open &&
    (nounDialog.dataset.route !== currentRouteLocation() ||
      nounDialog.dataset.analysis !== nounsAnalysis?.id ||
      !nounsAnalysis?.nouns.some(
        // Close details when the selected concept no longer belongs to this result.
        (noun) => noun.id === nounDialog.dataset.nounId,
      ))
  ) {
    requireElement<HTMLDialogElement>('#source-dialog').close();
    nounDialog.close();
  }
  if (databaseInfoDialog.open) {
    const inventory = getSelectedDatabaseAnalysis(data);
    const { route, analysis, analyzedAt } = databaseInfoDialog.dataset;
    if (route !== currentRouteLocation() || analysis !== inventory?.id ||
      analyzedAt !== (inventory?.sourceComparison?.analyzedAt ?? '')) {
      requireElement<HTMLDialogElement>('#source-dialog').close();
      databaseInfoDialog.close();
    }
  }
  if (endpointInfoDialog.open) {
    const endpoints = getSelectedEndpointsAnalysis();
    const { route, analysis, analyzedAt } = endpointInfoDialog.dataset;
    // Rediscovery can replace the inventory while keeping its original ID.
    if (route !== currentRouteLocation() || analysis !== endpoints?.id ||
      analyzedAt !== (endpoints?.sourceComparison?.analyzedAt ?? '')) {
      requireElement<HTMLDialogElement>('#source-dialog').close();
      endpointInfoDialog.close();
    }
  }
  if (
    diskLayoutPathDialog.open &&
    (tab !== 'disk-layout' ||
      diskLayoutPathDialog.dataset.route !== currentRouteLocation() ||
      diskLayoutPathDialog.dataset.analysis !== getSelectedDiskLayout()?.id)
  ) {
    requireElement<HTMLDialogElement>('#source-dialog').close();
    diskLayoutPathDialog.close();
  }
  // The selected arrow belongs to the graph that this render replaces.
  if (architectureConnectionDialog.open) {
    requireElement<HTMLDialogElement>('#source-dialog').close();
    architectureConnectionDialog.close();
  }
  const nodeDialog = requireElement<HTMLDialogElement>('#node-dialog');
  const relationshipDialog = requireElement<HTMLDialogElement>('#class-relationship-dialog');
  if (relationshipDialog.open && (!isClassGraphTab(tab) ||
    relationshipDialog.dataset.route !== currentRouteLocation())) relationshipDialog.close();
  const selectedClasses = getSelectedClassesAnalysis();
  const classDialog = requireElement<HTMLDialogElement>('#class-details-dialog');
  const classConnectionDialog = requireElement<HTMLDialogElement>('#class-connection-dialog');
  if (
    classConnectionDialog.open &&
    (!isClassGraphTab(tab) ||
      classConnectionDialog.dataset.route !== currentRouteLocation() ||
      classConnectionDialog.dataset.analysisId !== selectedClasses?.id ||
      !selectedClasses ||
      !findClassConnection(
        selectedClasses, classConnectionDialog.dataset.relationshipId, classDialog.open,
      ))
  ) {
    relationshipDialog.close();
    requireElement<HTMLDialogElement>('#source-dialog').close();
    classConnectionDialog.close();
  }
  const classCodeScanDialog = requireElement<HTMLDialogElement>('#class-code-scan-dialog');
  if (classCodeScanDialog.open && (!isClassGraphTab(tab) ||
    classCodeScanDialog.dataset.route !== currentRouteLocation() ||
    classCodeScanDialog.dataset.analysisId !== getSelectedClassesAnalysis()?.id))
    classCodeScanDialog.close();
  if (classDialog.open && (!isClassGraphTab(tab) ||
    classDialog.dataset.route !== currentRouteLocation() ||
    classDialog.dataset.analysisId !== getSelectedClassesAnalysis()?.id)) {
    requireElement<HTMLDialogElement>('#source-dialog').close();
    classDialog.close();
  }
  const modificationDialog = requireElement<HTMLDialogElement>('#modify-analysis-dialog');
  if (modificationDialog.open && modificationDialog.dataset.route !== currentRouteLocation())
    modificationDialog.close('cancel');
  if (
    nodeDialog.open &&
    (nodeDialog.dataset.route !== currentRouteLocation() ||
      nodeDialog.dataset.project !== data.id ||
      nodeDialog.dataset.graph !== getVisibleArchitecture()?.id)
  ) {
    requireElement<HTMLDialogElement>('#delete-node-dialog').close('no');
    requireElement<HTMLDialogElement>('#source-dialog').close();
    nodeDialog.close();
  }

  if (tab === 'new-analysis')
    requireElement('#view').innerHTML = renderNewAnalysisView(counts, isAnalysisBusy());
  else if (tab === 'flows') renderFlows(data);
  else if (tab === 'architecture' || tab === 'architecture-drill') renderArchitecture(data);
  else if (isClassGraphTab(tab)) renderClasses(data, tab);
  else if (tab === 'areas') renderAreas(data);
  else if (tab === 'nouns') renderNouns(data);
  else if (tab === 'endpoints') renderEndpoints(data);
  else if (tab === 'json-schemas') renderJsonSchemas(data);
  else if (tab === 'disk-layout') renderDiskLayout(data);
  else if (tab === 'database') renderDatabase(data);
  else if (tab === 'sequences') renderSequences(data);
  else if (tab === 'presentations') renderPresentations(data);
  else if (tab === 'code-scan') renderCodeScanView(data);
  else if (tab === 'all') renderAllAnalyses(data);
  else renderDirectories(data);
  if (IS_DEMO && tab !== 'code-scan') updateDemoSourceControls(requireElement('#view'));
  ask.refresh();
}

// Stop a local operation at its point of execution while keeping the visitor's form open.
function blockDemoAction() {
  if (!IS_DEMO) return false;
  requireElement<HTMLDialogElement>('#demo-notice-dialog').showModal();
  return true;
}

// Distinguish interrupted connections from errors returned by the local server.
class LocalConnectionError extends Error {}

// Fetch JSON and surface API errors as readable exceptions.
async function fetchJson<T>(url: string, options?: RequestInit): Promise<T> {
  if (IS_DEMO) {
    const asset = url === DEMO_SNAPSHOT_URL || /^\.\/sources\/[a-f0-9]{64}\.json$/.test(url);
    if (!asset || options) throw new Error('Available in the local app.');
  }

  // Only the small registry reads and writes have a deadline. Scans can take much longer.
  const request = url === '/api/projects' && !options?.signal
    ? { ...options, signal: AbortSignal.timeout(REGISTRY_TIMEOUT_MS) } : options;
  let response;
  let body: unknown;
  try {
    response = await fetch(url, request);
    if (IS_DEMO && !response.ok) throw new Error('Could not load the exported file.');
    body = await response.json();
  } catch (error) {
    if (IS_DEMO || options?.signal?.aborted) throw error;
    if (request?.signal?.aborted || error instanceof TypeError)
      throw new LocalConnectionError(
        'The local CodeScope server is not responding. ' +
        'Check that npm start is running in the CodeScope folder, then try again.',
        { cause: error },
      );
    throw error;
  }

  if (!response.ok) {
    const message = body && typeof body === 'object' && 'error' in body ? body.error : null;
    throw new Error(
      typeof message === 'string' && message ? message : 'Could not load the project.',
    );
  }

  return body as T;
}

// Send a JSON mutation request through the shared response handler.
const postJson = <T = unknown>(url: string, body: object = {}) =>
  fetchJson<T>(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

// Build an API URL for the current project and optional action.
const projectApiUrl = (action = '', id = data?.id) =>
  `/api/projects/${id}${action ? `/${action}` : ''}`;

// Show a request error in the project notice area.
function showError(message: string) {
  requireElement('#notice').innerHTML = /* HTML */ `
    <div class="warning">${escape(message)}</div>
  `;
}

// Use registry progress for the selected project while its source scan is loading.
function currentJobProject() {
  const { id } = currentRoute();
  if (data?.id === id) return data;

  // The registry includes the latest job even before the full workspace is available.
  return projects.find((project) => project.id === id);
}

// Tick only the elapsed label so the progress list and analysis view stay in place.
function updateJobElapsedTime() {
  const timer = requireElement('#job-elapsed-time');
  if (timer) timer.textContent = formatJobElapsed(currentJobProject()?.job);
}

// Close a finished job's panel without changing its results or saved progress history.
function dismissJobProgress() {
  const project = currentJobProject();
  if (!project || !jobDismissals.dismiss(project.id, project.job)) return;
  renderJob();
  const nextControl =
    requireElement('.analysis-actions > summary') || requireElement('#project-actions > summary');
  nextControl?.focus({ preventScroll: true });
}

// Display the selected stage's prompt or readable JSON schema as plain text.
function renderSelectedJobPrompt() {
  const stage = requireElement<HTMLSelectElement>('#job-prompt-stage').value;
  const prompt = jobPromptFiles.find(
    // Match the user's stage selection to the saved input.
    (entry) => entry.stage === stage,
  );
  if (!prompt) return;
  const schemaSelected = jobInputKind === 'schema';
  const input = schemaSelected ? prompt.schema : prompt;
  requireElement('#job-input-prompt').setAttribute('aria-pressed', String(!schemaSelected));
  requireElement('#job-input-schema').setAttribute('aria-pressed', String(schemaSelected));
  requireElement('#job-input-label').textContent = schemaSelected
    ? 'Saved output schema'
    : 'Saved prompt';
  requireElement('#job-prompt-path').textContent = input?.path || '';
  let content = input?.content ?? 'No saved output schema is available for this stage.';
  if (schemaSelected && input) {
    try {
      content = JSON.stringify(JSON.parse(content), null, 2);
    } catch {
      // Keep damaged or legacy files inspectable instead of hiding their contents.
    }
  }

  const preview = requireElement('#job-prompt-text');
  preview.setAttribute(
    'aria-label',
    schemaSelected ? 'Output schema supplied to the assistant'
      : 'Exact prompt sent to the assistant',
  );
  if (preview.textContent !== content) preview.textContent = content;
}

// Refresh available prompts while the job advances, preserving the selected stage.
async function loadJobPrompts() {
  const dialog = requireElement<HTMLDialogElement>('#job-prompts-dialog');
  const request = ++jobPromptRequest;
  const { projectId, jobId } = dialog.dataset;

  try {
    const result = await fetchJson<JobPrompts>(`/api/projects/${projectId}/jobs/${jobId}/prompts`);
    if (request !== jobPromptRequest || !dialog.open) return;
    jobPromptFiles = result.prompts;
    const status = requireElement('#job-prompts-status');
    status.hidden = result.prompts.length > 0;
    requireElement('#job-prompts-content').hidden = !result.prompts.length;
    if (!result.prompts.length) {
      const pending = isActiveJob(currentJobProject()?.job);
      const message = pending
        ? 'The prompt will appear when the analysis stage starts.'
        : 'No saved prompt is available for this job.';
      status.textContent = `${message} Job files: ${result.directory}`;
      return;
    }

    const stage = requireElement<HTMLSelectElement>('#job-prompt-stage');
    const options = result.prompts
      .map(
        // Name each generated stage using the progress panel's labels.
        (prompt) => /* HTML */ `
          <option value="${escape(prompt.stage)}">
            ${escape(JOB_TYPE_LABELS[prompt.stage] || prompt.stage)}
          </option>
        `,
      )
      .join('');
    if (stage.innerHTML !== options) {
      const selected = stage.value;
      stage.innerHTML = options;
      stage.value = result.prompts.some(
        // Keep a manually selected earlier stage available as later stages start.
        (prompt) => prompt.stage === selected,
      )
        ? selected
        : result.prompts.at(-1)?.stage ?? '';
    }
    renderSelectedJobPrompt();
  } catch (error) {
    if (request !== jobPromptRequest || !dialog.open) return;
    requireElement('#job-prompts-status').hidden = false;
    requireElement('#job-prompts-status').textContent = errorMessage(error);
  }
}

// Open the current job's exact input and its saved file location.
function openJobPrompts() {
  const project = currentJobProject();
  if (!project?.job) return;
  const dialog = requireElement<HTMLDialogElement>('#job-prompts-dialog');
  dialog.dataset.projectId = project.id;
  dialog.dataset.jobId = project.job.id;
  requireElement('#job-prompts-status').textContent = 'Loading prompt…';
  requireElement('#job-prompts-status').hidden = false;
  requireElement('#job-prompts-content').hidden = true;
  requireElement<HTMLSelectElement>('#job-prompt-stage').innerHTML = '';
  requireElement('#job-prompt-text').textContent = '';
  jobPromptFiles = [];
  jobInputKind = 'prompt';
  dialog.showModal();
  loadJobPrompts();
}

// Retain finished progress until it is closed manually or five minutes have passed.
function renderJob() {
  clearInterval(jobElapsedTimer);
  clearTimeout(jobDismissalTimer);
  const panel = requireElement('#job-panel');
  const project = currentJobProject();
  const job = project?.job;
  requireElement<HTMLButtonElement>('#last-analysis').disabled = !project || deletingProject;
  const analysisDialog = requireElement<HTMLDialogElement>('#last-analysis-dialog');
  if (analysisDialog.open) {
    if (project && analysisDialog.dataset.projectId === project.id)
      updateLastAnalysisDialog(project);
    else analysisDialog.close();
  }
  const promptDialog = requireElement<HTMLDialogElement>('#job-prompts-dialog');
  if (promptDialog.open) {
    if (promptDialog.dataset.projectId !== project?.id || promptDialog.dataset.jobId !== job?.id)
      promptDialog.close();
    else loadJobPrompts();
  }
  if (!project || !job || job.kind === 'index' || jobDismissals.isDismissed(project.id, job)) {
    panel.innerHTML = '';
    delete panel.dataset.signature;
    delete panel.dataset.jobId;
    delete panel.dataset.latestMessage;
    return;
  }

  const busy = isActiveJob(job);
  const completed = job.status === 'completed';
  const messages = getJobMessages(job);
  const resultLinks = getJobAnalysisTargets(project).map(
    // Open the active analysis view or its saved result from any other tab.
    (target) => ({
      href: projectUrl(target.tab, target.selection, project.id),
      label: target.label,
    }),
  );
  const signature = JSON.stringify([
    project.id,
    job.id,
    job.kind,
    job.assistant,
    job.status,
    job.stage,
    job.startedAt,
    job.finishedAt,
    messages,
    job.coverage,
    resultLinks,
  ]);

  // Polling unchanged progress must not replay the incoming-message animation.
  if (!panel.firstElementChild || panel.dataset.signature !== signature) {
    const newMessage =
      panel.dataset.jobId === job.id && panel.dataset.latestMessage !== messages.at(-1)?.message;
    panel.innerHTML = renderJobProgress(job, {
      busy,
      completed,
      messages,
      newMessage,
      jobTypeLabels: JOB_TYPE_LABELS,
      resultLinks,
      actionsOpen: panel.dataset.jobId === job.id &&
        Boolean(panel.querySelector('.job-actions[open]')),
    });
    panel.dataset.signature = signature;
    panel.dataset.jobId = job.id;
    panel.dataset.latestMessage = messages.at(-1)?.message || '';
  }

  updateJobElapsedTime();
  if (job.status === 'running') jobElapsedTimer = setInterval(updateJobElapsedTime, 1000);
  const dismissalDelay = getJobDismissalDelay(job);
  if (dismissalDelay !== null) jobDismissalTimer = setTimeout(renderJob, dismissalDelay);
}

// Update project metadata, action availability, and source freshness notices.
function updateHeader() {
  if (!data) return;
  const busy = isActiveJob(data.job);
  document.title = `${data.name} · CodeScope`;
  requireElement('#project-info-title').textContent = data.name;
  requireElement('#project-actions-name').textContent = data.name;
  requireElement('#project-path').textContent = data.root || '';
  requireElement('#project-path').title = data.root || '';
  requireElement<HTMLButtonElement>('#project-info').disabled = deletingProject;
  requireElement<HTMLButtonElement>('#delete-project').disabled = deletingProject;
  requireElement<HTMLButtonElement>('#rename-project').disabled =
    deletingProject || renamingProject;
  requireElement<HTMLButtonElement>('#delete-node').disabled = busy || deletingNode;
  requireElement<HTMLButtonElement>('#delete-node').title = busy
    ? 'Wait for the current analysis to finish before editing this diagram.'
    : 'Delete this node and its connections from the saved diagram';

  requireElement<HTMLAnchorElement>('.brand').href = projectUrl(DEFAULT_PROJECT_TAB);
  const messages = [];
  if (data.warnings?.length) messages.push(data.warnings.join(' '));
  requireElement('#notice').innerHTML = messages.length
    ? /* HTML */ `
        <div class="warning">${escape(messages.join(' '))}</div>
      `
    : '';
  renderJob();
}

// Reload the registered projects and update the project picker.
async function loadProjects({ startup = false } = {}) {
  const sequence = loadSequence;
  let result: { projects: ProjectSummary[] };
  try {
    result = await fetchJson('/api/projects');
  } catch (error) {
    if (!startup || !(error instanceof LocalConnectionError)) throw error;
    // Allow a restarting listener to come back before repeating the initial read once.
    await new Promise((resolve) => setTimeout(resolve, STARTUP_RETRY_DELAY_MS));
    if (sequence !== loadSequence) return;
    result = await fetchJson('/api/projects');
  }
  if (sequence !== loadSequence) return;

  const sameOptions = projects.length > 0 && projects.length === result.projects.length &&
    result.projects.every(
      // Preserve search and keyboard selection when only job metadata changes.
      (project, index) =>
        project.id === projects[index].id && project.name === projects[index].name,
    );
  projects = result.projects;
  watchActiveAnalysisJobs(projects);
  if (!sameOptions) renderProjectPicker();
  if (currentRoute().id !== data?.id) renderJob();
}

// Check whether this browser can display a notification from a background tab.
function supportsDesktopNotifications() {
  return typeof window.Notification?.requestPermission === 'function';
}

// Respect the browser's current permission as well as the CodeScope preference.
function canSendAnalysisNotifications() {
  return desktopNotificationsEnabled && supportsDesktopNotifications() &&
    Notification.permission === 'granted';
}

// Follow running jobs from the project picker, even after navigating to another project.
function watchActiveAnalysisJobs(registry: ProjectSummary[]) {
  if (!canSendAnalysisNotifications()) return;
  for (const { id, job } of registry) {
    if (isActiveJob(job)) watchAnalysisJob(id, job);
  }
}

// Track a job as soon as the server accepts it, including runs that finish between polls.
function watchAnalysisJob(projectId: string, job?: BrowserJob | null) {
  if (!canSendAnalysisNotifications() || !job?.id || !Object.hasOwn(JOB_TYPE_LABELS, job.kind))
    return;
  notificationJobs.set(job.id, projectId);
  scheduleAnalysisNotificationPoll();
}

// Check the lightweight registry only while there are analysis jobs to follow.
function scheduleAnalysisNotificationPoll() {
  if (notificationPollPending || notificationPollTimer || !notificationJobs.size ||
    !canSendAnalysisNotifications()) return;
  notificationPollTimer = setTimeout(pollAnalysisNotifications, ANALYSIS_NOTIFICATION_INTERVAL_MS);
}

// Match each watched job by ID and alert once when it completes or fails in the background.
async function pollAnalysisNotifications() {
  notificationPollTimer = undefined;
  if (!canSendAnalysisNotifications()) return;
  notificationPollPending = true;
  const watched = new Map(notificationJobs);

  try {
    const { projects: registry } = await fetchJson<{ projects: ProjectSummary[] }>('/api/projects');
    for (const [jobId, id] of watched) {
      if (!notificationJobs.has(jobId)) continue;
      const project = registry.find(
        // A removed project or a replacement job ends this watch.
        (entry) => entry.id === id && entry.job?.id === jobId,
      );
      if (isActiveJob(project?.job)) continue;
      notificationJobs.delete(jobId);
      if (project?.job && ['completed', 'failed'].includes(project.job.status) &&
          !document.hasFocus())
        void showAnalysisNotification(project);
    }
    watchActiveAnalysisJobs(registry);
  } catch {
    // Keep pending watches for the next check if the server is temporarily unavailable.
  } finally {
    notificationPollPending = false;
    scheduleAnalysisNotificationPoll();
  }
}

// Prepare persistent notifications when the server and browser can serve the worker.
function getAnalysisNotificationRegistration() {
  const worker = navigator.serviceWorker;
  if (!worker || !window.ServiceWorkerRegistration?.prototype.showNotification) return;

  notificationRegistration ??= worker.register(ANALYSIS_NOTIFICATION_WORKER)
    .then(
      // Wait for the worker to activate before sending an alert.
      () => worker.ready,
    )
    .catch(
      // A server started before the asset was added can still serve page-based alerts.
      (error) => console.info('Using browser notifications:', errorMessage(error)),
    );
  return notificationRegistration;
}

// Alert the user about a finished analysis and link to its saved result.
async function showAnalysisNotification({ id, name, job }: ProjectSummary) {
  if (!job) return;
  const kind = JOB_TABS[job.kind] ?? job.kind;
  if (!isAnalysisKind(kind)) return;
  const completed = job.status === 'completed';
  const tab = completed ? kind : 'new-analysis';
  const selection = completed && !['directories', 'endpoints'].includes(job.kind)
    ? job.resultId || job.analysisId || ''
    : '';
  const title = completed ? 'Analysis ready' : 'Analysis failed';
  const href = projectUrl(tab, selection, id);
  try {
    await deliverDesktopNotification(title, {
      body: `${name} · ${JOB_TYPE_LABELS[job.kind] || 'Analysis'}`,
      tag: `codescope-analysis-${job.id}`,
    }, href, { backgroundOnly: true });
  } catch (error) {
    console.warn('Could not show the desktop notification:', errorMessage(error));
  }
}

// Try the service worker first and fall back to a notification from the open tab.
async function deliverDesktopNotification(
  title: string, options: NotificationOptions & { renotify?: boolean }, href: string,
  { backgroundOnly = false } = {},
) {
  const registration = await getAnalysisNotificationRegistration();
  if (registration) {
    try {
      // Tabs watching the same job share a tag, so the browser can reuse its alert.
      if (backgroundOnly && (await registration.getNotifications({ tag: options.tag })).length)
        return true;
      if (!canSendAnalysisNotifications() || (backgroundOnly && document.hasFocus())) return false;
      await registration.showNotification(title, { ...options, data: { href } });
      return true;
    } catch (error) {
      console.info('Using browser notifications:', errorMessage(error));
    }
  }

  if (!canSendAnalysisNotifications() || (backgroundOnly && document.hasFocus())) return false;
  const alert = new Notification(title, { ...options, requireInteraction: true });
  // Bring the existing tab forward and open the result when the alert has one.
  alert.addEventListener('click', () => {
    window.focus();
    alert.close();
    if (href !== currentRouteLocation()) void navigate(href);
  });
  return true;
}

// Preserve the default snapshot's short URL when switching between exported projects.
function projectPickerHref(id: string) {
  const route = projectUrl(DEFAULT_PROJECT_TAB, '', id);
  if (!IS_DEMO) return route;

  const url = new URL(location.href);
  if (id === projects[0].id) url.searchParams.delete('project');
  else url.searchParams.set('project', id);
  url.hash = route;
  return url.href;
}

// Show the route's project immediately, even while its initial scan is still loading.
function syncProjectPicker() {
  const { id } = currentRoute();
  // Follow the selected ID across renames and browser history changes.
  const project = projects.find((entry) => entry.id === id);
  const name = project?.name ?? id ?? 'Choose project';
  requireElement('#project-picker-name').textContent = name;
  projectPicker.trigger.setAttribute('aria-label', `Choose project, ${name}`);
  projectPicker.trigger.title = name;
  projectPicker.menu.inert = deletingProject || !projects.length ||
    (IS_DEMO && projects.length === 1);
  if (projectPicker.menu.inert) projectPicker.menu.open = false;

  for (const link of projectPicker.results.querySelectorAll('a')) {
    if (link.dataset.projectId === id) link.setAttribute('aria-current', 'true');
    else link.removeAttribute('aria-current');
  }
}

// Rebuild choices only when a project is added, removed or renamed.
function renderProjectPicker() {
  projectPicker.results.innerHTML = renderProjectLinks(projects, projectPickerHref);
  projectPicker.refreshOptions();
  requireElement<HTMLDetailsElement>('#project-actions').hidden = !projects.length;
  syncProjectPicker();
}

// Open a newly finished analysis and keep the chooser reachable through browser Back.
function selectCompletedAnalysis(previous: BrowserProject | undefined, project: BrowserProject) {
  const job = project.job;
  if (job?.status !== 'completed' || job.analysisId) return;
  if (previous?.id !== project.id || previous.job?.id !== job.id ||
    !isActiveJob(previous.job)) return;

  const [target] = getJobAnalysisTargets(project);
  if (!target) return;
  const { tab } = currentRoute();
  const url = projectUrl(target.tab, target.selection);
  if (tab === 'new-analysis' && !newAnalysisDialog.open) history.pushState(null, '', url);
  else if (tab === target.tab) history.replaceState(null, '', url);
}

// Show and poll scan progress only if the inventory is still loading after one second.
function scheduleScanProgress(id: string, initial: boolean, signal: AbortSignal) {
  const panel = requireElement('#scan-panel');

  // Keep the last known count if a progress request fails while the inventory is loading.
  async function pollScanProgress() {
    try {
      const { progress } = await fetchJson<{ progress: ScanProgress | null }>(
        projectApiUrl('scan-progress', id), { signal },
      );
      if (!signal.aborted && progress) {
        const { processed, total } = progress;
        const bar = requireElement<HTMLProgressElement>('progress', panel);
        const label = requireElement('[role="status"]', panel);
        bar.max = total || 1;
        bar.value = processed;
        const count = `${processed.toLocaleString()} of ${total.toLocaleString()} files scanned`;
        if (label.textContent !== count) label.textContent = count;
      }
    } catch {
      // The inventory request reports any terminal scan error.
    }
    if (!signal.aborted) timer = setTimeout(pollScanProgress, SCAN_PROGRESS_INTERVAL_MS);
  }

  // Fast scans finish before either the panel or a progress request is needed.
  let timer = setTimeout(() => {
    panel.innerHTML = renderScanProgress(currentJobProject()?.name || id, initial);
    pollScanProgress();
  }, SCAN_PROGRESS_DELAY_MS);

  // Remove this project's indicator before a newer request takes over the panel.
  signal.addEventListener('abort', () => {
    clearTimeout(timer);
    panel.replaceChildren();
  }, { once: true });
}

// Remove stale content and actions before displaying a different project's first scan.
function clearPreviousProject(id: string) {
  data = undefined;
  const name = currentJobProject()?.name || id;
  directoryNavigation = { expanded: new Set(['']), query: '' };
  scanNavigation = { expanded: new Set(['']), query: '' };
  openClassCatalogId = undefined;
  classCatalogQueries.clear();
  hiddenScanLanguages.clear();
  detailState.clear();
  ++sourceRequest;
  for (const dialog of [
    'source', 'action', 'modify-analysis', 'rename-project', 'project-info', 'delete-node',
    'node', 'architecture-connection', 'noun-details', 'endpoint-info', 'disk-layout-path',
    'sequence-details', 'class-connection', 'database-info',
    'analysis-changes', 'analysis-prompts', 'rename-analysis',
  ]) requireElement<HTMLDialogElement>(`#${dialog}-dialog`).close('cancel');

  projectTabBar.hidden = true;
  requireElement('#view').replaceChildren();
  requireElement('#notice').replaceChildren();
  requireElement<HTMLDetailsElement>('#project-actions').open = false;
  requireElement('#project-actions-name').textContent = name;
  requireElement<HTMLAnchorElement>('.brand').href = projectUrl(DEFAULT_PROJECT_TAB, '', id);
  document.title = `${name} · CodeScope`;
  for (const button of ['project-info', 'rename-project', 'delete-project'])
    requireElement<HTMLButtonElement>(`#${button}`).disabled = true;
  ask.refresh();
}

// Check whether this response contains the inventory required by the destination tab.
function canRenderProjectTab(project: BrowserProject | undefined, tab: ProjectTab) {
  if (!project || !Object.hasOwn(getProjectTabCounts(project), tab)) return false;
  if (tab === 'code-scan') return Boolean(project.codeScan);
  return tab !== 'directories' || Boolean(project.tree);
}

// Update only the status and evidence links so open menus, slides, and fullscreen survive.
function refreshVisibleFileCheck() {
  const controls = findElement('#view .analysis-header-controls');
  const comparison = getSelectedAnalysis()?.sourceComparison;
  if (!controls || !comparison) return;

  const badge = controls.querySelector('.analysis-changes');
  const focused = badge && document.activeElement === badge;
  badge?.remove();
  controls.insertAdjacentHTML('afterbegin', renderFileCheckBadge(comparison));
  if (focused) findElement('button.analysis-changes', controls)?.focus({ preventScroll: true });

  const notice = findElement('#view .analysis-freshness');
  if (notice) (notice.closest('.directory-analysis-controls') || notice).remove();
  controls.closest('.content-heading')?.insertAdjacentHTML(
    'afterend', renderAnalysisFreshness(comparison),
  );

  const stale = new Set(comparison.staleCitations);
  const links = document.querySelectorAll<HTMLButtonElement>(
    '#view [data-citation-id], dialog[open] [data-citation-id]',
  );
  for (const link of links) {
    const changed = stale.has(link.dataset.citationId ?? '');
    link.classList.toggle('stale-source', changed);
    link.title = sourcePreviewTitle(changed);
  }
  const source = requireElement<HTMLDialogElement>('#source-dialog');
  if (source.open && source.dataset.excerptId)
    requireElement('#source-stale-status').hidden = !stale.has(source.dataset.excerptId);
  if (comparison.available && requireElement<HTMLDialogElement>('#analysis-changes-dialog').open)
    openAnalysisChanges();
}

// Display a project response, preserving the active view when only its source check changed.
function displayProject(next: BrowserProject, forceRender: boolean) {
  const previous = data;
  const route = currentRouteLocation();
  data = next;
  updateHeader();
  selectCompletedAnalysis(previous, next);
  let { tab } = currentRoute();
  if (!Object.hasOwn(getProjectTabCounts(next), tab)) {
    tab = DEFAULT_PROJECT_TAB;
    history.replaceState(null, '', projectUrl(tab));
  }
  if (!canRenderProjectTab(next, tab)) return false;

  const changed = previous?.id !== next.id || previous?.version !== next.version ||
    previous?.name !== next.name || previous?.job?.status !== next.job?.status ||
    (tab === 'directories' && previous?.treeVersion !== next.treeVersion) ||
    (tab === 'code-scan' && previous?.sourceVersion !== next.sourceVersion);
  if (forceRender || changed || route !== currentRouteLocation()) render();
  else refreshVisibleFileCheck();
  return true;
}

// Fetch saved content for reading, and request the inventory only for views that use it.
function projectReadPath(tab: ProjectTab, checkFiles: boolean) {
  if (tab === 'code-scan' || (tab === 'directories' && checkFiles)) return '';
  if (tab === 'directories') return 'saved?directories=1';
  if (checkFiles && Object.hasOwn(ANALYSIS_TYPES, tab)) return 'file-check';
  return 'saved';
}

// Complete a saved view's background check without disturbing the reader on failure.
async function loadFileCheck(
  id: string, tab: ProjectTab, comparison: BrowserComparison | undefined, signal: AbortSignal,
) {
  let checked;
  try {
    checked = await fetchJson<BrowserProject>(
      projectApiUrl(projectReadPath(tab, true), id), { signal },
    );
  } catch (error) {
    if (signal.aborted || id !== currentRoute().id) return;
    if (!comparison?.pending) throw error;
    Object.assign(comparison, { pending: false, failed: true });
    refreshVisibleFileCheck();
    return;
  }

  if (signal.aborted || id !== currentRoute().id) return;
  if (!displayProject(checked, false)) await loadCurrentProject();
}

// Render the static snapshot or load the current local project and poll active jobs.
async function loadCurrentProject({
  quiet = false, initial = false, showCachedRoute = false, registryLoaded = false,
} = {}) {
  if (deletingProject) return;
  if (!quiet) {
    savedPicker.menu.open = false;
    projectPicker.menu.open = false;
  }
  if (analysisPromptsDialog.open && analysisPromptsDialog.dataset.route !== currentRouteLocation())
    analysisPromptsDialog.close();
  if (scanLanguagesDialog.open && scanLanguagesDialog.dataset.route !== currentRouteLocation())
    scanLanguagesDialog.close();
  if (newAnalysisDialog.open && newAnalysisDialog.dataset.route !== currentRouteLocation())
    newAnalysisDialog.close();
  if (renameAnalysisDialog.open && renameAnalysisDialog.dataset.route !== currentRouteLocation())
    renameAnalysisDialog.close('cancel');
  if (IS_DEMO) return render();
  const { id, tab, selection } = currentRoute();
  if (!id) return;

  // Each drill is already loaded in full. Keep the ongoing file check and job poll alive
  // when moving between its levels, including through browser Back and Forward.
  if (showCachedRoute && tab === 'architecture-drill' && id === data?.id) {
    const displayed = findElement('.drill-content')?.dataset.drillId;
    const requested = selection.split('/')[0] || data.architectureDrills[0]?.id;
    if (displayed && displayed === requested) return render();
  }

  clearTimeout(pollTimer);
  projectRequest?.abort();
  const request = new AbortController();
  projectRequest = request;
  const sequence = ++loadSequence;
  const opening = id !== data?.id;
  const cachedRoute = showCachedRoute && !opening && canRenderProjectTab(data, tab);
  if (opening) clearPreviousProject(id);
  else if (showCachedRoute && !cachedRoute) requireElement('#view').replaceChildren();
  if (tab === 'code-scan' && (opening || !data?.codeScan))
    scheduleScanProgress(id, initial, request.signal);
  if (cachedRoute) render();
  if (!quiet) {
    syncProjectPicker();
    renderJob();
  }
  // Refresh picker metadata independently so a slow scan cannot hold up the progress card.
  const registryUpdate = registryLoaded ? undefined : loadProjects().catch(() => {
    // The last registry remains usable and the project response also includes its job.
  });

  try {
    const path = projectReadPath(tab, quiet);
    const next = await fetchJson<BrowserProject>(
      projectApiUrl(path, id), { signal: request.signal },
    );
    if (request.signal.aborted || id !== currentRoute().id) return;

    try {
      localStorage.setItem('codescope-project', id);
    } catch {
      /* Preference storage is optional. */
    }

    if (!displayProject(next, !quiet && !cachedRoute)) return loadCurrentProject();
    const visibleTab = currentRoute().tab;
    const comparison = getSelectedAnalysis()?.sourceComparison;
    if (path.startsWith('saved') && (comparison?.pending || visibleTab === 'directories'))
      await loadFileCheck(id, visibleTab, comparison, request.signal);
    if (request.signal.aborted || id !== currentRoute().id) return;
    if (isActiveJob(data?.job))
      pollTimer = setTimeout(
        // Poll an active job without rebuilding an unchanged view.
        () => loadCurrentProject({ quiet: true }),
        2000,
      );
  } catch (error) {
    if (sequence !== loadSequence || id !== currentRoute().id) return;
    showError(errorMessage(error));
    if (data?.id !== id || !canRenderProjectTab(data, currentRoute().tab))
      requireElement('#view').innerHTML = renderProjectLoadError();
    await registryUpdate;
    if (sequence !== loadSequence || id !== currentRoute().id) return;
    if (quiet || isActiveJob(currentJobProject()?.job))
      pollTimer = setTimeout(
        // Retry a failed background poll after a short delay.
        () => loadCurrentProject({ quiet: true }),
        4000,
      );
  } finally {
    request.abort();
  }
}

// Fill the shared confirmation dialog and accept only its explicit confirm button.
function showActionConfirmation({
  title, description, confirmLabel, cancelLabel = 'No, go back',
  usage = '', result = '', confirmClass = 'button danger',
}: {
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  usage?: string;
  result?: string;
  confirmClass?: string;
}) {
  const dialog = requireElement<HTMLDialogElement>('#action-dialog');
  if (!data || dialog.open) return Promise.resolve(false);
  requireElement('#action-project').textContent = data.name;
  requireElement('#action-title').textContent = title;
  requireElement('#action-description').textContent = description;
  requireElement('#cancel-action').textContent = cancelLabel;
  const usageText = requireElement('#action-usage');
  usageText.textContent = usage;
  usageText.hidden = !usage;
  const resultText = requireElement('#action-result');
  resultText.textContent = result;
  resultText.hidden = !result;
  const confirmButton = requireElement<HTMLButtonElement>('#confirm-action');
  confirmButton.textContent = confirmLabel;
  confirmButton.className = confirmClass;
  dialog.returnValue = '';

  return new Promise<boolean>(
    // Wait for the confirmation dialog to close.
    (resolve) => {
      // Cancel, Escape, and closing the backdrop all leave the action unconfirmed.
      dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), { once: true });
      dialog.showModal();
    },
  );
}

// Explain the consequences of deleting the current project.
function confirmProjectDeletion() {
  if (!data) return Promise.resolve(false);
  return showActionConfirmation({
    title: 'Delete project?',
    description: `Delete “${data.name}” from CodeScope? This removes all saved analyses and ` +
      'debugging job history. This cannot be undone.',
    usage: 'Any queued or running analysis for this project will be stopped.',
    result: data.root ? `Your source directory stays in place: ${data.root}.`
      : 'Your source directory stays in place.',
    confirmLabel: 'Yes, delete project',
  });
}

// Resolve the selected result's title by its stable ID.
function analysisTitle(kind: AnalysisKind, id?: string) {
  if (kind === 'directories') return 'Directories';
  const collection = ANALYSIS_TYPES[kind].collection;
  return (
    (collection ? data?.[collection] : undefined)?.find(
      // Use the captured ID so changing selection cannot delete a different result.
      (analysis) => analysis.id === id,
    )?.title || 'this analysis'
  );
}

// Confirm removal of one saved analysis using the shared confirmation dialog.
function confirmAnalysisDeletion(title: string) {
  return showActionConfirmation({
    title: 'Delete analysis?',
    description: `Delete “${title}”? This removes its saved result and cannot be undone.`,
    usage: 'Your other analyses and source files stay in place.',
    result: 'You can run a new analysis later.',
    confirmLabel: 'Delete analysis',
    confirmClass: 'button danger delete-analysis-confirm',
  });
}

// Build the endpoint for one saved analysis rather than starting a new result.
function analysisActionUrl(projectId: string, kind: AnalysisKind, id: string, action: string) {
  return `/api/projects/${projectId}/analyses/${kind}/${encodeURIComponent(id)}/${action}`;
}

// Restore this project's prompt and keep edits when its dialog is dismissed.
function restoreAnalysisDraft(input: HTMLTextAreaElement, id: string, kind: AnalysisKind) {
  const drafts = analysisDrafts.get(id) ?? new Map<AnalysisKind, string>();
  analysisDrafts.set(id, drafts);
  input.value = drafts.get(kind) ?? '';

  // Retain the user's draft and clear errors as they edit.
  input.addEventListener('input', () => {
    drafts.set(kind, input.value);
    input.setCustomValidity('');
    requireElement('#new-analysis-error').textContent = '';
  });
}

// Fetch eligible folders only when the user selects a directory-scoped graph.
function bindClassGraphScope(id: string) {
  const scope = requireElement<HTMLFieldSetElement>('.class-graph-scope', newAnalysisForm);
  const folder = requireElement<HTMLElement>('.graph-directory', scope);
  const select = requireElement<HTMLSelectElement>('select', scope);
  const errorNotice = requireElement('#new-analysis-error');
  let requested = false;

  // A required, enabled selection prevents the directory option from submitting a blank path.
  scope.addEventListener('change', async () => {
    const scoped = Boolean(scope.querySelector('input[value="directory"]:checked'));
    folder.hidden = !scoped;
    select.disabled = !scoped;
    errorNotice.textContent = '';
    if (!scoped || requested) return;
    requested = true;

    try {
      const paths = IS_DEMO
        ? (data?.tree ? flattenTree(data.tree) : []).flatMap(
          // Static demos already contain the exported directory tree.
          (node) => node.type === 'directory' && node.path ? [node.path] : [],
        )
        : (await fetchJson<{ directories: string[] }>(
          projectApiUrl('class-graph-directories', id),
        )).directories;
      if (!select.isConnected) return;
      select.innerHTML = renderClassDirectoryOptions(paths);
    } catch (error) {
      requested = false;
      if (!select.isConnected || !newAnalysisDialog.open || select.disabled) return;
      select.options[0].textContent = 'Could not load directories';
      errorNotice.textContent = errorMessage(error);
    }
  });
}

// Open the configured prompt, scope selector or confirmation before starting a job.
function chooseNewAnalysis(kind?: string) {
  const { id, tab } = currentRoute();
  if (!id || !isAnalysisKind(kind) || !data || id !== data.id || deletingProject ||
    newAnalysisDialog.open || isAnalysisBusy() || (tab !== 'new-analysis' && tab !== kind)) return;

  const type = ANALYSIS_TYPES[kind];
  const action = getNewAnalysisAction(type, tab, getProjectTabCounts(data)[kind]);
  if (action === 'run') {
    runAnalysisAction('run', kind);
    return;
  }

  const savedUrl = tab === 'new-analysis' ? projectUrl(kind) : undefined;
  newAnalysisForm.innerHTML = renderNewAnalysisFormContent(kind, data.name, savedUrl);
  if (type.field === 'directory') bindClassGraphScope(id);
  else if (type.field) {
    const input = requireElement<HTMLTextAreaElement>('textarea', newAnalysisForm);
    restoreAnalysisDraft(input, id, kind);
  }
  newAnalysisDialog.dataset.route = currentRouteLocation();
  newAnalysisDialog.dataset.kind = kind;
  newAnalysisDialog.showModal();
}

// Start the requested analysis and hand the accepted job to the existing progress view.
async function submitNewAnalysis(event: SubmitEvent) {
  event.preventDefault();
  const { id } = currentRoute();
  const { kind } = newAnalysisDialog.dataset;
  if (!id || !isAnalysisKind(kind) || !newAnalysisDialog.open ||
    newAnalysisDialog.dataset.route !== currentRouteLocation() ||
    data?.id !== id || deletingProject || isAnalysisBusy()) return;

  const input = newAnalysisForm.querySelector('textarea');
  const directory = newAnalysisForm.querySelector<HTMLSelectElement>('select[name="directory"]');
  if (directory && !directory.reportValidity()) return;
  const prompt = input?.value.trim();
  if (input?.required && !prompt) {
    input.setCustomValidity('Enter a request before starting the analysis.');
    input.reportValidity();
    return;
  }
  if (blockDemoAction()) return;

  const button = requireElement<HTMLButtonElement>('[type="submit"]', newAnalysisForm);
  const label = button.textContent;
  const errorNotice = requireElement('#new-analysis-error');
  errorNotice.textContent = '';
  analysisActionPending = true;
  if (input) input.readOnly = true;
  button.disabled = true;
  button.textContent = 'Starting…';

  try {
    const body = input ? { [input.name]: prompt }
      : directory && !directory.disabled ? { directory: directory.value } : {};
    const job = await postJson<BrowserJob>(projectApiUrl(kind, id), body);
    watchAnalysisJob(id, job);
    analysisDrafts.get(id)?.delete(kind);
    if (data?.id !== id || currentRoute().id !== id) return;
    data.job = job;
    newAnalysisDialog.close();
    renderJob();
  } catch (error) {
    if (newAnalysisDialog.open) errorNotice.textContent = errorMessage(error);
    else if (currentRoute().id === id) showError(errorMessage(error));
    return;
  } finally {
    analysisActionPending = false;
    if (input) input.readOnly = false;
    button.disabled = false;
    button.textContent = label;
    if (data && data.id === currentRoute().id) render();
  }

  await loadCurrentProject();
}

// Collect a modification request while preserving an unsent draft for this result.
function promptForAnalysisModification(kind: AnalysisKind, id: string) {
  const dialog = requireElement<HTMLDialogElement>('#modify-analysis-dialog');
  if (!data || dialog.open) return Promise.resolve(null);
  const key = `${data.id}:${kind}:${id}`;
  const input = requireElement<HTMLTextAreaElement>('#modification-prompt');
  requireElement('#modify-analysis-name').textContent = analysisTitle(kind, id);
  input.value = modificationDrafts.get(key) || '';
  input.setCustomValidity('');
  dialog.returnValue = '';
  dialog.dataset.route = currentRouteLocation();

  return new Promise<string | null>(
    // Resolve only an explicit submission and retain the text after cancellation.
    (resolve) => {
      // Store the draft before the next rendering can change the selected analysis.
      dialog.addEventListener(
        'close',
        () => {
          modificationDrafts.set(key, input.value);
          resolve(dialog.returnValue === 'modify' ? input.value.trim() : null);
        },
        { once: true },
      );
      dialog.showModal();
    },
  );
}

// Collect a new display title for the selected analysis.
function promptForAnalysisTitle(kind: AnalysisKind, id: string) {
  const input = requireElement<HTMLInputElement>('#analysis-title');
  input.value = analysisTitle(kind, id);
  input.maxLength = MAX_ANALYSIS_TITLE_LENGTH;
  renameAnalysisDialog.dataset.route = currentRouteLocation();
  renameAnalysisDialog.returnValue = '';

  return new Promise<string | null>(
    // Read the new title only after an explicit save.
    (resolve) => {
      // Dismissal leaves the saved title alone.
      renameAnalysisDialog.addEventListener(
        'close',
        () => resolve(renameAnalysisDialog.returnValue === 'save' ? input.value.trim() : null),
        { once: true },
      );
      renameAnalysisDialog.showModal();
      input.select();
    },
  );
}

// Apply one menu action and select its resulting copy or remaining analyses.
async function runAnalysisAction(action: AnalysisAction, kind: AnalysisKind, id = '') {
  if (
    !data ||
    data.id !== currentRoute().id ||
    analysisActionPending ||
    deletingProject ||
    isActiveJob(data.job)
  )
    return;
  if (!['modify', 'delete'].includes(action) && blockDemoAction()) return;
  const projectId = data.id;
  const pathname = currentRouteLocation();
  analysisActionPending = true;

  try {
    if (action === 'delete' && !(await confirmAnalysisDeletion(analysisTitle(kind, id)))) return;
    let body = {};
    if (action === 'modify') {
      const prompt = await promptForAnalysisModification(kind, id);
      if (!prompt) return;
      body = { prompt };
    } else if (action === 'rename') {
      const title = await promptForAnalysisTitle(kind, id);
      if (!title) return;
      body = { title };
    }
    if (data?.id !== projectId || currentRouteLocation() !== pathname) return;
    render();
    const url = action === 'run' ? projectApiUrl(kind, projectId)
      : analysisActionUrl(projectId, kind, id, action);
    const result = await postJson<AnalysisActionResult>(url, body);
    const startsJob = 'status' in result;
    if (startsJob) watchAnalysisJob(projectId, result);
    if (action === 'modify') modificationDrafts.delete(`${projectId}:${kind}:${id}`);
    if (data?.id !== projectId || currentRoute().id !== projectId) return;
    if (startsJob) data.job = result;
    else if (['duplicate', 'delete'].includes(action) && currentRouteLocation() === pathname)
      history.replaceState(
        null,
        '',
        projectUrl(kind, action === 'duplicate' ? result.analysisId : ''),
      );
    await loadCurrentProject();
  } catch (error) {
    showError(errorMessage(error));
  } finally {
    analysisActionPending = false;
    if (data && data.id === currentRoute().id) {
      render();
      if (data.id === projectId && (currentRouteLocation() === pathname ||
        currentRoute().tab === kind)) {
        const trigger = action === 'run'
          ? `[data-new-analysis="${kind}"]:enabled`
          : '.analysis-actions > summary';
        findElement(trigger)?.focus({ preventScroll: true });
      }
    }
  }
}

// Confirm, submit, or retry a project job and refresh its state.
async function runAction(action: string) {
  const project = ['retry', 'cancel'].includes(action) ? currentJobProject() : data;
  if (!project || project.id !== currentRoute().id || deletingProject || analysisActionPending)
    return;
  const projectId = project.id;

  try {
    if (action === 'delete' && !(await confirmProjectDeletion())) return;
    if (currentRoute().id !== projectId || blockDemoAction()) return;
    if (action === 'delete') {
      await deleteCurrentProject(projectId);

      return;
    }
    if (action === 'retry') {
      const job = project.job;
      if (!job) return;
      const kind = JOB_TABS[job.kind] || job.kind;
      if (!isAnalysisKind(kind)) return;
      const field = ANALYSIS_TYPES[kind].field;
      const retry = await postJson<BrowserJob>(
        job.analysisId
          ? analysisActionUrl(
              projectId,
              kind,
              job.analysisId,
              job.modificationPrompt ? 'modify' : 'rerun',
            )
          : projectApiUrl(kind, projectId),
        job.modificationPrompt
          ? { prompt: job.modificationPrompt }
          : field ? { [field]: job.feature ?? '' } : {},
      );
      watchAnalysisJob(projectId, retry);
    } else await postJson(projectApiUrl(action, projectId));

    await loadCurrentProject();
  } catch (error) {
    showError(errorMessage(error));
  }
}

// Delete saved project data and select a remaining project or the empty workspace.
async function deleteCurrentProject(id: string) {
  deletingProject = true;
  projectRequest?.abort();
  requireElement<HTMLButtonElement>('#project-info').disabled = true;
  requireElement<HTMLButtonElement>('#last-analysis').disabled = true;
  clearTimeout(pollTimer);
  ++loadSequence;
  requireElement<HTMLButtonElement>('#delete-project').disabled = true;
  requireElement('#delete-project-label').textContent = 'Deleting…';
  requireElement<HTMLButtonElement>('#rename-project').disabled = true;
  syncProjectPicker();

  try {
    await postJson(`/api/projects/${id}/delete`);
    analysisDrafts.delete(id);
    await loadProjects();
    if (currentRoute().id === id) {
      ++sourceRequest;
      for (const dialog of document.querySelectorAll<HTMLDialogElement>('dialog[open]'))
        dialog.close('no');
      data = undefined;
      history.replaceState(
        null,
        '',
        projects.length ? projectUrl(DEFAULT_PROJECT_TAB, '', projects[0].id) : '/',
      );
      try {
        localStorage.removeItem('codescope-project');
      } catch {
        /* Browser preference storage is optional. */
      }
    }
  } finally {
    deletingProject = false;
    requireElement('#delete-project-label').textContent = 'Delete';
    requireElement<HTMLButtonElement>('#delete-project').disabled = !data;
    syncProjectPicker();
    if (projects.length) await loadCurrentProject();
    else renderEmptyWorkspace();
  }
}

// Clear project-specific UI when the workspace has no registered projects.
function renderEmptyWorkspace() {
  projectRequest?.abort();
  clearInterval(jobElapsedTimer);
  clearTimeout(jobDismissalTimer);
  disposeSequenceZoom?.();
  disposeSequenceZoom = undefined;
  clearTimeout(pollTimer);
  ++loadSequence;
  ++sourceRequest;
  data = undefined;
  ask.refresh();
  diagramObserver?.disconnect();
  diagramObserver = undefined;
  document.title = 'CodeScope · Understand your projects';
  requireElement<HTMLDetailsElement>('#project-actions').open = false;
  requireElement<HTMLDialogElement>('#project-info-dialog').close();
  requireElement<HTMLDialogElement>('#last-analysis-dialog').close();
  architectureConnectionDialog.close();
  requireElement('#project-info-title').textContent = '';
  requireElement('#project-actions-name').textContent = '';
  requireElement('#project-path').textContent = '';
  requireElement('#project-path').title = '';
  requireElement('#notice').innerHTML = '';
  requireElement('#job-panel').innerHTML = '';
  requireElement<HTMLAnchorElement>('.brand').href = '/';
  savedPicker.menu.open = false;
  projectTabBar.hidden = true;
  for (const button of ['project-info', 'last-analysis', 'rename-project', 'delete-project'])
    requireElement<HTMLButtonElement>(`#${button}`).disabled = true;
  requireElement('#view').innerHTML = renderEmptyProjectWorkspace();
}

// Reflect the saved preference and the browser's current notification permission.
function renderAnalysisNotificationSettings(message = '') {
  const checkbox = requireElement<HTMLInputElement>('#analysis-notifications-enabled');
  const supported = supportsDesktopNotifications();
  const blocked = supported && Notification.permission === 'denied';
  const enabled = canSendAnalysisNotifications();
  checkbox.checked = enabled;
  checkbox.disabled = !supported || blocked || notificationPermissionPending;
  requireElement<HTMLButtonElement>('#send-test-notification').disabled =
    !enabled || notificationTestPending;
  requireElement('#analysis-notification-status').textContent = message ||
    (!supported ? 'Desktop notifications are unavailable in this browser.' :
      blocked ? 'Allow notifications for CodeScope in your browser’s site settings.' : '');
}

// Start or stop watching jobs when the browser-wide CodeScope preference changes.
function applyAnalysisNotificationPreference(enabled: boolean) {
  desktopNotificationsEnabled = enabled;
  if (enabled) {
    watchActiveAnalysisJobs(projects);
    if (data) watchActiveAnalysisJobs([data]);
  } else {
    clearTimeout(notificationPollTimer);
    notificationPollTimer = undefined;
    notificationJobs.clear();
  }
  renderAnalysisNotificationSettings();
}

// Ask for permission when checked, then persist the choice across visits.
async function changeAnalysisNotificationPreference(event: Event) {
  const checkbox = event.currentTarget;
  if (!(checkbox instanceof HTMLInputElement)) return;
  const enabled = checkbox.checked;
  if (enabled && Notification.permission !== 'granted') {
    notificationPermissionPending = true;
    checkbox.disabled = true;
    let permission;
    let message = '';

    try {
      permission = await Notification.requestPermission();
      if (permission === 'default')
        message = 'Choose Allow in the browser prompt to enable notifications.';
    } catch (error) {
      console.warn('Could not request notification permission:', errorMessage(error));
      message = 'Could not open the permission prompt. Check your browser’s site settings.';
    } finally {
      notificationPermissionPending = false;
    }

    if (permission !== 'granted') {
      renderAnalysisNotificationSettings(message);
      return;
    }
  }

  try {
    localStorage.setItem(ANALYSIS_NOTIFICATION_PREFERENCE, enabled ? 'on' : 'off');
  } catch {
    // Keep the preference for this tab when the browser blocks local storage.
  }
  applyAnalysisNotificationPreference(enabled);
  if (enabled) void getAnalysisNotificationRegistration();
}

// Check the same delivery path as finished analyses, even while CodeScope has focus.
async function sendTestNotification() {
  if (notificationTestPending || !canSendAnalysisNotifications()) return;
  notificationTestPending = true;
  renderAnalysisNotificationSettings('Sending test notification…');
  let message = '';

  try {
    const sent = await deliverDesktopNotification('CodeScope test notification', {
      body: 'This is how CodeScope will alert you when an analysis finishes.',
      tag: 'codescope-notification-test',
      renotify: true,
    }, currentRouteLocation());
    if (sent) message = 'Test sent to your browser. Look for a desktop banner.';
  } catch (error) {
    console.warn('Could not send the test notification:', errorMessage(error));
    message = 'Could not send the test. Check notification permissions in your browser.';
  } finally {
    notificationTestPending = false;
    renderAnalysisNotificationSettings(message);
  }
}

// Format a byte count using decimal units and up to two fractional digits.
function formatStorageSize(bytes: number) {
  let size = bytes;
  let unit = 0;
  while (size >= BYTES_PER_STORAGE_UNIT && unit < STORAGE_SIZE_UNITS.length - 1) {
    size /= BYTES_PER_STORAGE_UNIT;
    unit++;
  }

  const formatted = size.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return `${formatted}${STORAGE_SIZE_UNITS[unit]}`;
}

// Load application settings and the browser permission when the dialog opens.
async function showAppSettings() {
  const dialog = requireElement<HTMLDialogElement>('#settings-dialog');
  if (dialog.open) return;

  const request = ++settingsRequest;
  const storage = requireElement('#settings-storage');
  const status = requireElement('#settings-status');
  const { id } = currentRoute();
  const query = id ? `?${new URLSearchParams({ projectId: id })}` : '';
  storage.hidden = true;
  status.textContent = 'Loading storage usage…';
  renderAnalysisNotificationSettings();
  dialog.showModal();
  void loadAssistantPicker(dialog);

  try {
    const { dataDirectory, totalBytes, projectBytes } = await fetchJson<StorageSettings>(
      `/api/settings${query}`,
    );
    if (!dialog.open || request !== settingsRequest) return;

    requireElement('#settings-data-directory').textContent = dataDirectory;
    requireElement('#settings-total-size').textContent = formatStorageSize(totalBytes);
    requireElement('#settings-project-storage').hidden = projectBytes === null;
    if (projectBytes !== null)
      requireElement('#settings-project-size').textContent = formatStorageSize(projectBytes);
    storage.hidden = false;
    status.textContent = '';
  } catch {
    if (!dialog.open || request !== settingsRequest) return;
    status.textContent = 'Could not load the data folder. Close and reopen Settings to retry.';
  }
}

// Copy the displayed path and report the result within the current settings dialog.
async function copyDataDirectory() {
  const dialog = requireElement<HTMLDialogElement>('#settings-dialog');
  const request = settingsRequest;
  const path = requireElement('#settings-data-directory').textContent;
  let message;

  try {
    await navigator.clipboard.writeText(path);
    message = 'Path copied.';
  } catch {
    message = 'Could not copy automatically. You can select and copy the path above.';
  }

  if (dialog.open && request === settingsRequest)
    requireElement('#settings-status').textContent = message;
}

// Show the current project's directory in the Info dialog.
function showProjectInfo() {
  if (!data || deletingProject) return;
  requireElement<HTMLDetailsElement>('#project-actions').open = false;
  requireElement('#project-actions > summary').focus();
  requireElement('#project-info-body').scrollTop = 0;
  requireElement<HTMLDialogElement>('#project-info-dialog').showModal();
}

// Refresh the open report when a poll delivers new progress, preserving text selection otherwise.
function updateLastAnalysisDialog(project: ProjectSummary) {
  requireElement('#last-analysis-project').textContent = project.name;
  const body = requireElement('#last-analysis-body');
  const job = project.job;
  const revision = JSON.stringify([project.id, job?.id, job?.updatedAt, job?.status]);
  if (body.dataset.revision === revision) return;
  body.innerHTML = renderLastAnalysis(job, JOB_TYPE_LABELS);
  body.dataset.revision = revision;
}

// Open the selected project's latest analysis independently of progress-card dismissal.
function showLastAnalysis() {
  const project = currentJobProject();
  if (!project || deletingProject) return;
  requireElement<HTMLDetailsElement>('#project-actions').open = false;
  requireElement('#project-actions > summary').focus();
  const dialog = requireElement<HTMLDialogElement>('#last-analysis-dialog');
  dialog.dataset.projectId = project.id;
  updateLastAnalysisDialog(project);
  dialog.showModal();
  requireElement('#last-analysis-body').scrollTop = 0;
}

// Open display-name editing for the current project with its name selected.
function showRenameProject() {
  if (!data || deletingProject || renamingProject) return;
  requireElement<HTMLDetailsElement>('#project-actions').open = false;
  requireElement('#project-actions > summary').focus();
  const dialog = requireElement<HTMLDialogElement>('#rename-project-dialog');
  dialog.dataset.projectId = data.id;
  requireElement<HTMLInputElement>('#renamed-project-name').value = data.name;
  requireElement('#rename-project-error').textContent = '';
  dialog.showModal();
  requireElement<HTMLInputElement>('#renamed-project-name').focus();
  requireElement<HTMLInputElement>('#renamed-project-name').select();
}

// Save the dialog's project name and refresh visible project labels.
async function saveProjectName(event: SubmitEvent) {
  event.preventDefault();
  const dialog = requireElement<HTMLDialogElement>('#rename-project-dialog');
  const id = dialog.dataset.projectId;
  if (renamingProject || deletingProject || !data || data.id !== id) return;
  if (blockDemoAction()) return;
  const button = requireElement<HTMLButtonElement>('#save-project-name');
  renamingProject = true;
  button.disabled = true;
  button.textContent = 'Saving…';
  requireElement<HTMLButtonElement>('#rename-project').disabled = true;
  requireElement('#rename-project-error').textContent = '';

  try {
    await postJson(`/api/projects/${id}/rename`, {
      name: requireElement<HTMLInputElement>('#renamed-project-name').value.trim(),
    });
    dialog.close();
    if (currentRoute().id === id) await loadCurrentProject();
    else await loadProjects();
  } catch (error) {
    requireElement('#rename-project-error').textContent = errorMessage(error);
  } finally {
    renamingProject = false;
    button.disabled = false;
    button.textContent = 'Save name';
    requireElement<HTMLButtonElement>('#rename-project').disabled = !data || deletingProject;
  }
}

// Open the form for a new local project.
function showAddProject() {
  updateAddProjectButton();
  requireElement('#project-form-error').textContent = '';
  requireElement<HTMLDialogElement>('#project-dialog').showModal();
}

// Show readiness and save the app-wide preference in Settings.
async function loadAssistantPicker(dialog: HTMLDialogElement) {
  const picker = requireElement('[data-assistant]', dialog);
  const status = requireElement('[data-assistant-status]', dialog);
  const options = requireElement('.assistant-options', picker);
  const radios = options.querySelectorAll('input');
  options.hidden = true;
  const info = requireElement<HTMLButtonElement>('#assistant-checks-info');
  info.disabled = true;
  let savedSelection: AssistantStatus['selected'];
  options.inert = true;
  status.textContent = 'Checking assistants…';

  const ASSISTANT_LABELS: Record<AssistantId, AssistantName> = {
    codex: 'Codex',
    claude: 'Claude Code',
    antigravity: 'Antigravity',
  };

  // Reflect only choices that can start a local CLI session.
  function displayAssistants(state: AssistantStatus) {
    savedSelection = state.selected;
    for (const radio of radios) {
      const isReady = state.ready.includes(radio.value as AssistantId);
      radio.checked = radio.value === savedSelection;
      radio.disabled = !isReady;
      if (radio.parentElement) radio.parentElement.hidden = !isReady;
    }
    options.hidden = state.ready.length < 2;
    options.inert = false;
    for (const check of state.checks) {
      const command = check.command.map(
        // Quote executable paths and arguments as a shell would require.
        (arg) => /^[a-zA-Z0-9_./-]+$/.test(arg) ? arg : "'" + arg.replaceAll("'", "'\\''") + "'",
      ).join(' ');
      requireElement(`#${check.id}-check-command`).textContent = command;
      requireElement(`#${check.id}-check-result`).textContent = check.result;
    }
    info.disabled = false;
    if (state.ready.length === 1) {
      status.textContent = state.selected ? ASSISTANT_LABELS[state.selected] : state.message;
    } else {
      status.textContent = savedSelection ? '' : state.message;
    }
  }

  try {
    displayAssistants(await fetchJson<AssistantStatus>('/api/runner'));
  } catch (error) {
    status.textContent = errorMessage(error);
  }

  // Save the preference for every project and Ask conversation.
  picker.onchange = async (event) => {
    if (!(event.target instanceof HTMLInputElement)) return;
    options.inert = true;
    try {
      const { value } = event.target;
      displayAssistants(await postJson<AssistantStatus>('/api/runner', { assistant: value }));
    } catch (error) {
      options.inert = false;
      for (const radio of radios) radio.checked = radio.value === savedSelection;
      status.textContent = errorMessage(error);
    }
  };
}

// A lost response can follow a successful write. Check the registry before asking for a retry.
async function registerProject(path: string, name: string) {
  try {
    return await postJson<ProjectSummary>('/api/projects', { path, name });
  } catch (error) {
    if (!(error instanceof LocalConnectionError)) throw error;

    const registry = await fetchJson<{ projects: ProjectSummary[] }>('/api/projects');
    // Never replay the POST or open a different directory with a matching display name.
    const saved = registry.projects.find((item) => item.root === path && item.name === name);
    if (saved) return saved;
    throw new Error('The connection was interrupted. Try adding the project again.');
  }
}

// Enable registration when a name is present and the form is ready.
function updateAddProjectButton() {
  const name = requireElement<HTMLInputElement>('#new-project-name').value.trim();
  const button = requireElement<HTMLButtonElement>('#submit-project');
  button.disabled = !name || isAddingProject;
  button.textContent = isAddingProject ? 'Adding project…' : 'Add project';
}

// Follow the folder name until the user enters a custom project name.
function syncProjectNameFromDirectory() {
  const name = requireElement<HTMLInputElement>('#new-project-name');
  if (name.value && name.value !== name.dataset.folderName) return;

  const path = requireElement<HTMLInputElement>('#project-directory').value.trim();
  const folderName = path.split(/[/\\]+/).filter(Boolean).at(-1) || '';
  name.value = folderName === '.' || folderName === '..' ? '' : folderName;
  name.dataset.folderName = name.value;
  updateAddProjectButton();
}

// Load projects and restore a saved project or legacy route on startup.
async function initializeApp() {
  const sequence = loadSequence;
  try {
    if (IS_DEMO) {
      await initializeDemo();
      return;
    }
    try {
      desktopNotificationsEnabled = localStorage.getItem(ANALYSIS_NOTIFICATION_PREFERENCE) === 'on';
    } catch {
      // Keep notifications off until enabled in this tab.
    }

    await loadProjects({ startup: true });
    if (sequence !== loadSequence) return;
    if (!projects.length) {
      renderEmptyWorkspace();

      return;
    }

    if (!currentRoute().id) {
      let saved: string | null | undefined;

      try {
        saved = localStorage.getItem('codescope-project');
      } catch {
        /* Use the first project. */
      }

      const id =
        projects.find(
          // Find the browser's previously selected project if it still exists.
          (project) => project.id === saved,
        )?.id || projects[0].id;
      const oldHash = location.hash.match(
        new RegExp(`^#(classes|${PROJECT_TABS.join('|')})(?:/(.*))?$`),
      );
      const current = currentRoute();
      history.replaceState(
        null,
        '',
        projectUrl(
          oldHash ? resolveProjectTab(oldHash[1], oldHash[2]) : current.tab,
          oldHash?.[2] ? decodeURIComponent(oldHash[2]) : current.selection,
          id,
        ),
      );
    }

    await loadCurrentProject({ registryLoaded: true });
  } catch (error) {
    if (sequence !== loadSequence) return;
    requireElement('#project-picker-name').textContent = 'Projects unavailable';
    requireElement('#view').innerHTML = renderWorkspaceLoadError(errorMessage(error));
  }
}

// Resolve a shared demo link against the published catalog before fetching its snapshot.
function getDemoSnapshotUrl() {
  const id = new URLSearchParams(location.search).get('project');
  // The first project also serves earlier links that only specify a tab.
  const index = DEMO_PROJECTS.findIndex((project) => project.id === id);
  const file = index > 0 ? `project-${id}.json` : 'project.json';
  return `./${file}${new URL(import.meta.url).search}`;
}

// Load the exported display data once, including on a direct link to a saved result.
async function initializeDemo() {
  const snapshot = await fetchJson<DemoSnapshot>(DEMO_SNAPSHOT_URL);
  data = snapshot.project;
  demoCitations = snapshot.citations || {};
  demoSourceFiles = new Map(Object.entries(snapshot.sourceFiles || {}));
  projects = DEMO_PROJECTS.length ? DEMO_PROJECTS : [data];
  renderProjectPicker();
  requireElement('.demo-label').hidden = false;
  if (!location.hash.startsWith('#/'))
    history.replaceState(null, '', projectUrl(DEFAULT_PROJECT_TAB));
  updateHeader();
  render();
}

// Mark unpublished sources where their controls appear, including inside detail dialogs.
function updateDemoSourceControls(container: ParentNode) {
  const controls = container.querySelectorAll<HTMLButtonElement>(
    '[data-source], [data-citation-id]',
  );
  for (const control of controls) {
    const { source, citationId } = control.dataset;
    control.disabled = citationId === undefined
      ? !source || !demoSourceFiles.has(source)
      : !Object.hasOwn(demoCitations, citationId);
    if (control.disabled) control.title = 'Source omitted from this demo';
    else if (citationId === undefined) control.title = 'View exported source file';
  }
}

// Load saved evidence by ID or retrieve the requested full file.
async function loadSourcePreview(
  path: string, citationId?: string, sourceHash?: string,
): Promise<SourceExcerpt> {
  if (citationId !== undefined) {
    const excerpt = IS_DEMO ? demoCitations[citationId]
      : await fetchJson<SourceExcerpt>(
        `${projectApiUrl('source')}?citationId=${encodeURIComponent(citationId)}`,
      );
    if (!excerpt) throw new Error('Saved excerpt unavailable.');
    return excerpt;
  }

  const url = IS_DEMO ? `./sources/${sourceHash}.json`
    : `${projectApiUrl('source')}?path=${encodeURIComponent(path)}`;
  const result = await fetchJson<{ content: string }>(url);
  return { lines: result.content.split('\n'), excerptStartLine: 1, hasMoreAfter: false };
}

// Open a read-only source preview and ignore obsolete fetch responses.
async function openSource(
  path: string, line?: string | number, symbol = '', endLine = line, stale = false,
  citationId?: string,
) {
  const requestId = ++sourceRequest;
  const dialog = requireElement<HTMLDialogElement>('#source-dialog');
  const targetLine = Math.max(1, Number(line) || 1);
  requireElement('#source-title').textContent = `/${path.replace(/^\/+/, '')}`;
  const finalLine = Math.max(targetLine, Number(endLine) || targetLine);
  const sourceLabel = symbol.endsWith('()') || symbol.includes(' ') ? symbol : `${symbol}()`;
  const sourceHash = demoSourceFiles?.get(path);
  const savedExcerpt = citationId !== undefined;
  dialog.dataset.excerptId = citationId || '';
  requireElement('#source-body').classList.toggle('saved-excerpt', savedExcerpt);
  const origin = savedExcerpt ? 'Saved analysis excerpt'
    : IS_DEMO ? 'Exported source file' : 'Current local source';
  const lineContext = `line ${targetLine} · ${origin}`;
  const sourceContext = requireElement('#source-context');
  sourceContext.textContent = symbol ? `${sourceLabel} · ${lineContext}` : origin;
  requireElement('#source-stale-status').hidden = !stale;
  requireElement('#source-body').innerHTML = /* HTML */ `
    <div class="loading">Loading source…</div>
  `;
  if (!dialog.open) dialog.showModal();

  try {
    const { lines, excerptStartLine: startLine, hasMoreAfter, method } =
      await loadSourcePreview(path, citationId, sourceHash);
    if (requestId !== sourceRequest || !dialog.open) return;
    if (method)
      sourceContext.textContent = `${method.className}.${method.name}() · ${lineContext}`;
    requireElement('#source-body').innerHTML =
      renderSourcePreview(lines, targetLine, finalLine, startLine, hasMoreAfter);
    const scrollLine = Math.min(targetLine, startLine + lines.length - 1);
    findElement(`#source-line-${scrollLine}`)?.scrollIntoView({ block: 'center' });
  } catch (error) {
    if (requestId === sourceRequest)
      requireElement('#source-body').innerHTML = /* HTML */ `
        <div class="source-error">${escape(errorMessage(error))}</div>
      `;
  }
}

// Recognize internal project views using the same tabs as route parsing.
function isProjectViewUrl(pathname: string) {
  const match = pathname.match(/^\/projects\/[a-zA-Z0-9_-]+\/([^/]+)(?:\/|$)/);

  return Boolean(match && isProjectTab(match[1]));
}

// Bring the saved analysis into view even when completion already opened its route.
async function openCompletedAnalysis(url: string) {
  if (url !== currentRouteLocation()) await navigate(url);
  if (url !== currentRouteLocation()) return;

  const heading = findElement('#view .content-heading h2');
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
  heading.scrollIntoView({ block: 'start' });
}

// Handle internal navigation, project actions, source links, and tree expansion.
document.addEventListener('click', (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  // Dismiss navigation and action disclosures before dispatching an outside click.
  document.querySelectorAll<HTMLDetailsElement>('.actions-dropdown[open]').forEach((menu) => {
    if (!menu.contains(target)) menu.open = false;
  });

  const sidebarToggle = target.closest<HTMLButtonElement>('.sidebar-toggle');
  if (sidebarToggle) {
    const open = sidebarToggle.getAttribute('aria-expanded') === 'true';
    sidebarToggle.setAttribute('aria-expanded', String(!open));
    return;
  }

  const schemaToggle = target.closest<HTMLButtonElement>('[data-schema-field-toggle]');
  if (schemaToggle) {
    const children = document.getElementById(schemaToggle.getAttribute('aria-controls') || '');
    if (children) {
      const expanded = children.hidden;
      children.hidden = !expanded;
      schemaToggle.setAttribute('aria-expanded', String(expanded));
    }
    return;
  }

  const slideButton = target.closest<HTMLButtonElement>('[data-presentation-slide]');
  if (slideButton) {
    changePresentationSlide(Number(slideButton.dataset.presentationSlide));
    return;
  }
  const copySchemaButton = target.closest<HTMLButtonElement>('[data-copy-schema]');
  if (copySchemaButton) {
    event.preventDefault();
    void copyJsonSchema(copySchemaButton);
    return;
  }
  const presentationAction = target.closest<HTMLButtonElement>('[data-presentation-action]');
  if (presentationAction) {
    runPresentationAction(presentationAction.dataset.presentationAction).catch(
      // Surface fullscreen errors without interrupting ordinary slide navigation.
      (error) => showError(errorMessage(error)),
    );
    return;
  }
  const menuAction = target.closest<HTMLButtonElement>('[data-analysis-action]');
  if (menuAction) {
    if (menuAction.disabled) return;
    const menu = menuAction.closest<HTMLDetailsElement>('.analysis-actions');
    if (menu) {
      menu.open = false;
      findElement('summary', menu)?.focus({ preventScroll: true });
    }
    const { analysisAction, analysisKind, analysisId } = menuAction.dataset;
    if (analysisAction === 'prompts') showAnalysisPrompts(analysisId);
    else if (
      isAnalysisKind(analysisKind) && analysisId &&
      (analysisAction === 'rerun' || analysisAction === 'modify' || analysisAction === 'rename' ||
        analysisAction === 'duplicate' || analysisAction === 'delete')
    ) runAnalysisAction(analysisAction, analysisKind, analysisId);

    return;
  }
  const newAnalysis = target.closest<HTMLButtonElement>('[data-new-analysis]');
  if (newAnalysis) {
    chooseNewAnalysis(newAnalysis.dataset.newAnalysis);
    return;
  }

  const nounButton = target.closest<HTMLButtonElement>('[data-noun]');
  if (nounButton) {
    openNounDetails(nounButton.dataset.noun);

    return;
  }

  const databaseInfo = target.closest<HTMLButtonElement>('[data-database-info]');
  if (databaseInfo) {
    event.preventDefault();
    openDatabaseInfo(databaseInfo, event.detail > 0);
    return;
  }

  const endpointInfo = target.closest<HTMLButtonElement>('[data-endpoint-info]');
  if (endpointInfo) {
    openEndpointInfo(endpointInfo.dataset.endpointInfo ?? '');
    return;
  }

  const diskLayoutPath = target.closest<HTMLButtonElement>('[data-disk-layout-path]');
  if (diskLayoutPath?.dataset.diskLayoutPath) {
    openDiskLayoutPathDetails(diskLayoutPath.dataset.diskLayoutPath);
    return;
  }

  const sequenceItem = target.closest<SVGElement | HTMLElement>(
    '[data-sequence-message], [data-sequence-participant]',
  );
  if (sequenceItem && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    openSequenceDetails({
      messageNumber: Number(sequenceItem.dataset.sequenceMessage),
      participantId: sequenceItem.dataset.sequenceParticipant,
    });

    return;
  }

  const architectureEdge = target.closest<SVGAElement>('[data-architecture-edge]');
  if (architectureEdge && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    openArchitectureConnectionDetails(architectureEdge);
    return;
  }

  const classEdge = target.closest<SVGElement | HTMLElement>('[data-class-edge]');
  if (classEdge && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    openClassConnectionDetails(classEdge.dataset.classEdge);

    return;
  }

  const link = target.closest<HTMLAnchorElement>('a[href]');
  if (
    link &&
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey &&
    !link.target &&
    !link.hasAttribute('download')
  ) {
    link.closest('.job-actions')?.removeAttribute('open');
    if (projectPicker.menu.contains(link)) {
      projectPicker.menu.open = false;
      projectPicker.trigger.focus({ preventScroll: true });
      // Selecting the open project keeps its current analysis and scroll position.
      if (link.hasAttribute('aria-current')) return event.preventDefault();
      // A demo project switch loads another snapshot, including its URL query.
      if (IS_DEMO) return;
    }

    const url = new URL(link.href, location.href);
    const internal = IS_DEMO
      ? url.pathname === location.pathname && url.hash.startsWith('#/')
      : isProjectViewUrl(url.pathname);
    if (url.origin === location.origin && internal) {
      event.preventDefault();
      if (savedPicker.menu.contains(link)) savedPicker.trigger.focus({ preventScroll: true });
      const destination = IS_DEMO ? url.hash : url.pathname;
      if (link.matches('#job-panel .job-status')) openCompletedAnalysis(destination);
      else navigate(destination);

      return;
    }
  }

  const action = target.closest<HTMLElement>('[data-action]');
  if (action) {
    action.closest('.job-actions')?.removeAttribute('open');
    if (action.dataset.action === 'add') showAddProject();
    else if (action.dataset.action === 'retry-startup' && action instanceof HTMLButtonElement) {
      action.disabled = true;
      action.textContent = 'Trying again…';
      void initializeApp();
    } else if (action.dataset.action === 'retry-load') loadCurrentProject();
    else if (action.dataset.action === 'view-prompt') openJobPrompts();
    else if (action.dataset.action === 'dismiss-job') dismissJobProgress();
    else if (action.dataset.action) runAction(action.dataset.action);
    return;
  }

  if (target.closest('[aria-controls="scan-help-dialog"]')) {
    requireElement<HTMLDialogElement>('#scan-help-dialog').showModal();
    return;
  }

  if (target.closest('[aria-controls="scan-languages-dialog"]')) {
    if (data?.id !== currentRoute().id || currentRoute().tab !== 'code-scan') return;
    scanLanguagesDialog.dataset.route = currentRouteLocation();
    scanLanguagesDialog.showModal();
    return;
  }

  const scanToggle = target.closest<HTMLButtonElement>('button[data-scan-toggle]');
  if (scanToggle) {
    const members = document.getElementById(scanToggle.getAttribute('aria-controls') ?? '');
    if (members) {
      members.hidden = !members.hidden;
      const expanded = !members.hidden;
      scanToggle.setAttribute('aria-expanded', String(expanded));
      const label = scanToggle.dataset.scanToggle || 'members';
      scanToggle.setAttribute('aria-label', `${expanded ? 'Collapse' : 'Expand'} ${label}`);
    }
    return;
  }

  const source = target.closest<HTMLButtonElement>('[data-source], [data-citation-id]');
  if (source && !source.disabled) {
    const { path, source: file, line, symbol, endLine, citationId } = source.dataset;
    const sourcePath = path ?? file;
    if (sourcePath !== undefined) {
      const popover = source.closest<HTMLElement>('[popover]:popover-open');
      if (popover) {
        // Return focus to the popover trigger when the source preview closes.
        popover.hidePopover();
        findElement(`[popovertarget="${CSS.escape(popover.id)}"]`)?.focus({ preventScroll: true });
      }
      openSource(sourcePath, line, symbol, endLine, source.classList.contains('stale-source'),
        citationId);
    }
  }
  if (target.closest('[data-analysis-changes]')) openAnalysisChanges();
  const node = target.closest<HTMLButtonElement>('button[data-node]');
  if (node) openNodeDetails(node.dataset.node);
  const connectionRow = target.closest<HTMLElement>('.class-detail-connection-row');
  // Clicks on the row background toggle the connection's description and sources.
  if (connectionRow && !target.closest('button')) {
    const details = document.getElementById(connectionRow.getAttribute('aria-controls') ?? '');
    if (details) {
      details.hidden = !details.hidden;
      connectionRow.setAttribute('aria-expanded', String(!details.hidden));
    }
    return;
  }
  const classCodeScan = target.closest<HTMLButtonElement>('button[data-class-code-scan]');
  if (classCodeScan) {
    openClassCodeScan(classCodeScan.dataset.classCodeScan);
    return;
  }
  const relationship = target.closest<HTMLButtonElement>('button[data-class-relationship]');
  if (relationship) openClassRelationshipHelp(relationship.dataset.classRelationship);
  const trailStep = target.closest<HTMLButtonElement>('button[data-class-trail-index]');
  if (trailStep) {
    jumpToClassDetailsVisit(Number(trailStep.dataset.classTrailIndex));
    return;
  }
  if (target.closest(CLASS_DETAILS_BACK)) {
    jumpToClassDetailsVisit(classDetailsHistory.length - 1);
    return;
  }
  const classCard = target.closest<HTMLButtonElement>('button[data-class-id]');
  if (classCard) {
    openClassDetails(classCard.dataset.classId, {
      connectionId: classCard.dataset.classConnectionId,
    });
  }
  if (target.closest('[data-toggle-class-catalog]')) toggleClassCatalog();
  const classEdit = target.closest<HTMLButtonElement>('button[data-class-action]:enabled');
  if (!classEdit) return;
  const { classAction, classTarget, classConnectionPin } = classEdit.dataset;
  if (classAction === 'pin' || classAction === 'remove-class' ||
    classAction === 'remove-relationship' || classAction === 'reset')
    editClassDiagram(classAction, classTarget, classConnectionPin);
});

// Switch between the actual inputs generated for this job's analysis stages.
requireElement<HTMLSelectElement>('#job-prompt-stage')
  .addEventListener('change', renderSelectedJobPrompt);

// Inspect either artifact while retaining the currently selected analysis stage.
requireElement('.job-input-controls').addEventListener('click', (event) => {
  const button = (event.target as Element | null)?.closest<HTMLButtonElement>('[data-job-input]');
  const kind = button?.dataset.jobInput;
  if (kind !== 'prompt' && kind !== 'schema') return;
  jobInputKind = kind;
  renderSelectedJobPrompt();
});

// Dismiss the prompt viewer with its close control.
requireElement<HTMLButtonElement>('#close-job-prompts').addEventListener('click', () =>
  requireElement<HTMLDialogElement>('#job-prompts-dialog').close(),
);

// Invalidate pending prompt reads and restore focus when its trigger still exists.
requireElement<HTMLDialogElement>('#job-prompts-dialog').addEventListener('close', () => {
  jobPromptRequest++;
  const dialog = requireElement<HTMLDialogElement>('#job-prompts-dialog');
  if (dialog.dataset.projectId === data?.id && dialog.dataset.jobId === data?.job?.id)
    findElement('[data-action="view-prompt"]')?.focus({ preventScroll: true });
});

// Treat only clicks outside a dialog's content as backdrop cancellation.
function closeOnBackdrop(event: MouseEvent, returnValue?: string) {
  const dialog = event.currentTarget;
  if (!(dialog instanceof HTMLDialogElement) || event.target !== dialog) return;
  const bounds = dialog.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right ||
    event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close(returnValue);
}

// Close the prompt viewer only when the click falls outside its content bounds.
requireElement<HTMLDialogElement>('#job-prompts-dialog').addEventListener('click', closeOnBackdrop);

// Close the analysis comparison and return focus to its trigger.
requireElement<HTMLButtonElement>('#close-analysis-changes').addEventListener('click', () =>
  requireElement<HTMLDialogElement>('#analysis-changes-dialog').close(),
);

// Dismiss the filename list only when the click is outside its visible bounds.
requireElement<HTMLDialogElement>('#analysis-changes-dialog')
  .addEventListener('click', closeOnBackdrop);

// Close the source preview from its close button.
requireElement<HTMLButtonElement>('#close-source').addEventListener('click', () =>
  requireElement<HTMLDialogElement>('#source-dialog').close(),
);
// Close the source preview when its backdrop is clicked.
requireElement<HTMLDialogElement>('#source-dialog').addEventListener('click', (event) => {
  const dialog = event.currentTarget;
  if (dialog instanceof HTMLDialogElement && event.target === dialog) dialog.close();
});
// Close concept details while leaving the inventory at its current scroll position.
requireElement<HTMLButtonElement>('#close-noun-details').addEventListener('click', () =>
  requireElement<HTMLDialogElement>('#noun-details-dialog').close(),
);

// Return focus to the matching card even if the inventory was refreshed while open.
requireElement<HTMLDialogElement>('#noun-details-dialog').addEventListener('close', (event) => {
  const dialog = event.currentTarget;
  if (!(dialog instanceof HTMLDialogElement) || dialog.dataset.route !== currentRouteLocation() ||
      !dialog.dataset.nounId) return;
  findElement(`[data-noun="${CSS.escape(dialog.dataset.nounId)}"]`)?.focus({
    preventScroll: true,
  });
});

// Dismiss concept details only when the pointer is outside the dialog's bounds.
requireElement<HTMLDialogElement>('#noun-details-dialog')
  .addEventListener('click', closeOnBackdrop);

// Keep the trigger's native focus without a ring for pointer interactions.
function hideDatabaseFocusRing() {
  findElement('.database-inventory')?.classList.add('pointer-focus');
  window.addEventListener('keydown', restoreDatabaseFocusRing, true);
}

// Capture before the dialog stack handles Escape so it still belongs to the modal.
function restoreDatabaseFocusRing() {
  if (databaseInfoDialog.open) return;
  findElement('.database-inventory')?.classList.remove('pointer-focus');
  window.removeEventListener('keydown', restoreDatabaseFocusRing, true);
}

// A pointer dismissal should also hide the ring for a keyboard-opened dialog.
databaseInfoDialog.addEventListener('click', (event) => {
  closeOnBackdrop(event);
  if (!event.detail || !(event.target instanceof Element)) return;
  if (!databaseInfoDialog.open || event.target.closest('button[type="submit"]'))
    hideDatabaseFocusRing();
});

// Dismiss endpoint information when the user clicks outside the dialog.
endpointInfoDialog.addEventListener('click', closeOnBackdrop);

// Restore focus to the matching details button even if the inventory was refreshed.
endpointInfoDialog.addEventListener('close', () => {
  const { route, serverId } = endpointInfoDialog.dataset;
  if (endpointInfoDialog.open || route !== currentRouteLocation()) return;
  findElement(`#view [data-endpoint-info="${CSS.escape(serverId ?? '')}"]`)?.focus({
    preventScroll: true,
  });
});

// Dismiss Disk Layout details without changing the selected analysis or tree.
requireElement('#close-disk-layout-path').addEventListener('click', () =>
  diskLayoutPathDialog.close(),
);

// Dismiss path details only when a click falls outside the modal bounds.
diskLayoutPathDialog.addEventListener('click', closeOnBackdrop);

// Return keyboard focus to the clicked path when the dialog closes.
diskLayoutPathDialog.addEventListener('close', () => {
  const { route, analysis, path } = diskLayoutPathDialog.dataset;
  if (!path || route !== currentRouteLocation() || analysis !== getSelectedDiskLayout()?.id) return;
  findElement(`[data-disk-layout-path="${CSS.escape(path)}"]`)?.focus({ preventScroll: true });
});

// Dismiss the modification prompt without submitting a job.
requireElement<HTMLButtonElement>('#close-modify-analysis').addEventListener('click', () =>
  requireElement<HTMLDialogElement>('#modify-analysis-dialog').close('cancel'),
);

// Dismiss the title form from either close control or its backdrop.
renameAnalysisDialog.addEventListener('click', (event) => {
  const target = event.target;
  if (target === renameAnalysisDialog ||
      (target instanceof Element && target.closest('[data-close-rename-analysis]')))
    renameAnalysisDialog.close('cancel');
});

// Reject whitespace-only modification requests before closing the dialog.
requireElement<HTMLFormElement>('#modify-analysis-form').addEventListener('submit', (event) => {
  if (!(event.submitter instanceof HTMLButtonElement) || event.submitter.value !== 'modify') return;
  const input = requireElement<HTMLTextAreaElement>('#modification-prompt');
  input.setCustomValidity(input.value.trim() ? '' : 'Describe what you would like to change.');
  if (!input.reportValidity()) event.preventDefault();
});

// Clear a validation message as soon as the modification text is edited.
requireElement<HTMLTextAreaElement>('#modification-prompt').addEventListener('input', (event) =>
  requireElement<HTMLTextAreaElement>('#modification-prompt').setCustomValidity(''),
);

// Close component details from their close button.
requireElement<HTMLButtonElement>('#close-node')
  .addEventListener('click', () => requireElement<HTMLDialogElement>('#node-dialog').close());
// Return focus to the diagram when sequence details are dismissed.
requireElement<HTMLButtonElement>('#close-sequence-details').addEventListener('click', () =>
  requireElement<HTMLDialogElement>('#sequence-details-dialog').close(),
);

// Show the preceding message without closing the sequence details modal.
requireElement<HTMLButtonElement>('#sequence-message-previous').addEventListener('click', () =>
  stepSequenceMessage(-1),
);

// Show the following message without closing the sequence details modal.
requireElement<HTMLButtonElement>('#sequence-message-next')
  .addEventListener('click', () => stepSequenceMessage(1));

// Dismiss sequence details only when the click falls outside the modal bounds.
requireElement<HTMLDialogElement>('#sequence-details-dialog')
  .addEventListener('click', closeOnBackdrop);

// Delete the component selected in the architecture details dialog.
requireElement<HTMLButtonElement>('#delete-node').addEventListener('click', deleteCurrentNode);
// Confirm deletion of the currently selected project.
requireElement<HTMLButtonElement>('#delete-project').addEventListener('click', () => {
  requireElement<HTMLDetailsElement>('#project-actions').open = false;
  requireElement('#project-actions > summary').focus();
  runAction('delete');
});
// Cancel node deletion from its close button.
requireElement<HTMLButtonElement>('#close-delete-node').addEventListener('click', () =>
  requireElement<HTMLDialogElement>('#delete-node-dialog').close('no'),
);
// Cancel node deletion only when the click lies outside the dialog bounds.
requireElement<HTMLDialogElement>('#delete-node-dialog')
  .addEventListener('click', (event) => closeOnBackdrop(event, 'no'));
// Close component details only for clicks outside their bounds.
requireElement<HTMLDialogElement>('#node-dialog').addEventListener('click', closeOnBackdrop);

// Dismiss connection details when a click falls outside the modal bounds.
architectureConnectionDialog.addEventListener('click', closeOnBackdrop);

// Close class details from the close button.
requireElement('#close-class-details').addEventListener('click', () =>
  requireElement<HTMLDialogElement>('#class-details-dialog').close(),
);

// Dismiss class details only when a backdrop click falls outside the dialog.
requireElement<HTMLDialogElement>('#class-details-dialog')
  .addEventListener('click', closeOnBackdrop);

// Close class Code Scan from the close button.
requireElement('#close-class-code-scan').addEventListener('click', () =>
  requireElement<HTMLDialogElement>('#class-code-scan-dialog').close(),
);

// Dismiss class Code Scan from its backdrop without closing class details underneath.
requireElement<HTMLDialogElement>('#class-code-scan-dialog')
  .addEventListener('click', closeOnBackdrop);

// Close class connection details from the close button.
requireElement('#close-class-connection').addEventListener('click', () =>
  requireElement<HTMLDialogElement>('#class-connection-dialog').close(),
);

// Dismiss class connection details only when a backdrop click falls outside the dialog.
requireElement<HTMLDialogElement>('#class-connection-dialog')
  .addEventListener('click', closeOnBackdrop);

// An edge can appear in both places. Restore focus to the arrow in the active view.
requireElement<HTMLDialogElement>('#class-connection-dialog').addEventListener('close', () => {
  const dialog = requireElement<HTMLDialogElement>('#class-connection-dialog');
  const { route, analysisId, relationshipId } = dialog.dataset;
  if (!relationshipId || route !== currentRouteLocation() ||
    analysisId !== getSelectedClassesAnalysis()?.id) return;

  const details = requireElement<HTMLDialogElement>('#class-details-dialog');
  findElement<SVGElement | HTMLElement>(
    `[data-class-edge="${CSS.escape(relationshipId)}"]`,
    details.open ? details : requireElement('#view'),
  )?.focus({ preventScroll: true });
});

// Dismiss relationship help from its backdrop without closing any underlying dialog.
requireElement<HTMLDialogElement>('#class-relationship-dialog')
  .addEventListener('click', closeOnBackdrop);

// Cancel a project action from its close button.
requireElement<HTMLButtonElement>('#close-action').addEventListener('click', () =>
  requireElement<HTMLDialogElement>('#action-dialog').close('no'),
);
// Cancel a project action only when its backdrop is clicked.
requireElement<HTMLDialogElement>('#action-dialog')
  .addEventListener('click', (event) => closeOnBackdrop(event, 'no'));
// Open application settings from the toolbar, independent of the current project.
// Copy the displayed shell command, including any quoted executable path.
async function copyAssistantCommand(event: MouseEvent) {
  const button = (event.target as Element | null)
    ?.closest<HTMLButtonElement>('[data-copy-command]');
  const id = button?.dataset.copyCommand;
  if (!id) return;

  const command = document.getElementById(id);
  const status = requireElement('#command-copy-status');
  try {
    await navigator.clipboard.writeText(command?.textContent ?? '');
    status.textContent = 'Command copied.';
  } catch {
    status.textContent = 'Could not copy automatically. Select and copy the command above.';
  }
}

requireElement<HTMLDialogElement>('#assistant-checks-dialog')
  .addEventListener('click', copyAssistantCommand);

// Open the results of the same checks shown in the Settings picker.
requireElement<HTMLButtonElement>('#assistant-checks-info').addEventListener('click', () => {
  requireElement('#command-copy-status').textContent = '';
  requireElement<HTMLDialogElement>('#assistant-checks-dialog').showModal();
});

requireElement<HTMLButtonElement>('#app-settings').addEventListener('click', showAppSettings);

// Save the opt-in when the desktop notifications checkbox changes.
requireElement<HTMLInputElement>('#analysis-notifications-enabled')
  .addEventListener('change', changeAnalysisNotificationPreference);

// Send a desktop alert without starting or waiting for an analysis.
requireElement<HTMLButtonElement>('#send-test-notification')
  .addEventListener('click', sendTestNotification);

// Open notification troubleshooting above Settings, even if alerts are disabled.
requireElement<HTMLAnchorElement>('#open-notification-help').addEventListener('click', (event) => {
  event.preventDefault();
  requireElement<HTMLDialogElement>('#notification-help-dialog').showModal();
});

// Keep the notification preference in sync across open CodeScope tabs.
window.addEventListener('storage', (event) => {
  if (!IS_DEMO && event.key === ANALYSIS_NOTIFICATION_PREFERENCE)
    applyAnalysisNotificationPreference(event.newValue === 'on');
});

// Copy the exact storage path shown in Settings.
requireElement<HTMLButtonElement>('#copy-data-directory')
  .addEventListener('click', copyDataDirectory);

// Open project metadata from the first item in its overflow menu.
requireElement<HTMLButtonElement>('#project-info').addEventListener('click', showProjectInfo);
requireElement<HTMLButtonElement>('#last-analysis').addEventListener('click', showLastAnalysis);

// Dismiss project info and restore focus to the project's overflow trigger.
requireElement<HTMLButtonElement>('#close-project-info').addEventListener('click', () =>
  requireElement<HTMLDialogElement>('#project-info-dialog').close(),
);

// Close metadata only when clicking outside the dialog's content bounds.
requireElement<HTMLDialogElement>('#project-info-dialog')
  .addEventListener('click', closeOnBackdrop);

// Open the rename dialog beside the other project actions.
requireElement<HTMLButtonElement>('#rename-project').addEventListener('click', showRenameProject);

// Persist a name only when the rename form is submitted.
requireElement<HTMLFormElement>('#rename-project-form').addEventListener('submit', saveProjectName);

// Dismiss name editing from its close button.
requireElement<HTMLButtonElement>('#close-rename-project').addEventListener('click', () =>
  requireElement<HTMLDialogElement>('#rename-project-dialog').close(),
);

// Dismiss name editing without submitting the form.
requireElement<HTMLButtonElement>('#cancel-rename-project').addEventListener('click', () =>
  requireElement<HTMLDialogElement>('#rename-project-dialog').close(),
);

// Close name editing only for clicks outside the dialog bounds.
requireElement<HTMLDialogElement>('#rename-project-dialog')
  .addEventListener('click', closeOnBackdrop);

// Return focus to the menu trigger when the registration dialog closes.
requireElement<HTMLButtonElement>('#add-project').addEventListener('click', () => {
  requireElement<HTMLDetailsElement>('#project-actions').open = false;
  requireElement('#project-actions > summary').focus();
  showAddProject();
});

requireElement<HTMLInputElement>('#project-directory')
  .addEventListener('input', syncProjectNameFromDirectory);
requireElement<HTMLInputElement>('#new-project-name')
  .addEventListener('input', updateAddProjectButton);
// Close project registration from its close button.
requireElement<HTMLButtonElement>('#close-project').addEventListener('click', () =>
  requireElement<HTMLDialogElement>('#project-dialog').close(),
);
// Close project registration when its backdrop is clicked.
requireElement<HTMLDialogElement>('#project-dialog').addEventListener('click', (event) => {
  const dialog = event.currentTarget;
  if (dialog instanceof HTMLDialogElement && event.target === dialog) dialog.close();
});
// Register the project and open Code Scan without requiring an assistant.
requireElement<HTMLFormElement>('#project-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const name = requireElement<HTMLInputElement>('#new-project-name').value.trim();
  if (!name || isAddingProject || blockDemoAction()) return;

  isAddingProject = true;
  updateAddProjectButton();
  requireElement('#project-form-error').textContent = '';

  try {
    const path = requireElement<HTMLInputElement>('#project-directory').value.trim();
    const project = await registerProject(path, name);
    requireElement<HTMLDialogElement>('#project-dialog').close();
    requireElement<HTMLFormElement>('#project-form').reset();
    // An in-flight picker refresh may already have picked up this registration.
    if (!projects.some((entry) => entry.id === project.id)) projects.push(project);
    history.pushState(null, '', projectUrl(DEFAULT_PROJECT_TAB, '', project.id));
    renderProjectPicker();
    loadCurrentProject({ initial: true });
  } catch (error) {
    requireElement('#project-form-error').textContent = errorMessage(error);
  } finally {
    isAddingProject = false;
    updateAddProjectButton();
  }
});

// Submit the shared form to the current analysis endpoint.
newAnalysisForm.addEventListener('submit', submitNewAnalysis);

// Keep native confirmation dialogs open when their accepted action needs the local app.
document.addEventListener('submit', (event) => {
  if (!event.defaultPrevented && event.submitter?.hasAttribute('data-local-confirm') &&
    blockDemoAction()) event.preventDefault();
});

// Dismiss the new-analysis form from either close control or its backdrop.
newAnalysisDialog.addEventListener('click', (event) => {
  const target = event.target;
  if (target === newAnalysisDialog ||
      (target instanceof Element && target.closest('[data-close-new-analysis]')))
    newAnalysisDialog.close();
});

// Return focus to the current trigger even if the project view refreshed behind the dialog.
newAnalysisDialog.addEventListener('close', () => {
  if (!newAnalysisDialog.open && newAnalysisDialog.dataset.route === currentRouteLocation()) {
    const { kind } = newAnalysisDialog.dataset;
    findElement(`[data-new-analysis="${kind}"]:enabled`)?.focus({ preventScroll: true });
  }
});

// Filter the workspace immediately and keep focus on the toggled checkbox.
scanLanguageRows.addEventListener('change', (event) => {
  const checkbox = event.target;
  if (!(checkbox instanceof HTMLInputElement) || !checkbox.hasAttribute('data-scan-language') ||
      !data || scanLanguagesDialog.dataset.route !== currentRouteLocation()) return;

  if (checkbox.checked) hiddenScanLanguages.delete(checkbox.value);
  else hiddenScanLanguages.add(checkbox.value);
  renderCodeScanView(data, { refreshLanguageRows: false });
});

// Apply a bulk selection while keeping the dialog controls and their focus in place.
scanLanguagesDialog.addEventListener('click', (event) => {
  const target = event.target;
  if (!(target instanceof Element) || !data ||
      scanLanguagesDialog.dataset.route !== currentRouteLocation()) return;
  const action = target.closest<HTMLButtonElement>('[data-scan-select]');
  if (!action) return;

  const checked = action.dataset.scanSelect === 'all';
  const checkboxes = scanLanguageRows.querySelectorAll<HTMLInputElement>('[data-scan-language]');
  hiddenScanLanguages.clear();
  for (const checkbox of checkboxes) {
    checkbox.checked = checked;
    if (!checked) hiddenScanLanguages.add(checkbox.value);
  }
  renderCodeScanView(data, { refreshLanguageRows: false });
});

// Restore focus when the workspace replaced the Languages button while its dialog was open.
scanLanguagesDialog.addEventListener('close', () => {
  if (!scanLanguagesDialog.open && scanLanguagesDialog.dataset.route === currentRouteLocation())
    findElement('[aria-controls="scan-languages-dialog"]')?.focus({ preventScroll: true });
});

analysisPromptsDialog.addEventListener('click', copyAnalysisPrompt);

// Return to the analysis overflow trigger even when polling has replaced the header.
analysisPromptsDialog.addEventListener('close', () => {
  if (!analysisPromptsDialog.open && analysisPromptsDialog.dataset.route === currentRouteLocation())
    findElement('.analysis-actions > summary')?.focus({ preventScroll: true });
});

// Restore the current project view after browser history navigation.
window.addEventListener('popstate', () => loadCurrentProject({ showCachedRoute: true }));

// Navigate slides only when a presentation is visible and no text field or dialog owns input.
document.addEventListener('keydown', (event) => {
  const focusOwner = (event.target as Element | null)
    ?.closest('input, textarea, select, [contenteditable="true"], dialog');
  if (currentRoute().tab !== 'presentations' || !findElement('.presentation-stage') ||
    savedPicker.menu.open || projectPicker.menu.open ||
    event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
    focusOwner ||
    document.querySelector('dialog[open]') || !requireElement('#ask-panel').hidden) return;
  const deck = getSelectedPresentation();
  if (!deck) return;
  const index = selectedPresentationIndex(deck);
  const positions: Record<string, number> = {
    ArrowLeft: index - 1, PageUp: index - 1,
    ArrowRight: index + 1, PageDown: index + 1,
    Home: 0, End: deck.slides.length - 1,
  };
  if (Object.hasOwn(positions, event.key)) {
    event.preventDefault();
    changePresentationSlide(positions[event.key]);
  } else if (event.key.toLowerCase() === 'f' || event.key === 'Escape') {
    event.preventDefault();
    const action = event.key === 'Escape' ? 'exit' : 'present';
    runPresentationAction(action).catch(
      // Treat native fullscreen rejections as a visible control error.
      (error) => showError(errorMessage(error)),
    );
  }
});

// Handle keyboard shortcuts for action menus and directory search.
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    // Return keyboard focus to the dropdown's trigger when dismissing it.
    document.querySelectorAll<HTMLDetailsElement>('.actions-dropdown[open]').forEach((menu) => {
      menu.open = false;
      findElement('summary', menu)?.focus();
    });
  }
  if (
    event.key === '/' &&
    !document.querySelector('dialog[open]') &&
    !(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) &&
    findElement<HTMLInputElement>('#directory-search')
  ) {
    event.preventDefault();
    findElement('.sidebar-toggle')?.setAttribute('aria-expanded', 'true');
    requireElement<HTMLInputElement>('#directory-search').focus();
  }
});
await initializeApp();
