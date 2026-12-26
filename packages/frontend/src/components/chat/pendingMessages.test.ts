import { describe, expect, it } from 'vitest';
import type { Outgoing } from '../../lib/chatOutbox';
import type { TranscriptEntry } from '../transcript/transcriptTypes';
import { heldOf, isRecorded, pendingMessages } from './pendingMessages';
import type { SessionDetail } from './sessionTypes';

type Turn = SessionDetail['turns'][number];

const turn = (id: number, text: string, state: Turn['state'] = 'running') => ({ id, commandId: `c${id}`, text, state, createdAt: '2026-01-01 10:00:00' }) as Turn & { text: string };
const user = (uuid: string, text: string, timestamp = '2026-01-01T10:00:01Z'): TranscriptEntry => ({ uuid, type: 'user', timestamp, blocks: [{ kind: 'text', text }] });
const out = (key: string, text: string, commandId: string | null = null): Outgoing => ({ key, text, commandId, at: '2026-01-01T10:00:02Z' });
const shown = (entries: TranscriptEntry[]) => entries.map((entry) => entry.blocks.map((block) => (block.kind === 'text' ? block.text : '')).join(''));

describe('a message the record does not have yet', () => {
  it('is the one being answered, shown until the record has it', () => {
    const turns = [turn(1, 'first')];
    expect(shown(pendingMessages([], [heldOf(turns[0])], turns, []).entries)).toEqual(['first']);
    expect(pendingMessages([user('c1', 'first')], [heldOf(turns[0])], turns, []).entries).toEqual([]);
  });

  it('is not taken for another message of the same words, however close', () => {
    const held = heldOf(turn(2, 'yes'));
    expect(isRecorded([user('c1', 'yes', '2026-01-01T10:00:00Z')], held)).toBe(false);
    expect(isRecorded([user('c2', 'yes')], held)).toBe(true);
    expect(shown(pendingMessages([user('c1', 'yes')], [held], [turn(2, 'yes')], []).entries)).toEqual(['yes']);
  });

  it('is shown as sent from the moment it is written, as the next message when nothing is ahead of it', () => {
    const pending = pendingMessages([], [], [], [out('o1', 'hello')]);
    expect(shown(pending.entries)).toEqual(['hello']);
    expect(pending.queued).toEqual([]);
    expect(pending.sending).toBe(true);
  });

  it('waits behind the one being answered, in the order written', () => {
    const turns = [turn(1, 'first'), turn(2, 'second', 'accepted')];
    const pending = pendingMessages([], [heldOf(turns[0])], turns, [out('o3', 'third', 'c3'), out('o4', 'fourth')]);
    expect(shown(pending.entries)).toEqual(['first']);
    expect(pending.queued.map((message) => [message.text, message.sending])).toEqual([['second', false], ['third', false], ['fourth', true]]);
  });

  it('is not shown twice once the hub lists it', () => {
    const turns = [turn(1, 'first')];
    const pending = pendingMessages([], [heldOf(turns[0])], turns, [out('o1', 'first', 'c1')]);
    expect(shown(pending.entries)).toEqual(['first']);
    expect(pending.queued).toEqual([]);
    expect(pending.sending).toBe(false);
  });
});
