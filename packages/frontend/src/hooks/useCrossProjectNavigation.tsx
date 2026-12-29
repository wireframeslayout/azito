import { createContext, useCallback, useContext, useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { callApiWithStatusAt } from '../api/contractClient';
import { matchWorkspacePath, paths } from '../paths';
import type { TerminalOpenTarget } from '../lib/terminalTargetOpen';
import { useWorkspaceTargets } from './useWorkspaceTargets';
import { useWorkspaceCatalog } from './useWorkspaceCatalog';
import { useToast } from './useToast';

interface Navigation {
  openTask: (taskId: number) => void;
  /** `onAccepted` goes to a screen that asks before opening (the new one), as `TerminalOpenTarget.onAccepted` does. */
  openTaskInProject: (taskId: number, projectId?: number, onAccepted?: () => void) => void;
  openTerminal: (req: TerminalOpenTarget, projectId?: number) => void;
  /** A headless conversation of a project, in its workspace. */
  openChat: (projectId: number, sessionId: number, title: string | null) => void;
}
type Pending = { type: 'task'; taskId: number; projectId: number; onAccepted?: () => void } | { type: 'terminal'; req: TerminalOpenTarget; projectId: number };
const Context = createContext<Navigation | null>(null);

export function CrossProjectNavigationProvider({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { onOpenTask, onOpenInTerminal } = useWorkspaceTargets();
  const { allTasks } = useWorkspaceCatalog();
  const { showToast } = useToast();
  const { t } = useTranslation('workspace');
  const current = useRef({ location, onOpenTask, onOpenInTerminal });
  current.current = { location, onOpenTask, onOpenInTerminal };
  const pending = useRef<Pending | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sequence = useRef(0);
  const clear = useCallback(() => { pending.current = null; if (timer.current) clearTimeout(timer.current); timer.current = null; }, []);
  useEffect(() => () => { sequence.current++; clear(); }, [clear]);
  const queue = useCallback((item: Pending) => {
    clear();
    const target = current.current;
    const match = matchWorkspacePath(target.location.pathname);
    if (match && Number(match.id) === item.projectId) {
      if (item.type === 'task') target.onOpenTask?.(item.taskId, item.projectId, item.onAccepted); else target.onOpenInTerminal?.(item.req);
      return;
    }
    pending.current = item;
    timer.current = setTimeout(clear, 5000);
    navigate(paths.workspace(item.projectId));
  }, [clear, navigate]);
  const openTaskInProject = useCallback((taskId: number, projectId?: number, onAccepted?: () => void) => {
    sequence.current++;
    clear();
    if (projectId === undefined) { current.current.onOpenTask?.(taskId, undefined, onAccepted); return; }
    queue({ type: 'task', taskId, projectId, onAccepted });
  }, [clear, queue]);
  const openTask = useCallback((taskId: number) => {
    const request = ++sequence.current;
    clear();
    const known = allTasks.find(task => task.id === taskId);
    const resolved = known?.projectId;
    if (typeof resolved === 'number') { queue({ type: 'task', taskId, projectId: resolved }); return; }
    void callApiWithStatusAt('GET /api/tasks/:id', `/tasks/${taskId}`).then(({ status, body }) => {
      if (request !== sequence.current) return;
      if (status < 200 || status >= 300 || typeof body !== 'object' || body === null || typeof (body as { projectId?: unknown }).projectId !== 'number') throw new Error('Task project unavailable');
      queue({ type: 'task', taskId, projectId: (body as { projectId: number }).projectId });
    }).catch(() => { if (request === sequence.current) showToast(t('navigation.taskOpenFailed')); });
  }, [allTasks, clear, queue, showToast, t]);
  const openTerminal = useCallback((req: TerminalOpenTarget, projectId?: number) => {
    sequence.current++;
    clear();
    if (projectId === undefined) { onOpenInTerminal?.(req); return; }
    queue({ type: 'terminal', req, projectId });
  }, [clear, onOpenInTerminal, queue]);
  const openChat = useCallback((projectId: number, sessionId: number, title: string | null) => {
    sequence.current++;
    clear();
    // The workspace of the project opens the tab from the state, whether it is shown already or not.
    navigate(paths.workspace(projectId), { state: { openChat: { projectId, sessionId, title } } });
  }, [clear, navigate]);
  useEffect(() => {
    const item = pending.current;
    const match = matchWorkspacePath(location.pathname);
    if (!item || !match || Number(match.id) !== item.projectId) return;
    if (item.type === 'task' && onOpenTask) { clear(); onOpenTask(item.taskId, item.projectId, item.onAccepted); }
    if (item.type === 'terminal' && onOpenInTerminal) { clear(); onOpenInTerminal(item.req); }
  }, [location.pathname, onOpenTask, onOpenInTerminal, clear]);
  return <Context.Provider value={{ openTask, openTaskInProject, openTerminal, openChat }}>{children}</Context.Provider>;
}
export function useCrossProjectNavigation(): Navigation {
  const value = useContext(Context);
  if (!value) throw new Error('useCrossProjectNavigation must be used within CrossProjectNavigationProvider');
  return value;
}
