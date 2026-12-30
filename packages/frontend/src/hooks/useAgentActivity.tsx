import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { callApi } from '../api/contractClient';
import type { AgentActivityPayload, WindowRenamedPayload } from '../types/notification';
import { isSameWindowTarget, stripPaneSuffix } from '@azito/shared';
import { isWatchedWindow } from '../lib/isWatched';
import { isTerminalShown, subscribeWatchedTerminals, watchedTerminalsVersion } from '../lib/watchedTerminals';
import { matchesRename, renameActivity } from '../lib/renameActivity';
import { DEFAULT_FINISHED_RETENTION, loadFinishedRetention, saveFinishedRetention, type FinishedRetentionSettings } from '../lib/finishedRetentionSettings';
import { useNotificationChannel } from './useNotificationChannel';
import { useWorkspaceTargets } from './useWorkspaceTargets';
import {
  activityKey,
  activityKeyForEntry,
  pruneFinished,
  markSeen,
  removeDeletedFinished,
  upsertFinished,
  mergeFinishedEntry,
  type FinishedEntry,
} from '../lib/finishedWindows';

// 完了行のキー規約・寿命・リスト操作は lib/finishedWindows.ts に集約してある（純関数としてテスト
// されている）。ここからの re-export は既存の import 経路（useActiveWindowRows 等）を保つため。
export { activityKey, activityKeyForEntry };
export type { FinishedEntry };

export interface AgentActivityInfo {
  serverName: string;
  target: string;
  running: boolean;
  source: 'operation' | 'manual' | 'supervised';
  taskId?: number;
  windowId?: number;
  projectId?: number;
  label?: string;
  labelSource?: 'auto' | 'user';
  taskTitle?: string;
  workerType?: string;
  windowType?: string;
  paneTitle?: string;
  paneCommand?: string;
  status: 'working' | 'blocked';
  paneName?: string;
}

interface AgentActivitySnapshotEntry {
  serverName: string;
  target: string;
  running: boolean;
  source: 'operation' | 'manual' | 'supervised';
  taskId?: number;
  windowId?: number;
  projectId?: number;
  label?: string;
  labelSource?: 'auto' | 'user';
  taskTitle?: string;
  workerType?: string;
  windowType?: string;
  paneTitle?: string;
  paneCommand?: string;
  status?: 'working' | 'blocked';
  paneName?: string;
}

export type ActivityIndicator = 'working' | 'blocked' | 'finished' | null;

interface AgentActivityContextValue {
  entries: Map<string, AgentActivityInfo>;
  isRunning: (serverName: string, target: string) => boolean;
  shouldShowActivity: (serverName: string, target: string) => boolean;
  shouldShowTaskActivity: (taskId: number) => boolean;
  isWatched: (serverName: string, target: string, windowId?: number) => boolean;
  windowIndicator: (serverName: string, target: string) => ActivityIndicator;
  /**
   * Raw running/blocked status, with no "currently watched window" suppression and with
   * pane-suffix-normalized target matching (`session:window` vs `session:window.1`).
   * Use this for status classification (active/idle); use `windowIndicator` only for the
   * per-row visual indicator, which intentionally suppresses the currently focused window.
   */
  activityStatus: (serverName: string, target: string) => 'working' | 'blocked' | null;
  finishedEntries: FinishedEntry[];
  /**
   * ペインサフィックス正規化込みで finished エントリを引く（`findByWindowTarget`）。
   * `finishedEntries` を呼び出し側で生キー完全一致 find すると、ペインサフィックス付きの
   * タスクウィンドウ（`session:win.1`）が引けないため、完了表示の照合は必ずこれを使う。
   */
  findFinished: (serverName: string, target: string, windowId?: number) => FinishedEntry | undefined;
  retention: FinishedRetentionSettings;
  setRetention: (settings: FinishedRetentionSettings) => void;
  markFinishedSeen: (serverName: string, target: string, windowId?: number, sessionId?: number) => void;
  clearSeenFinished: () => void;
  dismissFinished: (serverName: string, target: string, windowId?: number, sessionId?: number) => void;
  /** A headless conversation whose turn has just ended: a finished row like a window's. */
  recordChatFinished: (session: ChatRow, failed: boolean, finishedAt: number) => void;
  /** Drops the finished rows of conversations that no longer hold (also the ones kept from before a reload). */
  keepChatsFinished: (holds: (sessionId: number, turnId: number | null) => boolean) => void;
  /** Which thread the conversation in a CLI window belongs to: the window itself does not say. */
  noteChatWindows: (sessions: readonly ChatWindowRow[]) => void;
  /** True while the person has that conversation's tab in front of them. */
  isChatTabWatched: (sessionId: number) => boolean;
}

