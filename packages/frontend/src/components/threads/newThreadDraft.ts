/**
 * The draft of the new-thread form: what is written, the place, the agent's settings, and the issue the thread is about
 * with the title it gives. The form of a conversation keeps the text and its choices under `NEW_THREAD_DRAFT`; everything
 * that is of a new thread only is read and written here.
 */
import { useSyncExternalStore } from 'react';
import type { RouteBody } from '@azito/contract';
import { conversationWritesClosed } from '../../lib/browserScope';
import { loadDraftChoices, saveDraftChoices } from '../chat/draftChoices';
import type { NewThreadRequest } from '../frame/next/openRequest';
import { loadDraft } from '../transcript/transcriptDrafts';

export const NEW_THREAD_DRAFT = 'new-thread';

/** The issue a thread is started from; its title is also the thread's. */
export type IssueTarget = NonNullable<RouteBody<'POST /api/threads'>['issueReference']>;

/** Under the prefix of the choices, so that it is forgotten with them when the device changes hands. */
const ISSUE_KEY = 'azito.transcript.draftChoices.new-thread.issue';
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Also what another tab of the browser does with it.
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

function read(): string | null {
  try {
    return localStorage.getItem(ISSUE_KEY);
  } catch {
    return null;
  }
}

function parsed(saved: string | null): IssueTarget | null {
  try {
    const target = JSON.parse(saved ?? 'null') as IssueTarget | null;
    return typeof target?.title === 'string' ? target : null;
  } catch {
    return null;
  }
}

export function useIssueTarget(): IssueTarget | null {
  return parsed(useSyncExternalStore(subscribe, read));
}

/** Null takes the issue, and with it the title, off the draft. */
export function setIssueTarget(target: IssueTarget | null): void {
  try {
    if (!target) localStorage.removeItem(ISSUE_KEY);
    else if (!conversationWritesClosed()) localStorage.setItem(ISSUE_KEY, JSON.stringify(target));
  } catch {
    // As with the draft. The form shows no issue then, so none is taken to be there.
  }
  for (const listener of listeners) listener();
}

/** After a send: the issue goes, unless another one has been asked for since. */
export function dropSentIssueTarget(sent: IssueTarget): void {
  if (read() === JSON.stringify(sent)) setIssueTarget(null);
}

/** A request for a new thread decides what the draft is about, once: when it arrives. What is written stays. */
export function takeNewThreadRequest({ issueReference }: NewThreadRequest): void {
  setIssueTarget(issueReference ?? null);
}

export function keptProjectId(): number | undefined {
  return loadDraftChoices(NEW_THREAD_DRAFT)?.projectId;
}

/** A folder asked for: only the place changes. */
export function keepPlace(projectId: number, serverName: string, cwd: string): void {
  saveDraftChoices(NEW_THREAD_DRAFT, { projectId, serverName, cwd, settings: loadDraftChoices(NEW_THREAD_DRAFT)?.settings });
}

/** The project of what is written. The server and the folder are that project's: they stay where it is the same. */
export function keepProject(projectId: number): void {
  if (loadDraft(NEW_THREAD_DRAFT) === '' || keptProjectId() === projectId) return;
  keepPlace(projectId, '', '');
}
