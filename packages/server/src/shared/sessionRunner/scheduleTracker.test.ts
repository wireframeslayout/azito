import { describe, expect, it } from 'vitest';
import { ONE_SHOT_GRACE_MS, ScheduleTracker, WAKEUP_ID } from './scheduleTracker';

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;

const tracker = () => new ScheduleTracker({ conversationId: 'c1', schedules: [], unknown: false });
let calls = 0;

function run(of: ScheduleTracker, name: string, result: unknown, input: Record<string, unknown> = {}, isError = false): void {
  const id = `toolu_${calls += 1}`;
  of.read({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } }, NOW);
  of.read({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError }] }, tool_use_result: result }, NOW);
}

const recurring = (of: ScheduleTracker, id = 'a', nextFireAt = NOW + HOUR) => (
  run(of, 'CronCreate', { id, humanSchedule: 'every hour', recurring: true, durable: false, nextFireAt, maxAgeMs: 10 * HOUR }, { prompt: 'look' })
);
const once = (of: ScheduleTracker, id = 'b', nextFireAt = NOW + HOUR) => (
  run(of, 'CronCreate', { id, humanSchedule: 'once', recurring: false, durable: false, nextFireAt: nextFireAt + 0.25 }, { prompt: 'x'.repeat(300) })
);
const ids = (of: ScheduleTracker) => of.state.schedules.map((schedule) => schedule.id);

describe('the list of what claude has scheduled', () => {
  it('takes what is created and drops what is deleted', () => {
    const list = tracker();
    recurring(list);
    once(list);
    expect(list.state.schedules[0]).toEqual({ id: 'a', description: 'look', humanSchedule: 'every hour', recurring: true, nextFireAt: NOW + HOUR, expiresAt: NOW + 10 * HOUR, survivesRestart: true });
    expect(list.state.schedules[1].description).toHaveLength(200);
    run(list, 'CronDelete', { id: 'a' });
    expect(ids(list)).toEqual(['b']);
  });

  it('ignores a failed call, a shape it does not know and another tool', () => {
    const list = tracker();
    recurring(list);
    run(list, 'CronDelete', { id: 'a' }, {}, true);
    run(list, 'CronList', { entries: [] });
    run(list, 'CronCreate', 'nothing');
    run(list, 'Bash', { id: 'a' });
    expect(ids(list)).toEqual(['a']);
  });

  it('is replaced by a listing, which keeps what only the creation said and leaves the wakeup', () => {
    const list = tracker();
    recurring(list);
    once(list);
    run(list, 'ScheduleWakeup', { scheduledFor: NOW + HOUR }, { reason: 'later' });
    run(list, 'CronList', { jobs: [{ id: 'a', humanSchedule: 'every hour', prompt: 'look' }, { id: 'c', humanSchedule: 'once', prompt: 'new' }] });
    expect(ids(list)).toEqual(['a', 'c', WAKEUP_ID]);
    // A one-shot has no `recurring` field in the listing. `c` was never seen with a time.
    expect(list.state.schedules[1]).toMatchObject({ recurring: false, expiresAt: null });
    run(list, 'CronList', { jobs: [{ id: 'c', humanSchedule: 'once', prompt: 'new', nextFireAt: NOW + HOUR }] });
    expect(list.state.schedules[0]).toMatchObject({ id: 'c', expiresAt: NOW + HOUR + ONE_SHOT_GRACE_MS });
  });

  it('keeps the time of a one-shot a listing does not give', () => {
    const list = tracker();
    once(list);
    run(list, 'CronList', { jobs: [{ id: 'b', humanSchedule: 'once', prompt: 'look' }] });
    expect(list.state.schedules[0].expiresAt).toBeCloseTo(NOW + HOUR + ONE_SHOT_GRACE_MS, 0);
  });

  it('does not take a wakeup for fired before its time', () => {
    const list = tracker();
    run(list, 'ScheduleWakeup', { scheduledFor: NOW + HOUR }, { reason: 'later' });
    list.selfTurnStarted(NOW + HOUR - 60_000);
    expect(ids(list)).toEqual([WAKEUP_ID]);
    list.selfTurnStarted(NOW + HOUR);
    expect(ids(list)).toEqual([]);
  });

  it('keeps the end of a recurring one across a listing', () => {
    const list = tracker();
    recurring(list);
    run(list, 'CronList', { jobs: [{ id: 'a', humanSchedule: 'every hour', prompt: 'look', recurring: true }] });
    expect(list.state.schedules[0].expiresAt).toBe(NOW + 10 * HOUR);
  });

  it('knows the list again once claude lists it', () => {
    const list = new ScheduleTracker({ conversationId: 'c1', schedules: [], unknown: true });
    run(list, 'CronList', { jobs: [] });
    expect(list.state).toMatchObject({ unknown: false, schedules: [] });
  });

  it('holds one wakeup, which a new one replaces and `stop` removes', () => {
    const list = tracker();
    run(list, 'ScheduleWakeup', { scheduledFor: NOW + HOUR }, { reason: 'one' });
    run(list, 'ScheduleWakeup', { scheduledFor: NOW + 2 * HOUR }, { reason: 'two' });
    expect(list.state.schedules).toMatchObject([{ id: WAKEUP_ID, description: 'two', survivesRestart: false }]);
    run(list, 'ScheduleWakeup', { scheduledFor: 0, stopped: true });
    expect(ids(list)).toEqual([]);
  });

  it('drops a one-shot when a turn of its own begins near its time, not before', () => {
    const list = tracker();
    once(list);
    recurring(list);
    list.selfTurnStarted(NOW);
    expect(ids(list)).toEqual(['b', 'a']);
    list.selfTurnStarted(NOW + HOUR - 60_000);
    expect(ids(list)).toEqual(['a']);
  });

  it('gives up on a one-shot no turn began for, ends a recurring one at its age and forgets a passed time', () => {
    const list = tracker();
    once(list);
    recurring(list);
    list.expire(NOW + HOUR + ONE_SHOT_GRACE_MS - 1000);
    expect(ids(list)).toEqual(['b', 'a']);
    expect(list.state.schedules[1].nextFireAt).toBeNull();
    list.expire(NOW + HOUR + ONE_SHOT_GRACE_MS + 1000);
    expect(ids(list)).toEqual(['a']);
    list.expire(NOW + 10 * HOUR);
    expect(ids(list)).toEqual([]);
  });

  it('marks what was made before /clear as lost by a restart, also across a listing', () => {
    const list = tracker();
    recurring(list);
    list.read({ type: 'system', subtype: 'init', session_id: 'c2' }, NOW);
    once(list);
    run(list, 'CronList', { jobs: [{ id: 'a', humanSchedule: 'h', prompt: 'p', recurring: true }, { id: 'b', humanSchedule: 'h', prompt: 'p' }] });
    expect(list.state.conversationId).toBe('c2');
    expect(list.state.schedules.map((schedule) => schedule.survivesRestart)).toEqual([false, true]);
  });
});
