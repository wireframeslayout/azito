/**
 * The one list of what this app keeps in the browser. A browser whose key is changed to a read-only one must hold nothing made
 * from a conversation, so what is not listed to be kept is deleted: a new key that nobody listed goes too.
 */
import { TAB_TITLE_IS_PRIVATE } from '../components/frame/next/tabs/tabKindsPrivacy';
import { AUTOMATION_DRAFT_PREFIX } from '../components/automations/form/draft';
import { COLLAPSED_KEY } from '../components/threads/activity/collapsedStorage';
import { THREAD_TABS_INDEX_KEY, THREAD_TABS_PREFIX } from '../components/threads/threadTabsStorage';
import { forgetIssueTarget } from '../components/threads/newThreadDraft';
import { unsentBatchDraftCount } from '../components/threads/workflow/batchStart/batchDraft';
import { unsentDraftCount } from '../components/transcript/transcriptDrafts';
import i18n from '../i18n';
import { BROWSER_SCOPE_KEY, confirmedScope, recordScope, type BrowserScope } from './browserScope';
import { OFFERED_ACTIONS_KEY } from '../components/threads/offeredActionsStorage';
import { unsentOutboxCount } from './chatOutbox';

/** Settings, layouts and IDs: nothing in them was said in a conversation. */
const KEPT = new Set([
  BROWSER_SCOPE_KEY,
  'azito_ui_token',
  'azito_push_optin',
  'azito-language',
  'azito-terminal-theme',
  'azito-hotkeys',
  'azito-hotkeys-chord-ms',
  'azito-update-dismissed',
  'azito-update-watched',
  'azito-md-view-mode',
  'azito-editor-vim-mode',
  'azito:chat-defaults',
  'azito.workspaceFrame',
  'azito.moveToChat.skipConfirm',
  'azito.moveToChat.permissionMode',
  'azito.frame.next.activeProject',
  COLLAPSED_KEY,
  THREAD_TABS_INDEX_KEY,
  'azito.frame.next.newThread',
  'azito.frame.next.sidebar',
  'azito.frame.next.activeWindowsCollapsed',
  'browser-auto-open',
  'storage-onboarding-dismissed',
  'task-list-view-mode',
  'tasks-sidebar-expanded',
  'tasks-sidebar-opened-at',
  'active-windows-collapsed',
  'active-windows-retention',
  'active-windows-chat-endings',
  'project-rail-pinned',
  'project-rail-recent',
  'server-status-cache-v1',
  'workspace-layout',
  'workspace-subtab-task',
  'workspace-tabs-active',
  'workspace-active-project',
  'workspace-objects-collapsed-v2',
]);
const KEPT_PREFIXES = ['azito.windowView.', 'workspace-sidebar-', 'workspace-repo-', 'workspace-mode-', 'workspace-file-server-'];

/** Kept, without the names that were made from what was said. */
const REWRITTEN: Record<string, (saved: string) => string | null> = {
  'workspace-tabs': withoutTabLabels,
  'azito.frame.next.tabs': withoutFrameTabTitles,
};

/** Deleted like anything unlisted. Listed so that whoever adds a key has to say which it is. */
const FORGOTTEN = new Set(['active-windows-finished', 'azito.transcript.inputHistory', 'azito-notifications', 'azito_ui_token_probe', 'azito.actions.drafts', 'azito.actions.checks', OFFERED_ACTIONS_KEY]);
const FORGOTTEN_PREFIXES = [
  'azito.transcript.draft.',
  'azito.transcript.attachments.',
  'azito.transcript.sentAttachments.',
  'azito.transcript.handOver.',
  'azito.transcript.newRequest.',
  // Also the new thread's issue, which is held on the screen too (`forgetIssueTarget`).
  'azito.transcript.draftChoices.',
  'azito.workflow.skipPr.',
  // What was chosen for a batch, with what was written for its sub-threads.
  'azito.workflow.batch.',
  // A request and settings as they were being written.
  AUTOMATION_DRAFT_PREFIX,
  'azito:chat-outbox:',
  'azito:chat-pending:',
  // Tabs as earlier versions kept them, and a saved value set aside as unreadable.
  'workspace-tabs-',
  'azito.frame.next.tabs.',
  THREAD_TABS_PREFIX,
];

export type KeyHandling = 'keep' | 'rewrite' | 'forget' | 'unlisted';

/** How a kept value is rewritten; undefined when the key is not one of those. */
function rewriterOf(key: string): ((saved: string) => string | null) | undefined {
  if (Object.prototype.hasOwnProperty.call(REWRITTEN, key)) return REWRITTEN[key];
  // The tabs inside each thread. A copy set aside as unreadable has a dot after the number, and is forgotten.
  const isThreadTabs = key.startsWith(THREAD_TABS_PREFIX) && !key.slice(THREAD_TABS_PREFIX.length).includes('.');
  return isThreadTabs ? withoutFrameTabTitles : undefined;
}

