import { useState, type ReactNode } from 'react';
import ChatSessionView from '../chat/ChatSessionView';
import { conversationPanelId, conversationTabId } from './domIds';
import { ThreadHeaderSlotContext, type ThreadHeaderSlot } from './threadHeaderSlot';
import type { ThreadConversation } from './threadTypes';

interface ConversationLayersProps {
  conversations: readonly ThreadConversation[];
  selected: number | null | undefined;
  /** Whether the thread's tab is in front. */
  isVisible: boolean;
  idPrefix: string;
  threadTitle: string;
  /** A conversation asked for from one of them (the source of a fork, or one forked from it): it may be of another thread. */
  onOpenSession: (projectId: number, sessionId: number, title: string | null) => void;
  /** Stands instead of every conversation's input; `shown`: for the one on screen. */
  inPlaceOfInput?: (shown: boolean) => ReactNode;
  /** Whether a row of tabs names the conversations. */
  hasRow: boolean;
  /** Where the headings of the conversations go; null where they keep their own. */
  headerSlot: Omit<ThreadHeaderSlot, 'active'> | null;
}

/** The conversations looked at so far, one over another: an answer half chosen in a question card is kept by nothing else. */
function useDrawn(conversations: readonly ThreadConversation[], selected: number | null | undefined): number[] {
  const [drawn, setDrawn] = useState<number[]>([]);
  const kept = drawn.filter((id) => conversations.some((c) => c.id === id));
  if (selected != null && !kept.includes(selected)) kept.push(selected);
  if (kept.length !== drawn.length || kept.some((id, i) => id !== drawn[i])) setDrawn(kept);
  return kept;
}

export default function ConversationLayers({ conversations, selected, isVisible, idPrefix, threadTitle, onOpenSession, inPlaceOfInput, hasRow, headerSlot }: ConversationLayersProps) {
  const drawn = useDrawn(conversations, selected);
  return drawn.map((id) => {
    const shown = id === selected;
    // A fork is of its source's project.
    const { projectId } = conversations.find((c) => c.id === id)!;
    return (
      <div
        key={id}
        role={hasRow ? 'tabpanel' : undefined}
        id={conversationPanelId(idPrefix, id)}
        aria-labelledby={hasRow ? conversationTabId(idPrefix, id) : undefined}
        // What takes the keyboard where there is no tab to give it to.
        tabIndex={-1}
        className="thread-layer"
        inert={!shown}
        // The shown one says nothing: `visible` would show it through a tab that is hidden.
        style={shown ? undefined : { visibility: 'hidden', pointerEvents: 'none' }}
      >
        <ThreadHeaderSlotContext.Provider value={headerSlot && { ...headerSlot, active: shown && isVisible }}>
          <ChatSessionView
            sessionId={id}
            isVisible={isVisible && shown}
            threadTitle={threadTitle}
            showsState={!hasRow}
            inPlaceOfInput={inPlaceOfInput?.(isVisible && shown)}
            onTitle={() => {}}
            onOpenSession={(sessionId, title) => onOpenSession(projectId, sessionId, title)}
          />
        </ThreadHeaderSlotContext.Provider>
      </div>
    );
  });
}
