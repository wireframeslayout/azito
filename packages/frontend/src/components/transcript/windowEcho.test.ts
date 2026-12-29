import { appendReferenceBlock } from '@azito/shared';
import { composeMessage } from '../../lib/messageAttachments';
import { describe, expect, it } from 'vitest';
import type { TranscriptEntry, TranscriptEntryType } from './transcriptTypes';
import { ECHO_QUIET_MS, isEchoQuiet, nextEchoQuietAt, normalizeEchoText, reconcileEchoes, reconcileEchoesWithMatches, type AcceptedEcho } from './windowEcho';

const entry = (type: TranscriptEntryType, text: string, uuid = `${type}-${text}`): TranscriptEntry => ({
  uuid,
  type,
  timestamp: null,
  blocks: text === '' ? [] : [{ kind: 'text', text }],
});

const echo = (localId: string, text: string, afterOffset = 0, acceptedAt = 1_000): AcceptedEcho => ({
  localId,
  text,
  afterOffset,
  acceptedAt,
  addedToInput: false,
});

describe('windowEcho', () => {
  it('normalizes line endings and surrounding space', () => {
    expect(normalizeEchoText('  a\r\nb\r  ')).toBe('a\nb');
  });

  it('matches a recorded user message at or after the send position, not the same text before it', () => {
    const echoes = [echo('e1', 'hi', 1)];
    expect(reconcileEchoes(echoes, [entry('user', 'hi')], 0, 1_000)).toEqual(echoes);
    expect(reconcileEchoes(echoes, [entry('user', 'hi'), entry('user', 'hi')], 0, 1_000)).toEqual([]);
  });

  it('matches text across CRLF and trims it, and ignores entries that are not something the user sent', () => {
    const echoes = [echo('e1', 'hello\r\nworld', 0)];
    const entries: TranscriptEntry[] = [
      entry('assistant', 'hello\nworld'),
      entry('command', 'hello\nworld'),
      entry('system', 'hello\nworld'),
      entry('user', ''),
      entry('user', 'hello\nworld'),
    ];
    expect(reconcileEchoes(echoes, entries, 0, 1_000)).toEqual([]);
    expect(reconcileEchoes([echo('e1', 'hello\nworld', 0)], entries.slice(0, 4), 0, 1_000)).toHaveLength(1);
  });

  it('reports exact entry UUIDs for consecutive image-only sends in grouped user turns', () => {
    const firstPath = '/home/u/.azito/attachments/g2-w7/1700000000000_aaaa1111_first.png';
    const secondPath = '/home/u/.azito/attachments/g2-w7/1700000000001_bbbb2222_second.png';
    const echoes = [echo('local-first', firstPath), echo('local-second', secondPath)];
    const mediaEntry = (uuid: string, mediaId: string): TranscriptEntry => ({
      uuid, type: 'user', timestamp: null,
      blocks: [{ kind: 'media', mediaId, name: mediaId.split('/').at(-1)!, mediaType: 'image/png', size: 1, state: 'ready' }],
    });
    const result = reconcileEchoesWithMatches(echoes, [
      mediaEntry('record-first', 'att:g2-w7/1700000000000_aaaa1111_first.png'),
      mediaEntry('record-second', 'att:g2-w7/1700000000001_bbbb2222_second.png'),
    ], 0, 1_100);
    expect(result.echoes).toEqual([]);
    expect([...result.mediaMatches]).toEqual([['local-first', 'record-first'], ['local-second', 'record-second']]);
  });

  it('maps shared attachments to the entry that also contains that send’s unique attachment', () => {
    const common = '/home/u/.azito/attachments/g2-w7/1700000000000_0123abcd_common.png';
    const first = '/home/u/.azito/attachments/g2-w7/1700000000001_0123abcd_first.png';
    const second = '/home/u/.azito/attachments/g2-w7/1700000000002_0123abcd_second.png';
    const mediaEntry = (uuid: string, names: string[]): TranscriptEntry => ({
      uuid, type: 'user', timestamp: null,
      blocks: names.map((name) => ({ kind: 'media' as const, mediaId: `att:g2-w7/${name}`, name, mediaType: 'image/png', size: 1, state: 'ready' as const })),
    });
    const result = reconcileEchoesWithMatches([echo('local-first', `${common} ${first}`), echo('local-second', `${common} ${second}`)], [
      mediaEntry('record-first', ['1700000000000_0123abcd_common.png', '1700000000001_0123abcd_first.png']),
      mediaEntry('record-second', ['1700000000000_0123abcd_common.png', '1700000000002_0123abcd_second.png']),
    ], 0, 1_100);
    expect([...result.mediaMatches]).toEqual([['local-first', 'record-first'], ['local-second', 'record-second']]);
  });

  it('matches two sends of the same text one by one', () => {
    const echoes = [echo('e1', 'same', 0, 1_000), echo('e2', 'same', 0, 1_100)];
    const first = reconcileEchoes(echoes, [entry('user', 'same')], 0, 1_100);
    expect(first).toEqual([{ ...echoes[1], afterOffset: 1 }]);
    const second = reconcileEchoes(first, [entry('user', 'same'), entry('user', 'same')], 0, 1_100);
    expect(second).toEqual([]);
    expect(reconcileEchoes(echoes, [entry('user', 'same'), entry('user', 'same')], 0, 1_100)).toEqual([]);
  });

  it('uses each recorded message once, oldest echo first, and is idempotent on the same entries', () => {
    const echoes = [echo('e1', 'same', 0, 1_000), echo('e2', 'same', 0, 1_100)];
    const entries = [entry('user', 'same')];
    const once = reconcileEchoes(echoes, entries, 0, 1_100);
    expect(once.map((e) => e.localId)).toEqual(['e2']);
    expect(once[0].afterOffset).toBe(1);
    const twice = reconcileEchoes(once, entries, 0, 1_100);
    expect(twice).toBe(once);
    expect(twice.map((e) => e.localId)).toEqual(['e2']);
  });

  it('leaves echoes that match nothing the same array', () => {
    const echoes = [echo('e1', 'missing', 0)];
    expect(reconcileEchoes(echoes, [entry('user', 'other')], 0, 1_000)).toBe(echoes);
    expect(reconcileEchoes([], [entry('user', 'other')], 0, 1_000)).toEqual([]);
  });

  it('matches different texts in their own places from the oldest', () => {
    const echoes = [echo('e1', 'first', 0, 1_000), echo('e2', 'second', 0, 1_100)];
    const entries = [entry('user', 'first'), entry('user', 'second')];
    expect(reconcileEchoes(echoes, entries, 0, 1_100)).toEqual([]);
  });

  it('keeps the position when older entries are put in front and still matches what comes after', () => {
    // At send time: one existing entry, none prepended. The echo sits at position 1.
    const echoes = [echo('e1', 'hi', 1)];
    // Older entries loaded in front: [old, existing, new]. Prepended count 1 makes positions -1, 0, 1.
    const entries = [entry('user', 'hi', 'old'), entry('user', 'hi', 'existing'), entry('user', 'hi', 'new')];
    expect(reconcileEchoes(echoes, entries, 1, 1_000)).toEqual([]);
    // The older entry in front (position -1) and the existing one (0) are not matched.
    expect(reconcileEchoes(echoes, entries.slice(0, 2), 1, 1_000)).toBe(echoes);
  });

  it('drops a quiet echo at 30 seconds, not before, and names when the next one turns quiet', () => {
    const echoes = [echo('e1', '/clear', 0, 1_000), echo('e2', 'hi', 0, 5_000)];
    expect(isEchoQuiet(echoes[0], 1_000 + ECHO_QUIET_MS - 1)).toBe(false);
    expect(isEchoQuiet(echoes[0], 1_000 + ECHO_QUIET_MS)).toBe(true);
    expect(nextEchoQuietAt(echoes, 1_000)).toBe(1_000 + ECHO_QUIET_MS);
    expect(nextEchoQuietAt(echoes, 1_000 + ECHO_QUIET_MS)).toBe(5_000 + ECHO_QUIET_MS);
    expect(nextEchoQuietAt(echoes, 5_000 + ECHO_QUIET_MS)).toBeNull();
    expect(nextEchoQuietAt([], 0)).toBeNull();
  });

  it('removes a quiet echo once a user message is recorded after it, but keeps it while only earlier entries exist', () => {
    const echoes = [echo('e1', '/clear', 1, 1_000)];
    const before = [entry('user', 'existing', 'a')];
    const after = [...before, entry('user', 'next', 'b')];
    expect(reconcileEchoes(echoes, before, 0, 1_000 + ECHO_QUIET_MS)).toEqual(echoes);
    expect(reconcileEchoes(echoes, after, 0, 1_000 + ECHO_QUIET_MS)).toEqual([]);
    // While it still has the mark, a different user message does not remove it.
    expect(reconcileEchoes(echoes, after, 0, 1_000 + ECHO_QUIET_MS - 1)).toEqual(echoes);
  });

  it('matches a command the agent records as its own entry, arguments included, but not a lone command output', () => {
    const command = (commandName: string | undefined): TranscriptEntry => ({ ...entry('command', 'output'), commandName });
    const echoes = [echo('e1', '/model opus ', 0)];
    expect(reconcileEchoes(echoes, [command('/model opus')], 0, 1_000)).toEqual([]);
    expect(reconcileEchoes(echoes, [command('/model')], 0, 1_000)).toBe(echoes);
    expect(reconcileEchoes(echoes, [command(undefined)], 0, 1_000 + ECHO_QUIET_MS)).toBe(echoes);
  });

  it('keeps a quiet echo that is still not recorded when only the one before it is', () => {
    const now = 2_000 + ECHO_QUIET_MS;
    const once = reconcileEchoes([echo('e1', 'a', 0, 1_000), echo('e2', 'b', 0, 1_100)], [entry('user', 'a')], 0, now);
    expect(once.map((e) => e.localId)).toEqual(['e2']);
    expect(reconcileEchoes(once, [entry('user', 'a')], 0, now)).toBe(once);
    expect(reconcileEchoes(once, [entry('user', 'a'), entry('user', 'b')], 0, now)).toEqual([]);
  });

  it('takes one record for the quiet one of two sends of the same text, and leaves the other', () => {
    const now = 1_000 + ECHO_QUIET_MS;
    const once = reconcileEchoes([echo('e1', 'same', 0, 1_000), echo('e2', 'same', 0, 20_000)], [entry('user', 'same')], 0, now);
    expect(once.map((e) => e.localId)).toEqual(['e2']);
    expect(reconcileEchoes(once, [entry('user', 'same')], 0, now)).toBe(once);
  });
});

