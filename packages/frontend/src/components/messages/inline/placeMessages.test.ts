import { describe, expect, it } from 'vitest';
import type { TranscriptEntry } from '../../transcript/transcriptTypes';
import { deriveContextHistory } from '../../transcript/inputHistory';
import { noticeIds, placeMessages, replaceNotices, type InlineMessage, type InlineMessages } from './placeMessages';

const ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const notice = (how = 'message_read で読んでください。', id = ID) => `[AZITO] W-52 から連絡が 1 件届いています（id: ${id}）。${how}利用者の発言ではありません。`;
const command = `次のコマンドで読んでください: \`"/opt/x/node" "/opt/x/azito-message.mjs" read ${ID}\` `;
const wrapped = `Another Claude session sent a message:\n${notice(command)}\n\nThis came from another Claude session — not typed by your user.`;

const entry = (uuid: string, at: string | null, over: Partial<TranscriptEntry> = {}): TranscriptEntry => ({
  uuid, type: 'assistant', timestamp: at && `2026-01-16T${at}Z`, blocks: [{ kind: 'text', text: uuid }], ...over,
});
const user = (text: string, over: Partial<TranscriptEntry> = {}) => entry('u', '02:00:00.000', { type: 'user', blocks: [{ kind: 'text', text }], ...over });
const message = (over: Partial<InlineMessage> = {}): InlineMessage => ({
  id: ID, direction: 'in', from: { number: 'W-52', name: 'API の改修' }, to: { number: 'W-41', name: '画面の改修' },
  threadId: ID, replyTo: null, text: '本文', state: 'notified', reason: null, createdAt: '2026-01-16 02:00:00', notifiedAt: null, readAt: null, ...over,
});
const sent = (createdAt: string, over: Partial<InlineMessage> = {}) =>
  message({ id: OTHER, direction: 'out', from: { number: 'W-41', name: '画面の改修' }, to: { number: 'W-52', name: 'API の改修' }, createdAt: `2026-01-16 ${createdAt}`, ...over });
const known = (rows: InlineMessage[], unavailable: string[] = []): InlineMessages =>
  ({ byId: new Map(rows.map((row) => [row.id, row])), sent: rows.filter((row) => row.direction === 'out'), unavailable: new Set(unavailable) });
const open = { closed: false };

describe('notices', () => {
  it.each([
    ['a chat (marked by the hub)', user(notice(), { type: 'system', systemKind: 'peer_message' })],
    ['a busy terminal Claude Code', user(notice(command), { type: 'system', systemKind: 'peer_message' })],
    ['an idle terminal Claude Code, inside its wrapper', user(wrapped, { type: 'system', systemKind: 'peer_message' })],
    ['Codex', user(notice(command))],
  ])('shows the received message in place of the notice of %s', (_, record) => {
    const [shown] = replaceNotices([record], known([message()]));
    expect(shown).toMatchObject({ uuid: 'u', type: 'system', blocks: [{ kind: 'text', text: '本文' }], conversationMessage: { direction: 'in', load: 'loaded', peerName: 'API の改修' } });
    expect(deriveContextHistory([shown])).toEqual([]);
  });

  it('leaves what a person wrote: a quote, a wrapper they pasted, and a notice for another conversation', () => {
    for (const record of [user(`見て: ${notice()}`), user(wrapped), user(notice())]) {
      const entries = [record];
      expect(replaceNotices(entries, known(record.blocks[0].kind === 'text' && record.blocks[0].text === notice() ? [] : [message()]))).toBe(entries);
    }
  });

  it('says a marked notice is loading, then that it cannot be read, without its text', () => {
    const record = user(notice(), { type: 'system', systemKind: 'peer_message' });
    expect(replaceNotices([record], known([]))[0]).toMatchObject({ blocks: [], conversationMessage: { load: 'loading', peerName: 'W-52' } });
    // A fork copies notices of the conversation it was made from: the hub does not return them.
    expect(replaceNotices([record], known([], [ID]))[0]).toMatchObject({ blocks: [], conversationMessage: { load: 'failed' } });
  });

  it('keeps what was read when a later read failed', () => {
    const record = user(notice(), { type: 'system', systemKind: 'peer_message' });
    expect(replaceNotices([record], known([message()], [ID]))[0].conversationMessage).toMatchObject({ load: 'loaded' });
  });

  it('lists each notice once', () => {
    expect(noticeIds([user(notice()), user(wrapped, { systemKind: 'peer_message', type: 'system' }), entry('a', '02:00:01')])).toEqual([ID]);
  });
});

