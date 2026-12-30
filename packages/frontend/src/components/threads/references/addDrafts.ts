// What was typed to be added and was not added yet, by thread. In memory only: a URL may carry a secret.

const drafts = new Map<number, string>();

export const readAddDraft = (threadId: number): string => drafts.get(threadId) ?? '';

export function writeAddDraft(threadId: number, text: string): void {
  if (text) drafts.set(threadId, text);
  else drafts.delete(threadId);
}