describe('windowEcho with attachments', () => {
  const path = '/home/u/.azito/attachments/g2-w1/1700000000000_0123abcd_a.png';
  const media = { kind: 'media', mediaId: 'att:g2-w1/1700000000000_0123abcd_a.png', name: 'a.png', mediaType: 'image/png', size: 1, state: 'ready' } as const;
  const recorded = (text: string): TranscriptEntry => ({
    uuid: 'u', type: 'user', timestamp: null, blocks: [...(text === '' ? [] : [{ kind: 'text' as const, text }]), media],
  });

  it('matches the record, which shows the attached path as a picture', () => {
    expect(reconcileEchoes([echo('e1', `look ${path}`)], [recorded('look')], 0, 1_000)).toEqual([]);
  });

  it('matches a message that was nothing but the attachment', () => {
    expect(reconcileEchoes([echo('e1', path)], [recorded('')], 0, 1_000)).toEqual([]);
  });

  it('does not take another message for it', () => {
    const echoes = [echo('e1', `other ${path}`)];
    expect(reconcileEchoes(echoes, [recorded('look')], 0, 1_000)).toEqual(echoes);
  });
});

describe('the echo of a message with references', () => {
  it('matches the recorded form, with or without the block the hub added', () => {
    const composed = appendReferenceBlock('tell @W-7', [{ number: 'W-7', kind: 'chat', name: 'x', project: 'p', server: 'local', state: 'idle' }]);
    expect(normalizeEchoText(composed)).toBe(normalizeEchoText('tell @W-7'));
    expect(normalizeEchoText(composed.replace(/\n/g, '\r\n'))).toBe('tell @W-7');
  });
});

