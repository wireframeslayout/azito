import { useContext, type ReactNode } from 'react';
import ConversationPlace from './ConversationPlace';
import { ThreadContext } from './threadChatContext';

/** A conversation in a tab of its own inside a thread: its heading goes to the row of tabs of its pane, as the others' do. */
export default function ThreadChatPlace({ tabKey, isVisible, children }: {
  tabKey: string;
  isVisible: boolean;
  /** `threadTitle` is set where the heading is in the row. */
  children: (threadTitle: string | undefined) => ReactNode;
}) {
  const context = useContext(ThreadContext);
  // A tab of the screen: nothing of a thread is around it.
  if (!context) return children(undefined);
  const slot = context.chatSlot(tabKey);
  return (
    <ConversationPlace className="thread-view" slot={slot && { ...slot, active: isVisible }}>
      {children(slot ? context.thread.title : undefined)}
    </ConversationPlace>
  );
}
