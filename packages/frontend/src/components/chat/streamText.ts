import type { TranscriptEntry } from '../transcript/transcriptTypes';

/** What the agent is writing now, before the transcript has it. */
export interface Streaming {
  /** The message being written. Null until the start of one is seen: what comes before that is a tail and is not shown. */
  messageId: string | null;
  text: string;
  /** The tool it is preparing to call, when it is. */
  tool: string | null;
}

export const NOTHING: Streaming = { messageId: null, text: '', tool: null };

interface StreamEvent {
  type?: string;
  message?: { id?: string };
  delta?: { type?: string; text?: string };
  content_block?: { type?: string; name?: string };
}

/** One event of the model's stream. A new message starts the text over: the one before is in the transcript. */
export function applyStreamEvent(current: Streaming, event: unknown): Streaming {
  const { type, message, delta, content_block: block } = (event ?? {}) as StreamEvent;
  if (type === 'message_start') return { ...NOTHING, messageId: message?.id ?? null };
  if (current.messageId === null) return current;
  if (type === 'content_block_delta' && delta?.type === 'text_delta') return { ...current, text: current.text + (delta.text ?? ''), tool: null };
  if (type === 'content_block_start' && block?.type === 'tool_use') return { ...current, tool: block.name ?? null };
  return current;
}

/** True once the transcript shows the text of that message, so that it is not shown twice. */
export function isWritten(streaming: Streaming, entries: readonly TranscriptEntry[]): boolean {
  const written = entries
    .filter((entry) => entry.messageId === streaming.messageId)
    .flatMap((entry) => entry.blocks.flatMap((block) => (block.kind === 'text' ? [block.text] : [])))
    .join('');
  return written !== '' && written.trim().length >= streaming.text.trim().length;
}
