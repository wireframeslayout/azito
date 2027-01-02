import { useRef, useState, type Ref } from 'react';
import type { PaneNode } from '../../hooks/paneLayoutTree';
import { useIsMobile } from '../../hooks/useIsMobile';
import TabPanes from '../frame/next/tabs/TabPanes';
import type { TabSet } from '../frame/next/tabs/useNextTabs';
import { threadTabScope } from './domIds';
import { PLUS_ITEMS } from './plusItems';
import PlusMenu from './PlusMenu';
import { ThreadContext, type ThreadContextValue } from './threadChatContext';
import type { ThreadHeaderSlot } from './threadHeaderSlot';

interface ThreadPanesProps extends Omit<ThreadContextValue, 'chatSlot'> {
  tabs: TabSet;
  /** Whether the thread's tab is seen. */
  isVisible: boolean;
  /** Whether tabs may be added: each row of tabs then has "+". */
  canAdd: boolean;
  /** Where the buttons of the conversation go, in the row of the conversations' tab; null where another row has them. */
  buttonsRef: Ref<HTMLSpanElement> | null;
  /** What says which conversation is on screen, by its number and by a name of its own: said by the conversations' tab. */
  conversationName: string | null;
  /** What the conversations in tabs of their own share with the others; null where they keep their headings. */
  chatTabSlot: Pick<ThreadHeaderSlot, 'press' | 'menu'> | null;
}

/** The places in the rows of tabs for the conversations in tabs of their own, by the tab's key. */
function useTabPlaces() {
  const [places, setPlaces] = useState<Record<string, HTMLElement | null>>({});
  const refs = useRef(new Map<string, (element: HTMLElement | null) => void>());
  const placeRef = (key: string) => {
    let ref = refs.current.get(key);
    if (!ref) {
      ref = (element) => setPlaces((now) => ({ ...now, [key]: element }));
      refs.current.set(key, ref);
    }
    return ref;
  };
  return { places, placeRef };
}

/** The tabs under a thread's header. */
export default function ThreadPanes({ tabs, isVisible, canAdd, buttonsRef, conversationName, chatTabSlot, ...context }: ThreadPanesProps) {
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
  const { places, placeRef } = useTabPlaces();
  const inRow = (key: string | null) => {
    const tab = tabs.items.find((item) => item.key === key)?.tab;
    return tab?.status === 'ok' && tab.kind === 'chat';
  };
  const rowEnd = (pane: PaneNode, isNarrow: boolean) => {
    const own = chatTabSlot && inRow(pane.activeTabId) && <span key={pane.activeTabId} ref={placeRef(pane.activeTabId!)} className="thread-row-buttons" />;
    const conversations = buttonsRef && pane.tabIds.includes(conversationsKey) && <span ref={buttonsRef} className="thread-row-buttons" />;
    const buttons = (own || conversations) && <>{conversations}{own}</>;
    // A narrow screen has "+" at the very end; elsewhere it follows the tabs.
    return narrow ? <>{buttons}{plus(pane.id, isNarrow)}</> : buttons;
  };
  const named = conversationName === null ? tabs : {
    ...tabs,
    items: tabs.items.map((item) => (item.key === conversationsKey ? { ...item, tooltip: `${item.title} · ${conversationName}` } : item)),
  };
  const chatSlot = (key: string) => chatTabSlot && { ...chatTabSlot, buttons: places[key] ?? null, setMenuItems: null };
  return (
    <ThreadContext.Provider value={{ ...context, chatSlot }}>
      <TabPanes tabs={named} nested={{ scope: threadTabScope(context.thread.id), isVisible }} afterTabs={narrow ? undefined : plus} rowEnd={rowEnd} />
    </ThreadContext.Provider>
  );
}
