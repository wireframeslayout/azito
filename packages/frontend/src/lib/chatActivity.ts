// What a headless conversation says about itself in the lists that show windows: the tabs, the active windows and the
// objects. A conversation that is open in the CLI is shown by its window, not by itself.
import { markOf, type Mark } from '../components/chat/SessionMark';
import type { ChatSession } from '../components/chat/sessionTypes';

export type ChatMark = Mark;

/** The window it is open in stands for it: a second row would say the same thing twice. */
export const isShownByItsWindow = (session: Pick<ChatSession, 'owner' | 'windowId'>): boolean =>
  session.owner === 'cli' && session.windowId !== null;

/** Nothing goes on until the person does something, or looks. */
export const needsPerson = (mark: ChatMark): boolean =>
  mark === 'waiting' || mark === 'needs_resolution' || mark === 'unreachable' || mark === 'error';

/** The agent is at work, in an answer or behind one. */
export const isWorking = (mark: ChatMark): boolean => mark === 'running' || mark === 'background';

/** The conversations of the active list: something goes on in them, or waits for the person. */
export const activeChats = (sessions: ChatSession[]): ChatSession[] =>
  sessions.filter((session) => !isShownByItsWindow(session) && session.activity !== 'idle');

export interface FinishedChat {
  session: ChatSession;
  failed: boolean;
}

/**
 * What changed between two listings, as the active list takes it: the conversations whose turn has just ended (with a
 * failure or not), and the ones whose finished row no longer holds (at work again, open in the CLI, or gone).
 * An interrupted turn ends without a row, as with a window.
 */
export function chatTransitions(previous: ChatSession[], next: ChatSession[]): { finished: FinishedChat[]; outdated: number[] } {
  const before = new Map(previous.map((session) => [session.id, session]));
  const finished: FinishedChat[] = [];
  const outdated: number[] = [];
  for (const session of next) {
    const was = before.get(session.id);
    before.delete(session.id);
    if (isShownByItsWindow(session) || session.activity !== 'idle') {
      outdated.push(session.id);
      continue;
    }
    if (!was) continue;
    const stopped = session.problem !== null && was.problem === null;
    const ended = was.activity !== 'idle' && (session.lastTurn === 'completed' || session.lastTurn === 'failed');
    if (stopped || ended) finished.push({ session, failed: markOf(session) === 'error' });
  }
  // Archived (or removed): no longer listed.
  outdated.push(...before.keys());
  return { finished, outdated };
}
