import { describe, expect, it } from 'vitest';
import type { TranscriptEntry } from './transcriptTypes';
import { transcriptEntryKey } from './transcriptEntryKey';
import type { RecordedEntry } from './useTranscriptFeed';
import {
  ECHO_CLOCK_SLACK_MS,
  ECHO_QUIET_MS,
  acceptEcho,
  addKnownToEcho,
  markEchoUnknown,
  nextEchoQuietAt,
  normalizeEchoText,
  queuedEcho,
  quietEchoes,
  reconcileEchoes,
  startEcho,
  withoutConversationEchoes,
  type EchoState,
  type WindowEcho,
} from './windowEcho';

const user = (uuid: string, text: string, timestamp: string | null = '2026-08-10T09:00:00.000Z'): TranscriptEntry => ({
  uuid, type: 'user', timestamp, blocks: [{ kind: 'text', text }],
});
const assistant = (uuid: string, text: string, timestamp = '2026-08-10T09:00:01.000Z'): TranscriptEntry => ({
  uuid, type: 'assistant', timestamp, blocks: [{ kind: 'text', text }],
});
const command = (uuid: string, commandName: string, timestamp = '2026-08-10T09:00:00.000Z'): TranscriptEntry =>
  ({ uuid, type: 'command', commandName, timestamp, blocks: [{ kind: 'text', text: commandName }] }) as unknown as TranscriptEntry;
const recorded = (entry: TranscriptEntry): RecordedEntry => ({ key: transcriptEntryKey(entry), entry });
const echo = (localId: string, text: string, knownBefore: ReadonlySet<string> | null, startedAt = 1_000): WindowEcho => {
  const started = startEcho([queuedEcho(localId, text, 500)], localId, knownBefore, startedAt)[0]!;
  expect(started.state).toBe('sending');
  return started;
};
const withState = (item: WindowEcho, state: EchoState): WindowEcho => ({ ...item, state });

describe('normalizeEchoText', () => {
  it('turns CRLF and CR into LF and trims the ends', () => {
    expect(normalizeEchoText('  a\r\nb\rc  ')).toBe('a\nb\nc');
  });
});

describe('echo state', () => {
  it('is accepted once and marked', () => {
    const sent = acceptEcho([echo('a', 'hello', new Set())], 'a', 2_000);
    expect(sent[0]).toMatchObject({ state: 'sent', sentAt: 2_000 });
    expect(acceptEcho(sent, 'a', 3_000)).toEqual(sent);
    const unknown = markEchoUnknown([echo('a', 'hello', new Set())], 'a');
    expect(unknown[0]).toMatchObject({ state: 'unknown', quiet: false });
  });

  it('adds the IDs learned while the message was being sent to what was known before it', () => {
    const items = [echo('a', 'hello', new Set(['uuid:known']))];
    const next = addKnownToEcho(items, 'a', new Set(['uuid:known', 'uuid:late']));
    expect((next[0] as WindowEcho).knownBefore).toEqual(new Set(['uuid:known', 'uuid:late']));
    expect(addKnownToEcho(items, 'a', new Set(['uuid:known']))).toBe(items);
    const byClock = [echo('a', 'hello', null)];
    const learned = addKnownToEcho(byClock, 'a', new Set(['uuid:late']));
    expect((learned[0] as WindowEcho).knownBefore).toEqual(new Set(['uuid:late']));
  });

  it('starts queued messages with the IDs known at that moment, and leaves queued ones out until then', () => {
    const queued = [queuedEcho('a', 'hello', 500)];
    expect(queued[0]).toMatchObject({ state: 'queued', knownBefore: null, startedAt: 500 });
    const started = startEcho(queued, 'a', new Set(['uuid:known']), 700);
    expect(started[0]).toMatchObject({ state: 'sending', knownBefore: new Set(['uuid:known']), startedAt: 700 });
    expect(addKnownToEcho(queued, 'a', new Set(['uuid:late']))).toBe(queued);
    expect(acceptEcho(queued, 'a', 2_000)).toEqual(queued);
    expect(markEchoUnknown(queued, 'a')).toEqual(queued);
  });

  it('keeps queued and sending messages on a conversation change, and drops sent and unknown ones', () => {
    const queued = queuedEcho('q', 'later', 500);
    const sending = echo('s', 'a', new Set(['uuid:old']));
    const items = [queued, sending, markEchoUnknown([echo('u', 'b', new Set())], 'u')[0]!];
    expect(withoutConversationEchoes(items)).toEqual([queued, { ...sending, knownBefore: null }]);
    expect(withoutConversationEchoes([queued])).toEqual([queued]);
  });
});

