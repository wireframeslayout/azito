import { useEffect, useRef, useState } from 'react';
import { callApiWithStatus } from '../../../../api/contractClient';
import { useNotificationChannel } from '../../../../hooks/useNotificationChannel';
import { useWorkspaceCatalog } from '../../../../hooks/useWorkspaceCatalog';
import { fetchSessionListing, keepUnavailableKinds } from '../../../../lib/fetchServerSessions';
import { withRequestTimeout } from '../../../../lib/requestTimeout';
import { refKindOf } from '../../../../lib/sessionKind';
import { muxRefJson, type TerminalRef } from '../../../../lib/terminalRef';
import { PENDING_TERMINAL_OPEN_TTL_MS } from '../../../../lib/terminalTargetOpen';
import { findRegisteredWindow } from '../../../../lib/terminalViewKey';
import type { Project, Session, Task, Window } from '../../../../pages/workspace/types';
import { useSectionRead } from '../../../threads/activity/useThreadActivity';

export interface TerminalWindow {
  /** False while what says which window this is, is still on the way. */
  ready: boolean;
  /** Undefined where the server's windows could not be read: never an empty list in their place. */
  sessions: Session[] | undefined;
  /** The registered window, if it is one. */
  row: Window | undefined;
  /** The project of the window and the tasks, with no window but this one: none is taken for it by its name. */
  project: Project | null;
  allTasks: Task[];
  /** Reads all of it again. */
  refresh: () => void;
}

/** The server's windows, read while the terminal is seen; `undefined` sessions where they cannot be told. */
function useServerSessions(serverName: string, kind: string | undefined) {
  const previous = useRef<Session[] | undefined>(undefined);
  const read = useSectionRead<{ sessions: Session[] | null }>(serverName, true, async () => {
    const listing = await withRequestTimeout((signal) => fetchSessionListing<Session>(serverName, { signal }));
    // A mux that is down, with nothing read before, says nothing of its windows.
    const unknown = !previous.current && listing.unavailable.some((mux) => kind === undefined || mux.kind === kind);
    if (unknown) return { status: 200, body: { sessions: null } };
    previous.current = keepUnavailableKinds(previous.current, listing);
    return { status: 200, body: { sessions: previous.current } };
    // Also on a timer, as the current screen: not every change of a window is announced.
  }, { poll: true });
  useNotificationChannel({ onSessionsUpdated: (name) => { if (name === serverName) read.request(); } });
  return { sessions: read.data?.sessions ?? undefined, settled: read.data !== null || read.error !== null, request: read.request };
}

/** What a terminal tab's content needs to know of its window. */
export function useTerminalWindow(ref: TerminalRef, savedProjectId: number | undefined): TerminalWindow {
  const catalog = useWorkspaceCatalog();
  const projectWindows = catalog.allProjects.flatMap((p) => (p.windows ?? []).map((window) => ({ window, projectId: p.id })));
  const taskWindows = catalog.allTasks.flatMap((task) => (task.windows ?? []).map((window) => ({ window, projectId: task.projectId })));
  const known = [...projectWindows, ...taskWindows];
  const catalogRow = findRegisteredWindow(ref, known.map((entry) => entry.window));
  const projectId = known.find((entry) => entry.window === catalogRow)?.projectId ?? savedProjectId;

  const project = useSectionRead<Project | null>(String(projectId), true, async () => (projectId == null
    ? { status: 200, body: null }
    : callApiWithStatus('GET /api/projects/:id', { params: { id: String(projectId) } })), { poll: true });
  const listing = useServerSessions(ref.serverName, ref.kind === 'ref' ? refKindOf(ref.ref) : refKindOf(muxRefJson(catalogRow?.muxRef)));
  useNotificationChannel({ onWorkspaceRefresh: project.request, onWindowRenamed: project.request });

  // A server that does not answer must not keep the terminal from being tried.
  const [waitedEnough, setWaitedEnough] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setWaitedEnough(true), PENDING_TERMINAL_OPEN_TTL_MS);
    return () => clearTimeout(timer);
  }, []);
  const settled = listing.settled && (project.data !== null || project.error !== null || projectId == null)
    && (catalog.projectsLoaded || catalog.error !== null);
  const ready = useRef(false);
  ready.current ||= settled || waitedEnough;

  const row = findRegisteredWindow(ref, project.data?.windows ?? []) ?? catalogRow;
  // Where the project itself could not be read, the catalog's: a registered window must not read as unregistered.
  const owner = project.data ?? (catalog.allProjects.find((p) => p.id === projectId) as Project | undefined);
  const only = (windows: readonly Window[] | undefined) => (row ? (windows ?? []).filter((w) => w.id === row.id) : []);

  return {
    ready: ready.current,
    sessions: listing.sessions,
    row,
    project: owner ? { ...owner, windows: only(owner.windows) } : null,
    allTasks: catalog.allTasks.map((task) => ({ ...task, windows: only(task.windows) })),
    refresh: () => {
      project.request();
      listing.request();
      void catalog.refresh();
    },
  };
}
