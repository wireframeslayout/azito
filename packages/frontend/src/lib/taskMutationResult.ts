import type { KeptWorktreeView, UnclosedWindowView } from '@azito/contract';
import { formatWindowId } from '@azito/shared';
import { errorMessageOf } from './apiResult';

/** A conversation that is at work in a task about to be archived. */
export interface ActiveConversation {
  number: number;
  title: string | null;
  running: ('responding' | 'background' | 'scheduled' | 'in_terminal')[];
}

export type TaskMutationFailure =
  | { kind: 'mux_driver_unavailable' }
  | { kind: 'conversations_active'; conversations: ActiveConversation[] }
  | { kind: 'conversations_left'; message: string }
  /** The task's worktree holds what would be lost, so the task is not deleted. */
  | { kind: 'worktree_kept'; worktree: KeptWorktreeView }
  /** The task's worktree is on a server that is not registered: the person may delete the task without it. */
  | { kind: 'worktree_unverifiable'; worktree: KeptWorktreeView }
  /** The window of a stopped start was not seen to close: nothing was deleted. */
  | { kind: 'start_not_stopped'; window: UnclosedWindowView }
  /** The deletion of an automation's thread waits for a working folder being cleared away. */
  | { kind: 'cleanup_running' }
  | { kind: 'error'; message: string };

/** One line per conversation: its number, name and what it is doing. */
export function conversationLines(conversations: ActiveConversation[], t: (key: string) => string): string {
  return conversations
    .map(({ number, title, running }) => `${formatWindowId(number)}${title ? ` ${title}` : ''} — ${running.map((what) => t(`tasks:actions.running.${what}`)).join(' / ')}`)
    .join('\n');
}

/**
 * Judges the answer to a task delete / archive request. `apiWithStatus` resolves for any HTTP status, so a
 * failed mutation must be recognised here: null means it succeeded. The hub answers 503 `mux_driver_unavailable`
 * when the task's window cannot be closed because its mux daemon is down — nothing was changed in that case.
 */
export function taskMutationFailure(status: number, body: unknown): TaskMutationFailure | null {
  if (status >= 200 && status < 300) return null;
  if (typeof body === 'object' && body !== null && (body as { error?: unknown }).error === 'mux_driver_unavailable') {
    return { kind: 'mux_driver_unavailable' };
  }
  const { code, conversations, worktree, window } = (body ?? {}) as {
    code?: unknown; conversations?: ActiveConversation[]; worktree?: KeptWorktreeView; window?: UnclosedWindowView;
  };
  if (code === 'start_not_stopped' && window) return { kind: 'start_not_stopped', window };
  if (code === 'conversations_active' && conversations) return { kind: 'conversations_active', conversations };
  if (code === 'worktree_has_changes' && worktree) return { kind: 'worktree_kept', worktree };
  if (code === 'worktree_unverifiable' && worktree) return { kind: 'worktree_unverifiable', worktree };
  if (code === 'worktree_cleanup_running') return { kind: 'cleanup_running' };
  if (code === 'conversations_left') return { kind: 'conversations_left', message: errorMessageOf(body) ?? `HTTP ${status}` };
  return { kind: 'error', message: errorMessageOf(body) ?? `HTTP ${status}` };
}
