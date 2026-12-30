import { createContext, useCallback, useContext, useState } from 'react';
import type { TerminalOpenTarget } from '../lib/terminalTargetOpen';

interface WorkspaceTargetsContextValue {
  onOpenInTerminal: ((req: TerminalOpenTarget) => void) | null;
  setOnOpenInTerminal: (cb: ((req: TerminalOpenTarget) => void) | null) => void;
  /** `projectId` is the task's project when the caller knows it; the task may not be in any loaded list yet. */
  onOpenTask: ((taskId: number, projectId?: number, onAccepted?: () => void) => void) | null;
  setOnOpenTask: (cb: ((taskId: number, projectId?: number, onAccepted?: () => void) => void) | null) => void;
  activeTabId: string | null;
  setActiveTabId: (id: string | null) => void;
  /** The thread whose tab is in front on the new screen; all of it counts as watched. */
  watchedThreadId: number | null;
  setWatchedThreadId: (id: number | null) => void;
  focusedTarget: string | null;
  focusedTargetDisplay: { serverName: string; label: string } | null;
  setFocusedTarget: (key: string | null, display?: { serverName: string; label: string }) => void;
  /** SP端末クイックキーフッター（Issue #69 T3）の右端▦から、TabContentRenderer 配下の
   *  TerminalContainer までタブスイッチャー開閉を prop drilling せずに届けるための登録口。 */
  onOpenTabSwitcher: (() => void) | null;
  setOnOpenTabSwitcher: (cb: (() => void) | null) => void;
}

const defaultValue: WorkspaceTargetsContextValue = {
  onOpenInTerminal: null,
  setOnOpenInTerminal: () => {},
  onOpenTask: null,
  setOnOpenTask: () => {},
  activeTabId: null,
  setActiveTabId: () => {},
  watchedThreadId: null,
  setWatchedThreadId: () => {},
  focusedTarget: null,
  focusedTargetDisplay: null,
  setFocusedTarget: () => {},
  onOpenTabSwitcher: null,
  setOnOpenTabSwitcher: () => {},
};

const WorkspaceTargetsContext = createContext<WorkspaceTargetsContextValue>(defaultValue);


export function WorkspaceTargetsProvider({ children }: { children: React.ReactNode }) {
  const [onOpenInTerminal, setOnOpenInTerminal] = useState<((req: TerminalOpenTarget) => void) | null>(null);
  const [onOpenTask, setOnOpenTask] = useState<((taskId: number, projectId?: number, onAccepted?: () => void) => void) | null>(null);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [watchedThreadId, setWatchedThreadId] = useState<number | null>(null);
  const [focusedTarget, setFocusedTargetKey] = useState<string | null>(null);
  const [focusedTargetDisplay, setFocusedTargetDisplay] = useState<{ serverName: string; label: string } | null>(null);
  const setFocusedTarget = useCallback((key: string | null, display?: { serverName: string; label: string }) => {
    setFocusedTargetKey(key);
    setFocusedTargetDisplay(key ? display ?? null : null);
  }, []);
  const [onOpenTabSwitcher, setOnOpenTabSwitcher] = useState<(() => void) | null>(null);

  const setOnOpenInTerminalCb = useCallback((cb: ((req: TerminalOpenTarget) => void) | null) => {
    setOnOpenInTerminal(() => cb);
  }, []);

  const setOnOpenTaskCb = useCallback((cb: ((taskId: number, projectId?: number, onAccepted?: () => void) => void) | null) => {
    setOnOpenTask(() => cb);
  }, []);

  const setOnOpenTabSwitcherCb = useCallback((cb: (() => void) | null) => {
    setOnOpenTabSwitcher(() => cb);
  }, []);

  return (
    <WorkspaceTargetsContext.Provider value={{ onOpenInTerminal, setOnOpenInTerminal: setOnOpenInTerminalCb, onOpenTask, setOnOpenTask: setOnOpenTaskCb, activeTabId, setActiveTabId, watchedThreadId, setWatchedThreadId, focusedTarget, focusedTargetDisplay, setFocusedTarget, onOpenTabSwitcher, setOnOpenTabSwitcher: setOnOpenTabSwitcherCb }}>
      {children}
    </WorkspaceTargetsContext.Provider>
  );
}

export function useWorkspaceTargets() {
  return useContext(WorkspaceTargetsContext);
}
