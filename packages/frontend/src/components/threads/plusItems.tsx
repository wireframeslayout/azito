import { randomUuid } from '../../lib/uuid';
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
  {
    key: 'files',
    labelKey: 'threadFiles.folder',
    icon: 'folder-open',
    run: ({ thread, open, place }) => open('files', { id: randomUuid(), threadId: thread.id, source: 'folder' }, null, place),
  },
  {
    key: 'storage',
    labelKey: 'threadFiles.storage',
    icon: 'storage',
    run: ({ thread, open, place }) => open('files', { id: randomUuid(), threadId: thread.id, source: 'storage' }, null, place),
  },
  {
    key: 'git',
    labelKey: 'threadGit.git',
    icon: 'git-commit',
    run: ({ thread, open, place }) => open('git', { threadId: thread.id }, null, place),
  },
  {
    key: 'diff',
    labelKey: 'threadGit.diff',
    icon: 'kanban',
    run: ({ thread, open, place }) => open('diff', { threadId: thread.id }, null, place),
  },
];
