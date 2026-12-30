import type { OpenPlace, OpenTab } from '../frame/next/tabs/tabTypes';
import type { IconName } from '../ui/Icon';
import type { ThreadDetail } from './threadTypes';

/** A row of the "+" menu of a thread. */
export interface PlusItem {
  key: string;
  /** In the `workspace` namespace. */
  labelKey: string;
  icon: IconName;
  /** Chosen: opens a tab, or what asks for what it needs first. */
  run(context: { thread: ThreadDetail; open: OpenTab<OpenPlace>; place: OpenPlace }): void;
}

/** What a thread can open: a row added here is in the menu. */
export const PLUS_ITEMS: readonly PlusItem[] = [
  {
    key: 'subchat',
    labelKey: 'thread.subchat',
    icon: 'transcript',
    run: ({ thread, open, place }) => open('new-chat', { threadId: thread.id }, null, place),
  },
];
