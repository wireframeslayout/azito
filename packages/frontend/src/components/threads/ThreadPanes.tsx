import TabPanes from '../frame/next/tabs/TabPanes';
import type { TabSet } from '../frame/next/tabs/useNextTabs';
import { threadTabScope } from './domIds';
import { PLUS_ITEMS } from './plusItems';
import PlusMenu from './PlusMenu';
import { ThreadContext, type ThreadContextValue } from './threadChatContext';

interface ThreadPanesProps extends ThreadContextValue {
  tabs: TabSet;
  /** Whether the thread's tab is seen. */
  isVisible: boolean;
  /** Whether tabs may be added: each row of tabs then ends with "+". */
  canAdd: boolean;
}

/** The tabs under a thread's header. */
export default function ThreadPanes({ tabs, isVisible, canAdd, ...context }: ThreadPanesProps) {
  const rowEnd = (paneId: string, isNarrow: boolean) => (
    <PlusMenu
      items={PLUS_ITEMS}
      thread={context.thread}
      open={tabs.open}
      canOpen={tabs.canOpen}
      isNarrow={isNarrow}
      onPress={() => tabs.focusPane(paneId)}
      className="next-tab-action icon-btn"
    />
  );
  return (
    <ThreadContext.Provider value={context}>
      <TabPanes tabs={tabs} nested={{ scope: threadTabScope(context.thread.id), isVisible }} rowEnd={canAdd ? rowEnd : undefined} />
    </ThreadContext.Provider>
  );
}
