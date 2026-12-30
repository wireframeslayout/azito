import { createContext } from 'react';
import type { Loaded } from '../../../hooks/useLoaded';
import type { OpenPlace, OpenTab, TabData, TabKindName } from '../../frame/next/tabs/tabTypes';
import type { ThreadDetail } from '../threadTypes';

/** What the activity of a thread asks of the thread around it. */
export interface ActivityHost {
  threadId: number;
  detail: Loaded<ThreadDetail>;
  /** The thread's own tabs. */
  open: OpenTab<OpenPlace>;
  canOpen: (place: OpenPlace) => boolean;
  /** The element id of the content of the thread's tab that `open` makes of this. */
  panelId: <K extends TabKindName>(kind: K, data: TabData[K]) => string;
  selectConversation: (sessionId: number) => void;
}

/** For the pinned tab, which is drawn inside the thread. */
export const ThreadActivityContext = createContext<ActivityHost | null>(null);
