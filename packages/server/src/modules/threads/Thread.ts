/** A row of `tasks` used as a thread: no project for a cross-project thread, a project otherwise. */
export interface Thread {
  id: number;
  title: string;
  projectId: number | null;
  parentId: number | null;
  mainSessionId: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface NewThread {
  title: string;
  projectId: number | null;
  parentId?: number | null;
}

/**
 * Which threads to list. For both fields `undefined` means no condition, `null` means `IS NULL`, and a number means equality:
 * `projectId: null` lists only cross-project threads (`project_id IS NULL`), while `projectId: undefined` lists every project's
 * threads as well; `parentId: null` lists only threads with no parent (`parent_id IS NULL`), while `parentId: undefined` lists
 * children too.
 */
export interface ThreadFilter {
  projectId?: number | null;
  parentId?: number | null;
}

export type ThreadErrorCode =
  | 'parent_not_found'
  | 'too_deep'
  | 'project_required'
  | 'project_not_found'
  | 'thread_not_found'
  | 'session_not_found'
  | 'session_not_in_thread';

export class ThreadError extends Error {
  readonly code: ThreadErrorCode;

  constructor(code: ThreadErrorCode, message: string) {
    super(message);
    this.name = 'ThreadError';
    this.code = code;
  }
}
