import type { ThreadMarks } from '@azito/contract';

export type ActionMark = ThreadMarks['actions'][number];
export type SubthreadMark = ThreadMarks['subthreads'][number];

interface Worded {
  /** Names the button among those of its row. */
  key: 'confirm' | 'todo' | 'subthread';
  icon: 'question' | 'tasks' | 'check';
  /** Of `chat:marks`. */
  labelKey: string;
  values: { count: number; left?: number };
  /** Nothing of it waits: answered, done, withdrawn or put away. */
  over: boolean;
}

export type MarkButton = Worded & (
  | { key: 'confirm' | 'todo'; target: ActionMark }
  | { key: 'subthread'; threads: SubthreadMark[] }
);

function actionButton(kind: ActionMark['kind'], marks: ActionMark[]): MarkButton {
  const open = marks.filter((mark) => mark.state === 'open');
  const count = marks.length;
  const over = open.length === 0;
  const state = !over ? (open.length < count ? 'part' : 'asked')
    : marks.every((mark) => mark.state === 'withdrawn') ? 'withdrawn' : 'done';
  // Japanese has one plural form only, and says "a" confirmation without a number: one and several are keys of their own.
  const several = count > 1 && state !== 'part' ? 'Many' : '';
  return {
    key: kind,
    icon: over ? 'check' : kind === 'confirm' ? 'question' : 'tasks',
    labelKey: `marks.${kind}.${state}${several}`,
    values: { count, left: open.length },
    over,
    // The first that still waits; with none, the first made.
    target: open[0] ?? marks[0],
  };
}

function subthreadButton(threads: SubthreadMark[]): MarkButton {
  const over = threads.every((mark) => mark.archived);
  return {
    key: 'subthread',
    icon: over ? 'check' : 'tasks',
    labelKey: over ? 'marks.subthread.archived' : 'marks.subthread.made',
    values: { count: threads.length },
    over,
    threads,
  };
}

/** The buttons of one row, one for each kind that is there, in the order of the prototype. */
export function markButtons(actions: readonly ActionMark[], subthreads: SubthreadMark[]): MarkButton[] {
  const asked = (['confirm', 'todo'] as const).flatMap((kind) => {
    const marks = actions.filter((mark) => mark.kind === kind);
    return marks.length > 0 ? [actionButton(kind, marks)] : [];
  });
  return subthreads.length > 0 ? [subthreadButton(subthreads), ...asked] : asked;
}
