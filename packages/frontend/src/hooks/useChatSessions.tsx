import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { callApiWithStatus } from '../api/contractClient';
import type { ChatSession } from '../components/chat/sessionTypes';
import { chatTransitions } from '../lib/chatActivity';
import { useAgentActivity } from './useAgentActivity';
import { useNotificationChannel } from './useNotificationChannel';

const ChatSessionsContext = createContext<ChatSession[]>([]);

/**
 * The open conversations of every project, read once and again when the hub says one changed, for everything outside a
 * conversation's own screen. Empty where they cannot be listed (a read-only device). Also tells the active list which
 * conversations have just finished.
 */
export function ChatSessionsProvider({ children }: { children: React.ReactNode }) {
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const { recordChatFinished, forgetChatsFinished } = useAgentActivity();
  const activity = useRef({ recordChatFinished, forgetChatsFinished });
  activity.current = { recordChatFinished, forgetChatsFinished };
  const previous = useRef<ChatSession[]>([]);
  const reading = useRef(false);
  const readAgain = useRef(false);

  // One read at a time: what arrives while reading is read once more afterwards.
  const read = useCallback(async () => {
    if (reading.current) {
      readAgain.current = true;
      return;
    }
    reading.current = true;
    try {
      do {
        readAgain.current = false;
        const { status, body } = await callApiWithStatus('GET /api/sessions', { query: {} });
        if (status !== 200 || !Array.isArray(body)) continue;
        const next = body as ChatSession[];
        const { finished, outdated } = chatTransitions(previous.current, next);
        previous.current = next;
        setSessions(next);
        activity.current.forgetChatsFinished(outdated);
        for (const { session, failed } of finished) activity.current.recordChatFinished(session, failed);
      } while (readAgain.current);
    } catch {
      // Keeps what it had: the next change or reconnection reads again.
    } finally {
      reading.current = false;
    }
  }, []);

  useEffect(() => { void read(); }, [read]);
  useNotificationChannel({ onAgentSessionUpdated: () => void read(), onConnected: () => void read() });

  return <ChatSessionsContext.Provider value={sessions}>{children}</ChatSessionsContext.Provider>;
}

export function useChatSessions(): ChatSession[] {
  return useContext(ChatSessionsContext);
}
