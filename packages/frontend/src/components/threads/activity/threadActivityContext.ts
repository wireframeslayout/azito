import { createContext } from 'react';
import type { Loaded } from '../../../hooks/useLoaded';
import type { OpenPlace, OpenTab } from '../../frame/next/tabs/tabTypes';
import type { ThreadDetail } from '../threadTypes';

/** What the activity of a thread asks of the thread around it. */
export interface ActivityHost {
  threadId: number;
  detail: Loaded<ThreadDetail>;
  /** The thread's own tabs. */
  open: OpenTab<OpenPlace>;
  canOpen: (place: OpenPlace) => boolean;
  selectConversation: (sessionId: number) => void;
}

/** For the pinned tab, which is drawn inside the thread. */
export const ThreadActivityContext = createContext<ActivityHost | null>(null);
