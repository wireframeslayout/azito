/**
 * The request a new conversation is asked for with, kept next to the draft until its first message is handed over: what
 * is sent again with the same content, also after the form is closed, the page reloaded or in another tab of the browser,
 * makes nothing twice. The first message goes out under the same ID, so it too arrives once.
 */
import { conversationWritesClosed } from '../../lib/browserScope';

export interface NewRequest {
  /** What is sent: where to, and what is written. */
  target: string;
  id: string;
}

const keyOf = (draftKey: string): string => `azito.transcript.newRequest.${draftKey}`;

export function loadNewRequest(draftKey: string): NewRequest | null {
  try {
    const saved = JSON.parse(localStorage.getItem(keyOf(draftKey)) ?? 'null') as NewRequest | null;
    return typeof saved?.target === 'string' && typeof saved.id === 'string' ? saved : null;
  } catch {
    return null;
  }
}

export function saveNewRequest(draftKey: string, request: NewRequest | null): void {
  try {
    if (!request) localStorage.removeItem(keyOf(draftKey));
    else if (!conversationWritesClosed()) localStorage.setItem(keyOf(draftKey), JSON.stringify(request));
  } catch {
    // As with the draft: without it, only a form opened anew asks anew.
  }
}