interface ChatWindowRow { owner: string; windowId: number | null; taskId: number | null }

interface ChatRow { id: number; number: number; taskId: number | null; serverName: string; projectId: number; title: string | null; lastTurnId: number | null }

const AgentActivityContext = createContext<AgentActivityContextValue>({
  entries: new Map(),
  isRunning: () => false,
  shouldShowActivity: () => false,
  shouldShowTaskActivity: () => false,
  isWatched: () => false,
  windowIndicator: () => null,
  activityStatus: () => null,
  finishedEntries: [],
  findFinished: () => undefined,
  retention: DEFAULT_FINISHED_RETENTION,
  setRetention: () => {},
  markFinishedSeen: () => {},
  clearSeenFinished: () => {},
  dismissFinished: () => {},
  recordChatFinished: () => {},
  keepChatsFinished: () => {},
  noteChatWindows: () => {},
  isChatTabWatched: () => false,
});

export function snapshotToMap(snapshot: AgentActivitySnapshotEntry[]): Map<string, AgentActivityInfo> {
  const map = new Map<string, AgentActivityInfo>();
  for (const entry of snapshot) applyActivity(map, entry);
  return map;
}

function applyActivity(map: Map<string, AgentActivityInfo>, payload: AgentActivitySnapshotEntry): void {
  const key = activityKey(payload.serverName, payload.target, payload.windowId);
  if (!payload.running) {
    map.delete(key);
    return;
  }
  map.set(key, {
    serverName: payload.serverName,
    target: payload.target,
    running: true,
    source: payload.source,
    taskId: payload.taskId,
    windowId: payload.windowId,
    projectId: payload.projectId,
    label: payload.label,
    labelSource: payload.labelSource,
    taskTitle: payload.taskTitle,
    workerType: payload.workerType,
    windowType: payload.windowType,
    paneTitle: payload.paneTitle,
    paneCommand: payload.paneCommand,
    status: payload.status ?? 'working',
    paneName: payload.paneName,
  });
}

/** One event applied to a copy of `entries`, with the entry it replaced (used to keep a finished row's title). */
export function transitionActivityEntries(
  entries: Map<string, AgentActivityInfo>, payload: AgentActivityPayload,
): { entries: Map<string, AgentActivityInfo>; previous?: AgentActivityInfo } {
  const previous = entries.get(activityKey(payload.serverName, payload.target, payload.windowId));
  const next = new Map(entries);
  applyActivity(next, payload);
  return { entries: next, previous };
}

