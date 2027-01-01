import type { ProjectLeftBehindView, UnclosedWindowView, UnendedConversationView } from '@azito/contract';

/** Why a project is not deleted: something of it has not stopped. */
export interface ProjectDeletionRefusal {
  error: string;
  code: 'start_not_stopped' | 'steps_still_running' | 'conversations_still_running' | 'conversations_unreachable';
  conversations: UnendedConversationView[];
  /** With `start_not_stopped`. */
  windows?: UnclosedWindowView[];
}

export type ProjectClosing = { reopen: () => void } & (
  | { refused: ProjectDeletionRefusal }
  | { refused: null; leftBehind: ProjectLeftBehindView | null }
);

export interface ProjectClosingOptions {
  /** The person agreed to delete the project with conversations on a server that cannot be reached still running. */
  evenIfUnreachable: boolean;
}
