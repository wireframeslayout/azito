// @vitest-environment jsdom
import { beforeEach, expect, it } from 'vitest';
import i18n from '../../i18n';
import { refusalOf, sessionErrorText } from './sessionErrors';

const chat = () => i18n.getFixedT(null, 'chat');

beforeEach(async () => { await i18n.changeLanguage('ja'); });

it('names the limit when the server refuses because too many chats are running', () => {
  const refusal = refusalOf({ error: '1 conversations are running on that machine already', code: 'too_many_conversations', limit: 1 });
  expect(refusal).not.toBeNull();
  expect(sessionErrorText(chat(), refusal!)).toContain('上限（1 個）');
});

it('falls back to the plain message when a refusal carries no limit', () => {
  const refusal = refusalOf({ error: 'The limit is reached', code: 'too_many_conversations' });
  expect(refusal).not.toBeNull();
  expect(sessionErrorText(chat(), refusal!)).toBe('同時に動かせる上限に達しました。ほかのチャットの終了を待ってください。');
});

it('uses the hub sentence for a code without wording of its own', () => {
  const refusal = refusalOf({ error: 'Something else went wrong', code: 'not_worded' });
  expect(sessionErrorText(chat(), refusal!)).toBe('Something else went wrong');
});

it('names the chats that are kept because something is scheduled', () => {
  const refusal = refusalOf({ error: 'x', code: 'too_many_conversations', limit: 2, scheduled: [{ id: 1, number: 12, title: '見張り' }, { id: 2, number: 13, title: null }] });
  expect(sessionErrorText(chat(), refusal!)).toContain('予約のあるチャットは終了しません: W-12「見張り」、チャット W-13。');
});

it('says which numbers stopped a message with references', () => {
  const refusal = refusalOf({ error: 'No conversation W-7, W-9', code: 'reference_not_found', numbers: ['W-7', 'W-9'] });
  expect(sessionErrorText(chat(), refusal!)).toBe('W-7, W-9 の相手が見つからないため、送りませんでした。');
});

it('words the refusal of a chat whose thread is archived', () => {
  const refusal = refusalOf({ error: 'Thread 3 is archived; restore the thread first', code: 'thread_archived' });
  expect(sessionErrorText(chat(), refusal!)).toBe('このチャットのスレッドはアーカイブ済みです。スレッドを元に戻してからやり直してください。');
});
