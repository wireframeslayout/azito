import type { ThreadReference } from '@azito/contract';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../../api/contractClient';
import { useChatSessions } from '../../../hooks/useChatSessions';
import { useCrossProjectNavigation } from '../../../hooks/useCrossProjectNavigation';
import { useNotificationChannel } from '../../../hooks/useNotificationChannel';
import { useServerPathApi } from '../../../hooks/useServerPath';
import { useWorkspaceCatalog } from '../../../hooks/useWorkspaceCatalog';
import { fileTabPath } from '../../../lib/serverPath';
import type { ChatSession } from '../../chat/sessionTypes';
import { useOpenThread } from '../../frame/next/useOpenThread';
import { openFrom } from '../activity/openFrom';
import type { ActivityHost } from '../activity/threadActivityContext';
import { isWebUrl, openReference, type ReferenceOpening, type RowTarget } from './referenceKinds';

type Archived = ChatSession[] | 'failed';

/** The least time between a failed read of the archive and the next one, unless the hub was reached again. */
export const ARCHIVE_RETRY_MS = 10_000;

/** The archived conversations, read only when a number is asked for that no open conversation or window has. */
function useArchivedChats(isVisible: boolean) {
  const asked = useRef(new Set<number>());
  /** The numbers the archive was read for. One that is found open again is let go: it may be put away later. */
  const covered = useRef(new Set<number>());
  const failedAt = useRef<number | null>(null);
  const [archived, setArchived] = useState<Archived | null>(null);
  /** Raised to draw again, and so to read what was held back while nobody was looking. */
  const [, setSeen] = useState(0);
  // Back in view: what failed is read again without waiting.
  useEffect(() => {
    if (isVisible && failedAt.current !== null) failedAt.current = 0;
  }, [isVisible]);
  useEffect(() => {
    const shown = () => {
      if (document.hidden || (failedAt.current === null && asked.current.size === 0)) return;
      if (failedAt.current !== null) failedAt.current = 0;
      setSeen((n) => n + 1);
    };
    document.addEventListener('visibilitychange', shown);
    return () => document.removeEventListener('visibilitychange', shown);
  }, []);
  useNotificationChannel({
    onConnected: () => {
      if (failedAt.current === null) return;
      failedAt.current = 0;
      // Drawn again, and so read again.
      setArchived(null);
    },
  });
  // After every draw: the numbers not found are known only once the rows have been made.
  useEffect(() => {
    if (!isVisible || document.hidden) return;
    // Also each time the list is read again, which draws it.
    if (failedAt.current !== null && Date.now() - failedAt.current >= ARCHIVE_RETRY_MS) {
      failedAt.current = null;
      covered.current.clear();
    }
    const fresh = [...asked.current].filter((number) => !covered.current.has(number));
    asked.current.clear();
    if (fresh.length === 0) return;
    for (const number of fresh) covered.current.add(number);
    const failed = () => {
      failedAt.current = Date.now();
      setArchived('failed');
    };
    void callApiWithStatus('GET /api/sessions', { query: { archived: 'true' } }).then(({ status, body }) => {
      if (status !== 200) return failed();
      failedAt.current = null;
      setArchived(body as ChatSession[]);
    }, failed);
  });
  return {
    archived,
    ask: (number: number) => { asked.current.add(number); },
    found: (number: number) => { covered.current.delete(number); },
  };
}

/** What pressing a reference does here. `onOpened` follows whatever is opened inside AZITO. */
export function useReferenceTargets(host: ActivityHost, onOpened: () => void, isVisible: boolean): (reference: ThreadReference) => RowTarget {
  const { t } = useTranslation('workspace');
  const chats = useChatSessions();
  const { allProjects, allTasks } = useWorkspaceCatalog();
  const { openTerminal } = useCrossProjectNavigation();
  const openThread = useOpenThread();
  const serverPathApi = useServerPathApi();
  const { archived, ask, found } = useArchivedChats(isVisible);

  const opening = (open: () => void, panelId?: string): RowTarget => ({ run: () => openFrom(onOpened, open, panelId) });
  const reason = (name: string): RowTarget => ({ reason: t(`threadActivity.reason.${name}`) });

  const chat = ({ id, projectId, title }: ChatSession): RowTarget => {
    if (host.detail.data?.conversationList.some((c) => c.id === id)) {
      return opening(() => host.selectConversation(id), host.panelId('conversations', { threadId: host.threadId }));
    }
    const data = { projectId, sessionId: id };
    return opening(() => host.open('chat', data, title), host.panelId('chat', data));
  };

  const terminal = (number: number): RowTarget => {
    const owners = [
      ...allProjects.map((project) => ({ projectId: project.id, windows: project.windows })),
      ...allTasks.map((task) => ({ projectId: task.projectId ?? undefined, windows: task.windows })),
    ];
    for (const { projectId, windows } of owners) {
      const found = windows?.find((w) => w.id === number);
      if (found) return opening(() => openTerminal({ serverName: found.serverName, target: found.tmuxTarget, windowId: found.id }, projectId));
    }
    return null;
  };

  const openNow = (number: number): RowTarget => {
    const open = chats.find((c) => c.number === number);
    if (open) return chat(open);
    const inTerminal = terminal(number);
    if (inTerminal) return inTerminal;
    // A window that was moved into a chat is that conversation.
    const moved = chats.find((c) => c.formerNumbers.includes(number));
    return moved ? chat(moved) : null;
  };

  const windowNumber = (number: number): RowTarget => {
    const open = openNow(number);
    if (open) {
      found(number);
      return open;
    }
    ask(number);
    if (archived === null) return reason('loading');
    if (archived === 'failed') return reason('conversations');
    const put = archived.find((c) => c.number === number || c.formerNumbers.includes(number));
    return put ? chat(put) : reason('window');
  };

  const on: ReferenceOpening = {
    web: (url) => (url !== null && isWebUrl(url) ? { href: url } : reason('url')),
    file: ({ projectId, serverName, path }) => {
      const api = serverPathApi(serverName);
      // The server's OS is not known yet.
      if (!api) return reason('server');
      const data = { serverName, path: fileTabPath(api, path), projectId };
      return opening(() => host.open('file', data, path.split(/[\\/]/).pop()), host.panelId('file', data));
    },
    storageFile: (data) => opening(() => host.open('storage-file', data, data.originalName), host.panelId('storage-file', data)),
    thread: (threadId, title) => opening(() => openThread({ threadId, title: title || null, focus: true })),
    window: windowNumber,
    reason,
  };

  return (reference) => openReference(reference, on);
}
