import { expect, it } from 'vitest';
import { waitingTurns, withoutWaiting } from './waitingTurns';
import type { SessionDetail } from './sessionTypes';
import type { TranscriptEntry } from '../transcript/transcriptTypes';

const turn = (id: number, state: string, text: string, kind: SessionDetail['turns'][number]['kind'] = 'typed') => ({ id, state, text, kind, commandId: `c${id}` }) as SessionDetail['turns'][number];
const user = (uuid: string, text: string): TranscriptEntry => ({ uuid, type: 'user', timestamp: null, blocks: [{ kind: 'text', text }] });

it('treats every unfinished message behind the first as waiting, and shows it once, as waiting', () => {
  const waiting = waitingTurns([turn(1, 'completed', 'a'), turn(2, 'running', 'work'), turn(3, 'running', 'yes')]);
  expect(waiting.map((t) => t.id)).toEqual([3]);
  // An earlier message with the same words stays.
  const entries = [user('old', 'yes'), user('w', 'work'), user('c3', 'yes')];
  expect(withoutWaiting(entries, waiting).map((e) => e.uuid)).toEqual(['old', 'w']);
});

it.each(['notice', 'answer'] as const)('does not count a turn of the kind %s as a waiting message', (kind) => {
  const notice = turn(0, 'running', 'from another chat', kind);
  expect(waitingTurns([notice, turn(1, 'running', 'work')]).map((t) => t.id)).toEqual([]);
  expect(waitingTurns([notice, turn(1, 'running', 'work'), turn(2, 'accepted', 'next')]).map((t) => t.id)).toEqual([2]);
});
