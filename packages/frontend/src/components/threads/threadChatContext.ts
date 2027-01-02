import { createContext, type ReactNode } from 'react';
import type { ThreadHeaderSlot } from './threadHeaderSlot';
import type { ThreadDetail } from './threadTypes';

export interface ThreadContextValue {
  /** Draws the thread's conversations for the tab that holds them; `isVisible`: whether the person sees that tab. */
  renderChat: (isVisible: boolean) => ReactNode;
  thread: ThreadDetail;
  /** The hub says the thread is not there any more; `thread` is what was read before. */
  gone: boolean;
  refresh: () => void;
  /** Where the heading of the conversation in the tab `tabKey` goes; null where it keeps its own. */
  chatSlot: (tabKey: string) => Omit<ThreadHeaderSlot, 'active' | 'compact'> | null;
}

/** What the tabs inside a thread are told of it. */
export const ThreadContext = createContext<ThreadContextValue | null>(null);
