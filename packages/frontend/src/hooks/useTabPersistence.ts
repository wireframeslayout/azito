import { useState, useEffect, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { stripPaneSuffix, type HostPathApi } from '@azito/shared';
import { api } from '../api/client';
import { applyRetargetTabs } from '../lib/retargetTab';
import { dirtyTabsReplacedByOpen, tabsKeptByOpen } from '../lib/dirtyTabsReplacedByOpen';
import { browserTabKey, closeBrowserGroup, newBrowserGroupId } from '../lib/browserGroup';
import { fileDisplayName, fileTabPath } from '../lib/serverPath';
import { normalizeFileTabs } from '../lib/fileTabMigration';
import { composeTabMigrations, type TabMigrationStep } from '../lib/savedTabMigration';
import { renameServerInTabs } from '../lib/serverAliasTabs';
import {
  type TerminalRef,
  terminalTabId,
  parseTerminalTabId,
  resolveTerminalRefFromTarget,
  splitPaneSuffix,
  terminalRefDisplayLabel,
  isValidTerminalRef,
  } from '../lib/terminalRef';
import type { Session } from '../pages/workspace/types';

export type TabType = 'terminal' | 'file' | 'unit' | 'task' | 'task-form' | 'unit-form' | 'sidekick-form' | 'issue' | 'issue-list' | 'server' | 'settings' | 'project-tasks' | 'storage-file' | 'diff' | 'browser' | 'chat';

export const FORM_TAB_TYPES: readonly TabType[] = ['task-form', 'unit-form', 'sidekick-form'];

/** What the saved tabs are waiting for, as far as it is known now (see `migrateSavedTabs`). */
export interface SavedTabMigrationPlan {
  /** Present once there are sessions to resolve legacy terminal ids against. */
  terminal?: { sessionsByServer: Map<string, Session[]>; isTmuxServer: (serverName: string) => boolean | undefined };
  /** Merged server name -> current name (empty: none). */
  aliases: ReadonlyMap<string, string>;
  /** The path functions of a server's host OS, null while the server list has not reported it. */
  pathApiFor: (serverName: string) => HostPathApi | null;
}

export interface PersistedTab {
  id: string;
  type: TabType;
  label: string;
  pinned?: boolean;
  projectId?: number;
  // The tab that was active when this tab was opened ("opener"). Used to restore
  // a sensible "back" destination (EyebrowBack, closeTab fallback) instead of
  // always landing on null / an adjacent tab. Defaults to the caller's
  // activeTabId at open time (see openTab) so existing call sites don't need
  // to pass it explicitly.
  openerTabId?: string;
  // Terminal-specific
  serverName?: string;
  /** @deprecated Use terminalRef instead. Kept for 1-release backward compat. */
  target?: string;
  terminalRef?: TerminalRef;
  /** Opened by target string only: the tab connects with `target=` and the server resolves the window. */
  resolveOnServer?: boolean;
  // File-specific
  filePath?: string;
  line?: number;
  // Unit/Task-specific
  entityId?: number;
  // Task navigation origin
  from?: 'global' | 'workspace';
  // Issue-specific
  issueData?: { repoId: number; owner: string; repo: string; number: number };
  // Settings-specific
  settingsSection?: string;
  // Task form-specific
  taskFormData?: {
    mode: 'create' | 'edit';
    taskId?: number;
    projectId?: number;
    presetTitle?: string;
    presetDescription?: string;
    presetSource?: { source: string; sourceRef: string };
  };
  // Storage file preview-specific
  storageFileData?: { projectId: number; filename: string; originalName: string; size: number };
  // Diff viewer-specific
  diffData?: { serverName: string; path: string; baseBranch?: string };
  // Issue list-specific
  issueListData?: { repoId: number; owner: string; repo: string; provider?: string };
  // Unit form-specific
  unitFormData?: { mode: 'create' | 'edit'; unitId?: number };
  // Project form-specific
  projectFormData?: { mode: 'create' };
  // Sidekick form-specific
  sidekickFormData?: { mode: 'create' | 'edit'; sidekickName?: string };
  // Headless chat: the project's list, or one conversation
  chatData?: { sessionId?: number };
  // Browser-specific
  browserData?: { serverName: string; pageId: string; lastActiveTabId?: string };
  reconnectKey?: number;
  // Editor dirty state. In-memory only — stripped before writing to
  // localStorage (serialize effect below) and stripped again on hydration
  // (stripDirty via normalizeLegacyTabs) so a stale flag from an older
  // client build can't resurface as a false "unsaved changes" warning.
  dirty?: boolean;
}

const STORAGE_KEY = 'workspace-tabs';
const ACTIVE_KEY = 'workspace-tabs-active';

/** Whether the current screen has that browser among its saved tabs. */
export function hasSavedBrowserTab(serverName: string, groupId: string): boolean {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === null) return false;
    const tabs: unknown = JSON.parse(saved);
    return Array.isArray(tabs) && tabs.some((tab) => (tab as { id?: unknown } | null)?.id === browserTabKey(serverName, groupId));
  } catch {
    // What the current screen cannot read it does not show either.
    return false;
  }
}

