import type { AddReferenceBody } from '@azito/contract';

/** `#612` is a thread, `W-26` a window or a chat; anything else is a URL, which the hub judges. Null for nothing. */
export function parseReferenceInput(input: string): AddReferenceBody | null {
  const text = input.trim();
  if (text === '') return null;
  const thread = /^#([1-9]\d*)$/.exec(text);
  if (thread) return { kind: 'thread', target: { threadId: Number(thread[1]) } };
  const window = /^w-([1-9]\d*)$/i.exec(text);
  if (window) return { kind: 'window', target: { number: Number(window[1]) } };
  // An issue or a pull request is told apart by the hub.
  return { kind: 'url', target: { url: text } };
}
