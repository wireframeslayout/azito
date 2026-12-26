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

/** A device remembers, for each conversation, the last ending it has taken into account (`''`: none yet). */
export type SeenEndings = Record<number, string>;

/**
 * The ending a listing shows for a conversation: the message that is over, or the conversation having been stopped for
 * good. Null while something goes on or cannot be told, which is not an ending and does not change what has been seen.
 */
function endingOf(session: ChatSession): string | null {
  if (session.problem !== null) return `${session.lastTurnId}:problem`;
  if (session.activity !== 'idle' || session.lastTurnEndedAt === null) return null;
  return `${session.lastTurnId}`;
}

export interface FinishedChat {
  session: ChatSession;
  failed: boolean;
  finishedAt: number;
}

/** This device's clock and, for the same moment, the hub's (null if the answer did not say). */
export interface Clocks {
  device: number;
  hub: number | null;
}

/**
 * A time of the hub's on this device's clock: as long ago as it is on the hub's. The two need not agree (a hub in WSL2 is
 * hours behind after its machine slept). Never in the future; without the hub's time it is taken as now.
 */
const onDevice = (hubTime: number, { device, hub }: Clocks): number => (hub === null ? device : device - Math.max(0, hub - hubTime));

/** The hub's times are UTC, written `YYYY-MM-DD HH:MM:SS`. */
const timeOf = (value: string): number => Date.parse(`${value.replace(' ', 'T')}Z`);

/**
 * The endings a listing has that this device has not taken into account, and what it has seen from now on. Told apart by
 * the message's ID, so that an answer that came and went between two listings is counted, and a connection that was lost
 * and came back is not. `seen` null: the device's first listing, where everything already over is old news.
 * A stopped answer, and a conversation its CLI window shows, make no row.
 */
export function chatEndings(seen: SeenEndings | null, sessions: ChatSession[], clocks: Clocks): { finished: FinishedChat[]; seen: SeenEndings } {
  const next: SeenEndings = {};
  const finished: FinishedChat[] = [];
  for (const session of sessions) {
    const ending = endingOf(session);
    const before = seen?.[session.id];
    next[session.id] = ending ?? before ?? '';
    if (seen === null || ending === null || ending === before || isShownByItsWindow(session)) continue;
    const stopped = session.problem !== null;
    if (!stopped && session.lastTurn !== 'completed' && session.lastTurn !== 'failed') continue;
    finished.push({ session, failed: markOf(session) === 'error', finishedAt: stopped ? clocks.device : onDevice(timeOf(session.lastTurnEndedAt!), clocks) });
  }
  return { finished, seen: next };
}

/**
 * Whether a kept finished row of a conversation still holds against a listing: the conversation is listed, is not shown by
 * a window, and no newer message has been taken since.
 */
export function chatRowHolds(sessions: ChatSession[]): (sessionId: number, turnId: number | null) => boolean {
  const listed = new Map(sessions.map((session) => [session.id, session]));
  return (sessionId, turnId) => {
    const session = listed.get(sessionId);
    return session !== undefined && !isShownByItsWindow(session) && session.lastTurnId === turnId;
  };
}
