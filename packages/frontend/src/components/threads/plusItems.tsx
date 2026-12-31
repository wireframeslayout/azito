import type { ComponentType } from 'react';
import BrowserPicker from '../frame/next/browser/BrowserPicker';
import NewTerminal from '../frame/next/terminal/NewTerminal';
import { randomUuid } from '../../lib/uuid';
import type { OpenPlace, OpenTab } from '../frame/next/tabs/tabTypes';
import type { IconName } from '../ui/Icon';
import type { ThreadDetail } from './threadTypes';
import WorkflowStartDialog from './workflow/WorkflowStartDialog';

export interface PlusContext {
  thread: ThreadDetail;
  open: OpenTab<OpenPlace>;
  place: OpenPlace;
}

export interface PlusPickerProps extends PlusContext {
  onClose(): void;
}

/** A row of the "+" menu of a thread. */
export type PlusItem = {
  key: string;
  /** In the `workspace` namespace. */
  labelKey: string;
  icon: IconName;
  /** It starts a run, which a thread held by a batch cannot. */
  startsRun?: boolean;
} & (
  /** Chosen: opens a tab. */
  | { run(context: PlusContext): void }
  /** Chosen: asks for what the tab needs first. */
  | { Picker: ComponentType<PlusPickerProps> }
);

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
  { key: 'workflow', labelKey: 'workflow.start.title', icon: 'play', startsRun: true, Picker: WorkflowStartDialog },
  { key: 'terminal', labelKey: 'thread.terminal', icon: 'terminal', Picker: NewTerminal },
  { key: 'browser', labelKey: 'thread.browser', icon: 'browser', Picker: BrowserPicker },
];
