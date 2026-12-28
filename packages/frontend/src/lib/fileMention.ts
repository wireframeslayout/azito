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