/**
 * Migrate old per-project tab data into the new global store.
 * Scans localStorage for keys matching `workspace-tabs-<number>`,
 * merges them (dedup by id), and removes old keys.
 */
function migratePerProjectTabs(): { tabs: PersistedTab[]; activeTabId: string | null } {
  const allTabs: PersistedTab[] = [];
  let activeTabId: string | null = null;
  const keysToRemove: string[] = [];

  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key) continue;
    // Match old per-project keys like "workspace-tabs-3" but not "workspace-tabs" or "workspace-tabs-active"
    const match = key.match(/^workspace-tabs-(\d+)$/);
    if (match) {
      const projectId = parseInt(match[1], 10);
      try {
        const raw = localStorage.getItem(key);
        if (raw) {
          const tabs = JSON.parse(raw) as PersistedTab[];
          for (const tab of tabs) {
            tab.projectId = tab.projectId || projectId;
            allTabs.push(tab);
          }
        }
      } catch { /* ignore malformed data */ }
      keysToRemove.push(key);

      // Also check for active tab key
      const activeKey = `${key}-active`;
      const active = localStorage.getItem(activeKey);
      if (active && !activeTabId) activeTabId = active;
      keysToRemove.push(activeKey);
    }
  }

  // Dedup by tab id (keep last occurrence)
  const seen = new Map<string, PersistedTab>();
  for (const tab of allTabs) {
    seen.set(tab.id, tab);
  }
  const merged = Array.from(seen.values());

  // Save to new global store
  if (merged.length > 0) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
    if (activeTabId) localStorage.setItem(ACTIVE_KEY, activeTabId);
  }

  // Clean up old keys
  for (const key of keysToRemove) {
    localStorage.removeItem(key);
  }

  return { tabs: merged, activeTabId };
}

/**
 * Normalize a persisted tab id from a previous schema version (Issue #263
 * Refine B: WorkerProfile+Operation merged into Unit) to its current form.
 * Applied both to persisted tabs (normalizeLegacyTabs) and to the persisted
 * active-tab id, so the active pointer keeps following its renamed tab.
 * - 'operation:<id>' (detail tab) -> 'unit:<id>'
 * - 'page:operations' (definitions list) -> 'page:units'
 */
export function normalizeLegacyTabId(id: string): string {
  if (id === 'page:operations') return 'page:units';
  // Panes are counted from 1. A tab saved as pane 0 came from a listing's tmux number (0 by default): the first pane.
  const zeroPane = id.match(/^(terminal:.+::(?:w\d+|ref:.+))\.0$/);
  if (zeroPane) return `${zeroPane[1]}.1`;
  const detailMatch = id.match(/^operation:(\d+)$/);
  if (detailMatch) return `unit:${detailMatch[1]}`;
  return id;
}

/** The tab for a target the server resolves; its `target` keeps the pane so the WS connects to the right one. */
export function serverResolvedTerminalTab(serverName: string, target: string, projectId?: number): PersistedTab {
  // Kept as given: a `.N` is tmux's pane number, and a target without one must not get one (it would be read as a number).
  const { windowPart } = splitPaneSuffix(target);
  return { id: `terminal:${serverName}/${target}`, type: 'terminal', label: windowPart, serverName, target, projectId, resolveOnServer: true };
}

/**
 * Strips the `dirty` flag from a hydrated tab. `dirty` is meant to be pure
 * in-memory editor state (see its field comment), but earlier code persisted
 * it verbatim (serializeTabsForStorage below now strips it going forward) —
 * so localStorage entries written before that fix can still carry a stale
 * `dirty: true` from whatever the editor's unsaved state happened to be at
 * last write. Applied on every hydration path so a reload never resurrects a
 * false "unsaved changes" warning for a tab whose actual editor was never
 * reopened dirty this session.
 */
export function stripDirty(tab: PersistedTab): PersistedTab {
  if (!('dirty' in tab)) return tab;
  const { dirty: _dirty, ...rest } = tab;
  return rest;
}

/**
 * Normalize tabs persisted under a previous schema version.
 * Drops removed global page tabs and legacy types, dedupes by id.
 */
