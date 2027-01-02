import { describe, expect, it } from 'vitest';
import type { UpdateState } from '../hooks/useSystemUpdate';
import { decideUpdateView, trackRun, UPDATE_ABANDONED_MS, UPDATE_DISCONNECT_MS, UPDATE_STALL_MS, type UpdateFacts } from './updateView';

const state = (over: Partial<UpdateState> = {}): UpdateState => ({ status: 'running', step: 'download', fromVersion: 'v1', toVersion: 'v2', startedAt: 'T0', steps: [], ...over });
const tracked = trackRun(null, state(), 0)!;
const facts = (over: Partial<UpdateFacts> = {}): UpdateFacts => ({
  state: state(), tracked, recordGone: false, runningVersion: null, versionSettled: false, followed: 'v2:T0', watched: 'v2:T0', dismissed: null, now: 0, ...over,
});

describe('trackRun', () => {
  it('keeps when the step last changed, and takes every read', () => {
    expect(trackRun(tracked, state(), 100)).toMatchObject({ progressedAt: 0, readAt: 100 });
    expect(trackRun(tracked, state({ step: 'verify' }), 100)).toMatchObject({ progressedAt: 100, readAt: 100 });
  });

  it('leaves what was tracked when the run ended or its record is gone', () => {
    expect(trackRun(tracked, state({ status: 'failed' }), 100)).toBe(tracked);
    expect(trackRun(tracked, null, 100)).toBe(tracked);
  });
});

describe('decideUpdateView', () => {
  it('shows nothing when nothing is known', () => {
    expect(decideUpdateView(facts({ state: null, tracked: null })).view).toBeNull();
  });

  it.each([
    ['running', UPDATE_DISCONNECT_MS - 1, 'running'],
    ['a hub that has not answered for 5 minutes', UPDATE_DISCONNECT_MS, 'unconfirmed'],
  ])('%s', (_name, now, kind) => {
    expect(decideUpdateView(facts({ now })).view?.kind).toBe(kind);
  });

  it('cannot tell after 11 minutes without a new step, although the hub answers', () => {
    const read = trackRun(tracked, state(), UPDATE_STALL_MS)!;
    expect(decideUpdateView(facts({ tracked: read, now: UPDATE_STALL_MS })).view?.kind).toBe('unconfirmed');
  });

  it('closes one display only: the result of the same run still appears', () => {
    const now = UPDATE_STALL_MS;
    const closed = decideUpdateView(facts({ now })).view!.key;
    expect(decideUpdateView(facts({ now, dismissed: closed })).view).toBeNull();
    expect(decideUpdateView(facts({ now, dismissed: closed, state: state({ status: 'failed' }) })).view?.kind).toBe('failed');
  });

  it('never makes a success up: a record that is gone is a new version running, or unconfirmed', () => {
    const gone = facts({ state: null, recordGone: true });
    expect(decideUpdateView({ ...gone, runningVersion: 'v2' })).toMatchObject({ view: { kind: 'new-version' }, reload: true });
    expect(decideUpdateView({ ...gone, runningVersion: 'v1' })).toMatchObject({ view: { kind: 'unconfirmed' }, reload: false });
    expect(decideUpdateView(gone).view?.kind).toBe('unconfirmed');
  });

  it('cannot confirm a success whose version does not answer, once it was asked long enough', () => {
    const done = facts({ state: state({ status: 'success' }), versionSettled: true });
    for (const runningVersion of [null, 'v1']) expect(decideUpdateView({ ...done, runningVersion }).view?.kind).toBe('unconfirmed');
    expect(decideUpdateView({ ...done, runningVersion: 'v1', dismissed: 'success:v2:T0' }).view).toBeNull();
    expect(decideUpdateView({ ...done, runningVersion: 'v1', watched: null }).view).toBeNull();
  });

  it('says at once that an hour-old running record cannot be confirmed', () => {
    const startedAt = '2030-01-01T00:00:00.000Z';
    const now = Date.parse(startedAt) + UPDATE_ABANDONED_MS;
    const run = trackRun(null, state({ startedAt }), now)!;
    expect(decideUpdateView(facts({ tracked: run, now, state: state({ startedAt }) })).view?.kind).toBe('unconfirmed');
  });

  it('tells a success only while its version runs, to a browser that followed it', () => {
    const done = facts({ state: state({ status: 'success' }), runningVersion: 'v2' });
    expect(decideUpdateView(done)).toMatchObject({ view: { kind: 'success' }, reload: true });
    expect(decideUpdateView({ ...done, runningVersion: 'v1' }).view).toBeNull();
    expect(decideUpdateView({ ...done, watched: null, followed: null }).view).toBeNull();
    expect(decideUpdateView({ ...done, followed: null }).reload).toBe(false);
    expect(decideUpdateView({ ...done, dismissed: 'success:v2:T0' })).toEqual({ view: null, reload: true });
  });
});
