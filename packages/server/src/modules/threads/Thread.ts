/** `chat`: made by the hub for a conversation. `thread`: made as a thread. */
export type ThreadOrigin = 'chat' | 'thread';

/** A row of `tasks` used as a thread: no project for a cross-project thread, a project otherwise. */
export interface Thread {
  id: number;
  title: string;
  projectId: number | null;
  parentId: number | null;
  mainSessionId: number | null;
  archivedAt: string | null;
  archivedWithParent: boolean;
  /** Null: made as a task. Otherwise the task list shows it only once it has a run. */
  origin: ThreadOrigin | null;
  createdAt: string;
  updatedAt: string;
}

export interface NewThread {
  title: string;
  projectId: number | null;
  parentId?: number | null;
  /** The title was written by someone outside: the thread is `untrusted`. */
  outside?: boolean;
  /** What the thread is about, where it comes with a text of its own. */
  description?: string | null;
  /** The issue it is made from, by its URL: what tells it from a thread that only refers to one. */
  issue?: { source: 'github' | 'gitlab'; url: string };
  /** The conversation that makes it, where one does. */
  createdBySessionId?: number;
}

/** Which threads to list. For both fields `undefined` means no condition, `null` means `IS NULL`, and a number means equality. */
export interface ThreadFilter {
  /** `undefined`: every thread, including cross-project ones; `null`: only cross-project threads (`project_id IS NULL`); number: that project. */
  projectId?: number | null;
  /** `undefined`: every thread, including children; `null`: only threads with no parent (`parent_id IS NULL`); number: children of that thread. */
  parentId?: number | null;
  /** `undefined`: archived and active threads; `true`: archived only; `false`: active only. */
  archived?: boolean;
}

export type ThreadErrorCode =
  | 'parent_not_found'
  | 'too_deep'
  | 'project_required'
  | 'project_not_found'
  | 'repository_not_registered'
  | 'thread_not_found'
  | 'session_not_found'
  | 'session_not_in_thread'
  | 'step_session_not_openable'
  | 'parent_archived'
  | 'thread_archived'
  | 'project_mismatch'
  | 'approval_conflict'
  | 'conversations_require_operator'
  | 'conversations_left'
  | 'steps_still_running'
  | 'project_closing'
  | 'thread_closing';

export class ThreadError extends Error {
  readonly code: ThreadErrorCode;

  constructor(code: ThreadErrorCode, message: string) {
    super(message);
    this.name = 'ThreadError';
    this.code = code;
  }
}