export function normalizeLegacyTabs(tabs: PersistedTab[]): PersistedTab[] {
  const next: PersistedTab[] = [];
  const seenIds = new Set<string>();
  for (const rawTab of tabs) {
    const stripped = stripDirty(rawTab);
    const tab = stripped.terminalRef?.pane === 0
      ? { ...stripped, id: normalizeLegacyTabId(stripped.id), terminalRef: { ...stripped.terminalRef, pane: 1 } }
      : stripped;
    const rawType = tab.type as string;
    if (rawType === 'worker-profiles-list' || rawType === 'tasks-list' || rawType === 'operations-running') continue;
    if (rawType === 'projects-list' || rawType === 'units-list' || rawType === 'sidekicks-list' || rawType === 'global-settings' || rawType === 'project-form') continue;

    // Terminal tabs whose id/ref were built from a non-numeric windowId (rc.6 ObjectsSidebar
    // regression) can never connect and keep the /ws reconnect loop alive on every page.
    // Rebuild them from `target` when it is a real tmux target, otherwise drop them.
    if (rawType === 'terminal' && (tab.id.includes('[object ') || (tab.terminalRef && !isValidTerminalRef(tab.terminalRef)))) {
      const target = tab.target;
      if (!target || target.includes('[object ') || !target.includes(':') || !tab.serverName) continue;
      // Rebuilt as a legacy-form tab so migrateTerminalTabs resolves it against the server's
      // sessions (windowId / the driver's own ref) instead of guessing a tmux ref here — a
      // misao window's target has the same `<session>:<window>` shape.
      const { terminalRef: _broken, ...rest } = tab;
      // The target's `.N` (a pane number) is what is kept; the broken ref's pane is an ordinal and does not go into a target.
      const repairedTab: PersistedTab = { ...rest, id: `terminal:${tab.serverName}/${target}`, label: stripPaneSuffix(target) };
      if (seenIds.has(repairedTab.id)) continue;
      seenIds.add(repairedTab.id);
      next.push(repairedTab);
      continue;
    }

    let normalized: PersistedTab;
    if (rawType === 'operation') {
      normalized = { ...tab, type: 'unit', id: normalizeLegacyTabId(tab.id) };
    } else if (rawType === 'operations-list') {
      continue;
    } else if (rawType === 'browser' && tab.browserData && !tab.browserData.pageId) {
      // Pre-multi-tab browser tabs persisted only {serverName}; treat as the
      // 'default' page so old sessions keep resolving to the same tab/page.
      normalized = { ...tab, browserData: { ...tab.browserData, pageId: 'default' } };
    } else {
      normalized = tab;
    }

    if (seenIds.has(normalized.id)) continue;
    seenIds.add(normalized.id);
    next.push(normalized);
  }
  return next;
}

export function migrateTerminalTabs(
  tabs: PersistedTab[],
  sessionsByServer: Map<string, Session[]>,
  isTmuxServer: (serverName: string) => boolean | undefined,
): { tabs: PersistedTab[]; changed: boolean; idMap: Map<string, string>; dropped: Set<string> } {
  const idMap = new Map<string, string>();
  const migratedIds = new Set<string>();
  const dropped = new Set<string>();
  const migrated = new Map<string, PersistedTab>();
  for (const tab of tabs) {
    if (tab.type !== 'terminal' || tab.terminalRef) continue;
    const parsed = parseTerminalTabId(tab.id);
    if (!parsed || parsed.kind !== 'legacy') continue;
    // Wait until this server's sessions have been fetched: migrating without them would
    // always fall back to the ref form and lose the windowId even for registered windows.
    const sessions = sessionsByServer.get(parsed.serverName);
    if (!sessions) continue;
    // A window that is not listed can only be given a tmux ref; on any other driver that ref is
    // wrong (and is what the broken-tab repair hands over), so the tab is dropped.
    const tmux = isTmuxServer(parsed.serverName);
    // The same resolution as for showing the tab: the id's `.N` is a pane number.
    const target = parsed.paneNumber === null ? parsed.target : `${parsed.target}.${parsed.paneNumber}`;
    const resolution = resolveTerminalRefFromTarget(parsed.serverName, target, {
      sessions,
      muxKind: tmux === undefined ? undefined : tmux ? 'tmux' : 'misao',
    });
    if (resolution.status === 'wait') continue; // the server's runtime is not known yet
    if (resolution.status === 'unresolved') {
      if (!tab.resolveOnServer) dropped.add(tab.id); // a server-resolved tab stays: the server decides
      continue;
    }
    const terminalRef: TerminalRef = resolution.ref;
    const newId = terminalTabId(terminalRef);
    migrated.set(tab.id, { ...tab, id: newId, terminalRef, resolveOnServer: undefined });
    migratedIds.add(tab.id);
  }
  if (migrated.size === 0 && dropped.size === 0) return { tabs, changed: false, idMap, dropped };

  // Same collision rule as applyRetargetTab: an already-present tab with the new id is kept
  // (reconnected) and the migrated one is folded into it.
  const result: PersistedTab[] = [];
  const bumped = new Set<string>();
  for (const tab of tabs) {
    if (dropped.has(tab.id)) continue;
    const next = migrated.get(tab.id);
    if (!next) { result.push(tab); continue; }
    idMap.set(tab.id, next.id);
    const clash = tabs.some((t) => t.id === next.id && !migratedIds.has(t.id)) || result.some((t) => t.id === next.id);
    if (clash) bumped.add(next.id);
    else result.push(next);
  }
  const final = result.map((t) => (bumped.has(t.id) ? { ...t, reconnectKey: (t.reconnectKey ?? 0) + 1 } : t));
  return { tabs: final, changed: true, idMap, dropped };
}