describe('the echo of a message sent over text in the input', () => {
  const over = (text: string): AcceptedEcho => ({ ...echo('e1', text), addedToInput: true });

  it('takes a recorded message that ends with it, with or without the block the hub added', () => {
    const composed = appendReferenceBlock('half a draft tell @W-7', [{ number: 'W-7', kind: 'chat', name: 'x', project: 'p', server: 'local', state: 'idle' }]);
    expect(reconcileEchoes([over('tell @W-7')], [entry('user', composed)], 0, 1_000)).toEqual([]);
    expect(reconcileEchoes([over('hello')], [entry('user', 'hello')], 0, 1_000)).toEqual([]);
  });

  it('keeps one whose text only starts or sits inside a recorded message', () => {
    const echoes = [over('hello')];
    expect(reconcileEchoes(echoes, [entry('user', 'hello there'), entry('user', 'say hello now')], 0, 1_000)).toBe(echoes);
  });

  it('leaves an ordinary send matched only by the whole message', () => {
    const echoes = [echo('e1', 'hello')];
    expect(reconcileEchoes(echoes, [entry('user', 'half a draft hello')], 0, 1_000)).toBe(echoes);
  });
});

describe('echoes matched by their end and by the whole message', () => {
  const over = (localId: string, text: string): AcceptedEcho => ({ ...echo(localId, text), addedToInput: true });

  it('gives a later message to its own ordinary echo, not to the earlier one that ends the same', () => {
    const echoes = [over('e1', 'hello'), echo('e2', 'say hello')];
    const once = reconcileEchoes(echoes, [entry('user', 'say hello')], 0, 1_000);
    expect(once.map((e) => e.localId)).toEqual(['e1']);
    // The record the other one took is still not this one's on the next call.
    expect(reconcileEchoes(once, [entry('user', 'say hello')], 0, 1_000)).toBe(once);
    expect(reconcileEchoes(once, [entry('user', 'say hello'), entry('user', 'draft hello')], 0, 1_000)).toEqual([]);
  });

  it('drops a quiet one that is never recorded once a later ordinary send is', () => {
    const entries = [entry('user', 'next')];
    const once = reconcileEchoes([over('e1', '/model opus'), echo('e2', 'next')], entries, 0, 1_000);
    expect(once.map((e) => e.localId)).toEqual(['e1']);
    expect(reconcileEchoes(once, entries, 0, 1_000 + ECHO_QUIET_MS)).toEqual([]);
  });

  it('takes both when each has its record', () => {
    const echoes = [over('e1', 'hello'), echo('e2', 'say hello')];
    expect(reconcileEchoes(echoes, [entry('user', 'draft hello'), entry('user', 'say hello')], 0, 1_000)).toEqual([]);
  });
});

describe('an echo of a message with attachments', () => {
  const path = '/h/.azito/attachments/g2-w5/1700000000000_0123abcd_a.png';
  const recorded = (text: string): TranscriptEntry => ({
    uuid: 'r', type: 'user', timestamp: null,
    blocks: [
      ...(text ? [{ kind: 'text' as const, text }] : []),
      { kind: 'media', mediaId: 'att:g2-w5/1700000000000_0123abcd_a.png', name: 'a.png', mediaType: 'image/png', size: 1, state: 'ready', path },
    ],
  });

  it.each([['see', 'see'], ['', ''], ['two\nlines', 'two\nlines']])('is dropped once the record has it (%j)', (text, inRecord) => {
    expect(reconcileEchoes([echo('e1', composeMessage(text, [path]))], [recorded(inRecord)], 0, 1_100)).toEqual([]);
  });
});
