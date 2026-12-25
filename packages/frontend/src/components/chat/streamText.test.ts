import { expect, it } from 'vitest';
import { applyStreamEvent, isWritten, NOTHING } from './streamText';
import type { TranscriptEntry } from '../transcript/transcriptTypes';

const start = (id: string) => ({ type: 'message_start', message: { id } });
const delta = (text: string) => ({ type: 'content_block_delta', delta: { type: 'text_delta', text } });
const said = (messageId: string, text: string): TranscriptEntry => ({ uuid: messageId, type: 'assistant', timestamp: null, messageId, blocks: [{ kind: 'text', text }] });

it('collects the text of one message and starts over with the next', () => {
  const written = [start('m1'), delta('Hel'), delta('lo')].reduce(applyStreamEvent, NOTHING);
  expect(written.text).toBe('Hello');
  expect(applyStreamEvent(written, { type: 'content_block_start', content_block: { type: 'tool_use', name: 'Read' } }).tool).toBe('Read');
  expect(applyStreamEvent(written, start('m2')).text).toBe('');
});

it('shows nothing of a message whose start it did not see, after connecting late or reconnecting', () => {
  expect(applyStreamEvent(NOTHING, delta('tail of something')).text).toBe('');
});

it('knows by the message ID when the transcript already has the text, not by how it begins', () => {
  const written = [start('m2'), delta('Yes, done')].reduce(applyStreamEvent, NOTHING);
  expect(isWritten(written, [said('m1', 'Yes, done that before')])).toBe(false);
  expect(isWritten(written, [said('m2', 'Yes, done')])).toBe(true);
});
