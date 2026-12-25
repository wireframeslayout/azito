const MAX_LENGTH = 60;

/** The name of a conversation nobody has named: the start of the first line of what was first said. */
export function titleFromMessage(text: string): string | null {
  const line = text.split(/\r?\n/).map((part) => part.trim()).find((part) => part !== '');
  if (!line) return null;
  const characters = [...line.replace(/\s+/g, ' ')];
  return characters.length > MAX_LENGTH ? `${characters.slice(0, MAX_LENGTH - 1).join('')}…` : characters.join('');
}
