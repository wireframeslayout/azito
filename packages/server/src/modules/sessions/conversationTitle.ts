import { attachmentNameOf, takeAttachmentPaths } from '@azito/shared';

const MAX_LENGTH = 60;

/** What a message says for a title: without the attached paths, or the names of the files when it is nothing but those. */
export function titleSourceOf(message: string): string {
  const { text, taken } = takeAttachmentPaths(message, () => true);
  return text === '' ? taken.map((span) => attachmentNameOf(span.name)).join(', ') : text;
}

/** The name of a conversation nobody has named: the start of the first line of what was first said. */
export function titleFromMessage(text: string): string | null {
  const line = titleSourceOf(text).split(/\r?\n/).map((part) => part.trim()).find((part) => part !== '');
  if (!line) return null;
  const characters = [...line.replace(/\s+/g, ' ')];
  return characters.length > MAX_LENGTH ? `${characters.slice(0, MAX_LENGTH - 1).join('')}…` : characters.join('');
}
