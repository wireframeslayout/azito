/**
 * What was chosen for a draft besides its text, kept next to it: a form opened anew for the draft must not send it
 * somewhere else without saying so.
 */
import { conversationWritesClosed } from '../../lib/browserScope';
import type { AgentSettings } from './AgentSettingsFields';

export interface DraftChoices {
  /** For the unified new-thread draft, kept with its target and settings. */
  message?: string;
  projectId: number;
  /** '': the one the form offers first. */
  serverName: string;
  cwd: string;
  settings?: AgentSettings;
  issueReference?: { provider?: 'github' | 'gitlab'; ref?: string; url?: string; title: string };
  title?: string;
}

const keyOf = (draftKey: string): string => `azito.transcript.draftChoices.${draftKey}`;

export function loadDraftChoices(draftKey: string): DraftChoices | null {
  try {
    const saved = JSON.parse(localStorage.getItem(keyOf(draftKey)) ?? 'null') as DraftChoices | null;
    return typeof saved?.projectId === 'number' && typeof saved.serverName === 'string' && typeof saved.cwd === 'string' ? saved : null;
  } catch {
    return null;
  }
}

export function saveDraftChoices(draftKey: string, choices: DraftChoices | null): void {
  try {
    if (!choices) localStorage.removeItem(keyOf(draftKey));
    else if (!conversationWritesClosed()) localStorage.setItem(keyOf(draftKey), JSON.stringify(choices));
    if (draftKey === 'new-thread') {
      const textKey = 'azito.transcript.draft.new-thread';
      if (!choices?.message) localStorage.removeItem(textKey);
      else localStorage.setItem(textKey, choices.message);
    }
  } catch {
    // As with the draft: without it, a form opened anew asks or offers its first choices.
  }
}
