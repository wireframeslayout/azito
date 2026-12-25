import type { TranscriptEntry } from '../transcript/transcriptTypes';

/** What the agent is writing now, before the transcript has it. */
export interface Streaming {
  text: string;
  /** The tool it is preparing to call, when it is. */
  tool: string | null;
}

export const NOTHING: Streaming = { text: '', tool: null };

interface StreamEvent {
  type?: string;
  delta?: { type?: string; text?: string };
  content_block?: { type?: string; name?: string };
}

/** One event of the model's stream. A new message starts the text over: the one before is in the transcript. */
export function applyStreamEvent(current: Streaming, event: unknown): Streaming {
  const { type, delta, content_block: block } = (event ?? {}) as StreamEvent;
  if (type === 'message_start') return NOTHING;
  if (type === 'content_block_delta' && delta?.type === 'text_delta') return { text: current.text + (delta.text ?? ''), tool: null };
  if (type === 'content_block_start' && block?.type === 'tool_use') return { ...current, tool: block.name ?? null };
  return current;
}

const RECENT_ENTRIES = 5;

/** True once the transcript shows the text, so that it is not shown twice. */
export function isWritten(text: string, entries: readonly TranscriptEntry[]): boolean {
  const written = text.trim();
  return entries.slice(-RECENT_ENTRIES).some((entry) => entry.type === 'assistant'
    && entry.blocks.some((block) => block.kind === 'text' && block.text.trim().startsWith(written)));
}
