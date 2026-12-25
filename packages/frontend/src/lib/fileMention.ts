/** The `@…` word the caret is in, which asks for a file name. */
export interface Mention {
  /** Where the `@` is. */
  start: number;
  query: string;
}

export function mentionAt(text: string, caret: number): Mention | null {
  const match = /(?:^|\s)@([^\s@]*)$/.exec(text.slice(0, caret));
  if (!match) return null;
  return { start: caret - match[1].length - 1, query: match[1] };
}

/** The text with the word replaced by `@path `, and where the caret goes. */
export function completeMention(text: string, mention: Mention, path: string): { text: string; caret: number } {
  const end = mention.start + 1 + mention.query.length;
  const inserted = `@${path} `;
  return { text: text.slice(0, mention.start) + inserted + text.slice(end).replace(/^ /, ''), caret: mention.start + inserted.length };
}
