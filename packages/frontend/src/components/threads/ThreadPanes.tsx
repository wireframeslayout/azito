import type { Ref } from 'react';
import { useIsMobile } from '../../hooks/useIsMobile';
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
  /** Where the buttons of the conversation go on a narrow screen: before "+". */
  buttonsRef: Ref<HTMLSpanElement>;
}

/** The tabs under a thread's header. */
export default function ThreadPanes({ tabs, isVisible, canAdd, buttonsRef, ...context }: ThreadPanesProps) {
  const narrow = useIsMobile();
  const rowEnd = (paneId: string, isNarrow: boolean) => (
    <>
      {narrow && <span ref={buttonsRef} className="thread-row-buttons" />}
      {canAdd && (
        <PlusMenu
          items={PLUS_ITEMS}
          thread={context.thread}
          open={tabs.open}
          canOpen={tabs.canOpen}
          isNarrow={isNarrow}
          onPress={() => tabs.focusPane(paneId)}
          className="next-tab-action icon-btn"
        />
      )}
    </>
  );
  return (
    <ThreadContext.Provider value={context}>
      <TabPanes tabs={tabs} nested={{ scope: threadTabScope(context.thread.id), isVisible }} rowEnd={narrow || canAdd ? rowEnd : undefined} />
    </ThreadContext.Provider>
  );
}
