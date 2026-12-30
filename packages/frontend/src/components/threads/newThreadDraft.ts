/**
 * The draft of the new-thread form: what is written, the place, the agent's settings, and the issue the thread is about
 * with the title it gives. The form of a conversation keeps the text and its choices under `NEW_THREAD_DRAFT`; everything
 * that is of a new thread only is read and written here.
 */
import { useSyncExternalStore } from 'react';
import type { RouteBody } from '@azito/contract';
import { conversationWritesClosed } from '../../lib/browserScope';
import { randomUuid } from '../../lib/uuid';
import { loadDraftChoices, saveDraftChoices } from '../chat/draftChoices';
import type { NewThreadRequest } from '../frame/next/openRequest';
import { loadDraft } from '../transcript/transcriptDrafts';

export const NEW_THREAD_DRAFT = 'new-thread';

/** The issue a thread is started from; its title is also the thread's. */
export type IssueTarget = NonNullable<RouteBody<'POST /api/threads'>['issueReference']>;

/** Under the prefix of the choices, so that it is forgotten with them when the device changes hands. */
const ISSUE_KEY = 'azito.transcript.draftChoices.new-thread.issue';

/** The issue of the draft, and the request it came with: what was sent for one request takes nothing from another. */
interface Held {
  request: string;
  target: IssueTarget | null;
}

const NONE: Held = { request: '', target: null };
const listeners = new Set<() => void>();
/**
 * What this tab of the browser holds is what its form shows and sends. The copy in the storage is only for a reload:
 * what another tab writes there does not change what is held here.
 */
let held: Held | null = null;
let received = 0;

function stored(): Held {
  try {
    const saved = JSON.parse(localStorage.getItem(ISSUE_KEY) ?? 'null') as Held | null;
    return typeof saved?.target?.title === 'string' ? saved : NONE;
  } catch {
    return NONE;
  }
}

function current(): Held {
  held ??= stored();
  return held;
}

function store(value: Held): void {
  try {
    if (!value.target) localStorage.removeItem(ISSUE_KEY);
    else if (!conversationWritesClosed()) localStorage.setItem(ISSUE_KEY, JSON.stringify(value));
  } catch {
    // An older copy must not come back after a reload as this one.
    try {
      localStorage.removeItem(ISSUE_KEY);
    } catch {
      // No storage at all: nothing comes back from it either.
    }
  }
}

function hold(value: Held): void {
  held = value;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useIssueTarget(): Held {
  return useSyncExternalStore(subscribe, current);
}

/** The person takes the issue, and with it the title, off the draft. */
export function removeIssueTarget(): void {
  const value = { request: current().request, target: null };
  store(value);
  hold(value);
}

/** After a send of the issue of `request`. A request made since, here or in another tab, keeps its own. */
export function dropSentIssueTarget(request: string): void {
  if (stored().request === request) store(NONE);
  if (current().request === request) hold({ request, target: null });
}

/** The text of the draft was sent or emptied in another tab of the browser: the issue follows what was done there. */
export function followIssueTarget(): void {
  hold(stored());
}

/** A request for a new thread decides what the draft is about, once: when it arrives. What is written stays. */
export function takeNewThreadRequest({ issueReference }: NewThreadRequest): void {
  received += 1;
  const value = { request: randomUuid(), target: issueReference ?? null };
  store(value);
  hold(value);
}

/** How many requests have arrived in this tab of the browser. */
export function requestsReceived(): number {
  return received;
}

/** As after a reload of the page; for tests. */
export function resetNewThreadDraft(): void {
  held = null;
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
