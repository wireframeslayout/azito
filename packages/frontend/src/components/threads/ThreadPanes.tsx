import type { ReactNode } from 'react';
import TabPanes from '../frame/next/tabs/TabPanes';
import type { NextTabs } from '../frame/next/tabs/useNextTabs';
import { ThreadChatContext } from './threadChatContext';

interface ThreadPanesProps {
  threadId: number;
  tabs: NextTabs;
  /** Whether the thread's tab is seen. */
  isVisible: boolean;
  /** The content of the thread's conversations tab. */
  renderChat: (isVisible: boolean) => ReactNode;
}

/** The tabs under a thread's header. */
export default function ThreadPanes({ threadId, tabs, isVisible, renderChat }: ThreadPanesProps) {
  return (
    <ThreadChatContext.Provider value={renderChat}>
      <TabPanes tabs={tabs} nested={{ scope: `thread-${threadId}-`, isVisible }} />
    </ThreadChatContext.Provider>
  );
}
