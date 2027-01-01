import type { UnclosedWindowView } from '@azito/contract';

/** What a refusal says of it, in English: the screen words it from the fields. */
export const unclosedWindowText = ({ threadId, windowName, serverName }: UnclosedWindowView): string => (
  `task ${threadId}: its window ${windowName} on ${serverName} is not known to have closed`
);
