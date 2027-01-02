import { useRef, type HTMLAttributes, type ReactNode } from 'react';
import { useContainerSize } from '../frame/next/tabs/useContainerSize';
import { ThreadHeaderSlotContext, type ThreadHeaderSlot } from './threadHeaderSlot';

/** Narrower than this, the buttons beside a row of tabs would leave the tabs too little. */
const COMPACT_PX = 480;

interface ConversationPlaceProps extends Omit<HTMLAttributes<HTMLDivElement>, 'slot'> {
  /** Where the conversation's heading goes; null where it keeps its own. */
  slot: Omit<ThreadHeaderSlot, 'compact'> | null;
  children: ReactNode;
}

/** One conversation's place. It is as wide as its pane, whatever is put beside the row of tabs: what is measured stays. */
export default function ConversationPlace({ slot, children, ...div }: ConversationPlaceProps) {
  const ref = useRef<HTMLDivElement>(null);
  const size = useContainerSize(ref);
  return (
    <div {...div} ref={ref}>
      <ThreadHeaderSlotContext.Provider value={slot && { ...slot, compact: size !== null && size.width < COMPACT_PX }}>
        {children}
      </ThreadHeaderSlotContext.Provider>
    </div>
  );
}
