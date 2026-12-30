import { describe, expect, it } from 'vitest';
import type { Outgoing } from '../../lib/chatOutbox';
import type { TranscriptEntry } from '../transcript/transcriptTypes';
import { headTurn, heldOf, isRecorded, pendingMessages } from './pendingMessages';
import type { SessionDetail } from './sessionTypes';

type Turn = SessionDetail['turns'][number];

const turn = (id: number, text: string, state: Turn['state'] = 'running', kind: Turn['kind'] = 'typed') => ({ id, commandId: `c${id}`, text, state, kind, createdAt: '2026-01-01 10:00:00' }) as Turn & { text: string };
const user = (uuid: string, text: string, timestamp = '2026-01-01T10:00:01Z'): TranscriptEntry => ({ uuid, type: 'user', timestamp, blocks: [{ kind: 'text', text }] });
const NOW = Date.parse('2026-01-01T10:00:03Z');
const out = (id: string, text: string, patch: Partial<Outgoing> = {}): Outgoing =>
  ({ id, text, at: '2026-01-01T10:00:02Z', attempts: 0, postedAt: null, accepted: false, error: null, sending: false, ...patch });
const shown = (entries: TranscriptEntry[]) => entries.map((entry) => entry.blocks.map((block) => (block.kind === 'text' ? block.text : '')).join(''));

describe('a message the record does not have yet', () => {
  it('is the one being answered, shown until the record has it', () => {
    const turns = [turn(1, 'first')];
    expect(shown(pendingMessages([], [heldOf(turns[0])], turns, [], NOW).entries)).toEqual(['first']);
    expect(pendingMessages([user('c1', 'first')], [heldOf(turns[0])], turns, [], NOW).entries).toEqual([]);
  });

  it('is not taken for another message of the same words, however close', () => {
    const held = heldOf(turn(2, 'yes'));
    expect(isRecorded([user('c1', 'yes', '2026-01-01T10:00:00Z')], held)).toBe(false);
    expect(isRecorded([user('c2', 'yes')], held)).toBe(true);
    expect(shown(pendingMessages([user('c1', 'yes')], [held], [turn(2, 'yes')], [], NOW).entries)).toEqual(['yes']);
  });

  it('is shown as sent from the moment it is written, as the next message when nothing is ahead of it', () => {
    const pending = pendingMessages([], [], [], [out('o1', 'hello')], NOW);
    expect(shown(pending.entries)).toEqual(['hello']);
    expect(pending.queued).toEqual([]);
    expect(pending.sending).toBe(true);
    expect(pending.sendingEntryId).toBe('o1');
  });

  it('is no longer marked as sending once the hub has accepted it, until the record has it', () => {
    const pending = pendingMessages([], [], [], [out('o1', 'hello', { accepted: true })], NOW);
    expect(shown(pending.entries)).toEqual(['hello']);
    expect(pending.sending).toBe(false);
    expect(pending.sendingEntryId).toBeNull();
  });

  it('waits behind the one being answered, in the order written', () => {
    const turns = [turn(1, 'first'), turn(2, 'second', 'accepted')];
    const pending = pendingMessages([], [heldOf(turns[0])], turns, [out('c3', 'third', { accepted: true }), out('o4', 'fourth')], NOW);
    expect(shown(pending.entries)).toEqual(['first']);
    expect(pending.queued.map((message) => [message.text, message.state, message.commandId])).toEqual([['second', 'waiting', 'c2'], ['third', 'waiting', undefined], ['fourth', 'sending', undefined]]);
  });

  it('is not shown twice once the hub lists it', () => {
    const turns = [turn(1, 'first')];
    const pending = pendingMessages([], [heldOf(turns[0])], turns, [out('c1', 'first', { accepted: true })], NOW);
    expect(shown(pending.entries)).toEqual(['first']);
    expect(pending.queued).toEqual([]);
    expect(pending.sending).toBe(false);
  });

  it('is offered to be sent again when whether it arrived is not known, and those behind it wait', () => {
    const pending = pendingMessages([], [], [], [out('a', 'one', { attempts: 1, error: 'lost' }), out('b', 'two')], NOW);
    expect(pending.entries).toEqual([]);
    expect(pending.queued).toEqual([
      { key: 'a', id: 'a', text: 'one', state: 'unconfirmed', error: 'lost' },
      { key: 'b', text: 'two', state: 'waiting' },
    ]);
    expect(pending.sending).toBe(false);
  });

  it.each(['notice', 'answer'] as const)('skips a turn of the kind %s: it is not a message of the person', (kind) => {
    const notice = turn(1, 'a message from another chat', 'running', kind);
    expect(headTurn([notice])).toBeNull();
    expect(headTurn([notice, turn(2, 'typed behind it')])?.text).toBe('typed behind it');
    const turns = [notice, turn(2, 'first typed'), turn(3, 'second typed', 'accepted')];
    const pending = pendingMessages([], [heldOf(turns[1])], turns, [], NOW);
    expect(shown(pending.entries)).toEqual(['first typed']);
    expect(pending.queued.map((message) => message.text)).toEqual(['second typed']);
  });

  it('is not said to be on its way for ever when nothing here is sending it', () => {
    const late = NOW + 120_000;
    expect(pendingMessages([], [], [], [out('a', 'one', { attempts: 1, postedAt: NOW })], late).queued[0].state).toBe('unconfirmed');
    expect(pendingMessages([], [], [], [out('a', 'one', { attempts: 1, postedAt: NOW, sending: true })], late).queued).toEqual([]);
  });
});
