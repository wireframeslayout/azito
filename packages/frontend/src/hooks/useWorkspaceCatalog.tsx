import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { apiWithStatus } from '../api/client';
import { PROJECTS_CHANGED_EVENT } from '../lib/projectsChanged';
import type { ProjectListItem, Task } from '../pages/workspace/types';
import { useNotificationChannel } from './useNotificationChannel';

interface Catalog {
  allProjects: ProjectListItem[];
  allTasks: Task[];
  projectsLoaded: boolean;
  loading: boolean;
  error: Error | null;
  refresh: () => Promise<void>;
}

const Context = createContext<Catalog | null>(null);

/** `sessions:updated` arrives in bursts (hooks, renames); one reload per interval picks them all up. */
const SESSIONS_REFRESH_DELAY_MS = 1_000;
/** A request that never answers must not hold back the ones queued behind it. */
const REQUEST_TIMEOUT_MS = 30_000;

export function WorkspaceCatalogProvider({ children }: { children: React.ReactNode }) {
  const mounted = useRef(false);
  const current = useRef<Promise<void> | null>(null);
  const next = useRef<Promise<void> | null>(null);
  const load = useCallback(async () => {
    try {
      const options = () => ({ signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      const [projects, tasks] = await Promise.all([apiWithStatus<unknown>('/projects', options()), apiWithStatus<unknown>('/tasks', options())]);
      if (projects.status < 200 || projects.status >= 300 || tasks.status < 200 || tasks.status >= 300 || !Array.isArray(projects.body) || !Array.isArray(tasks.body)) throw new Error('Failed to load workspace catalog');
      if (mounted.current) setState(prev => ({ ...prev, allProjects: projects.body as ProjectListItem[], allTasks: tasks.body as Task[], projectsLoaded: true, loading: false, error: null }));
    } catch (error) {
      if (mounted.current) setState(prev => ({ ...prev, loading: false, error: error instanceof Error ? error : new Error(String(error)) }));
    }
  }, []);
  // One load at a time, and every reply is applied. Calls made during a load share a single follow-up, so the
  // returned promise always settles with data requested after the call.
  const refresh = useCallback((): Promise<void> => {
    if (!current.current) {
      current.current = load().finally(() => { current.current = null; });
      return current.current;
    }
    next.current ??= current.current.then(() => {
      next.current = null;
      return mounted.current ? refresh() : undefined;
    });
    return next.current;
  }, [load]);
  const [state, setState] = useState<Catalog>(() => ({ allProjects: [], allTasks: [], projectsLoaded: false, loading: true, error: null, refresh }));
  const sessionsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useNotificationChannel({
    onTaskStatus: refresh,
    onWorkspaceRefresh: refresh,
    // Window renames reach clients only as `sessions:updated`.
    onSessionsUpdated: () => {
      sessionsTimer.current ??= setTimeout(() => { sessionsTimer.current = null; void refresh(); }, SESSIONS_REFRESH_DELAY_MS);
    },
  });
  useEffect(() => {
    mounted.current = true;
    void refresh();
    const onChanged = () => { void refresh(); };
    window.addEventListener(PROJECTS_CHANGED_EVENT, onChanged);
    const timer = setInterval(onChanged, 60000);
    return () => {
      mounted.current = false;
      window.removeEventListener(PROJECTS_CHANGED_EVENT, onChanged);
      clearInterval(timer);
      if (sessionsTimer.current) clearTimeout(sessionsTimer.current);
      sessionsTimer.current = null;
    };
  }, [refresh]);
  return <Context.Provider value={state}>{children}</Context.Provider>;
}

export function useWorkspaceCatalog(): Catalog {
  const value = useContext(Context);
  if (!value) throw new Error('useWorkspaceCatalog must be used within WorkspaceCatalogProvider');
  return value;
}