export function handlingOf(key: string): KeyHandling {
  if (KEPT.has(key)) return 'keep';
  if (rewriterOf(key)) return 'rewrite';
  if (KEPT_PREFIXES.some((prefix) => key.startsWith(prefix))) return 'keep';
  if (FORGOTTEN.has(key) || FORGOTTEN_PREFIXES.some((prefix) => key.startsWith(prefix))) return 'forget';
  return 'unlisted';
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function parsed(saved: string): unknown {
  try {
    return JSON.parse(saved);
  } catch {
    return null;
  }
}

/** Null: not readable, so it cannot be told what it holds. */
function withoutTabLabels(saved: string): string | null {
  const tabs = parsed(saved);
  if (!Array.isArray(tabs)) return null;
  return JSON.stringify(tabs.map((tab: unknown) => {
    if (!isRecord(tab)) return tab;
    if (tab.type === 'task') return { ...tab, label: `#${String(tab.entityId)}` };
    if (tab.type === 'chat') return { ...tab, label: i18n.t('workspace:tab.labels.chat') };
    return tab;
  }));
}

/** A list of files without the file that was chosen and the folder it looked at. */
function filesWithoutPaths(files: unknown): Record<string, unknown> {
  const { path: _path, storageKey: _key, storageName: _name, place, ...data } = isRecord(files) ? files : {};
  const { root: _root, ...where } = isRecord(place) ? place : {};
  return { ...data, ...(isRecord(place) ? { place: where } : {}) };
}

/** The tabs that keep a folder or a file beside what may stay. */
const WITHOUT_PLACES: Record<string, (data: Record<string, unknown>) => Record<string, unknown>> = {
  files: filesWithoutPaths,
  // Which page, definition or skill was looked at is of what a `read` device may not fetch.
  project: ({ files, git: _git, wiki: _wiki, workflows: _workflows, skills: _skills, ...data }) =>
    ({ ...data, ...(files !== undefined && { files: filesWithoutPaths(files) }) }),
  'new-thread': ({ serverName: _server, cwd: _cwd, ...data }) => data,
};

function withoutFrameTabTitles(saved: string): string | null {
  const value = parsed(saved);
  if (!isRecord(value) || !Array.isArray(value.tabs)) return null;
  const isPrivate = (kind: unknown): boolean => {
    // A kind this version does not know may be named after anything.
    if (typeof kind !== 'string' || !Object.prototype.hasOwnProperty.call(TAB_TITLE_IS_PRIVATE, kind)) return true;
    return TAB_TITLE_IS_PRIVATE[kind as keyof typeof TAB_TITLE_IS_PRIVATE];
  };
  // A Git or diff tab is of a folder, and a terminal opened by its ref of a window's name, which its id names too: none
  // of it is kept.
  const isNamed = (tab: unknown): tab is Record<string, unknown> => isRecord(tab)
    && (tab.kind === 'git' || tab.kind === 'diff' || (tab.kind === 'terminal' && isRecord(tab.data) && tab.data.ref !== undefined));
  const gone = new Set<unknown>(value.tabs.filter(isNamed).map((tab) => tab.id));
  const tabs = value.tabs.filter((tab: unknown) => !isNamed(tab)).map((tab: unknown) => {
    if (!isRecord(tab)) return tab;
    const kind = typeof tab.kind === 'string' && Object.prototype.hasOwnProperty.call(WITHOUT_PLACES, tab.kind) ? tab.kind : null;
    const data = kind === null ? tab.data : WITHOUT_PLACES[kind](isRecord(tab.data) ? tab.data : {});
    // The title of a files tab is the name of the chosen file.
    return isPrivate(tab.kind) || tab.kind === 'files' ? { ...tab, data, title: null } : { ...tab, data };
  });
  return JSON.stringify(withoutIds({ ...value, tabs }, gone));
}

/** The saved value with no mention of those tabs: in the panes, as the selection or as an opener. */
function withoutIds(value: unknown, ids: ReadonlySet<unknown>): unknown {
  if (Array.isArray(value)) return value.filter((item) => !ids.has(item)).map((item) => withoutIds(item, ids));
  if (!isRecord(value)) return ids.has(value) ? null : value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withoutIds(item, ids)]));
}

function sweep(storage: Storage): void {
  // Listed first: removing shifts the indexes.
  const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index)!);
  for (const key of keys) {
    const handling = handlingOf(key);
    if (handling === 'keep') continue;
    const rewritten = handling === 'rewrite' ? rewriterOf(key)!(storage.getItem(key)!) : null;
    storage.removeItem(key);
    if (rewritten !== null) trySet(storage, key, rewritten);
  }
}

/** A storage that takes nothing more (full, private mode) only loses what would have been written. */
function trySet(storage: Storage, key: string, value: string): void {
  try {
    storage.setItem(key, value);
  } catch {
    // Without the mark the next load sweeps again.
  }
}

/**
 * Called with what the hub says the key in use may do, before anything reads what is kept. A `read` key sweeps unless it was
 * already known as one, and this tab not last used with a key that could do more: a `read` device that is only loaded again
 * keeps its own tabs and notices.
 */
export function applyStorageScope(scope: BrowserScope): void {
  if (scope === 'read' && (confirmedScope() !== 'read' || sessionStorage.getItem(BROWSER_SCOPE_KEY) === 'full')) {
    sweep(localStorage);
    sweep(sessionStorage);
    forgetIssueTarget();
  }
  recordScope(scope);
  trySet(sessionStorage, BROWSER_SCOPE_KEY, scope);
}

export interface UnsentWork {
  /** Inputs holding a text or attached files that were not sent. */
  drafts: number;
  /** Messages the hub is not known to have. */
  queued: number;
}

export const countUnsentWork = (): UnsentWork => ({ drafts: unsentDraftCount() + unsentBatchDraftCount(), queued: unsentOutboxCount() });
