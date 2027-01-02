import type { Ref } from 'react';
import type { PaneNode } from '../../hooks/paneLayoutTree';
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
  /** Whether tabs may be added: each row of tabs then has "+". */
  canAdd: boolean;
  /** Where the buttons of the conversation go, in the row of the conversations' tab; null where another row has them. */
  buttonsRef: Ref<HTMLSpanElement> | null;
  /** The name of the conversation on screen, where it is not the thread's: said by the conversations' tab. */
  conversationName: string | null;
}

/** The tabs under a thread's header. */
export default function ThreadPanes({ tabs, isVisible, canAdd, buttonsRef, conversationName, ...context }: ThreadPanesProps) {
  const narrow = useIsMobile();
  const conversationsKey = `conversations:${context.thread.id}`;
  const plus = (paneId: string, isNarrow: boolean) => canAdd && (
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
  const rowEnd = (pane: PaneNode, isNarrow: boolean) => {
    const buttons = buttonsRef && pane.tabIds.includes(conversationsKey) && <span ref={buttonsRef} className="thread-row-buttons" />;
    // A narrow screen has "+" at the very end; elsewhere it follows the tabs.
    return narrow ? <>{buttons}{plus(pane.id, isNarrow)}</> : buttons;
  };
  const named = conversationName === null ? tabs : {
    ...tabs,
    items: tabs.items.map((item) => (item.key === conversationsKey ? { ...item, tooltip: `${item.title} · ${conversationName}` } : item)),
  };
  return (
    <ThreadContext.Provider value={context}>
      <TabPanes tabs={named} nested={{ scope: threadTabScope(context.thread.id), isVisible }} afterTabs={narrow ? undefined : plus} rowEnd={rowEnd} />
    </ThreadContext.Provider>
  );
}
