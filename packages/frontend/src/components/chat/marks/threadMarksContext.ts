import { createContext } from 'react';
import type { ThreadMarks } from '@azito/contract';
import type { ListKind } from '../../actions/listModel';
import type { SessionRefusal } from '../sessionErrors';
import type { ActionMark } from './markModel';

export interface ThreadMarksValue {
  /** Null until read. */
  marks: ThreadMarks | null;
  error: SessionRefusal | null;
  retry: () => void;
  openAction: (list: ListKind, mark: ActionMark) => void;
  openThread: (threadId: number, title: string | null) => void;
}

/** What the thread around a conversation knows of what it made. Null outside a thread: no marks. */
export const ThreadMarksContext = createContext<ThreadMarksValue | null>(null);
