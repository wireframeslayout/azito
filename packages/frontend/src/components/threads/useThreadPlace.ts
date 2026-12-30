import { useEffect, useRef } from 'react';
import type { RouteResponse } from '@azito/contract';
import { callApiWithStatusAt } from '../../api/contractClient';
import { useChatSessions, useChatSessionsRead } from '../../hooks/useChatSessions';
import { useLoaded } from '../../hooks/useLoaded';
import { useWorkspaceCatalog } from '../../hooks/useWorkspaceCatalog';
import { threadProjects } from './threadProjects';
import type { ThreadDetail } from './threadTypes';

/** Which folder of which server of which project. */
export interface Place {
  projectId: number;
  /** Absent until chosen: a project may have no server. */
  serverName?: string;
  root?: string;
  /** Chosen among the projects that are not the thread's. */
  outside?: boolean;
}

type ProjectServer = RouteResponse<'GET /api/projects/:id/servers'>[number];

/** Whose place it is: a thread may choose any project, a project's screen only its own. */
export type PlaceOwner = { kind: 'thread'; thread: ThreadDetail } | { kind: 'project'; projectId: number; isVisible: boolean };

export interface ThreadPlace {
  /** The projects the owner is at work in. */
  ownerProjectIds: number[];
  isProjectFixed: boolean;
  /** `missing`: the project was deleted, or has left the thread. */
  project: 'none' | 'loading' | 'failed' | 'missing' | 'ok';
  /** The servers of the project; empty until it is `ok`. */
  servers: ProjectServer[];
  /** The row of the server of the place; undefined when the project has no such server. */
  server: ProjectServer | undefined;
  /** Why the servers could not be read, and a way to read them again. */
  error: string | null;
  retry: () => void;
}

/** The place of something of a thread or a project: where it starts, and whether what was chosen is still there. */
export function useThreadPlace(owner: PlaceOwner, place: Place | undefined, onResolve: (place: Place) => void): ThreadPlace {
  const chats = useChatSessions();
  const chatsRead = useChatSessionsRead();
  const catalog = useWorkspaceCatalog();
  const thread = owner.kind === 'thread' ? owner.thread : null;
  const ownerProjectIds = owner.kind === 'thread' ? threadProjects(owner.thread) : [owner.projectId];
  const projectId = place?.projectId;
  const rows = useLoaded<ProjectServer[]>(String(projectId), async () => (projectId === undefined
    ? { status: 200, body: [] }
    : callApiWithStatusAt('GET /api/projects/:id/servers', `/projects/${projectId}/servers`)));

  // A project's screen is left for its settings, where folders are registered: its servers are read again once it is seen again.
  const isSeen = owner.kind === 'project' && owner.isVisible;
  const wasSeen = useRef(isSeen);
  useEffect(() => {
    if (isSeen && !wasSeen.current) rows.refresh();
    wasSeen.current = isSeen;
  }, [isSeen]);

  const listed = catalog.allProjects.some((p) => p.id === projectId);
  const detached = place !== undefined && !place.outside && !ownerProjectIds.includes(place.projectId);
  const project = place === undefined ? 'none'
    : !catalog.projectsLoaded ? (catalog.error ? 'failed' : 'loading')
      : !listed || detached ? 'missing'
        : rows.data ? 'ok' : rows.error ? 'failed' : 'loading';
  const servers = project === 'ok' ? rows.data! : [];

  // The main conversation's folder; without one, the first server of the thread's first project.
  useEffect(() => {
    if (place !== undefined) return;
    if (!thread) {
      onResolve({ projectId: ownerProjectIds[0] });
      return;
    }
    if (!chatsRead) return;
    const main = chats.find((chat) => chat.id === thread.mainSessionId);
    if (main && main.projectId !== null) onResolve({ projectId: main.projectId, serverName: main.serverName, root: main.cwd });
    else if (ownerProjectIds.length > 0) onResolve({ projectId: ownerProjectIds[0] });
    // What arrives is looked at; the callback is made anew at every render.
  }, [place, chatsRead, chats, thread]);

  const server = servers.find((row) => row.serverName === place?.serverName);
  // A folder that is not said (none chosen yet, or taken out of what a read device keeps): the server's working directory.
  const fill = place?.serverName === undefined ? servers.find((row) => row.workingDirectory) : server;
  useEffect(() => {
    if (place && place.root === undefined && fill?.workingDirectory) onResolve({ ...place, serverName: fill.serverName, root: fill.workingDirectory });
  }, [place, fill?.serverName, fill?.workingDirectory]);

  return {
    ownerProjectIds,
    isProjectFixed: owner.kind === 'project',
    project,
    servers,
    server,
    error: catalog.error?.message ?? rows.error?.error ?? null,
    retry: () => {
      void catalog.refresh();
      rows.refresh();
    },
  };
}
