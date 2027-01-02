import type { UpdateState, UpdateStep } from '../hooks/useSystemUpdate';

/** No read of the progress for this long (the hub does not answer), or no new step for this long: the result cannot be told. */
export const UPDATE_DISCONNECT_MS = 5 * 60 * 1000;
export const UPDATE_STALL_MS = 11 * 60 * 1000;
/** A run that says `running` this long after it started died without saying how it ended (the hub's own run gives up sooner). */
export const UPDATE_ABANDONED_MS = 60 * 60 * 1000;

/** The unfinished run this browser follows, as it was last read. */
export interface TrackedRun {
  key: string;
  fromVersion: string;
  toVersion: string;
  step: UpdateStep;
  startedAt: string;
  /** When its step last changed. */
  progressedAt: number;
  /** When the progress was last read. */
  readAt: number;
}

export const resultKey = (state: Pick<UpdateState, 'toVersion' | 'startedAt'>): string => `${state.toVersion}:${state.startedAt}`;

/** The tracked run after a read that answered `state`. A run that ended, or a record that is gone, leaves what was tracked. */
export function trackRun(tracked: TrackedRun | null, state: UpdateState | null, now: number): TrackedRun | null {
  if (state?.status !== 'running') return tracked;
  const key = resultKey(state);
  const progressedAt = tracked?.key === key && tracked.step === state.step ? tracked.progressedAt : now;
  return { key, fromVersion: state.fromVersion, toVersion: state.toVersion, step: state.step, startedAt: state.startedAt, progressedAt, readAt: now };
}

export interface UpdateFacts {
  /** The record as last read. */
  state: UpdateState | null;
  tracked: TrackedRun | null;
  /** The record of the tracked run disappeared before its end was read. */
  recordGone: boolean;
  /** The version the hub answers with, when it was asked. */
  runningVersion: string | null;
  /** It was asked for as long as it is going to be. */
  versionSettled: boolean;
  /** The run this page followed while it ran. */
  followed: string | null;
  /** The run this browser followed, also in an earlier page. */
  watched: string | null;
  /** The key of the display that was closed (or shown by an earlier page). */
  dismissed: string | null;
  now: number;
}

/**
 * - `running`: the update goes on.
 * - `success` / `failed`: the record says so. The screen makes neither up.
 * - `new-version`: the record is gone, but the hub answers with the version the update went to.
 * - `unconfirmed`: how it ended cannot be told.
 */
export type UpdateViewKind = 'running' | 'success' | 'failed' | 'new-version' | 'unconfirmed';

export interface UpdateView {
  kind: UpdateViewKind;
  /** What closing it closes: this display only, so that a later one of the same run still appears. */
  key: string;
  run: { fromVersion: string; toVersion: string };
}

export interface UpdateDecision {
  view: UpdateView | null;
  /** The page is to be loaded again, whether or not the display is closed. */
  reload: boolean;
}

const NOTHING: UpdateDecision = { view: null, reload: false };

function decideEnded(facts: UpdateFacts, state: UpdateState & { status: 'success' | 'failed' }): UpdateDecision {
  const key = resultKey(state);
  // A success is told only to a browser that followed the run, and only while the hub runs the version it went to.
  if (state.status === 'success') {
    if (facts.watched !== key) return NOTHING;
    if (facts.runningVersion !== state.toVersion) {
      // Seen as a success before (the version may have been put back since), or still being asked.
      if (!facts.versionSettled || facts.dismissed === `success:${key}`) return NOTHING;
      return { view: { kind: 'unconfirmed', key: `unconfirmed:${key}:version`, run: state }, reload: false };
    }
  }
  return {
    view: { kind: state.status, key: `${state.status}:${key}`, run: state },
    reload: state.status === 'success' && facts.followed === key,
  };
}

function decideUnfinished(facts: UpdateFacts, run: TrackedRun): UpdateDecision {
  if (facts.recordGone) {
    return facts.runningVersion === run.toVersion
      ? { view: { kind: 'new-version', key: `new-version:${run.key}`, run }, reload: facts.followed === run.key }
      : { view: { kind: 'unconfirmed', key: `unconfirmed:${run.key}:gone`, run }, reload: false };
  }
  const silent = facts.now - run.readAt >= UPDATE_DISCONNECT_MS || facts.now - run.progressedAt >= UPDATE_STALL_MS
    || facts.now - Date.parse(run.startedAt) >= UPDATE_ABANDONED_MS;
  // The step is part of the key: a run that moved on and stopped again is said again.
  const view: UpdateView = silent
    ? { kind: 'unconfirmed', key: `unconfirmed:${run.key}:${run.step}`, run }
    : { kind: 'running', key: `running:${run.key}`, run };
  return { view, reload: false };
}

/** What the update overlay shows, from what is known. */
export function decideUpdateView(facts: UpdateFacts): UpdateDecision {
  const { state, tracked } = facts;
  const decision = state && state.status !== 'running'
    ? decideEnded(facts, state as UpdateState & { status: 'success' | 'failed' })
    : tracked ? decideUnfinished(facts, tracked) : NOTHING;
  return decision.view?.key === facts.dismissed ? { ...decision, view: null } : decision;
}
