/** The most characters of a text a tool gives at once, so that Claude Code takes the whole answer. */
export const READ_CHUNK_CHARS = 12_000;

/** Where the part starting at `start` ends, never in the middle of a character. */
export function chunkEnd(text: string, start: number): number {
  const end = Math.min(text.length, start + READ_CHUNK_CHARS);
  const last = text.charCodeAt(end - 1);
  return end < text.length && last >= 0xd800 && last <= 0xdbff ? end - 1 : end;
}
