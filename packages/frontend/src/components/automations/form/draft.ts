import type { AutomationCreate, AutomationTrigger, AutomationView } from '@azito/contract';
import { conversationWritesClosed } from '../../../lib/browserScope';

export const AUTOMATION_DRAFT_PREFIX = 'azito.automation.draft.';

type Author = Extract<AutomationView['target'], { kind: 'issues' }>['allowedAuthors'][number];

/** A login as it is written, with the identity it had when it was read: kept while the login is not changed. */
export interface AuthorRow {
  value: string;
  identity?: Author;
}

/** The form as it is written. Nothing of what a preview shows is in it. */
export interface AutomationDraft {
  name: string;
  workflow: string;
  profile: string;
  targetKind: 'fixed' | 'issues';
  request: string;
  repositoryId: number | null;
  labels: string[];
  authors: AuthorRow[];
  triggerKind: 'schedule' | 'issue';
  dayMode: 'daily' | 'weekdays' | 'custom';
  weekdays: number[];
  times: string[];
  timeZone: string;
  /** Empty: the server the project's threads run on. */
  serverName: string;
  /** Empty: the project's own. */
  baseBranch: string;
  /** Null: as many as the workflow says. */
  maxParallel: number | null;
  /** The revision the text was written over; absent for a new one. */
  rev?: number;
  /** Written while a save was on its way: it was not part of what was saved. */
  afterSave?: boolean;
}

export const emptyDraft = (workflow = ''): AutomationDraft => ({
  name: '', workflow, profile: '', targetKind: 'fixed', request: '', repositoryId: null, labels: [], authors: [],
  triggerKind: 'schedule', dayMode: 'daily', weekdays: [1], times: ['09:00'], timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  serverName: '', baseBranch: '', maxParallel: null,
});

export function draftOf(automation: AutomationView): AutomationDraft {
  const { trigger, target } = automation;
  const base = emptyDraft(automation.workflow);
  return {
    ...base,
    name: automation.name,
    profile: automation.defaultProfile,
    targetKind: target.kind,
    ...(target.kind === 'fixed'
      ? { request: target.request }
      : { repositoryId: target.repositoryId, labels: target.labels, authors: target.allowedAuthors.map((identity) => ({ value: identity.login, identity })) }),
    triggerKind: trigger.kind,
    ...(trigger.kind === 'schedule' && {
      dayMode: Array.isArray(trigger.days) ? 'custom' as const : trigger.days,
      ...(Array.isArray(trigger.days) && { weekdays: trigger.days }),
      times: trigger.times,
      timeZone: trigger.timeZone,
    }),
    serverName: automation.serverName ?? '',
    baseBranch: automation.baseBranch ?? '',
    maxParallel: automation.maxParallel,
    rev: automation.rev,
  };
}

/** Null while the time to start at is not all filled in. */
export function scheduleOf(draft: AutomationDraft): Extract<AutomationTrigger, { kind: 'schedule' }> | null {
  const days = draft.dayMode === 'custom' ? draft.weekdays : draft.dayMode;
  const times = draft.times.filter((time) => time !== '');
  if (times.length === 0 || times.length !== draft.times.length || days.length === 0) return null;
  return { kind: 'schedule', days, times, timeZone: draft.timeZone };
}

/** What is still to be filled in, by the field it is of. */
export function missingFields(draft: AutomationDraft): string[] {
  const missing: string[] = [];
  if (draft.name.trim() === '') missing.push('name');
  if (draft.workflow === '') missing.push('workflow');
  if (draft.profile === '') missing.push('profile');
  if (draft.targetKind === 'fixed' && draft.request.trim() === '') missing.push('request');
  if (draft.targetKind === 'issues' && draft.repositoryId === null) missing.push('repository');
  if (draft.triggerKind === 'schedule' && scheduleOf(draft) === null) missing.push('schedule');
  return missing;
}

/** The body of a create or an update; call it with nothing missing. */
export function bodyOf(draft: AutomationDraft): Omit<AutomationCreate, 'projectId' | 'threadId'> {
  return {
    name: draft.name.trim(),
    workflow: draft.workflow,
    defaultProfile: draft.profile,
    serverName: draft.serverName === '' ? null : draft.serverName,
    baseBranch: draft.baseBranch.trim() === '' ? null : draft.baseBranch.trim(),
    trigger: draft.triggerKind === 'issue' ? { kind: 'issue' } : scheduleOf(draft)!,
    target: draft.targetKind === 'fixed'
      ? { kind: 'fixed', request: draft.request.trim() }
      : {
        kind: 'issues',
        repositoryId: draft.repositoryId!,
        labels: draft.labels,
        allowedAuthors: draft.authors.filter((row) => row.value.trim() !== '')
          .map((row) => (row.identity?.login === row.value.trim() ? row.identity : { login: row.value.trim() })),
      },
    ...(draft.maxParallel !== null && { maxParallel: draft.maxParallel }),
  };
}

/** Whether two drafts say different things; the revision they are written over is not part of that. */
export function isSameText(a: AutomationDraft, b: AutomationDraft): boolean {
  const text = ({ rev: _rev, afterSave: _after, ...written }: AutomationDraft) => JSON.stringify(written);
  return text(a) === text(b);
}

const sorted = <T,>(values: readonly T[]): T[] => [...new Set(values)].sort();

/** What a draft asks to be saved, written one way whatever order it was picked in. Call it with nothing missing. */
function asked(draft: AutomationDraft): string {
  const { trigger, target, ...rest } = bodyOf(draft);
  return JSON.stringify({
    ...rest,
    trigger: trigger.kind === 'schedule'
      ? [trigger.kind, Array.isArray(trigger.days) ? sorted(trigger.days) : trigger.days, sorted(trigger.times), trigger.timeZone]
      : [trigger.kind],
    target: target.kind === 'fixed'
      ? [target.kind, target.request]
      : [target.kind, target.repositoryId, sorted(target.labels.map((label) => label.trim())), sorted(target.allowedAuthors.map((author) => author.login.toLowerCase()))],
  });
}

/** Whether what is saved is what the draft asked for. */
export const isSavedAs = (saved: AutomationView, draft: AutomationDraft): boolean => asked(draftOf(saved)) === asked(draft);

const keyOf = (scope: string): string => `${AUTOMATION_DRAFT_PREFIX}${scope}`;

export const draftScope = (automationId: number | undefined, projectId: number): string => (
  automationId === undefined ? `new:${projectId}` : `edit:${automationId}`
);

export function loadAutomationDraft(scope: string): AutomationDraft | null {
  try {
    const saved = localStorage.getItem(keyOf(scope));
    if (saved === null) return null;
    const value = JSON.parse(saved) as AutomationDraft;
    // One of another shape is not read back: the form starts anew.
    return Array.isArray(value.times) && Array.isArray(value.labels) && Array.isArray(value.authors) ? value : null;
  } catch {
    return null;
  }
}

export function saveAutomationDraft(scope: string, draft: AutomationDraft): void {
  if (conversationWritesClosed()) return;
  try {
    localStorage.setItem(keyOf(scope), JSON.stringify(draft));
  } catch {
    // A storage that takes nothing more only loses the draft; the form goes on.
  }
}

export function clearAutomationDraft(scope: string): void {
  try {
    localStorage.removeItem(keyOf(scope));
  } catch {
    // As above.
  }
}
