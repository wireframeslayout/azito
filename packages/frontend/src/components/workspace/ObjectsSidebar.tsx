import type { ActiveLevel } from '../../lib/windowMatch';
import React, { useMemo, useCallback, useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../ui/Icon';
import { callApi, callApiAt } from '../../api/contractClient';
import { failureOf } from '../../lib/failureReason';
import { useAgentDefinitions } from '../../hooks/useAgentDefinitions';
import { WindowPaneTree, AGENT_ICON_MAP, TerminalIcon } from '../ui';
import type { WindowItem } from '../ui';
import { useAgentActivity } from '../../hooks/useAgentActivity';
import { WindowActivityIndicator } from '../ui';
import { buildObjectSections, type BrowserObject } from '../../lib/workspaceObjects';
import { resolveOperationClick } from '../../lib/operationWindowClick';
import { resolveWindowContextExtra } from '../task/taskPaneLayout';
import { canActOnMux } from '../../lib/windowRowPlan';
import type { WindowPaneTreeProps } from '../ui/WindowPaneTree';
import { isTerminalTabActive } from '../../lib/windowMatch';
import { muxRefJson, type TerminalRef } from '../../lib/terminalRef';
import { useOpenTerminalTarget } from '../../hooks/useTerminalTargetOpener';
import type { BrowserGroupInfo } from '../../hooks/useBrowserGroups';
import type { PersistedTab } from '../../hooks/useTabPersistence';
import type { Project, Session, Window, Task } from '../../pages/workspace/types';
import { useToast } from '../../hooks/useToast';
import type { ContextMenuItem } from '../ContextMenu';
import { formatWindowId, resolveWindowTitle } from '@azito/shared';
import { normalizeSearch } from '../../lib/globalSearch/searchIndex';
import { buildWindowSearchText } from './objects/windowRowTitle';
import ObjectSection from './objects/ObjectSection';
import BrowserSection from './objects/BrowserSection';
import ChatSection from './objects/ChatSection';
import { useChatSessions } from '../../hooks/useChatSessions';
import { RUNNING_STATUSES } from '../task/StatusDropdown';

const COLLAPSE_STORAGE_KEY = 'workspace-objects-collapsed-v2';

type SectionId = 'active' | 'idle' | 'sleeping' | 'offline' | 'chats' | 'browsers';

interface CollapseState {
  active: boolean;
  idle: boolean;
  sleeping: boolean;
  offline: boolean;
  chats: boolean;
  browsers: boolean;
}

const DEFAULT_COLLAPSE: CollapseState = { active: false, idle: false, sleeping: true, offline: true, chats: false, browsers: false };

function loadCollapseState(): CollapseState {
  try {
    const raw = localStorage.getItem(COLLAPSE_STORAGE_KEY);
    if (raw) return { ...DEFAULT_COLLAPSE, ...JSON.parse(raw) };
  } catch { /* best-effort */ }
  return DEFAULT_COLLAPSE;
}

function saveCollapseState(state: CollapseState): void {
  try {
    localStorage.setItem(COLLAPSE_STORAGE_KEY, JSON.stringify(state));
  } catch { /* best-effort */ }
}

function useObjectSectionCollapse() {
  const [state, setState] = useState<CollapseState>(loadCollapseState);
  const toggle = useCallback((id: SectionId) => {
    setState((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      saveCollapseState(next);
      return next;
    });
  }, []);
  return { collapsed: state, toggle };
}

interface ObjectsSidebarProps {
  project: Project;
  sessionData: Record<string, Session[]>;
  activeTabId: string | null;
  mobile: boolean;
  projectServers: { serverName: string; workingDirectory?: string }[];
  connectPane: (refOrServerName: TerminalRef | string, targetOrProjectId?: string | number, projectId?: number) => void;
  showWindowContextMenu: (e: React.MouseEvent, w: Window, extra?: { online: boolean; windowName?: string; paneTarget?: string; paneTitle?: string }) => void;
  /** 長押し（タッチ座標）版の showWindowContextMenu。プレーンなプロジェクトウィンドウ行の
   * 長押しで desktop と同一のコンテキストメニューを開く（Issue #338 T10）。省略時は長押しを
   * 効かせない（デスクトップ専用ページ等）。 */
  showWindowContextMenuAt?: (x: number, y: number, w: Window, extra?: { online: boolean; windowName?: string; paneTarget?: string; paneTitle?: string }) => void;
  onOpenAddWindow: () => void;
  onOpenQuickAdd: (serverName: string, agentType: QuickAddAgent) => void;
  /** クイック追加ボタンの押下可否判定に使う。起動コマンドを実際に供給する useAddWindowModal 側の取得状態 */
  agentDefsLoading: boolean;
  agentDefsError: string | null;
  onCloseMobileSidebar: () => void;
  respawningWindowIds?: Set<number>;
  /** 空の窓の［ペインを開く］［窓を削除］の後に窓一覧（セッション）を再取得する */
  onWindowsChanged?: WindowPaneTreeProps['onWindowsChanged'];
  taskWindows?: Array<{ serverName: string; tmuxTarget: string; taskId: number }>;
  /** オペレーションウィンドウ行の副題（サーバー · フェーズ · ブランチ）とタスクバッジのラベル解決に使う */
  tasks: Task[];
  browserGroups: Record<string, BrowserGroupInfo[]>;
  browserErrors: Record<string, string>;
  refreshBrowserGroups: () => void;
  /** true になった時点で、現在のサーバー集合について最初の状態取得が完了している（useBrowserGroups 参照） */
  browserGroupsLoaded: boolean;
  /** プロジェクトに紐づくサーバーのうち、ブラウザ対応（local/agent型）のものの名前一覧（呼び出し元で積集合済み）。
   * 空ならブラウザセクション自体を出さない */
  browserCapableServerNames: string[];
  tabs: PersistedTab[];
  closeTab: (tabId: string) => void;
  openBrowser: (serverName: string, groupId?: string) => void;
  openTask: (taskId: number, title: string) => void;
  onOpenTaskWindow?: (taskId: number, taskTitle: string, terminal: { serverName: string; target: string }) => void;
  /** 既存のコンテキストメニュー機構（Workspace.tsx の useContextMenu）— オペレーション/ブラウザ用メニューの表示に使う */
  showContextMenu: (e: React.MouseEvent, items: ContextMenuItem[]) => void;
  showContextMenuAt: (x: number, y: number, items: ContextMenuItem[]) => void;
  /** オペレーションウィンドウ行の「ペインをキャプチャ」に接続する */
  onCapturePanes: (windowId: number) => void;
  /** オペレーションウィンドウ行の「オペレーションを停止」に接続する（Unit の POST /api/units/:id/stop）。
   * taskId を省略すると同じ Unit を使う他タスクの実行まで巻き添えで止まるため、対象タスクの id を必ず渡す。 */
  onStopOperation: (unitId: number | null, taskId: number) => void;
  onWindowFocus?: (windowId: number) => void;
}

type QuickAddAgent = 'claude' | 'codex' | 'terminal';

interface QuickAddButton {
  type: QuickAddAgent;
  label: string;
}

const QUICK_ADD_TYPES: QuickAddAgent[] = ['claude', 'codex', 'terminal'];

export default function ObjectsSidebar({
  project,
  sessionData,
  activeTabId,
  mobile,
  projectServers,
  connectPane,
  showWindowContextMenu,
  showWindowContextMenuAt,
  onOpenAddWindow,
  onOpenQuickAdd,
  agentDefsLoading,
  agentDefsError,
  onCloseMobileSidebar,
  respawningWindowIds,
  onWindowsChanged,
  taskWindows,
  tasks,
  browserGroups,
  browserErrors,
  refreshBrowserGroups,
  browserGroupsLoaded,
  browserCapableServerNames,
  tabs,
  closeTab,
  openBrowser,
  openTask,
  onOpenTaskWindow,
  showContextMenu,
  showContextMenuAt,
  onCapturePanes,
  onStopOperation,
  onWindowFocus,
}: ObjectsSidebarProps) {
  const { t } = useTranslation(['workspace', 'tasks', 'browser', 'chat']);
  const { showToast } = useToast();
  const { collapsed, toggle } = useObjectSectionCollapse();

  const checkActive = useCallback((serverName: string, target: string, level: ActiveLevel, windowId?: number) =>
    isTerminalTabActive(activeTabId, serverName, target, level, windowId),
  [activeTabId]);

  // タスク所有ウィンドウ（ownerType='task'）の実体。project.windows には構造上入らない
  // （project_id=NULL, task_id=<taskId>）ため、現在のプロジェクトに属するタスク（tasks prop、
  // 他プロジェクトの allTasks は含まない）から集める。
  const taskOwnedWindows = useMemo(() => {
    const list: Window[] = [];
    for (const task of tasks) {
      if (!task.windows) continue;
      for (const w of task.windows) list.push(w);
    }
    return list;
  }, [tasks]);

  const chats = useChatSessions();
  const sections = useMemo(
    () => buildObjectSections(project.windows, taskWindows ?? [], taskOwnedWindows, browserGroups, browserCapableServerNames, chats.filter((c) => c.projectId === project.id)),
    [project.id, project.windows, taskWindows, taskOwnedWindows, browserGroups, browserCapableServerNames, chats],
  );

  const taskById = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);

  // --- 検索（タイトル・ID・ブランチの部分一致、クライアントサイドフィルタ） ---
  const [searchQuery, setSearchQuery] = useState('');
  const normalizedQuery = normalizeSearch(searchQuery);

  // 検索対象には主表示に使うペインタイトルも含める（既存の sessionData から解決するので追加取得は無い）
  const windowSearchText = useCallback((w: Window): string => {
    const task = w.taskId != null ? taskById.get(w.taskId) : undefined;
    const extra = resolveWindowContextExtra(w, sessionData);
    return normalizeSearch(buildWindowSearchText({
      paneTitle: extra.paneTitle,
      paneCommand: extra.paneCommand,
      label: w.label,
      tmuxTarget: w.tmuxTarget,
      serverName: w.serverName,
      taskId: w.taskId ?? undefined,
      windowId: w.id,
      taskTitle: task?.title,
      branch: task?.branch,
      worktreeBranch: task?.worktreeBranch,
    }));
  }, [taskById, sessionData]);

  const browserSearchText = useCallback((b: BrowserObject): string =>
    normalizeSearch([b.serverName, b.groupId, b.primaryUrl].filter(Boolean).join(' ')),
  []);

  const filteredWindows = useMemo(
    () => (normalizedQuery ? sections.windows.filter((w) => windowSearchText(w).includes(normalizedQuery)) : sections.windows),
    [sections.windows, normalizedQuery, windowSearchText],
  );
  const filteredOperationWindows = useMemo(
    () => (normalizedQuery ? sections.operationWindows.filter((w) => windowSearchText(w).includes(normalizedQuery)) : sections.operationWindows),
    [sections.operationWindows, normalizedQuery, windowSearchText],
  );
  const filteredBrowsers = useMemo(
    () => (normalizedQuery ? sections.browsers.filter((b) => browserSearchText(b).includes(normalizedQuery)) : sections.browsers),
    [sections.browsers, normalizedQuery, browserSearchText],
  );
  const filteredChats = useMemo(
    () => (normalizedQuery ? sections.chats.filter((c) => normalizeSearch(
      [c.title ?? '', t('chat:untitled', { number: c.number }), formatWindowId(c.number), `w${c.number}`, String(c.number), c.serverName, c.cwd].join(' '),
    ).includes(normalizedQuery)) : sections.chats),
    [sections.chats, normalizedQuery, t],
  );
  const filteredTotalCount = filteredWindows.length + filteredOperationWindows.length + filteredBrowsers.length + filteredChats.length;

  // agentByType（ラベル解決）専用。押下可否の判定は agentDefsLoading/agentDefsError props（useAddWindowModal 側の取得）を使う。
  const { agents: agentDefs } = useAgentDefinitions('worker');
  const { windowIndicator, activityStatus, findFinished } = useAgentActivity();

  // --- 状態セクション化: 稼働中（エージェント活動中）/ 待機中（オンラインだが非活動）/ オフライン（デタッチ・ペイン消失） ---
  // `activityStatus` は windowIndicator と異なり、視聴中ウィンドウの抑制をかけない生の状態を
  // pane サフィックス正規化込みで返す（windowIndicator は行の視覚インジケータ表示専用）。
  const classifyStatus = useCallback((w: Window): 'active' | 'idle' | 'offline' => {
    if (!resolveWindowContextExtra(w, sessionData).online) return 'offline';
    const status = activityStatus(w.serverName, w.tmuxTarget);
    return status === 'working' || status === 'blocked' ? 'active' : 'idle';
  }, [sessionData, activityStatus]);

  const windowsByStatus = useMemo(() => {
    const buckets: Record<'active' | 'idle' | 'sleeping' | 'offline', Window[]> = { active: [], idle: [], sleeping: [], offline: [] };
    for (const w of filteredWindows) {
      if (w.sleeping) { buckets.sleeping.push(w); continue; }
      buckets[classifyStatus(w)].push(w);
    }
    return buckets;
  }, [filteredWindows, classifyStatus]);

  const operationsByStatus = useMemo(() => {
    const buckets: Record<'active' | 'idle' | 'offline', Window[]> = { active: [], idle: [], offline: [] };
    for (const w of filteredOperationWindows) buckets[classifyStatus(w)].push(w);
    return buckets;
  }, [filteredOperationWindows, classifyStatus]);

  const serverGroupsByStatus = useMemo(() => {
    const build = (windows: Window[]) => {
      const map = new Map<string, Window[]>();
      for (const w of windows) {
        const list = map.get(w.serverName) || [];
        list.push(w);
        map.set(w.serverName, list);
      }
      const psOrder = projectServers.map((ps) => ps.serverName);
      const allNames = [...map.keys()];
      const ordered = psOrder.filter((n) => allNames.includes(n));
      const remaining = allNames.filter((n) => !ordered.includes(n));
      return { map, names: [...ordered, ...remaining] };
    };
    return {
      active: build(windowsByStatus.active),
      idle: build(windowsByStatus.idle),
      sleeping: build(windowsByStatus.sleeping),
      offline: build(windowsByStatus.offline),
    };
  }, [windowsByStatus, projectServers]);

  const renderActivityExtra = useCallback((w: WindowItem) => {
    const status = windowIndicator(w.serverName, w.tmuxTarget);
    if (!status) return null;
    const fe = status === 'finished' ? findFinished(w.serverName, w.tmuxTarget) : undefined;
    return <WindowActivityIndicator status={status} finishedAt={fe?.finishedAt} />;
  }, [windowIndicator, findFinished]);

  const renderActivityClassName = useCallback((w: WindowItem) => {
    const status = windowIndicator(w.serverName, w.tmuxTarget);
    if (status === 'blocked') return 'aw-row-blocked';
    if (status === 'working') return 'aw-row-working';
    return undefined;
  }, [windowIndicator]);

  const agentByType = useMemo(() => new Map(agentDefs.map((d) => [d.type, d])), [agentDefs]);

  const quickAddIcons: Record<QuickAddAgent, React.FC<{ size?: number }>> = useMemo(() => ({
    claude: AGENT_ICON_MAP['claude'] ?? TerminalIcon,
    codex: AGENT_ICON_MAP['codex'] ?? TerminalIcon,
    terminal: TerminalIcon,
  }), []);

  const quickAddButtons: QuickAddButton[] = useMemo(() => QUICK_ADD_TYPES.map((type) => ({
    type,
    label: type === 'terminal' ? t('common:labels.terminal') : (agentByType.get(type)?.label ?? type),
  })), [agentByType, t]);

  const openTerminal = useOpenTerminalTarget(connectPane);
  const handlePaneClick = useCallback(async (serverName: string, target: string, windowId?: number, paneOrdinal?: number, muxRef?: string) => {
    if (mobile) {
      try {
        if (windowId != null && paneOrdinal != null) {
          await callApiAt('POST /api/windows/:id/panes/:ordinal/zoom', `/windows/${windowId}/panes/${paneOrdinal}/zoom`);
        } else if (muxRef && paneOrdinal != null) {
          await callApiAt('POST /api/servers/:name/mux/windows/:ref/panes/:ordinal/zoom', `/servers/${encodeURIComponent(serverName)}/mux/windows/${encodeURIComponent(muxRef)}/panes/${paneOrdinal}/zoom`);
        } else {
          await callApiAt('POST /api/servers/:name/panes/:target/zoom', `/servers/${serverName}/panes/${encodeURIComponent(target)}/zoom`);
        }
      } catch { /* best-effort */ }
    }
    if (windowId != null) connectPane({ kind: 'windowId', serverName, windowId, pane: paneOrdinal ?? 1 });
    else if (muxRef) connectPane({ kind: 'ref', serverName, ref: muxRef, pane: paneOrdinal ?? 1 });
    else openTerminal({ serverName, target });
    if (windowId != null) onWindowFocus?.(windowId);
    if (mobile) onCloseMobileSidebar();
  }, [mobile, connectPane, openTerminal, onCloseMobileSidebar, onWindowFocus]);

  const handleOpenBrowser = useCallback((serverName: string, groupId?: string) => {
    openBrowser(serverName, groupId);
    if (mobile) onCloseMobileSidebar();
  }, [openBrowser, mobile, onCloseMobileSidebar]);

  const handleOpenTask = useCallback((taskId: number) => {
    openTask(taskId, t('tasks:detail.taskRef', { id: taskId }));
    if (mobile) onCloseMobileSidebar();
  }, [openTask, mobile, onCloseMobileSidebar, t]);

  // クリックされた行の WindowItem 自体（w）から taskId を得る。物理ターゲット（serverName+target）で
  // Map を引き直すと、同じ物理 tmux ウィンドウを別々のタスクが持つ場合に取り違える
  // （後勝ちで上書きされた1件に固定されてしまう）ため、行の実体を直接使う。
  // WindowPaneTree hands the whole WindowItem to onPaneClick; handlePaneClick wants the
  // numeric windows.id. Passing handlePaneClick directly put the row object into
  // `windowId` and produced `terminal:<server>::w[object Object].1` tabs (rc.6 regression).
  const handleTreePaneClick = useCallback((serverName: string, target: string, w: WindowItem, paneOrdinal?: number) => {
    handlePaneClick(serverName, target, typeof w.id === 'number' ? w.id : undefined, paneOrdinal, muxRefJson(w.muxRef));
  }, [handlePaneClick]);

  const handleOperationPaneClick = useCallback((serverName: string, target: string, w: WindowItem, paneOrdinal?: number) => {
    const decision = resolveOperationClick(w, serverName, target);
    if (decision.kind === 'task' && onOpenTaskWindow) {
      onOpenTaskWindow(decision.taskId, t('tasks:detail.taskRef', { id: decision.taskId }), { serverName: decision.serverName, target: decision.target });
      if (mobile) onCloseMobileSidebar();
      return;
    }
    handlePaneClick(serverName, target, w.id, paneOrdinal, muxRefJson(w.muxRef));
  }, [onOpenTaskWindow, t, mobile, onCloseMobileSidebar, handlePaneClick]);

  const renderOperationExtra = useCallback((w: WindowItem) => {
    const status = windowIndicator(w.serverName, w.tmuxTarget);
    if (!status) return null;
    const fe = status === 'finished' ? findFinished(w.serverName, w.tmuxTarget) : undefined;
    return <WindowActivityIndicator status={status} finishedAt={fe?.finishedAt} />;
  }, [windowIndicator, findFinished]);

  // タスク番号バッジ: 通常の #id バッジ（--text-dim/--bg）と区別するため --purple 系にし、クリックでタスクを開く
  const renderOperationTaskBadge = useCallback((_w: WindowItem, taskId: number) => (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); handleOpenTask(taskId); }}
      style={{
        fontSize: 'var(--font-2xs)',
        color: 'var(--purple)',
        background: 'var(--purple-a15)',
        borderRadius: 'var(--radius-sm)',
        padding: '1px 5px',
        flexShrink: 0,
        border: 'none',
        cursor: 'pointer',
        fontVariantNumeric: 'tabular-nums',
      }}
      className="icon-btn raised-surface"
    >
      #{taskId}
    </button>
  ), [handleOpenTask]);

  // 共通の優先順位で主題を決め、副題には次に強い候補と窓のコンテキストを表示する。
  const operationDisplays = useMemo(() => {
    const displays = new Map<number, { title?: string; subtitle: string }>();
    for (const w of filteredOperationWindows) {
      const task = w.taskId != null ? taskById.get(w.taskId) : undefined;
      const extra = resolveWindowContextExtra(w, sessionData);
      const display = resolveWindowTitle({ paneTitle: extra.paneTitle, paneCommand: extra.paneCommand, label: w.label, labelSource: w.labelSource, taskTitle: task?.title, tmuxTarget: w.tmuxTarget, id: w.id, workerType: w.workerType, windowType: w.windowType });
      const parts = [display.subtitle, w.serverName];
      if (task?.currentPhase) parts.push(t(`common:status.${task.currentPhase}`, { defaultValue: '' }));
      parts.push(task?.branch || task?.worktreeBranch);
      displays.set(w.id, { title: display.hasDisplayName ? display.title : undefined, subtitle: parts.filter(Boolean).join(' · ') });
    }
    return displays;
  }, [filteredOperationWindows, taskById, sessionData, t]);
  const resolveOperationTitle = useCallback((w: WindowItem) => operationDisplays.get(w.id)?.title, [operationDisplays]);
  const renderOperationSubtitle = useCallback((w: WindowItem) => operationDisplays.get(w.id)?.subtitle, [operationDisplays]);

  const browserSectionAction = useMemo(() => {
    if (browserCapableServerNames.length === 0) return null;
    const handleClick = () => {
      if (browserCapableServerNames.length === 1) {
        handleOpenBrowser(browserCapableServerNames[0]);
      }
    };
    if (browserCapableServerNames.length === 1) {
      return (
        <button
          onClick={handleClick}
          title={t('objects.openBrowser')}
          aria-label={t('objects.openBrowser')}
          className="icon-btn"
          style={{ background: 'none', border: 'none', color: 'var(--text-dim)', cursor: 'pointer', padding: '3px 6px', display: 'flex', alignItems: 'center' }}
        >
          <Icon name="plus" size={16} />
        </button>
      );
    }
    return (
      <div style={{ position: 'relative' }}>
        <ServerSelectMenu serverNames={browserCapableServerNames} onSelect={(name) => handleOpenBrowser(name)}>
          <button
            title={t('objects.openBrowser')}
            aria-label={t('objects.openBrowser')}
            className="icon-btn"
            style={{ background: 'none', border: 'none', color: 'var(--text-dim)', cursor: 'pointer', padding: '3px 6px', display: 'flex', alignItems: 'center' }}
          >
            <Icon name="plus" size={16} />
          </button>
        </ServerSelectMenu>
      </div>
    );
  }, [browserCapableServerNames, handleOpenBrowser, t]);

  const emptyMessage = (key: string) => (
    <div style={{ padding: '6px 12px 8px', fontSize: 'var(--font-xs)', color: 'var(--text-dim)' }}>{t(key)}</div>
  );

  const inlineTextButtonStyle: React.CSSProperties = {
    background: 'none', border: 0, padding: 0, font: 'inherit', color: 'var(--accent)',
    cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 2,
  };

  // ブラウザセクションの空表示（.empty-inline + インラインの「新しく開く」ボタン）。
  // サーバーが複数ある場合は既存の ServerSelectMenu で選択させる（見出しの + ボタンと同じ導線）。
  const browserEmptyInline = (
    <div style={{ padding: '6px 12px 8px', fontSize: 'var(--font-xs)', color: 'var(--text-dim)' }}>
      {t('objects.noBrowsers')} —{' '}
      {browserCapableServerNames.length === 1 ? (
        <button type="button" onClick={() => handleOpenBrowser(browserCapableServerNames[0])} style={inlineTextButtonStyle}>
          {t('objects.openBrowser')}
        </button>
      ) : (
        <ServerSelectMenu serverNames={browserCapableServerNames} onSelect={(name) => handleOpenBrowser(name)}>
          <button type="button" style={inlineTextButtonStyle}>{t('objects.openBrowser')}</button>
        </ServerSelectMenu>
      )}
    </div>
  );

  // オペレーションウィンドウ用コンテキストメニュー: タスクを表示 / ターミナルを開く / ペインをキャプチャ / (区切り) / オペレーションを停止
  const getOperationMenuItems = useCallback((w: WindowItem, extra?: { online: boolean; stale?: boolean; paneTarget?: string }): ContextMenuItem[] => {
    const task = w.taskId != null ? taskById.get(w.taskId) : undefined;
    const items: ContextMenuItem[] = [];
    if (w.taskId != null) {
      items.push({ label: t('windows.showTask'), icon: <Icon name="tasks" size={16} />, onClick: () => handleOpenTask(w.taskId!) });
    }
    items.push({
      label: t('objects.openTerminal'),
      icon: <Icon name="external-link" size={16} />,
      onClick: () => handleOperationPaneClick(w.serverName, extra?.paneTarget ?? w.tmuxTarget, w),
    });
    if (extra?.online) {
      // A stale window's mux cannot be reached: capturing goes through it.
      items.push({ label: t('windows.capturePanes'), icon: <Icon name="camera" size={16} />, disabled: !canActOnMux(extra), onClick: () => onCapturePanes(w.id) });
    }
    if (task && RUNNING_STATUSES.has(task.status) && task.unitId != null) {
      items.push({ label: '', separator: true, onClick: () => {} });
      items.push({
        label: t('objects.stopOperation'), icon: <Icon name="stop" size={16} />, danger: true,
        onClick: () => onStopOperation(task.unitId, task.id),
      });
    }
    return items;
  }, [taskById, t, handleOpenTask, handleOperationPaneClick, onCapturePanes, onStopOperation]);

  const showOperationContextMenu = useCallback((e: React.MouseEvent, w: WindowItem, extra?: { online: boolean; stale?: boolean; paneTarget?: string }) => {
    showContextMenu(e, getOperationMenuItems(w, extra));
  }, [showContextMenu, getOperationMenuItems]);

  const showOperationLongPress = useCallback((x: number, y: number, w: WindowItem, extra?: { online: boolean; stale?: boolean; paneTarget?: string }) => {
    showContextMenuAt(x, y, getOperationMenuItems(w, extra));
  }, [showContextMenuAt, getOperationMenuItems]);

  // ブラウザ用コンテキストメニュー: タブで開く / URL をコピー / (区切り) / グループを閉じる
  // 「新しいページを開く」は既存グループへページを追加する API が無いため未実装（メニューに出さない）
  const handleCloseBrowserGroup = useCallback(async (b: BrowserObject) => {
    const tabId = `browser:${b.serverName}/${b.groupId}`;
    if (tabs.some((tb) => tb.id === tabId)) {
      closeTab(tabId);
      return;
    }
    const failure = await failureOf(callApi('POST /api/browser/close-group', { body: { server: b.serverName, group: b.groupId } }));
    if (failure) return showToast(t('objects.browserCloseFailed', { error: failure }));
    refreshBrowserGroups();
  }, [tabs, closeTab, refreshBrowserGroups, showToast, t]);

  const getBrowserMenuItems = useCallback((b: BrowserObject): ContextMenuItem[] => [
    { label: t('objects.openInTab'), icon: <Icon name="browser" size={16} />, onClick: () => handleOpenBrowser(b.serverName, b.groupId) },
    {
      label: t('objects.copyUrl'),
      icon: <Icon name="copy" size={16} />,
      disabled: !b.primaryUrl,
      onClick: () => {
        if (!b.primaryUrl) return;
        const url = b.primaryUrl;
        if (navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(url)
            .then(() => showToast(t('objects.urlCopied')))
            .catch(() => showToast(t('browser:clipboardDenied')));
          return;
        }
        try {
          const ta = document.createElement('textarea');
          ta.value = url;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
          showToast(t('objects.urlCopied'));
        } catch {
          showToast(t('browser:clipboardDenied'));
        }
      },
    },
    { label: '', separator: true, onClick: () => {} },
    { label: t('objects.closeGroupAction'), icon: <Icon name="close" size={16} />, danger: true, onClick: () => handleCloseBrowserGroup(b) },
  ], [t, handleOpenBrowser, showToast, handleCloseBrowserGroup]);

  const showBrowserContextMenu = useCallback((e: React.MouseEvent, b: BrowserObject) => {
    showContextMenu(e, getBrowserMenuItems(b));
  }, [showContextMenu, getBrowserMenuItems]);

  const showBrowserLongPress = useCallback((x: number, y: number, b: BrowserObject) => {
    showContextMenuAt(x, y, getBrowserMenuItems(b));
  }, [showContextMenuAt, getBrowserMenuItems]);

  // 全セクションとも中身が空 かつ ブラウザ状態がまだ一度も取得できていない（＝何もわからない）間だけ、
  // 見出し全体をスケルトンに差し替える。ポーリングのたびには戻らない（browserGroupsLoaded は
  // useBrowserGroups 側でサーバー集合が変わらない限り true のまま保持される）
  const objectsLoading = !browserGroupsLoaded && sections.windows.length === 0 && sections.operationWindows.length === 0;

  return (
    <div style={{ flex: 1, overflowY: 'auto', padding: 8 }}>
      <div style={{ marginBottom: 4 }}>
        <div style={{ fontSize: 'var(--font-xs)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--text-dim)', padding: '12px 12px 4px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span>{t('objects.title')} <span style={{ fontWeight: 400, fontSize: 'var(--font-2xs)', background: 'var(--bg)', padding: '1px 6px', borderRadius: 'var(--radius-md)' }}>{objectsLoading ? '—' : sections.totalCount}</span></span>
          <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button onClick={() => onOpenAddWindow()} title={t('windows.addWindow')} className="icon-btn" style={{ border: 'none', color: 'var(--text-dim)', cursor: 'pointer', padding: '3px 6px', display: 'flex', alignItems: 'center' }}><Icon name="plus" size={16} /></button>
          </span>
        </div>

        {objectsLoading ? (
          <ObjectsLoadingSkeleton />
        ) : sections.totalCount === 0 ? (
          <div style={{ padding: '12px 20px', fontSize: 'var(--font-sm)', color: 'var(--text-dim)', textAlign: 'center' }}>
            {t('objects.noObjects')}
            <br />
            <div style={{ display: 'inline-flex', gap: 8, marginTop: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
              <button
                className="raised-surface"
                type="button"
                onClick={() => onOpenAddWindow()}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 6,
                  background: 'var(--accent-a15)', color: 'var(--accent)', padding: '5px 12px',
                  borderRadius: 'var(--radius-md)', fontSize: 'var(--font-sm)', border: 'none',
                  cursor: 'pointer', fontFamily: 'inherit',
                }}
              >
                <Icon name="plus" size={14} />
                {t('windows.addWindow')}
              </button>
              {/* ブラウザ対応サーバーがあるプロジェクトでは、全体空表示からもブラウザを開く導線に到達できるようにする
                  （ウィンドウ・オペレーション・ブラウザの3種別すべてが空のときの唯一のCTAが「ウィンドウを追加」だけにならないよう） */}
              {browserCapableServerNames.length > 0 && (
                browserCapableServerNames.length === 1 ? (
                  <button
                    className="raised-surface"
                    type="button"
                    onClick={() => handleOpenBrowser(browserCapableServerNames[0])}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 6,
                      background: 'var(--bg-hover)', color: 'var(--text)', padding: '5px 12px',
                      borderRadius: 'var(--radius-md)', fontSize: 'var(--font-sm)', border: 'none',
                      cursor: 'pointer', fontFamily: 'inherit',
                    }}
                  >
                    <Icon name="browser" size={14} />
                    {t('objects.openBrowser')}
                  </button>
                ) : (
                  <ServerSelectMenu serverNames={browserCapableServerNames} onSelect={(name) => handleOpenBrowser(name)}>
                    <button
                      className="raised-surface"
                      type="button"
                      style={{
                        display: 'inline-flex', alignItems: 'center', gap: 6,
                        background: 'var(--bg-hover)', color: 'var(--text)', padding: '5px 12px',
                        borderRadius: 'var(--radius-md)', fontSize: 'var(--font-sm)', border: 'none',
                        cursor: 'pointer', fontFamily: 'inherit',
                      }}
                    >
                      <Icon name="browser" size={14} />
                      {t('objects.openBrowser')}
                    </button>
                  </ServerSelectMenu>
                )
              )}
            </div>
          </div>
        ) : (
          <>
            <div style={{ padding: '0 12px 8px' }}>
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Escape') setSearchQuery(''); }}
                placeholder={t('objects.searchPlaceholder')}
                aria-label={t('objects.searchPlaceholder')}
                style={{
                  width: '100%',
                  padding: '6px 10px',
                  background: 'var(--bg)',
                  border: '1px solid var(--border)',
                  borderRadius: 'var(--radius-sm)',
                  color: 'var(--text)',
                  fontSize: 'var(--font-md)',
                  outline: 'none',
                  boxSizing: 'border-box',
                }}
              />
            </div>

            {filteredTotalCount === 0 ? (
              <div style={{ padding: '12px 20px 8px', fontSize: 'var(--font-sm)', color: 'var(--text-dim)', textAlign: 'center' }}>
                {t('objects.noSearchResults', { query: searchQuery.trim() })}
              </div>
            ) : (
              <>
                <ObjectSection
                  id="active"
                  label={t('objects.sectionActive')}
                  count={windowsByStatus.active.length + operationsByStatus.active.length}
                  collapsed={collapsed.active}
                  onToggleCollapse={() => toggle('active')}
                  empty={emptyMessage('objects.noActive')}
                >
                  {serverGroupsByStatus.active.names.map((serverName) => (
                    <ServerGroup
                      key={serverName}
                      serverName={serverName}
                      windows={serverGroupsByStatus.active.map.get(serverName) || []}
                      sessionData={sessionData}
                      isActive={checkActive}
                      quickAddButtons={quickAddButtons}
                      quickAddIcons={quickAddIcons}
                      agentDefsLoading={agentDefsLoading}
                      agentDefsError={agentDefsError}
                      onPaneClick={handleTreePaneClick}
                      onContextMenu={showWindowContextMenu}
                      onLongPress={showWindowContextMenuAt}
                      onOpenQuickAdd={onOpenQuickAdd}
                      extra={renderActivityExtra}
                      activityClassName={renderActivityClassName}
                      respawningWindowIds={respawningWindowIds}
                      onWindowsChanged={onWindowsChanged}
                    />
                  ))}
                  {operationsByStatus.active.length > 0 && (
                    <WindowPaneTree
                      windows={operationsByStatus.active}
                      sessionData={sessionData}
                      isActive={checkActive}
                      onPaneClick={handleOperationPaneClick}
                      onContextMenu={showOperationContextMenu}
                      onLongPress={showOperationLongPress}
                      extra={renderOperationExtra}
                      activityClassName={renderActivityClassName}
                      respawningWindowIds={respawningWindowIds}
                      onWindowsChanged={onWindowsChanged}
                      renderTaskBadge={renderOperationTaskBadge}
                      renderTitle={resolveOperationTitle}
                      renderSubtitle={renderOperationSubtitle}
                    />
                  )}
                </ObjectSection>

                <ObjectSection
                  id="idle"
                  label={t('objects.sectionIdle')}
                  count={windowsByStatus.idle.length + operationsByStatus.idle.length}
                  collapsed={collapsed.idle}
                  onToggleCollapse={() => toggle('idle')}
                  empty={emptyMessage('objects.noIdle')}
                >
                  {serverGroupsByStatus.idle.names.map((serverName) => (
                    <ServerGroup
                      key={serverName}
                      serverName={serverName}
                      windows={serverGroupsByStatus.idle.map.get(serverName) || []}
                      sessionData={sessionData}
                      isActive={checkActive}
                      quickAddButtons={quickAddButtons}
                      quickAddIcons={quickAddIcons}
                      agentDefsLoading={agentDefsLoading}
                      agentDefsError={agentDefsError}
                      onPaneClick={handleTreePaneClick}
                      onContextMenu={showWindowContextMenu}
                      onLongPress={showWindowContextMenuAt}
                      onOpenQuickAdd={onOpenQuickAdd}
                      extra={renderActivityExtra}
                      activityClassName={renderActivityClassName}
                      respawningWindowIds={respawningWindowIds}
                      onWindowsChanged={onWindowsChanged}
                    />
                  ))}
                  {operationsByStatus.idle.length > 0 && (
                    <WindowPaneTree
                      windows={operationsByStatus.idle}
                      sessionData={sessionData}
                      isActive={checkActive}
                      onPaneClick={handleOperationPaneClick}
                      onContextMenu={showOperationContextMenu}
                      onLongPress={showOperationLongPress}
                      extra={renderOperationExtra}
                      activityClassName={renderActivityClassName}
                      respawningWindowIds={respawningWindowIds}
                      onWindowsChanged={onWindowsChanged}
                      renderTaskBadge={renderOperationTaskBadge}
                      renderTitle={resolveOperationTitle}
                      renderSubtitle={renderOperationSubtitle}
                    />
                  )}
                </ObjectSection>

                <ObjectSection
                  id="sleeping"
                  label={t('objects.sectionSleeping')}
                  count={windowsByStatus.sleeping.length}
                  collapsed={collapsed.sleeping}
                  onToggleCollapse={() => toggle('sleeping')}
                  empty={emptyMessage('objects.noSleeping')}
                >
                  {serverGroupsByStatus.sleeping.names.map((serverName) => (
                    <ServerGroup
                      key={serverName}
                      serverName={serverName}
                      windows={serverGroupsByStatus.sleeping.map.get(serverName) || []}
                      sessionData={sessionData}
                      isActive={checkActive}
                      quickAddButtons={quickAddButtons}
                      quickAddIcons={quickAddIcons}
                      agentDefsLoading={agentDefsLoading}
                      agentDefsError={agentDefsError}
                      onPaneClick={handleTreePaneClick}
                      onContextMenu={showWindowContextMenu}
                      onLongPress={showWindowContextMenuAt}
                      onOpenQuickAdd={onOpenQuickAdd}
                      extra={renderActivityExtra}
                      activityClassName={renderActivityClassName}
                      respawningWindowIds={respawningWindowIds}
                      onWindowsChanged={onWindowsChanged}
                    />
                  ))}
                </ObjectSection>

                <ObjectSection
                  id="offline"
                  label={t('objects.sectionOffline')}
                  count={windowsByStatus.offline.length + operationsByStatus.offline.length}
                  collapsed={collapsed.offline}
                  onToggleCollapse={() => toggle('offline')}
                  empty={emptyMessage('objects.noOffline')}
                >
                  {serverGroupsByStatus.offline.names.map((serverName) => (
                    <ServerGroup
                      key={serverName}
                      serverName={serverName}
                      windows={serverGroupsByStatus.offline.map.get(serverName) || []}
                      sessionData={sessionData}
                      isActive={checkActive}
                      quickAddButtons={quickAddButtons}
                      quickAddIcons={quickAddIcons}
                      agentDefsLoading={agentDefsLoading}
                      agentDefsError={agentDefsError}
                      onPaneClick={handleTreePaneClick}
                      onContextMenu={showWindowContextMenu}
                      onLongPress={showWindowContextMenuAt}
                      onOpenQuickAdd={onOpenQuickAdd}
                      extra={renderActivityExtra}
                      activityClassName={renderActivityClassName}
                      respawningWindowIds={respawningWindowIds}
                      onWindowsChanged={onWindowsChanged}
                    />
                  ))}
                  {operationsByStatus.offline.length > 0 && (
                    <WindowPaneTree
                      windows={operationsByStatus.offline}
                      sessionData={sessionData}
                      isActive={checkActive}
                      onPaneClick={handleOperationPaneClick}
                      onContextMenu={showOperationContextMenu}
                      onLongPress={showOperationLongPress}
                      extra={renderOperationExtra}
                      activityClassName={renderActivityClassName}
                      respawningWindowIds={respawningWindowIds}
                      onWindowsChanged={onWindowsChanged}
                      renderTaskBadge={renderOperationTaskBadge}
                      renderTitle={resolveOperationTitle}
                      renderSubtitle={renderOperationSubtitle}
                    />
                  )}
                </ObjectSection>

                {sections.chats.length > 0 && (
                  <ObjectSection
                    id="chats"
                    label={t('objects.sectionChats')}
                    count={filteredChats.length}
                    collapsed={collapsed.chats}
                    onToggleCollapse={() => toggle('chats')}
                  >
                    <ChatSection chats={filteredChats} activeTabId={activeTabId} onOpened={() => { if (mobile) onCloseMobileSidebar(); }} />
                  </ObjectSection>
                )}

                {browserCapableServerNames.length > 0 && (
                  <ObjectSection
                    id="browsers"
                    label={t('objects.sectionBrowsers')}
                    count={filteredBrowsers.length + Object.keys(browserErrors).length}
                    collapsed={collapsed.browsers}
                    onToggleCollapse={() => toggle('browsers')}
                    action={browserSectionAction}
                    empty={browserEmptyInline}
                  >
                    <BrowserSection
                      browsers={filteredBrowsers}
                      errors={browserErrors}
                      activeTabId={activeTabId}
                      tabs={tabs}
                      closeTab={closeTab}
                      openBrowser={handleOpenBrowser}
                      onRefresh={refreshBrowserGroups}
                      onContextMenu={showBrowserContextMenu}
                      onLongPress={showBrowserLongPress}
                    />
                  </ObjectSection>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

// --- ObjectsLoadingSkeleton (読み込み中: 行の骨組み4本。件数ピルは呼び出し側で "—" にする) ---

const SKEL_KEYFRAMES_ID = 'objects-sidebar-skel-keyframes';
const SKEL_WIDTHS = ['100%', '62%', '78%', '45%'];

function ensureSkelKeyframes() {
  if (typeof document === 'undefined' || document.getElementById(SKEL_KEYFRAMES_ID)) return;
  const style = document.createElement('style');
  style.id = SKEL_KEYFRAMES_ID;
  style.textContent = `
@keyframes objects-skel-pulse { 0%, 100% { opacity: .45; } 50% { opacity: .9; } }
@media (prefers-reduced-motion: no-preference) {
  .objects-skel { animation: objects-skel-pulse 1.6s ease-in-out infinite; }
}
`;
  document.head.appendChild(style);
}

function ObjectsLoadingSkeleton() {
  useEffect(() => { ensureSkelKeyframes(); }, []);
  return (
    <div>
      {SKEL_WIDTHS.map((width, i) => (
        <div key={i} style={{ padding: '0 12px', margin: '12px 0' }}>
          <div className="objects-skel" style={{ height: 10, borderRadius: 5, background: 'var(--bg-hover)', width }} />
        </div>
      ))}
    </div>
  );
}

// --- ServerGroup (unchanged from WindowsSidebar) ---

interface ServerGroupProps {
  serverName: string;
  windows: Window[];
  sessionData: Record<string, Session[]>;
  isActive: (serverName: string, target: string, level: ActiveLevel, windowId?: number) => boolean;
  quickAddButtons: QuickAddButton[];
  quickAddIcons: Record<QuickAddAgent, React.FC<{ size?: number }>>;
  agentDefsLoading?: boolean;
  agentDefsError?: string | null;
  onPaneClick: (serverName: string, target: string, w: WindowItem, paneOrdinal?: number) => void;
  onContextMenu: (e: React.MouseEvent, w: Window, extra?: { online: boolean; windowName?: string; paneTarget?: string; paneTitle?: string }) => void;
  onLongPress?: (x: number, y: number, w: Window, extra?: { online: boolean; windowName?: string; paneTarget?: string; paneTitle?: string }) => void;
  onOpenQuickAdd: (serverName: string, agentType: QuickAddAgent) => void;
  extra?: (w: WindowItem) => React.ReactNode;
  activityClassName?: (w: WindowItem) => string | undefined;
  respawningWindowIds?: Set<number>;
  onWindowsChanged?: WindowPaneTreeProps['onWindowsChanged'];
}

function ServerGroup({
  serverName, windows, sessionData, isActive,
  quickAddButtons, quickAddIcons, agentDefsLoading, agentDefsError,
  onPaneClick, onContextMenu, onLongPress,
  onOpenQuickAdd, extra, activityClassName,
  respawningWindowIds,
  onWindowsChanged,
}: ServerGroupProps) {
  const { t } = useTranslation('workspace');
  return (
    <div style={{ marginBottom: 4 }}>
      <div style={{ display: 'flex', alignItems: 'center', padding: '8px 12px 4px', gap: 4 }}>
        <span style={{ flex: 1, fontSize: 'var(--font-xs)', fontWeight: 600, color: 'var(--text-dim)', letterSpacing: 0.3 }}>{serverName}</span>
        {quickAddButtons.map((btn) => {
          const IconComp = quickAddIcons[btn.type];
          const isAgentButton = btn.type !== 'terminal';
          const isDisabled = isAgentButton && (!!agentDefsError || !!agentDefsLoading);
          const disabledTitle = agentDefsError
            ? t('windows.failedLoadAgents', { error: agentDefsError })
            : t('windows.loadingAgents');
          return (
            <button
              key={btn.type}
              onClick={() => onOpenQuickAdd(serverName, btn.type)}
              disabled={isDisabled}
              title={isDisabled ? disabledTitle : t('windows.addAgent', { label: btn.label })}
              aria-label={t('windows.addAgentToServer', { label: btn.label, serverName })}
              style={{
                background: 'none',
                border: 'none',
                color: 'var(--text-dim)',
                cursor: isDisabled ? 'not-allowed' : 'pointer',
                opacity: isDisabled ? 0.5 : 1,
                padding: '3px 4px',
                borderRadius: 'var(--radius-sm)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <IconComp size={14} />
            </button>
          );
        })}
      </div>

      <WindowPaneTree
        windows={windows}
        sessionData={sessionData}
        isActive={isActive}
        onPaneClick={onPaneClick}
        onContextMenu={onContextMenu as (e: React.MouseEvent, w: WindowItem, extra?: { online: boolean; windowName?: string; paneTarget?: string; paneTitle?: string }) => void}
        onLongPress={onLongPress as ((x: number, y: number, w: WindowItem, extra?: { online: boolean; windowName?: string; paneTarget?: string; paneTitle?: string }) => void) | undefined}
        extra={extra}
        activityClassName={activityClassName}
        respawningWindowIds={respawningWindowIds}
        onWindowsChanged={onWindowsChanged}
      />
    </div>
  );
}

// --- ServerSelectMenu (simple dropdown for multiple servers) ---

function ServerSelectMenu({ serverNames, onSelect, children }: {
  serverNames: string[];
  onSelect: (name: string) => void;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const { t } = useTranslation('workspace');

  return (
    <div style={{ position: 'relative', display: 'inline-flex' }}>
      <div onClick={() => setOpen((prev) => !prev)}>
        {children}
      </div>
      {open && (
        <>
          <div
            style={{ position: 'fixed', inset: 0, zIndex: 100 }}
            onClick={() => setOpen(false)}
          />
          <div className="raised-surface"
            role="menu"
            style={{
              position: 'absolute',
              top: '100%',
              right: 0,
              zIndex: 101,
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border)',
              borderRadius: 'var(--radius-md)',
              padding: '4px 0',
              minWidth: 140,
              boxShadow: 'var(--shadow-lg)',
            }}
          >
            <div style={{ padding: '4px 12px', fontSize: 'var(--font-xs)', color: 'var(--text-dim)', fontWeight: 600 }}>
              {t('objects.selectServer')}
            </div>
            {serverNames.map((name) => (
              <button
                key={name}
                role="menuitem"
                onClick={() => { onSelect(name); setOpen(false); }}
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'left',
                  padding: '6px 12px',
                  background: 'none',
                  border: 'none',
                  color: 'var(--text)',
                  fontSize: 'var(--font-sm)',
                  cursor: 'pointer',
                  borderRadius: 0,
                }}
                className="row-hover"
              >
                {name}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