describe('sent messages', () => {
  const entries = [entry('a', '02:00:00.500'), entry('b', null), entry('c', '02:00:10.000')];
  const order = (rows: InlineMessage[], closed = false, of = entries) => placeMessages(of, known(rows), { closed }).map((e) => e.uuid);
  const row = `conversation-message:${OTHER}`;

  it('gives the same array back when there is nothing to do', () => {
    expect(placeMessages(entries, known([]), open)).toBe(entries);
  });

  it('puts one after the records of its second, dividing what follows', () => {
    expect(order([sent('02:00:00')])).toEqual(['a', 'b', row, 'c']);
    expect(order([sent('02:00:09')])).toEqual(['a', 'b', row, 'c']);
    expect(order([sent('02:00:10')])).toEqual(['a', 'b', 'c', row]);
    expect(entries.map((e) => e.uuid)).toEqual(['a', 'b', 'c']);
  });

  const call = (uuid: string, at: string, over: Partial<TranscriptEntry> = {}) =>
    entry(uuid, at, { blocks: [{ kind: 'tool_use', name: 'shell', input: '{}', truncated: false }], ...over });
  const result = (uuid: string, at: string) => entry(uuid, at, { type: 'tool', blocks: [{ kind: 'tool_result', text: 'ok', isError: false, truncated: false }] });

  it('does not divide a tool call from its result', () => {
    const run = [call('call', '02:00:00'), result('result', '02:00:05'), result('second', '02:00:06'), entry('after', '02:00:07')];
    expect(order([sent('02:00:01')], false, run)).toEqual(['call', 'result', 'second', row, 'after']);
  });

  it('stays where it was sent among the calls of Codex, which are tool records too', () => {
    const run = [
      call('first', '02:00:00', { type: 'tool' }), result('first-result', '02:00:02'),
      call('next', '02:00:05', { type: 'tool' }), result('next-result', '02:00:06'),
    ];
    expect(order([sent('02:00:03')], false, run)).toEqual(['first', 'first-result', row, 'next', 'next-result']);
  });

  it('takes the time of the record above when put off past it, so that the dates do not go back', () => {
    const run = [entry('call', '23:59:58'), { ...result('result', '00:00:03'), timestamp: '2026-01-17T00:00:03.000Z' }];
    for (const of of [run, [...run, { ...entry('after', null), timestamp: '2026-01-17T00:00:04.000Z' }]]) {
      const placed = placeMessages(of, known([sent('23:59:59')]), open);
      expect(placed[2]).toMatchObject({ uuid: row, timestamp: '2026-01-17T00:00:03.000Z' });
    }
  });

  it('leaves out what is older than the records read', () => {
    expect(placeMessages(entries, known([sent('01:59:59')]), open)).toBe(entries);
  });

  it('leaves out, of an earlier conversation, what was sent after it ended', () => {
    expect(order([sent('02:00:11')], true)).toEqual(['a', 'b', 'c']);
    expect(order([sent('02:00:11')])).toEqual(['a', 'b', 'c', row]);
  });

  it('carries the name the other has now and what became of the message', () => {
    const [, , shown] = placeMessages(entries, known([sent('02:00:00', { state: 'failed', reason: 'archived' })]), open);
    expect(shown).toMatchObject({ systemKind: 'peer_message', conversationMessage: { direction: 'out', peerName: 'API の改修', state: 'failed', reason: 'archived' } });
  });
});
