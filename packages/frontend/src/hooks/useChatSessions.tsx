import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { callApiWithStatus } from '../api/contractClient';
import { ClientRefusedError } from '../api/operatorRequired';
import type { ChatSession } from '../components/chat/sessionTypes';
import { chatEndings, chatRowHolds, type SeenEndings } from '../lib/chatActivity';
import { PROJECTS_CHANGED_EVENT } from '../lib/projectsChanged';
import { useAgentActivity } from './useAgentActivity';
import { useNotificationChannel } from './useNotificationChannel';

const ChatSessionsContext = createContext<ChatSession[]>([]);
const ChatSessionsReadContext = createContext(false);
const SEEN_STORAGE_KEY = 'active-windows-chat-endings';
/** How long to wait before reading again after a read that failed; the last one repeats. */
export const RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 60_000];

function loadSeen(): SeenEndings | null {
  try {
    const raw = localStorage.getItem(SEEN_STORAGE_KEY);
    const value: unknown = raw === null ? null : JSON.parse(raw);
    return typeof value === 'object' && value !== null ? (value as SeenEndings) : null;
  } catch {
    return null;
  }
}

function saveSeen(seen: SeenEndings): void {
  try {
    localStorage.setItem(SEEN_STORAGE_KEY, JSON.stringify(seen));
  } catch {
    /* best-effort: what is not remembered is counted from the next listing on */
  }
}

interface Listing {
  sessions: ChatSession[];
  /** The hub's time when it answered; undefined if the answer did not say. */
  servedAt: number | undefined;
}

/** One listing: `failed` is worth another try, `refused` is not (this device may not read it). */
async function readList(): Promise<Listing | 'failed' | 'refused'> {
  try {
    const { status, body, servedAt } = await callApiWithStatus('GET /api/sessions', { query: {} });
    if (status === 401 || status === 403) return 'refused';
    return status === 200 && Array.isArray(body) ? { sessions: body as ChatSession[], servedAt } : 'failed';
  } catch (err) {
    return err instanceof ClientRefusedError ? 'refused' : 'failed';
  }
}

/**
 * The open conversations of every project, read once and again when the hub says one changed, for everything outside a
 * conversation's own screen. Empty where they cannot be listed (a read-only device). Also tells the active list which
 * conversations have finished since this device last looked.
 */
export function ChatSessionsProvider({ children }: { children: React.ReactNode }) {
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [wasRead, setWasRead] = useState(false);
  const { recordChatFinished, keepChatsFinished, noteChatWindows } = useAgentActivity();
  const activity = useRef({ recordChatFinished, keepChatsFinished, noteChatWindows });
  activity.current = { recordChatFinished, keepChatsFinished, noteChatWindows };
  const seen = useRef<SeenEndings | null>(loadSeen());
  const reading = useRef(false);
  const readAgain = useRef(false);
  const retry = useRef<{ timer?: ReturnType<typeof setTimeout>; failures: number }>({ failures: 0 });
  // False once the provider is gone: what still arrives is dropped, and nothing more is asked.
  const alive = useRef(true);

  const take = useCallback(({ sessions: list, servedAt }: Listing) => {
    const endings = chatEndings(seen.current, list, { device: Date.now(), hub: servedAt ?? null });
    seen.current = endings.seen;
    saveSeen(endings.seen);
    setSessions(list);
    setWasRead(true);
    activity.current.noteChatWindows(list);
    activity.current.keepChatsFinished(chatRowHolds(list));
    for (const { session, failed, finishedAt } of endings.finished) activity.current.recordChatFinished(session, failed, finishedAt);
  }, []);

  // One read at a time: what arrives while reading is read once more afterwards, whether or not this one succeeds.
  const read = useCallback(async () => {
    if (reading.current) {
      readAgain.current = true;
      return;
    }
    reading.current = true;
    clearTimeout(retry.current.timer);
    let result: Listing | 'failed' | 'refused';
    do {
      readAgain.current = false;
      result = await readList();
      if (alive.current && typeof result !== 'string') take(result);
    } while (alive.current && readAgain.current && result !== 'refused');
    reading.current = false;
    if (!alive.current) return;
    if (result !== 'failed') {
      retry.current.failures = 0;
      return;
    }
    const delay = RETRY_DELAYS_MS[Math.min(retry.current.failures, RETRY_DELAYS_MS.length - 1)];
    retry.current.failures += 1;
    retry.current.timer = setTimeout(() => void read(), delay);
  }, [take]);

  useEffect(() => {
    alive.current = true;
    void read();
    const state = retry.current;
    // A project removed (or made) on this screen takes its conversations with it.
    const changed = () => void read();
    window.addEventListener(PROJECTS_CHANGED_EVENT, changed);
    return () => {
      alive.current = false;
      window.removeEventListener(PROJECTS_CHANGED_EVENT, changed);
      clearTimeout(state.timer);
    };
  }, [read]);
  useNotificationChannel({ onAgentSessionUpdated: () => void read(), onConnected: () => void read() });

  return (
    <ChatSessionsReadContext.Provider value={wasRead}>
      <ChatSessionsContext.Provider value={sessions}>{children}</ChatSessionsContext.Provider>
    </ChatSessionsReadContext.Provider>
  );
}

export function useChatSessions(): ChatSession[] {
  return useContext(ChatSessionsContext);
}

/** False until the conversations have been listed once: an empty list says nothing until then. */
export function useChatSessionsRead(): boolean {
  return useContext(ChatSessionsReadContext);
}