describe('matching the record', () => {
  it('matches a user message whose ID was not known before sending, even with the same text as an older one', () => {
    const echoAt = echo('a', 'hello', new Set(['uuid:old']));
    expect(reconcileEchoes([echoAt], new Set(), [recorded(user('u1', 'hello'))], 2_000).echoes).toEqual([]);
    const old = reconcileEchoes([echoAt], new Set(), [recorded(user('old', 'hello'))], 2_000);
    expect(old.echoes).toEqual([echoAt]);
    expect(old.handled.has('uuid:old')).toBe(true);
  });

  it('does not match the same text that was already known before sending (typed in the terminal earlier)', () => {
    const knownBefore = new Set([transcriptEntryKey(user('u1', 'hello'))]);
    const echoAt = echo('a', 'hello', knownBefore);
    const result = reconcileEchoes([echoAt], new Set(), [recorded(user('u1', 'hello'))], 2_000);
    expect(result.echoes).toEqual([echoAt]);
    expect(result.handled.has('uuid:u1')).toBe(true);
  });

  it('matches two sends of the same text to two recorded entries, oldest echo first, one for one', () => {
    const first = echo('a', 'again', new Set(), 1_000);
    const second = echo('b', 'again', new Set(), 1_100);
    const one = reconcileEchoes([first, second], new Set(), [recorded(user('u1', 'again'))], 2_000);
    expect(one.echoes.map((item) => item.localId)).toEqual(['b']);
    const both = reconcileEchoes(one.echoes, one.handled, [recorded(user('u2', 'again'))], 2_000);
    expect(both.echoes).toEqual([]);
    expect(both.handled.size).toBe(2);
  });

  it('matches the normalized text (CRLF and surrounding whitespace)', () => {
    const echoAt = echo('a', '  a\r\nb  ', new Set());
    expect(reconcileEchoes([echoAt], new Set(), [recorded(user('u1', 'a\nb'))], 2_000).echoes).toEqual([]);
  });

  it('matches a local command by its name, and not a command without one', () => {
    const echoAt = echo('a', '/model opus', new Set());
    expect(reconcileEchoes([echoAt], new Set(), [recorded(command('c1', '/model opus'))], 2_000).echoes).toEqual([]);
    const other = echo('b', '/model opus', new Set());
    expect(reconcileEchoes([other], new Set(), [recorded(command('c2', '/model'))], 2_000).echoes).toEqual([other]);
    const unnamed = [echo('a', '/model opus', new Set())];
    const entry = { uuid: 'c2', type: 'command', timestamp: '2026-08-10T09:00:00.000Z', blocks: [{ kind: 'text', text: '/model opus' }] } as unknown as TranscriptEntry;
    expect(reconcileEchoes(unnamed, new Set(), [recorded(entry)], 2_000).echoes).toEqual(unnamed);
  });

  it('replaces an unknown echo when the record later has it, without leaving a duplicate', () => {
    const unknown = withState(echo('a', 'maybe', new Set()), 'unknown');
    expect(reconcileEchoes([unknown], new Set(), [recorded(user('u1', 'maybe'))], 2_000).echoes).toEqual([]);
  });

  it('leaves a queued message alone and never matches it to the record', () => {
    const queued = [queuedEcho('q', 'hello', 500)];
    const result = reconcileEchoes(queued, new Set(), [recorded(user('u1', 'hello', new Date().toISOString()))], 2_000);
    expect(result.echoes).toEqual(queued);
    expect(result.handled.has('uuid:u1')).toBe(true);
  });

  it('does not match a non-user entry or an entry already handled', () => {
    const echoAt = echo('a', 'hello', new Set());
    expect(reconcileEchoes([echoAt], new Set(), [recorded(assistant('m1', 'hello'))], 2_000).echoes).toEqual([echoAt]);
    const handled = new Set(['uuid:u1']);
    expect(reconcileEchoes([echoAt], handled, [recorded(user('u1', 'hello'))], 2_000).echoes).toEqual([echoAt]);
  });

  it('matches by time when the conversation was not known at send time, leaving out what is 5 minutes or more older', () => {
    const sentAt = Date.parse('2026-08-10T09:00:00.000Z');
    const at = echo('a', 'hello', null, sentAt);
    const tooOld = new Date(sentAt - ECHO_CLOCK_SLACK_MS).toISOString();
    expect(reconcileEchoes([at], new Set(), [recorded(user('old', 'hello', tooOld))], sentAt + 1_000).echoes).toEqual([at]);
    const justInside = new Date(sentAt - ECHO_CLOCK_SLACK_MS + 1).toISOString();
    expect(reconcileEchoes([at], new Set(), [recorded(user('old', 'hello', justInside))], sentAt + 1_000).echoes).toEqual([]);
    expect(reconcileEchoes([at], new Set(), [recorded(user('new', 'hello', new Date(sentAt).toISOString()))], sentAt + 1_000).echoes).toEqual([]);
    expect(reconcileEchoes([at], new Set(), [recorded(user('none', 'hello', null))], sentAt + 1_000).echoes).toEqual([]);
  });

  it('keeps a match when the browser clock is 2 minutes ahead of or behind the record host', () => {
    const sentAt = Date.parse('2026-08-10T09:00:00.000Z');
    const ahead = echo('a', 'hello', null, sentAt);
    const behind = echo('b', 'hello', null, sentAt);
    const hostBehind = new Date(sentAt - 2 * 60_000).toISOString();
    const hostAhead = new Date(sentAt + 2 * 60_000).toISOString();
    expect(reconcileEchoes([ahead], new Set(), [recorded(user('u1', 'hello', hostBehind))], sentAt).echoes).toEqual([]);
    expect(reconcileEchoes([behind], new Set(), [recorded(user('u2', 'hello', hostAhead))], sentAt).echoes).toEqual([]);
  });
});

