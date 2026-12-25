import { expect, it } from 'vitest';
import { applyStreamEvent, isWritten, NOTHING } from './streamText';

const delta = (text: string) => ({ type: 'content_block_delta', delta: { type: 'text_delta', text } });

it('collects the text of one message and starts over with the next', () => {
  const written = [delta('Hel'), delta('lo')].reduce(applyStreamEvent, NOTHING);
  expect(written.text).toBe('Hello');
  expect(applyStreamEvent(written, { type: 'content_block_start', content_block: { type: 'tool_use', name: 'Read' } }).tool).toBe('Read');
  expect(applyStreamEvent(written, { type: 'message_start' })).toEqual(NOTHING);
});

it('knows when the transcript already shows the text', () => {
  const entry = { uuid: 'a', type: 'assistant' as const, timestamp: null, blocks: [{ kind: 'text' as const, text: 'Hello there' }] };
  expect(isWritten('Hello', [entry])).toBe(true);
  expect(isWritten('Other', [entry])).toBe(false);
});
