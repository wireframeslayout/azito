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
  /** The task's worktree is on a server that is not registered: the person may delete the task without it. */
  | { kind: 'worktree_unverifiable'; message: string }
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
  const { code, conversations } = (body ?? {}) as { code?: unknown; conversations?: ActiveConversation[] };
  if (code === 'conversations_active' && conversations) return { kind: 'conversations_active', conversations };
  if (code === 'worktree_unverifiable') return { kind: 'worktree_unverifiable', message: errorMessageOf(body) ?? `HTTP ${status}` };
  if (code === 'conversations_left') return { kind: 'conversations_left', message: errorMessageOf(body) ?? `HTTP ${status}` };
  return { kind: 'error', message: errorMessageOf(body) ?? `HTTP ${status}` };
}