describe('quieting an accepted echo the record never gets', () => {
  it('keeps it unchanged until 30 seconds after acceptance, then hides only the sending mark', () => {
    const accepted = acceptEcho([echo('a', '/model', new Set())], 'a', 2_000);
    expect(nextEchoQuietAt(accepted)).toBe(2_000 + ECHO_QUIET_MS);
    const before = quietEchoes(accepted, 2_000 + ECHO_QUIET_MS - 1);
    expect(before).toBe(accepted);
    const quiet = quietEchoes(accepted, 2_000 + ECHO_QUIET_MS);
    expect(quiet[0].quiet).toBe(true);
    expect(nextEchoQuietAt(quiet)).toBeNull();
  });

  it('removes a quiet echo when the next user message is recorded after it, not from an older one', () => {
    const knownBefore = new Set([transcriptEntryKey(user('old', 'older', null))]);
    const quiet = [{ ...acceptEcho([echo('a', '/model', knownBefore)], 'a', 2_000)[0], quiet: true }];
    const older = reconcileEchoes(quiet, new Set(), [recorded(user('old', 'older', null))], 4_000);
    expect(older.echoes).toEqual(quiet);
    const next = reconcileEchoes(quiet, new Set(), [recorded(user('u2', 'next', null))], 4_000);
    expect(next.echoes).toEqual([]);
  });

  it('does not quiet an unknown or still-sending echo', () => {
    const items = [markEchoUnknown([echo('a', 'x', new Set())], 'a')[0], echo('b', 'y', new Set())];
    expect(quietEchoes(items, 1_000_000)).toBe(items);
    expect(nextEchoQuietAt(items)).toBeNull();
  });
});