function useBrowserFocused(): boolean {
  const [focused, setFocused] = useState(
    () => document.hasFocus() && document.visibilityState === 'visible',
  );

  useEffect(() => {
    const update = () => setFocused(document.hasFocus() && document.visibilityState === 'visible');
    window.addEventListener('focus', update);
    window.addEventListener('blur', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.removeEventListener('focus', update);
      window.removeEventListener('blur', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);

  return focused;
}

const FINISHED_STORAGE_KEY = 'active-windows-finished';

/** TTL の定期掃除間隔（タブを開きっぱなしでも完了行が寿命を超えて残らないようにする）。 */
const FINISHED_PRUNE_INTERVAL_MS = 5 * 60 * 1000;

function loadFinishedEntries(settings: FinishedRetentionSettings): FinishedEntry[] {
  try {
    const raw = localStorage.getItem(FINISHED_STORAGE_KEY);
    if (!raw) return [];
    const json = JSON.parse(raw);
    const parsed: unknown[] = Array.isArray(json) ? json : [];
    const valid = parsed.filter((e): e is FinishedEntry =>
      typeof e === 'object' && e !== null &&
      typeof (e as FinishedEntry).serverName === 'string' &&
      typeof (e as FinishedEntry).target === 'string' &&
      typeof (e as FinishedEntry).finishedAt === 'number' && Number.isFinite((e as FinishedEntry).finishedAt) &&
      ((e as FinishedEntry).seenAt == null || (typeof (e as FinishedEntry).seenAt === 'number' && Number.isFinite((e as FinishedEntry).seenAt))),
    );
    return pruneFinished(valid, Date.now(), settings);
  } catch {
    return [];
  }
}

function saveFinishedEntries(entries: FinishedEntry[]): void {
  try {
    if (entries.length === 0) localStorage.removeItem(FINISHED_STORAGE_KEY);
    else localStorage.setItem(FINISHED_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    /* best-effort */
  }
}

export function AgentActivityProvider({ children }: { children: React.ReactNode }) {
  // 稼働状態の単一ソース: GET /api/agent-activity のスナップショット＋`agent:activity` WS イベント。
  // 優先順位の調停（supervisor > hook > ペイン分類 > process/transcript）はすべてサーバー側の
  // AgentActivityMonitor が行う。完了表示には最後の表示メタデータを保持する。
  const [entries, setEntries] = useState<Map<string, AgentActivityInfo>>(new Map());
  const entriesRef = useRef(entries);
  const { activeTabId, focusedTarget, watchedThreadId } = useWorkspaceTargets();
  const browserFocused = useBrowserFocused();
  const [retention, setRetentionState] = useState(loadFinishedRetention);
  const [finished, setFinished] = useState<FinishedEntry[]>(() => loadFinishedEntries(retention));
  const setRetention = useCallback((settings: FinishedRetentionSettings) => {
    setRetentionState(settings);
    saveFinishedRetention(settings);
    setFinished((cur) => pruneFinished(cur, Date.now(), settings));
  }, []);

  const [chatWindows, setChatWindows] = useState<ReadonlyMap<number, number>>(() => new Map());

  // WS ハンドラは ref 経由で最新の isWatched を読む（ハンドラ自体は購読時に固定されるため）。
  const isWatchedRef = useRef<(serverName: string, target: string, windowId?: number) => boolean>(() => false);

  const snapshotGeneration = useRef(0);
  const pendingEvents = useRef<AgentActivityPayload[] | null>(null);
  const pendingRenames = useRef<Array<{ event: WindowRenamedPayload; after: number }> | null>(null);

  const activeRenames = useRef<WindowRenamedPayload[]>([]);
  const applyRenames = <T extends { serverName: string; target: string; windowId?: number; label?: string; labelSource?: 'auto' | 'user' }>(entry: T): T =>
    activeRenames.current.reduce((current, event) => renameActivity(current, event), entry);
  const rememberRename = (event: WindowRenamedPayload, current: Map<string, AgentActivityInfo>) => {
    if (![...current.values()].some((entry) => matchesRename(entry, event))) return;
    activeRenames.current = activeRenames.current.filter((old) => old.serverName !== event.serverName || !isSameWindowTarget(old.target, event.target));
    activeRenames.current.push(event);
  };

  const pruneActiveRenames = (current: Map<string, AgentActivityInfo>) => {
    activeRenames.current = activeRenames.current.filter((event) => [...current.values()].some((entry) => matchesRename(entry, event)));
  };

  const fetchSnapshot = () => {
    const generation = ++snapshotGeneration.current;
    pendingEvents.current = [];
    pendingRenames.current = [];
    callApi('GET /api/agent-activity')
      .then((snapshot) => {
        if (generation !== snapshotGeneration.current) return;
        const next = snapshotToMap(snapshot);
        for (const [key, entry] of next) next.set(key, applyRenames(entry));
        const buffered = pendingEvents.current ?? [];
        const renames = pendingRenames.current ?? [];
        for (let i = 0; i <= buffered.length; i++) {
          for (const { event } of renames.filter((rename) => rename.after === i)) {
            rememberRename(event, next);
            for (const [key, entry] of next) next.set(key, renameActivity(entry, event));
          }
          if (i === buffered.length) break;
          applyActivity(next, applyRenames(buffered[i]));
          // As in the live path: a stopped window's rename must not reach a new window at the same target.
          if (!buffered[i].running) pruneActiveRenames(next);
        }
        pruneActiveRenames(next);
        pendingEvents.current = null;
        pendingRenames.current = null;
        entriesRef.current = next;
        setEntries(next);
      })
      .catch(() => {
        if (generation !== snapshotGeneration.current) return;
        pendingEvents.current = null;
        pendingRenames.current = null;
      });
  };

  useEffect(() => {
    fetchSnapshot();
    return () => {
      snapshotGeneration.current++;
      pendingEvents.current = null;
      pendingRenames.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useNotificationChannel({
    onWindowRenamed: (event) => {
      if (event.windowId != null) {
        // A registered window shows its row's title; only the target it is found by changes.
        const { windowId, newTarget } = event;
        if (newTarget === undefined) return;
        setFinished((cur) => cur.some((entry) => entry.windowId === windowId) ? cur.map((entry) => entry.windowId === windowId ? { ...entry, target: newTarget } : entry) : cur);
        fetchSnapshot();
        return;
      }
      pendingRenames.current?.push({ event, after: pendingEvents.current?.length ?? 0 });
      rememberRename(event, entriesRef.current);
      const current = entriesRef.current;
      const changed = [...current].map(([key, entry]) => [key, renameActivity(entry, event)] as const);
      if (changed.some(([key, entry]) => current.get(key) !== entry)) {
        const next = new Map(changed);
        entriesRef.current = next;
        setEntries(next);
      }
      setFinished((cur) => {
        const next = cur.map((entry) => renameActivity(entry, event));
        return next.some((entry, i) => entry !== cur[i]) ? next : cur;
      });
    },
    onAgentActivity: (rawPayload: AgentActivityPayload) => {
      const payload = applyRenames(rawPayload);
      pendingEvents.current?.push(payload);
      const { entries: next, previous } = transitionActivityEntries(entriesRef.current, payload);
      entriesRef.current = next;
      setEntries(next);
      if (payload.running) return;
      pruneActiveRenames(next);

      if (payload.reason === 'deleted') {
        setFinished((cur) => removeDeletedFinished(cur, payload));
        return;
      }
      if (payload.reason !== 'completed') return;
      const seenAt = isWatchedRef.current(payload.serverName, payload.target, payload.windowId) ? Date.now() : undefined;
      setFinished((cur) => upsertFinished(cur, mergeFinishedEntry({
        serverName: payload.serverName,
        target: payload.target,
        windowId: payload.windowId,
        label: payload.label,
        labelSource: payload.labelSource,
        taskTitle: payload.taskTitle,
        workerType: payload.workerType,
        windowType: payload.windowType,
        paneTitle: payload.paneTitle,
        paneCommand: payload.paneCommand,
        taskId: payload.taskId,
        projectId: payload.projectId,
        finishedAt: Date.now(),
        seenAt,
        paneName: payload.paneName,
      }, previous)));
    },
    onConnected: fetchSnapshot,
  });

  const shownTerminals = useSyncExternalStore(subscribeWatchedTerminals, watchedTerminalsVersion);
  const isWatched = useCallback((serverName: string, target: string, windowId?: number): boolean => {
    return isWatchedWindow(browserFocused, activeTabId, focusedTarget, serverName, target, windowId)
      || (browserFocused && isTerminalShown(serverName, target, windowId));
  }, [browserFocused, activeTabId, focusedTarget, shownTerminals]);
  isWatchedRef.current = isWatched;
  const isChatTabWatched = useCallback((sessionId: number) => browserFocused && activeTabId === `chat:${sessionId}`, [browserFocused, activeTabId]);
  const isEntryWatched = useCallback((e: FinishedEntry) => {
    // A thread's tab stands for everything of the thread: its conversations and its task's windows.
    const threadIds = e.sessionId != null ? [e.threadId] : [e.taskId, e.windowId != null ? chatWindows.get(e.windowId) : undefined];
    if (browserFocused && watchedThreadId != null && threadIds.includes(watchedThreadId)) return true;
    return e.sessionId != null ? isChatTabWatched(e.sessionId) : isWatched(e.serverName, e.target, e.windowId);
  }, [browserFocused, watchedThreadId, chatWindows, isChatTabWatched, isWatched]);

  useEffect(() => {
    if (!finished.some((e) => entries.has(activityKeyForEntry(e)))) return;
    setFinished((cur) => cur.filter((e) => !entries.has(activityKeyForEntry(e))));
  }, [entries, finished]);

  // TTL の定期適用。読み込み時（loadFinishedEntries）と保存時（下の effect）にも同じ規則が効く。
  useEffect(() => {
    const timer = setInterval(() => {
      setFinished((cur) => pruneFinished(cur, Date.now(), retention));
    }, FINISHED_PRUNE_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [retention]);

  useEffect(() => {
    setFinished((cur) => {
      const now = Date.now();
      return pruneFinished(markSeen(cur, now, isEntryWatched), now, retention);
    });
  }, [finished, isEntryWatched, retention]);

  useEffect(() => {
    const pruned = pruneFinished(finished, Date.now(), retention);
    saveFinishedEntries(pruned);
    if (pruned !== finished) setFinished(pruned);
  }, [finished, retention]);

  const markFinishedSeen = useCallback((serverName: string, target: string, windowId?: number, sessionId?: number) => {
    const key = activityKey(serverName, target, windowId, sessionId);
    setFinished((cur) => pruneFinished(markSeen(cur, Date.now(), (e) => activityKeyForEntry(e) === key), Date.now(), retention));
  }, [retention]);
  const clearSeenFinished = useCallback(() => setFinished((cur) => cur.filter((e) => e.seenAt == null)), []);
  const dismissFinished = useCallback((serverName: string, target: string, windowId?: number, sessionId?: number) => {
    const key = activityKey(serverName, target, windowId, sessionId);
    setFinished((cur) => cur.filter((e) => activityKeyForEntry(e) !== key));
  }, []);
  const recordChatFinished = useCallback((session: ChatRow, failed: boolean, finishedAt: number) => {
    setFinished((cur) => upsertFinished(cur, {
      sessionId: session.id, sessionNumber: session.number, threadId: session.taskId ?? undefined, turnId: session.lastTurnId, serverName: session.serverName, target: '', projectId: session.projectId,
      label: session.title ?? undefined, failed, finishedAt,
    }));
  }, []);
  const keepChatsFinished = useCallback((holds: (sessionId: number, turnId: number | null) => boolean) => {
    setFinished((cur) => {
      const kept = cur.filter((e) => e.sessionId == null || holds(e.sessionId, e.turnId ?? null));
      return kept.length === cur.length ? cur : kept;
    });
  }, []);

  const noteChatWindows = useCallback((sessions: readonly ChatWindowRow[]) => {
    const next = new Map(sessions.flatMap((s) => (s.owner === 'cli' && s.windowId !== null && s.taskId !== null ? [[s.windowId, s.taskId] as const] : [])));
    setChatWindows((cur) => (cur.size === next.size && [...next].every(([windowId, taskId]) => cur.get(windowId) === taskId) ? cur : next));
  }, []);

  const findEntry = useCallback((serverName: string, target: string, windowId?: number): AgentActivityInfo | undefined => {
    if (windowId != null) {
      for (const e of entries.values()) {
        if (e.windowId === windowId) return e;
      }
    }
    const normalized = stripPaneSuffix(target);
    for (const e of entries.values()) {
      if (e.serverName === serverName && stripPaneSuffix(e.target) === normalized) return e;
    }
    return undefined;
  }, [entries]);

  const findFinished = useCallback((serverName: string, target: string, windowId?: number): FinishedEntry | undefined => {
    if (windowId != null) {
      return finished.find((e) => e.windowId === windowId);
    }
    const normalized = stripPaneSuffix(target);
    const matches = finished.filter((e) => e.serverName === serverName && stripPaneSuffix(e.target) === normalized);
    // A confirmed row of the same window (kept from before it was registered) must not hide a newer unread one.
    return matches.find((e) => e.seenAt == null) ?? matches.sort((a, b) => b.finishedAt - a.finishedAt)[0];
  }, [finished]);

  const isRunning = (serverName: string, target: string): boolean =>
    findEntry(serverName, target)?.running === true;

  const activityStatus = (serverName: string, target: string): 'working' | 'blocked' | null => {
    const info = findEntry(serverName, target);
    return info?.running ? info.status : null;
  };

  const shouldShowActivity = (serverName: string, target: string): boolean => {
    const info = findEntry(serverName, target);
    if (!info?.running) return false;
    return !isWatched(serverName, target, info.windowId);
  };

  const shouldShowTaskActivity = (taskId: number): boolean => {
    for (const info of entries.values()) {
      if (!info.running || info.taskId !== taskId) continue;
      if (!isWatched(info.serverName, info.target, info.windowId)) return true;
    }
    return false;
  };

  const windowIndicator = useCallback((serverName: string, target: string): ActivityIndicator => {
    const info = findEntry(serverName, target);
    if (info?.running && !isWatched(serverName, target, info.windowId)) {
      return info.status;
    }
    const finishedEntry = findFinished(serverName, target);
    if (finishedEntry && finishedEntry.seenAt == null) {
      return 'finished';
    }
    return null;
  }, [findEntry, findFinished, isWatched]);

  return (
    <AgentActivityContext.Provider
      value={{
        entries,
        isRunning,
        shouldShowActivity,
        shouldShowTaskActivity,
        isWatched,
        windowIndicator,
        activityStatus,
        finishedEntries: finished,
        findFinished,
        dismissFinished,
        retention, setRetention, markFinishedSeen, clearSeenFinished,
        recordChatFinished, keepChatsFinished, noteChatWindows, isChatTabWatched,
      }}
    >
      {children}
    </AgentActivityContext.Provider>
  );
}

export function useAgentActivity() {
  return useContext(AgentActivityContext);
}
