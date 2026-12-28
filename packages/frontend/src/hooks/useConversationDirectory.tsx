import { createContext, useContext, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { buildDirectory, findByNumber, type DirectoryEntry } from '../lib/conversationDirectory';
import { useAgentActivity } from './useAgentActivity';
import { useChatSessions, useChatSessionsRead } from './useChatSessions';
import { useCrossProjectNavigation } from './useCrossProjectNavigation';
import { useRecentTasks } from './useRecentTasks';
import { useSearchServerStatus } from './useSearchServerStatus';
import { useWorkspaceCatalog } from './useWorkspaceCatalog';

export interface ConversationDirectory {
  entries: readonly DirectoryEntry[];
  /** True once both chats and windows have been listed: only then does a number that is not there name nothing. */
  loaded: boolean;
  find: (number: number) => DirectoryEntry | null;
  open: (entry: DirectoryEntry) => void;
  /** Reads the windows again for a number that is not listed, once for each number. */
  lookFor: (number: number) => void;
  /** Reads the pane titles of the windows while something shows names; call what it returns when that is over. */
  readTitles: () => () => void;
}

export const ConversationDirectoryContext = createContext<ConversationDirectory | null>(null);

/** The chats and windows of every project, for naming them in messages. */
export function ConversationDirectoryProvider({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation('chat');
  const { allProjects, allTasks, projectsLoaded, refresh } = useWorkspaceCatalog();
  const chats = useChatSessions();
  const chatsRead = useChatSessionsRead();
  const { activityStatus, findFinished } = useAgentActivity();
  const { openedAt } = useRecentTasks();
  const { openChat, openTerminal } = useCrossProjectNavigation();
  const asked = useRef(new Set<number>());
  const [titleReaders, setTitleReaders] = useState(0);
  const { sessions } = useSearchServerStatus(titleReaders > 0
    ? [...allProjects.flatMap((project) => project.windows ?? []), ...allTasks.flatMap((task) => task.windows ?? [])]
    : []);

  const entries = buildDirectory({
    projects: allProjects,
    tasks: allTasks,
    chats,
    sessions,
    untitled: (number) => t('untitled', { number }),
    isWindowWorking: (window) => activityStatus(window.serverName, window.tmuxTarget) !== null,
    windowRecent: (window) => (activityStatus(window.serverName, window.tmuxTarget) !== null
      ? Date.now()
      : Math.max(findFinished(window.serverName, window.tmuxTarget, window.id)?.finishedAt ?? 0, window.taskId === undefined ? 0 : openedAt[window.taskId] ?? 0)),
  });

  const directory: ConversationDirectory = {
    entries,
    loaded: projectsLoaded && chatsRead,
    find: (number) => findByNumber(entries, number),
    open: (entry) => {
      if (entry.kind === 'chat') openChat(entry.projectId, entry.sessionId!, entry.name);
      else openTerminal({ serverName: entry.serverName, target: entry.tmuxTarget!, windowId: entry.number }, entry.projectId);
    },
    lookFor: (number) => {
      if (asked.current.has(number)) return;
      asked.current.add(number);
      void refresh();
    },
    readTitles: () => {
      setTitleReaders((count) => count + 1);
      return () => setTitleReaders((count) => count - 1);
    },
  };

  return <ConversationDirectoryContext.Provider value={directory}>{children}</ConversationDirectoryContext.Provider>;
}

/** Null where no directory is provided: `@W-41` is then ordinary text. */
export function useConversationDirectory(): ConversationDirectory | null {
  return useContext(ConversationDirectoryContext);
}