/**
 * The tab to activate once the active tab `activeId` was dropped by a migration: the next
 * surviving tab, else the previous one, else null. Candidates are looked up by their
 * post-migration id (`idMap`), since a neighbour may have been renamed by the same migration.
 */
export function nextActiveTabIdAfterDrop(
  before: PersistedTab[],
  migrated: PersistedTab[],
  idMap: Map<string, string>,
  activeId: string,
): string | null {
  const resolved = (t: PersistedTab): string => idMap.get(t.id) ?? t.id;
  const survives = (t: PersistedTab): boolean => migrated.some((m) => m.id === resolved(t));
  const from = before.findIndex((t) => t.id === activeId);
  const next = before.slice(from + 1).find(survives) ?? before.slice(0, from).reverse().find(survives);
  return next ? resolved(next) : null;
}

export interface TabPersistenceOptions {
  /** Asks whether unsaved tabs that opening another tab would replace may be discarded. */
  confirmDiscard?: (tabs: PersistedTab[]) => Promise<boolean>;
}

export function useTabPersistence(storageKey?: string, options?: TabPersistenceOptions) {
  const { t } = useTranslation('workspace');
  const initialized = useRef(false);

  // When storageKey is provided, use it directly (legacy mode, e.g. Terminals page).
  // When omitted, use the global cross-project store with migration.
  const effectiveKey = storageKey || STORAGE_KEY;
  const activeKey = storageKey ? `${storageKey}-active` : ACTIVE_KEY;
  const isGlobal = !storageKey;

  const [tabs, setTabs] = useState<PersistedTab[]>(() => {
    try {
      const raw = localStorage.getItem(effectiveKey);
      if (raw) return normalizeLegacyTabs(JSON.parse(raw) as PersistedTab[]);
    } catch {}
    // Try migrating old per-project data (only for global mode)
    if (isGlobal) {
      const migrated = migratePerProjectTabs();
      return normalizeLegacyTabs(migrated.tabs);
    }
    return [];
  });

  const [activeTabId, setActiveTabId] = useState<string | null>(() => {
    const stored = localStorage.getItem(activeKey);
    if (stored) return normalizeLegacyTabId(stored);
    // Check migration result (only for global mode)
    if (isGlobal) {
      const raw = localStorage.getItem(effectiveKey);
      if (!raw) {
        const migrated = migratePerProjectTabs();
        return migrated.activeTabId !== null ? normalizeLegacyTabId(migrated.activeTabId) : null;
      }
    }
    return null;
  });

  useEffect(() => { initialized.current = true; }, []);

  // Synced on every render (not in an effect) so callbacks with an empty dep
  // array can still read the latest tabs/activeTabId without becoming stale.
  const tabsRef = useRef<PersistedTab[]>(tabs);
  tabsRef.current = tabs;
  const activeTabIdRef = useRef<string | null>(activeTabId);
  activeTabIdRef.current = activeTabId;

  useEffect(() => {
    if (!initialized.current) return;
    const persistable = tabs
      .filter((t) => !(FORM_TAB_TYPES as readonly string[]).includes(t.type))
      .map(stripDirty);
    localStorage.setItem(effectiveKey, JSON.stringify(persistable));
  }, [tabs, effectiveKey]);

  useEffect(() => {
    if (!initialized.current) return;
    localStorage.setItem(activeKey, activeTabId || '');
  }, [activeTabId, activeKey]);

  const confirmDiscardRef = useRef(options?.confirmDiscard);
  confirmDiscardRef.current = options?.confirmDiscard;

  const applyOpen = useCallback((tab: PersistedTab, openerTabId: string | undefined, replaceExisting: boolean, discardable: ReadonlySet<string>) => {
    setTabs((current) => {
      const prev = replaceExisting ? current.filter((t) => t.id !== tab.id) : current;
      const existing = prev.find((t) => t.id === tab.id);
      if (existing) {
        const fromChanged = tab.from !== undefined && existing.from !== tab.from;
        const settingsSectionChanged = tab.settingsSection !== undefined && existing.settingsSection !== tab.settingsSection;
        const projectIdChanged = tab.projectId !== undefined && existing.projectId !== tab.projectId;
        const lineChanged = tab.line !== undefined && existing.line !== tab.line;
        if (fromChanged || settingsSectionChanged || projectIdChanged || lineChanged) {
          return prev.map((t) => t.id === tab.id
            ? {
              ...t,
              ...(fromChanged ? { from: tab.from } : {}),
              ...(settingsSectionChanged ? { settingsSection: tab.settingsSection } : {}),
              ...(projectIdChanged ? { projectId: tab.projectId } : {}),
              ...(lineChanged ? { line: tab.line } : {}),
            }
            : t);
        }
        return prev;
      }
      return [...tabsKeptByOpen(prev, discardable), { ...tab, ...(openerTabId ? { openerTabId } : {}) }];
    });
    setActiveTabId(tab.id);
  }, []);

  /**
   * Opening a tab that is not open yet replaces the unpinned tabs. A dirty one among them is discarded only after
   * `confirmDiscard` agrees; a cancelled confirmation opens nothing, and without `confirmDiscard` dirty tabs stay open.
   * `replaceExisting` reopens a tab of the same id fresh (form tabs) in the same step.
   */
  const openTab = useCallback((tab: PersistedTab, opts: { replaceExisting?: boolean } = {}) => {
    // Opener defaults to whichever tab was active when this open call was made,
    // so callers don't need to pass it explicitly for the "back" navigation to work.
    const openerTabId = tab.openerTabId ?? activeTabIdRef.current ?? undefined;
    const replaceExisting = opts.replaceExisting === true;
    const current = replaceExisting ? tabsRef.current.filter((t) => t.id !== tab.id) : tabsRef.current;
    const discarded = dirtyTabsReplacedByOpen(current, tab.id);
    const confirmDiscard = confirmDiscardRef.current;
    if (discarded.length === 0 || !confirmDiscard) {
      applyOpen(tab, openerTabId, replaceExisting, new Set());
      return;
    }
    void confirmDiscard(discarded).then((ok) => {
      if (ok) applyOpen(tab, openerTabId, replaceExisting, new Set(discarded.map((t) => t.id)));
    });
  }, [applyOpen]);

  /**
   * Rewrites the saved tabs that were waiting for something to be known, in one pass: legacy terminal ids once their
   * servers' sessions are known (`terminal`), tabs of a server merged into another (`aliases`, #313: compatibility for
   * one release) and Windows file tabs once the server's OS is known (`pathApiFor`). The steps run one after another on
   * the same tabs (an old-name tab is renamed first and then moved to its normalized path), and the active tab follows
   * the combined renames. A no-op when nothing is left to migrate. Returns the combined id renames so the caller can move
   * the pane layout along.
   */
  const migrateSavedTabs = useCallback((plan: SavedTabMigrationPlan): Map<string, string> => {
    const before = tabsRef.current;
    const steps: TabMigrationStep<PersistedTab>[] = [];
    if (plan.terminal) {
      const { sessionsByServer, isTmuxServer } = plan.terminal;
      steps.push((tabs) => migrateTerminalTabs(tabs, sessionsByServer, isTmuxServer));
    }
    if (plan.aliases.size > 0) steps.push((tabs) => renameServerInTabs(tabs, plan.aliases));
    steps.push((tabs) => normalizeFileTabs(tabs, plan.pathApiFor));
    const { tabs: migrated, changed, idMap, dropped } = composeTabMigrations(before, steps);
    if (!changed) return idMap;
    setTabs(migrated);
    const active = activeTabIdRef.current;
    if (active && idMap.has(active)) setActiveTabId(idMap.get(active)!);
    else if (active && dropped.has(active)) {
      setActiveTabId(nextActiveTabIdAfterDrop(before, migrated, idMap, active));
    }
    return idMap;
  }, []);

  const togglePin = useCallback((tabId: string) => {
    setTabs((prev) => prev.map((t) =>
      t.id === tabId ? { ...t, pinned: !t.pinned } : t,
    ));
  }, []);

  const connectPane = useCallback((ref: TerminalRef, projectId?: number, opts?: { reconnect?: boolean }) => {
    if (!isValidTerminalRef(ref)) {
      console.error('[connectPane] ignoring invalid TerminalRef', ref);
      return;
    }
    const tabId = terminalTabId(ref);
    if (opts?.reconnect) {
      const existing = tabsRef.current.find((t) => t.id === tabId);
      if (existing) {
        setTabs((prev) => prev.map((t) =>
          t.id === tabId ? { ...t, reconnectKey: (t.reconnectKey ?? 0) + 1 } : t,
        ));
        setActiveTabId(tabId);
        return;
      }
    }
    const label = terminalRefDisplayLabel(ref);
    openTab({
      id: tabId,
      type: 'terminal',
      label,
      serverName: ref.serverName,
      target: ref.kind === 'windowId' ? `w${ref.windowId}` : (ref as { ref: string }).ref,
      terminalRef: ref,
      projectId,
    });
  }, [openTab]);

  /** Opens a terminal tab by target string only; the server resolves the window when the tab connects. */
  const connectTarget = useCallback((serverName: string, target: string, projectId?: number) => {
    openTab(serverResolvedTerminalTab(serverName, target, projectId));
  }, [openTab]);

  /** `pathApi` is the path functions of `serverName`'s host OS: they decide the tab's identity (one file, one tab) and its name. */
  const openFile = useCallback((serverName: string, rawFilePath: string, projectId: number | undefined, line: number | undefined, pathApi: HostPathApi) => {
    const filePath = fileTabPath(pathApi, rawFilePath);
    const tabId = `file:${serverName}:${filePath}`;
    openTab({ id: tabId, type: 'file', label: fileDisplayName(pathApi, filePath), serverName, filePath, projectId, line });
  }, [openTab]);

  const openUnit = useCallback((unitId: number, name: string, projectId?: number, openerTabId?: string) => {
    const tabId = `unit:${unitId}`;
    openTab({ id: tabId, type: 'unit', label: name, entityId: unitId, projectId, openerTabId });
  }, [openTab]);

  const openTask = useCallback((taskId: number, title: string, projectId?: number, from?: 'global' | 'workspace', openerTabId?: string) => {
    const tabId = `task:${taskId}`;
    openTab({ id: tabId, type: 'task', label: title, entityId: taskId, projectId, from, openerTabId });
  }, [openTab]);

  const openIssue = useCallback((repoId: number, owner: string, repo: string, issueNumber: number, title: string, projectId?: number) => {
    const tabId = `issue:${owner}/${repo}#${issueNumber}`;
    openTab({ id: tabId, type: 'issue', label: `#${issueNumber} ${title}`, issueData: { repoId, owner, repo, number: issueNumber }, projectId });
  }, [openTab]);

  const closeTab = useCallback((tabId: string): Promise<void> => {
    console.log('[useTabPersistence] closeTab called:', tabId);
    // Snapshot before setTabs mutates state, so the activeTabId fallback logic
    // below can inspect the closed tab's opener and its position among siblings.
    const prevTabs = tabsRef.current;
    const closedIndex = prevTabs.findIndex((t) => t.id === tabId);
    const closedTab = closedIndex !== -1 ? prevTabs[closedIndex] : undefined;

    // The tab itself closes synchronously below regardless of this promise —
    // only callers that need to know the server-side group teardown has
    // settled (e.g. before refreshing the browser-groups sidebar) should
    // await the returned promise.
    const browserGroupClosed = closedTab?.type === 'browser' && closedTab.browserData
      ? closeBrowserGroup(closedTab.browserData.serverName, closedTab.browserData.pageId)
      : Promise.resolve();

    setTabs((prev) => {
      const next = prev.filter((t) => t.id !== tabId);
      console.log('[useTabPersistence] tabs before:', prev.length, '→ after:', next.length);
      return next;
    });
    setActiveTabId((prev) => {
      if (prev !== tabId) return prev;
      const remaining = prevTabs.filter((t) => t.id !== tabId);
      // 1. Opener tab, if it still exists.
      if (closedTab?.openerTabId) {
        const opener = remaining.find((t) => t.id === closedTab.openerTabId);
        if (opener) return opener.id;
      }
      // 2. (No separate "previously active tab" history is tracked today, so
      //    this priority falls through to the adjacent-tab fallback below.)
      // 3. Adjacent tab (same index, or the new last tab if we closed the end).
      if (remaining.length === 0 || closedIndex === -1) return null;
      const adjacentIndex = Math.min(closedIndex, remaining.length - 1);
      return remaining[adjacentIndex].id;
    });

    return browserGroupClosed;
  }, []);

  /**
   * Activates the given tab's opener, if it still exists. Returns whether it
   * did — callers (e.g. a form's post-save navigation) typically fall back to
   * just closing the tab when this returns false.
   */
  const activateOpener = useCallback((tabId: string): boolean => {
    const tab = tabsRef.current.find((t) => t.id === tabId);
    if (!tab?.openerTabId) return false;
    const openerExists = tabsRef.current.some((t) => t.id === tab.openerTabId);
    if (!openerExists) return false;
    setActiveTabId(tab.openerTabId);
    return true;
  }, []);

  /** Looks up a tab's display label (e.g. for an EyebrowBack pointing at it). */
  const getTabDisplayName = useCallback((tabId: string): string | null => {
    const tab = tabsRef.current.find((t) => t.id === tabId);
    return tab ? tab.label : null;
  }, []);

  /** Returns the id renames, so the caller can update the split layout to match. */
  const retargetTabs = useCallback((oldTabIds: string[], serverName: string, windowId: number, sessions?: Session[]): { oldId: string; newId: string }[] => {
    const next = applyRetargetTabs({ tabs: tabsRef.current, activeTabId: activeTabIdRef.current }, oldTabIds, serverName, windowId, sessions);
    setTabs(next.tabs);
    setActiveTabId(next.activeTabId);
    return next.moves;
  }, []);

  /** Points a terminal tab at another pane of the same window; when a tab for that pane is already open, that one is kept. */
  const retargetTabPane = useCallback((oldTabId: string, pane: number): string | null => {
    const old = tabsRef.current.find((t) => t.id === oldTabId);
    if (!old?.terminalRef) return null;
    const newRef: TerminalRef = { ...old.terminalRef, pane };
    const newTabId = terminalTabId(newRef);
    if (newTabId === oldTabId) return null;
    const duplicate = tabsRef.current.some((t) => t.id === newTabId);
    setTabs((prev) => duplicate
      ? prev.filter((t) => t.id !== oldTabId)
      : prev.map((t) => (t.id === oldTabId ? { ...t, id: newTabId, terminalRef: newRef } : t)));
    setActiveTabId((prev) => (prev === oldTabId ? newTabId : prev));
    return newTabId;
  }, []);

  const openServer = useCallback((serverName: string) => {
    const tabId = `server:${serverName}`;
    openTab({ id: tabId, type: 'server', label: serverName, serverName });
  }, [openTab]);

  const openSettings = useCallback((projectId: number, projectName: string, section?: string) => {
    const tabId = `settings:${projectId}`;
    openTab({ id: tabId, type: 'settings', label: t('tab.labels.projectSettings', { name: projectName }), projectId, settingsSection: section });
  }, [openTab, t]);

  const reorderTab = useCallback((fromIndex: number, toIndex: number) => {
    setTabs((prev) => {
      const next = [...prev];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return next;
    });
  }, []);

  const openProjectTasks = useCallback((projectId: number, projectName: string) => {
    const tabId = `project-tasks:${projectId}`;
    openTab({ id: tabId, type: 'project-tasks', label: t('tab.labels.projectTasks', { name: projectName }), projectId });
  }, [openTab, t]);

  const openTaskForm = useCallback((opts: {
    mode: 'create' | 'edit';
    taskId?: number;
    projectId?: number;
    presetTitle?: string;
    presetDescription?: string;
    presetSource?: { source: string; sourceRef: string };
  }, openerTabId?: string) => {
    const tabId = opts.mode === 'edit' && opts.taskId
      ? `task-form:edit:${opts.taskId}`
      : `task-form:new:${opts.projectId ?? 'global'}`;
    openTab({
      id: tabId,
      type: 'task-form',
      label: t(opts.mode === 'edit' ? 'tab.labels.editTask' : 'tab.labels.newTask'),
      projectId: opts.projectId,
      taskFormData: opts,
      openerTabId,
    }, { replaceExisting: true });
  }, [openTab, t]);

  const openUnitForm = useCallback((opts: { mode: 'create' | 'edit'; unitId?: number }, openerTabId?: string) => {
    const tabId = opts.mode === 'edit' && opts.unitId
      ? `unit-form:edit:${opts.unitId}`
      : 'unit-form:new';
    openTab({
      id: tabId,
      type: 'unit-form',
      label: t(opts.mode === 'edit' ? 'tab.labels.editUnit' : 'tab.labels.newUnit'),
      unitFormData: opts,
      openerTabId,
    }, { replaceExisting: true });
  }, [openTab, t]);

  const openSidekickForm = useCallback((opts: { mode: 'create' | 'edit'; sidekickName?: string }, openerTabId?: string) => {
    const tabId = opts.mode === 'edit' && opts.sidekickName
      ? `sidekick-form:edit:${opts.sidekickName}`
      : 'sidekick-form:new';
    openTab({
      id: tabId,
      type: 'sidekick-form',
      label: opts.mode === 'edit' ? t('tab.labels.editSidekick', { name: opts.sidekickName }) : t('tab.labels.newSidekick'),
      sidekickFormData: opts,
      openerTabId,
    }, { replaceExisting: true });
  }, [openTab, t]);

  const openStorageFile = useCallback((projectId: number, filename: string, originalName: string, size: number) => {
    const tabId = `storage-file:${projectId}:${filename}`;
    openTab({ id: tabId, type: 'storage-file', label: originalName, projectId, storageFileData: { projectId, filename, originalName, size } });
  }, [openTab]);

  const openDiff = useCallback((serverName: string, path: string, baseBranch?: string, projectId?: number) => {
    const tabId = `diff:${serverName}:${path}:${baseBranch || 'HEAD'}`;
    openTab({ id: tabId, type: 'diff', label: t('tab.labels.diff', { base: baseBranch || 'HEAD' }), serverName, diffData: { serverName, path, baseBranch }, projectId });
  }, [openTab, t]);

  const openIssueList = useCallback((repoId: number, owner: string, repo: string, projectId?: number, provider?: string) => {
    const tabId = `issue-list:${owner}/${repo}`;
    openTab({ id: tabId, type: 'issue-list', label: `${owner}/${repo}`, projectId, issueListData: { repoId, owner, repo, provider } });
  }, [openTab]);

  const openChat = useCallback((projectId: number, sessionId?: number, title?: string | null) => {
    const tabId = sessionId === undefined ? `chat:list:${projectId}` : `chat:${sessionId}`;
    const label = sessionId === undefined || !title ? t('tab.labels.chat') : title;
    openTab({ id: tabId, type: 'chat', label, projectId, chatData: { sessionId } });
  }, [openTab, t]);

  /** A tab named after something that got its name later (a chat). */
  const renameTab = useCallback((tabId: string, label: string) => {
    setTabs((prev) => (prev.some((t) => t.id === tabId && t.label !== label) ? prev.map((t) => (t.id === tabId ? { ...t, label } : t)) : prev));
  }, []);

  const openBrowser = useCallback((serverName: string, existingGroupId?: string) => {
    if (existingGroupId) {
      const existingTabId = browserTabKey(serverName, existingGroupId);
      if (tabsRef.current.some((t) => t.id === existingTabId)) {
        setActiveTabId(existingTabId);
        return;
      }
      openTab({ id: existingTabId, type: 'browser', label: t('tab.labels.browser', { server: serverName }), browserData: { serverName, pageId: existingGroupId } });
      return;
    }
    const pageId = newBrowserGroupId();
    const tabId = browserTabKey(serverName, pageId);
    openTab({ id: tabId, type: 'browser', label: t('tab.labels.browser', { server: serverName }), browserData: { serverName, pageId } });
  }, [openTab, setActiveTabId, t]);

  /**
   * Records which Chromium tab (within a browser workspace tab's group) was
   * last active, so a reload/reconnect can restore the viewer to it instead
   * of always defaulting to 't1'.
   */
  const updateBrowserActiveTab = useCallback((tabId: string, chromiumTabId: string) => {
    setTabs((prev) => {
      const target = prev.find((t) => t.id === tabId);
      // No-op (return the same array reference) when there's nothing to
      // change: prev.map() below always allocates a new array even if every
      // mapped element is referentially unchanged, and a new `tabs` array
      // identity on every call is exactly what BrowserView's effect (via
      // onActiveTabChange) uses to decide whether to re-run — an
      // unconditional new reference here would re-trigger it every time,
      // looping keepalive/reconnect churn.
      if (!target?.browserData || target.browserData.lastActiveTabId === chromiumTabId) return prev;
      return prev.map((t) =>
        t.id === tabId && t.browserData
          ? { ...t, browserData: { ...t.browserData, lastActiveTabId: chromiumTabId } }
          : t,
      );
    });
  }, []);

  const setTabDirty = useCallback((tabId: string, dirty: boolean) => {
    setTabs((prev) => {
      const target = prev.find((t) => t.id === tabId);
      if (!target || target.dirty === dirty) return prev;
      return prev.map((t) => t.id === tabId ? { ...t, dirty } : t);
    });
  }, []);

  return { tabs, activeTabId, setActiveTabId, openTab, connectPane, connectTarget, migrateSavedTabs, openFile, openUnit, openTask, openTaskForm, openUnitForm, openSidekickForm, openIssue, openIssueList, openServer, openSettings, openStorageFile, openDiff, openBrowser, openChat, renameTab, updateBrowserActiveTab, closeTab, retargetTabs, retargetTabPane, reorderTab, openProjectTasks, togglePin, activateOpener, getTabDisplayName, setTabDirty };
}
