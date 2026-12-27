import { describe, expect, it } from 'vitest';
import type { TranscriptEntry } from './transcriptTypes';
import type { RecordedEntry } from './useTranscriptFeed';
import {
  ECHO_QUIET_MS,
  acceptEcho,
  markEchoUnknown,
  newEcho,
  nextEchoQuietAt,
  normalizeEchoText,
  quietEchoes,
  reconcileEchoes,
  refuseEcho,
  type EchoState,
  type WindowEcho,
} from './windowEcho';

const user = (uuid: string, text: string, timestamp: string | null = '2026-08-10T09:00:00.000Z'): TranscriptEntry => ({
  uuid, type: 'user', timestamp, blocks: [{ kind: 'text', text }],
});
const assistant = (uuid: string, text: string, timestamp = '2026-08-10T09:00:01.000Z'): TranscriptEntry => ({
  uuid, type: 'assistant', timestamp, blocks: [{ kind: 'text', text }],
});
const recorded = (entry: TranscriptEntry, batchStart: number, seq = 1): RecordedEntry => ({ key: `${seq}:0`, batchStart, entry });
const echo = (localId: string, text: string, afterOffset: number | null, startedAt = 1_000): WindowEcho =>
  ({ ...newEcho(localId, text, afterOffset, startedAt) });
const withState = (item: WindowEcho, state: EchoState): WindowEcho => ({ ...item, state });

describe('normalizeEchoText', () => {
  it('turns CRLF and CR into LF and trims the ends', () => {
    expect(normalizeEchoText('  a\r\nb\rc  ')).toBe('a\nb\nc');
  });
});

describe('echo state', () => {
  it('is accepted once and marked, and refused is removed', () => {
    const sent = acceptEcho([echo('a', 'hello', 100)], 'a', 2_000);
    expect(sent[0]).toMatchObject({ state: 'sent', sentAt: 2_000 });
    expect(acceptEcho(sent, 'a', 3_000)).toEqual(sent);
    const unknown = markEchoUnknown([echo('a', 'hello', 100)], 'a');
    expect(unknown[0]).toMatchObject({ state: 'unknown', quiet: false });
    expect(refuseEcho([echo('a', 'hello', 100), echo('b', 'next', 100)], 'a').map((item) => item.localId)).toEqual(['b']);
  });
});

describe('matching the record', () => {
  it('accepts a read starting at the send position itself (batchStart >= afterOffset), not only after it', () => {
    const echoAt = echo('a', 'hello', 100);
    expect(reconcileEchoes([echoAt], new Set(), [recorded(user('u1', 'hello'), 100)], 2_000).echoes).toEqual([]);
    expect(reconcileEchoes([echoAt], new Set(), [recorded(user('u1', 'hello'), 99)], 2_000).echoes).toHaveLength(1);
  });

  it('does not match the same text that was recorded before the send position', () => {
    const echoAt = echo('a', 'yes', 100);
    const before = recorded(user('old', 'yes'), 50);
    const result = reconcileEchoes([echoAt], new Set(), [before], 2_000);
    expect(result.echoes).toEqual([echoAt]);
    expect(result.handled.has('1:0')).toBe(true);
  });

  it('matches two sends of the same text to two recorded entries, oldest echo first, one for one', () => {
    const first = echo('a', 'again', 100, 1_000);
    const second = echo('b', 'again', 100, 1_100);
    const one = reconcileEchoes([first, second], new Set(), [recorded(user('u1', 'again'), 100, 1)], 2_000);
    expect(one.echoes.map((item) => item.localId)).toEqual(['b']);
    const both = reconcileEchoes(one.echoes, one.handled, [recorded(user('u2', 'again'), 120, 2)], 2_000);
    expect(both.echoes).toEqual([]);
    expect(both.handled.size).toBe(2);
  });

  it('matches the normalized text (CRLF and surrounding whitespace)', () => {
    const echoAt = echo('a', '  a\r\nb  ', 100);
    expect(reconcileEchoes([echoAt], new Set(), [recorded(user('u1', 'a\nb'), 100)], 2_000).echoes).toEqual([]);
  });

  it('replaces an unknown echo when the record later has it, without leaving a duplicate', () => {
    const unknown = withState(echo('a', 'maybe', 100), 'unknown');
    expect(reconcileEchoes([unknown], new Set(), [recorded(user('u1', 'maybe'), 100)], 2_000).echoes).toEqual([]);
  });

  it('does not match a non-user entry or an entry already handled', () => {
    const echoAt = echo('a', 'hello', 100);
    expect(reconcileEchoes([echoAt], new Set(), [recorded(assistant('m1', 'hello'), 100)], 2_000).echoes).toEqual([echoAt]);
    const handled = new Set(['1:0']);
    expect(reconcileEchoes([echoAt], handled, [recorded(user('u1', 'hello'), 100)], 2_000).echoes).toEqual([echoAt]);
  });

  it('matches by time when the conversation was not known at send time', () => {
    const sentAt = Date.parse('2026-08-10T09:00:00.000Z');
    const at = echo('a', 'hello', null, sentAt);
    expect(reconcileEchoes([at], new Set(), [recorded(user('old', 'hello', '2026-08-10T08:59:59.000Z'), 0)], sentAt + 1_000).echoes).toEqual([at]);
    expect(reconcileEchoes([at], new Set(), [recorded(user('new', 'hello', new Date(sentAt).toISOString()), 0)], sentAt + 1_000).echoes).toEqual([]);
    expect(reconcileEchoes([at], new Set(), [recorded(user('none', 'hello', null), 0)], sentAt + 1_000).echoes).toEqual([at]);
  });
});

describe('quieting an accepted echo the record never gets', () => {
  it('keeps it unchanged until 30 seconds after acceptance, then hides only the sending mark', () => {
    const accepted = acceptEcho([echo('a', '/model', 100)], 'a', 2_000);
    expect(nextEchoQuietAt(accepted)).toBe(2_000 + ECHO_QUIET_MS);
    const before = quietEchoes(accepted, 2_000 + ECHO_QUIET_MS - 1);
    expect(before).toBe(accepted);
    const quiet = quietEchoes(accepted, 2_000 + ECHO_QUIET_MS);
    expect(quiet[0].quiet).toBe(true);
    expect(nextEchoQuietAt(quiet)).toBeNull();
  });

  it('removes a quiet echo when the next user message is recorded after it, not from an older one', () => {
    const quiet = [{ ...acceptEcho([echo('a', '/model', 100)], 'a', 2_000)[0], quiet: true }];
    const older = reconcileEchoes(quiet, new Set(), [recorded(user('old', 'older', null), 50)], 4_000);
    expect(older.echoes).toEqual(quiet);
    const next = reconcileEchoes(quiet, new Set(), [recorded(user('u2', 'next', null), 120)], 4_000);
    expect(next.echoes).toEqual([]);
  });

  it('does not quiet an unknown or still-sending echo', () => {
    const items = [markEchoUnknown([echo('a', 'x', 100)], 'a')[0], echo('b', 'y', 100)];
    expect(quietEchoes(items, 1_000_000)).toBe(items);
    expect(nextEchoQuietAt(items)).toBeNull();
  });
});
