import { PROJECTS_CHANGED_EVENT } from '../lib/projectsChanged';
import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { callApi, callApiAt } from '../api/contractClient';
import { useWorkspaceCatalog } from './useWorkspaceCatalog';
import { useNotificationChannel } from './useNotificationChannel';
import type { PersistedTab } from './useTabPersistence';
import type { Project, Unit, Server, Session, SidebarMode, Window } from '../pages/workspace/types';
import { fetchSessionListing, keepUnavailableKinds } from '../lib/fetchServerSessions';

export function useWorkspaceData(
  projectId: string | undefined,
  tabs: PersistedTab[],
  sidebarMode: SidebarMode,
) {
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  // Latest projectId, read after awaits in refreshWorkspace/refreshSessions to discard
  // stale responses when the user switches projects again before a request resolves
  // (e.g. A -> B -> A: B's late response must not clobber A's already-current data).
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;

  const [project, setProject] = useState<Project | null>(null);
  const [allUnits, setAllUnits] = useState<Unit[]>([]);
  const { allProjects, allTasks, projectsLoaded, refresh: refreshCatalog } = useWorkspaceCatalog();
  const tasks = useMemo(() => allTasks.filter(t => t.projectId === Number(projectId)), [allTasks, projectId]);
  const projectList = allProjects;
  const [servers, setServers] = useState<Server[]>([]);
  const [sessionData, setSessionData] = useState<Record<string, Session[]>>({});

  // refreshSessions が最新の tasks を読めるようにする ref（tabsRef と同じパターン）。
  // useCallback の依存に tasks を直接入れると、タスク一覧が更新されるたびに refreshSessions の
  // 参照が変わり、それに依存する useEffect（初回fetch/ポーリング）が再実行されてしまうため避ける。
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;

  // File browser: per-server file browsing
  const [projectServers, setProjectServers] = useState<{serverName: string; workingDirectory?: string}[]>([]);
  const [selectedFileServer, setSelectedFileServer] = useState<string>(() =>
    localStorage.getItem(`workspace-file-server-${projectId}`) || ''
  );

  const workspaceSequence = useRef(0);
  const refreshWorkspace = useCallback(async () => {
    const request = ++workspaceSequence.current;
    const requestedProjectId = projectId;
    const pid = parseInt(projectId || '', 10);
    if (!pid) return;
    const [proj, allUn, srvs] = await Promise.all([
      callApiAt('GET /api/projects/:id', `/projects/${pid}`) as Promise<unknown> as Promise<Project & { error?: string }>,
      callApi('GET /api/units') as Promise<unknown> as Promise<Unit[]>,
      callApi('GET /api/servers') as Promise<unknown> as Promise<Server[]>,
    ]);
    if (projectIdRef.current !== requestedProjectId || request !== workspaceSequence.current) return; // stale response
    if ((proj as any).error) return;
    setProject(proj);
    setAllUnits(allUn);
    setServers(srvs);
  }, [projectId]);

  const refreshSessions = useCallback(async () => {
    const requestedProjectId = projectId;
    const pid = parseInt(projectId || '', 10);
    if (!pid) return;
    const proj = await (callApiAt('GET /api/projects/:id', `/projects/${pid}`) as Promise<unknown> as Promise<Project & { error?: string }>).catch(() => null);
    if (projectIdRef.current !== requestedProjectId) return; // stale response, a newer project is now active
    if (!proj || (proj as any).error) return;
    const projectServerNames = (proj.windows || []).map((w: Window) => w.serverName);
    const tabServerNames = tabsRef.current
      .filter((t) => t.type === 'terminal' && t.serverName)
      .map((t) => t.serverName!);
    // タスク所有ウィンドウ（ownerType='task'）は project.windows に構造上入らない（project_id=NULL）ため、
    // そのサーバーが project.windows / 開いているタブのどちらにも現れないことがある。含めないと、
    // 稼働中でもセッション情報が無く「オフライン」表示になってしまう。
    const taskWindowServerNames = tasksRef.current.flatMap((t) => (t.windows ?? []).map((w) => w.serverName));
    const serverNames = [...new Set([...projectServerNames, ...tabServerNames, ...taskWindowServerNames])];
    // A non-listing reply (error body) is a failed fetch: left out so consumers wait instead of reading "no windows".
    const results = await Promise.allSettled(serverNames.map(async (name) => ({ name, listing: await fetchSessionListing<Session>(name) })));
    if (projectIdRef.current !== requestedProjectId) return; // stale response, a newer project is now active
    // A mux that could not be listed keeps its previous sessions: its windows are not gone, only unreadable now.
    setSessionData((prev) => {
      const freshSessions: Record<string, Session[]> = {};
      for (const r of results) {
        if (r.status === 'fulfilled') {
          const { name, listing } = r.value;
          if (listing.unavailable.length && listing.sessions.length === 0 && !prev[name]) continue;
          freshSessions[name] = keepUnavailableKinds(prev[name], listing);
        }
      }
      return { ...prev, ...freshSessions };
    });
  }, [projectId]);

  // A change to a project made on this page (a window opened for a chat, say).
  useEffect(() => {
    // Only the project: the sessions are read again when the hub says they changed, and reading them before it has
    // makes a tab of the new window think the window is gone.
    const changed = () => { void refreshWorkspace(); };
    window.addEventListener(PROJECTS_CHANGED_EVENT, changed);
    return () => window.removeEventListener(PROJECTS_CHANGED_EVENT, changed);
  }, [refreshWorkspace]);

  // Event-driven refresh via WebSocket
  useNotificationChannel({
    onWindowRenamed: (event) => { if (event.windowId != null) void refreshWorkspace(); },
    onSessionsUpdated: useCallback(() => {
      refreshSessions();
    }, [refreshSessions]),
    onTaskStatus: useCallback(() => {
      refreshWorkspace();
    }, [refreshWorkspace]),
    onWorkspaceRefresh: useCallback(() => {
      refreshWorkspace();
      refreshSessions();
    }, [refreshWorkspace, refreshSessions]),
  });

  // Initial fetch + fallback polling (60s safety net for WS disconnects)
  useEffect(() => {
    refreshWorkspace();
    refreshSessions();
    const fallback = setInterval(() => {
      refreshWorkspace();
      if (sidebarMode === 'windows') refreshSessions();
    }, 60000);
    return () => clearInterval(fallback);
  }, [refreshWorkspace, refreshSessions, sidebarMode]);

  // タスク所有ウィンドウの (サーバー名, tmuxターゲット) 集合が変わったときだけ refreshSessions を再実行する。
  // サーバー名だけをキーにすると、既にキーに含まれているサーバー上でタスクウィンドウが増減しても
  // キーが変化せず再取得が走らない（新しいウィンドウがオフライン扱いのまま残る）ため、
  // ウィンドウ単位（サーバー名+tmuxターゲット）まで粒度を上げる。
  // refreshSessions 自体は tasksRef 経由で最新値を読むだけで参照は [projectId] にしか依存しないため、
  // ここで明示的に監視しないとタスク一覧更新時にセッションが古いまま（新サーバーがオフライン扱い）になる。
  const taskWindowKeysKey = useMemo(
    () => [...new Set(tasks.flatMap((t) => (t.windows ?? []).map((w) => `${w.serverName}:${w.tmuxTarget}`)))].sort().join(','),
    [tasks],
  );
  const prevTaskWindowKeysKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevTaskWindowKeysKeyRef.current;
    prevTaskWindowKeysKeyRef.current = taskWindowKeysKey;
    if (prev !== null && prev !== taskWindowKeysKey) {
      refreshSessions();
    }
  }, [taskWindowKeysKey, refreshSessions]);

  // Fetch project servers for file browser
  useEffect(() => {
    if (!projectId) return;
    (callApiAt('GET /api/projects/:id/servers', `/projects/${projectId}/servers`) as Promise<unknown> as Promise<{ serverName: string; workingDirectory: string; tmuxSession?: string }[]>)
      .then(res => {
        const list = Array.isArray(res) ? res : [];
        setProjectServers(list);
        if (list.length > 0) {
          const saved = localStorage.getItem(`workspace-file-server-${projectId}`) || '';
          const valid = list.find(s => s.serverName === saved);
          setSelectedFileServer(valid ? saved : list[0].serverName);
        }
      })
      .catch(() => setProjectServers([]));
  }, [projectId]);

  // Persist selected file server
  useEffect(() => {
    if (projectId && selectedFileServer) localStorage.setItem(`workspace-file-server-${projectId}`, selectedFileServer);
  }, [selectedFileServer, projectId]);

  const refreshWorkspaceAndCatalog = useCallback(async () => { await Promise.all([refreshWorkspace(), refreshCatalog()]); }, [refreshWorkspace, refreshCatalog]);

  return {
    project,
    allUnits,
    tasks,
    servers,
    sessionData,
    projectList,
    allProjects,
    allTasks,
    projectsLoaded,
    projectServers,
    selectedFileServer,
    setSelectedFileServer,
    refreshWorkspace: refreshWorkspaceAndCatalog,
    refreshSessions,
  };
}
