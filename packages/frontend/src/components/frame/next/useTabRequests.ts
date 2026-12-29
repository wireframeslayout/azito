import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { callApiWithStatus } from '../../../api/contractClient';
import { useChatSessions } from '../../../hooks/useChatSessions';
import { projectIdOfPath } from '../../../paths';
import type { SessionDetail } from '../../chat/sessionTypes';
import { chatRequestFromLocation, threadRequestFromLocation } from './openRequest';
import type { OpenTab } from './tabs/tabTypes';

/** The thread of a conversation; null when it has none or cannot be read (it then gets a tab of its own, which says why). */
async function readThreadId(sessionId: number): Promise<number | null> {
  try {
    const { status, body } = await callApiWithStatus('GET /api/sessions/:id', { params: { id: String(sessionId) } });
    return status === 200 ? (body as SessionDetail).session.taskId : null;
  } catch {
    return null;
  }
}

/** Opens a tab for the thread or conversation that search, a notification or a URL asks for, and takes the request off the location. */
export function useTabRequests(open: OpenTab): void {
  const { pathname, search, state } = useLocation();
  const navigate = useNavigate();
  const chats = useChatSessions();
  const chatsRef = useRef(chats);
  chatsRef.current = chats;
  /** A thread that is found out later than a newer request was made must not take the selection from it. */
  const latest = useRef(0);

  useEffect(() => {
    const thread = threadRequestFromLocation(search, state);
    const chat = thread ? null : chatRequestFromLocation(search, state, projectIdOfPath(pathname));
    if (!thread && !chat) return;
    const mine = ++latest.current;
    navigate(pathname, { replace: true, state: {} });
    if (thread) {
      open('thread', { threadId: thread.threadId, sessionId: thread.sessionId }, thread.title);
      return;
    }
    const { projectId, sessionId, title } = chat!;
    const openIn = (threadId: number | null) => {
      if (mine !== latest.current) return;
      if (threadId === null) open('chat', { projectId, sessionId }, title);
      else open('thread', { threadId, sessionId });
    };
    const listed = chatsRef.current.find((c) => c.id === sessionId);
    if (listed) openIn(listed.taskId);
    else void readThreadId(sessionId).then(openIn);
  }, [pathname, search, state, navigate, open]);
}
