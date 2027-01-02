import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { callApiWithStatus } from '../../../api/contractClient';
import { useChatSessions } from '../../../hooks/useChatSessions';
import { useToast } from '../../../hooks/useToast';
import { paths, projectIdOfPath } from '../../../paths';
import type { SessionDetail } from '../../chat/sessionTypes';
import { takeNewThreadRequest } from '../../threads/newThreadDraft';
import type { ThreadDetail } from '../../threads/threadTypes';
import { chatRequestFromLocation, newThreadRequestFromLocation, projectPageFromLocation, requestFromLocation, tabRequestFromLocation, threadRequestFromLocation } from './openRequest';
import { panelDomId } from './tabs/domIds';
import { focusWhenUsable } from './tabs/focusWhenUsable';
import { isKindName, kindFor, NEW_THREAD_TAB, TAB_KINDS } from './tabs/tabKinds';
import type { OpenTab } from './tabs/tabTypes';

/** How long a request to open a conversation waits for the hub before it goes on without the answer. */
export const GIVE_UP_MS = 10_000;

/** Undefined when `answer` has not come by the time `deadline` passed. */
const before = <T>(deadline: Promise<undefined>, answer: Promise<T>): Promise<T | undefined> => Promise.race([answer, deadline]);

/** Null when it cannot be read: the tab that is then opened says why. */
async function readSession(sessionId: number): Promise<SessionDetail['session'] | null> {
  try {
    const { status, body } = await callApiWithStatus('GET /api/sessions/:id', { params: { id: String(sessionId) } });
    return status === 200 ? (body as SessionDetail).session : null;
  } catch {
    return null;
  }
}

/**
 * Whether a thread's tab can show the conversation: a thread does not list all that are in it (a workflow step's), and one
 * that is not listed would have another shown in its place.
 */
async function isListed(threadId: number, sessionId: number): Promise<boolean> {
  try {
    const { status, body } = await callApiWithStatus('GET /api/threads/:id', { params: { id: String(threadId) } });
    return status === 200 && (body as ThreadDetail).conversationList.some((c) => c.id === sessionId);
  } catch {
    return false;
  }
}

/**
 * Opens the tab that search, a notification or a URL asks for, and takes the request off the location. True while the hub
 * is still being asked what to open.
 */
export function useTabRequests(open: OpenTab): boolean {
  const [waiting, setWaiting] = useState(0);
  const { pathname, search, state } = useLocation();
  const navigate = useNavigate();
  const chats = useChatSessions();
  const { showToast } = useToast();
  const { t } = useTranslation('workspace');
  const chatsRef = useRef(chats);
  chatsRef.current = chats;
  const cannotOpen = useRef(() => {});
  cannotOpen.current = () => showToast(t('thread.openFailed'), { error: true });
  /** A thread that is found out later than a newer request was made must not take the selection from it. */
  const latest = useRef(0);

  useEffect(() => {
    // A project's page is not kept in the address: once what it asked for is taken, it would ask for the project's tab.
    const taken = projectPageFromLocation(pathname) === null ? pathname : paths.root();
    const tab = tabRequestFromLocation(state);
    if (tab) {
      latest.current += 1;
      navigate(taken, { replace: true, state: {} });
      const kind = isKindName(tab.kind) && TAB_KINDS[tab.kind].level !== 'thread' ? tab.kind : null;
      const data = kind && TAB_KINDS[kind].parse(tab.data);
      if (!kind || !data) {
        cannotOpen.current();
        return;
      }
      open(kind, data);
      if (tab.focus) focusWhenUsable(() => document.getElementById(panelDomId('', kindFor({ kind }).idOf(data))));
      return;
    }
    const newThread = newThreadRequestFromLocation(state);
    if (newThread) {
      latest.current += 1;
      navigate(taken, { replace: true, state: {} });
      // The issue goes into the draft now; the tab is not told of it, so selecting or restoring the tab changes nothing.
      takeNewThreadRequest(newThread);
      const { issueReference: _taken, ...place } = newThread;
      open('new-thread', place);
      // Also when the tab was there already. One being drawn takes the focus by itself once its text box is there.
      focusWhenUsable(() => document.getElementById(panelDomId('', NEW_THREAD_TAB))?.querySelector('textarea'));
      return;
    }
    const thread = threadRequestFromLocation(search, state);
    const chat = thread ? null : chatRequestFromLocation(search, state, projectIdOfPath(pathname));
    if (!thread && !chat) {
      const projectId = projectPageFromLocation(pathname);
      // What the current screen alone can open is left on the address, and said (`OpenElsewhereNotice`).
      if (projectId === null || requestFromLocation(search, state, projectIdOfPath(pathname))) return;
      latest.current += 1;
      navigate(paths.root(), { replace: true, state: {} });
      open('project', { projectId });
      return;
    }
    const mine = ++latest.current;
    navigate(taken, { replace: true, state: {} });
    const sessionId = thread ? thread.sessionId : chat!.sessionId;
    const listed = chatsRef.current.find((c) => c.id === sessionId);
    const openThread = (threadId: number) => {
      open('thread', { threadId, sessionId, showRun: thread?.showRun, showActions: thread?.showActions }, thread?.title);
      if (thread?.focus) focusWhenUsable(() => document.getElementById(panelDomId('', kindFor({ kind: 'thread' }).idOf({ threadId }))));
    };
    const openChat = (projectId: number) => open('chat', { projectId, sessionId }, chat?.title);
    // A listed conversation is one its thread lists too.
    if (thread) {
      if (sessionId === undefined || listed) {
        openThread(thread.threadId);
        return;
      }
      const deadline = new Promise<undefined>((resolve) => setTimeout(resolve, GIVE_UP_MS));
      setWaiting((count) => count + 1);
      void before(deadline, readSession(sessionId)).then(async (session) => {
        // Not answered: the conversation asked for is opened by itself, where the address says of which project.
        if (session === undefined) {
          if (mine !== latest.current) return;
          const projectId = projectIdOfPath(pathname);
          if (projectId === undefined) cannotOpen.current();
          else openChat(Number(projectId));
          return;
        }
        // One of another thread is left to the named thread, which chooses one of its own.
        const hidden = session?.taskId === thread.threadId && !(await before(deadline, isListed(thread.threadId, sessionId)));
        if (mine !== latest.current) return;
        if (hidden) openChat(session.projectId);
        else openThread(thread.threadId);
      }).finally(() => setWaiting((count) => count - 1));
      return;
    }
    const openIn = (threadId: number | null) => {
      if (mine !== latest.current) return;
      if (threadId === null) openChat(chat!.projectId);
      else openThread(threadId);
    };
    if (listed) {
      openIn(listed.taskId);
      return;
    }
    const deadline = new Promise<undefined>((resolve) => setTimeout(resolve, GIVE_UP_MS));
    setWaiting((count) => count + 1);
    void before(deadline, readSession(chat!.sessionId)).then(async (session) => {
      const threadId = session?.taskId ?? null;
      openIn(threadId !== null && await before(deadline, isListed(threadId, chat!.sessionId)) ? threadId : null);
    }).finally(() => setWaiting((count) => count - 1));
  }, [pathname, search, state, navigate, open]);
  return waiting > 0;
}
