import { describe, expect, it } from 'vitest';
import { ONE_SHOT_GRACE_MS, ScheduleTracker, UNDATED_ONE_SHOT_MS, UNDATED_RECURRING_MS, WAKEUP_ID } from './scheduleTracker';

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;

const tracker = () => new ScheduleTracker({ conversationId: 'c1', schedules: [], unknown: false, unconfirmed: [] });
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
    expect(list.state.schedules[1]).toMatchObject({ recurring: false, expiresAt: NOW + UNDATED_ONE_SHOT_MS });
    run(list, 'CronList', { jobs: [{ id: 'c', humanSchedule: 'once', prompt: 'new', nextFireAt: NOW + HOUR }] });
    expect(list.state.schedules[0]).toMatchObject({ id: 'c', expiresAt: NOW + HOUR + ONE_SHOT_GRACE_MS });
  });

  it('keeps the time of a one-shot a listing does not give', () => {
    const list = tracker();
    once(list);
    run(list, 'CronList', { jobs: [{ id: 'b', humanSchedule: 'once', prompt: 'look' }] });
    expect(list.state.schedules[0].expiresAt).toBeCloseTo(NOW + HOUR + ONE_SHOT_GRACE_MS, 0);
  });

  // The lines of the real one (2.1.358), before the turn's `init`.
  const announce = (of: ScheduleTracker, wakeupSource: string, now: number) => (
    of.read({ type: 'command_lifecycle', command_uuid: 'x', state: 'started', wakeup_source: wakeupSource }, now)
  );

  it('drops the wakeup when claude says it runs, whatever the clock says, and nothing else', () => {
    const list = tracker();
    once(list);
    run(list, 'ScheduleWakeup', { scheduledFor: NOW + HOUR }, { reason: 'later' });
    announce(list, 'loop_wakeup', NOW + HOUR - 5000);
    expect(ids(list)).toEqual(['b']);
  });

  it('drops the one-shot that is due when claude says a job runs, and keeps the wakeup and the later ones', () => {
    const list = tracker();
    once(list, 'due', NOW + HOUR);
    once(list, 'later', NOW + 2 * HOUR);
    recurring(list);
    run(list, 'ScheduleWakeup', { scheduledFor: NOW + HOUR }, { reason: 'x' });
    announce(list, 'schedule_wakeup', NOW + HOUR - 60_000);
    expect(ids(list)).toEqual(['later', 'a', WAKEUP_ID]);
  });

  it('drops one one-shot for each line, the earliest first', () => {
    const list = tracker();
    once(list, 'second', NOW + HOUR + 60_000);
    once(list, 'first', NOW + HOUR);
    announce(list, 'schedule_wakeup', NOW + HOUR);
    expect(ids(list)).toEqual(['second']);
    announce(list, 'schedule_wakeup', NOW + HOUR + 60_000);
    expect(ids(list)).toEqual([]);
  });

  it.each([['its time still said', false], ['its time forgotten by a tick', true]])('keeps a one-shot that is not due yet while a recurring one is (%s)', (_name, ticked) => {
    const list = tracker();
    recurring(list, 'r', NOW + HOUR);
    once(list, 'soon', NOW + HOUR + 60_000);
    if (ticked) list.expire(NOW + HOUR + 500);
    announce(list, 'schedule_wakeup', NOW + HOUR + 1000);
    expect(ids(list)).toEqual(['r', 'soon']);
    announce(list, 'schedule_wakeup', NOW + HOUR + 61_000);
    expect(ids(list)).toEqual(['r']);
  });

  it('counts a wakeup once when it is listed too, and drops it when it is deleted under the ID it is listed with', () => {
    const list = tracker();
    const at = NOW + HOUR;
    run(list, 'ScheduleWakeup', { scheduledFor: at }, { reason: 'later' });
    // As the real one lists it.
    run(list, 'CronList', { jobs: [
      { id: 'r', humanSchedule: 'Every 30 minutes', prompt: 'tick', recurring: true, durable: false, nextFireAt: at },
      { id: 'dde8b946', humanSchedule: 'Once at 4:10 AM', prompt: 'woke', durable: false, nextFireAt: at },
    ] });
    expect(ids(list)).toEqual(['r', WAKEUP_ID]);
    run(list, 'CronDelete', { id: 'dde8b946', endedLoopWakeup: true });
    expect(ids(list)).toEqual(['r']);
  });

  it('keeps a later one-shot through every run of a recurring one whose next time is not known', () => {
    const list = tracker();
    recurring(list, 'minutely', NOW + 60_000);
    once(list, 'later', NOW + 5 * 60_000);
    for (const minute of [1, 2, 3, 4]) announce(list, 'schedule_wakeup', NOW + minute * 60_000);
    expect(ids(list)).toEqual(['minutely', 'later']);
    announce(list, 'schedule_wakeup', NOW + 5 * 60_000 + 1000);
    expect(ids(list)).toEqual(['minutely']);
  });

  it('guesses nothing from a turn that begins once claude has said what runs', () => {
    const list = tracker();
    once(list);
    announce(list, 'schedule_wakeup', NOW);
    list.selfTurnStarted(NOW + HOUR);
    expect(ids(list)).toEqual(['b']);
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

  it('gives an end to what says none: 30 days for a recurring one, a day for a one-shot without a time', () => {
    const list = tracker();
    run(list, 'CronCreate', { id: 'r', humanSchedule: 'h', recurring: true }, { prompt: 'p' });
    run(list, 'CronCreate', { id: 'o', humanSchedule: 'h', recurring: false }, { prompt: 'p' });
    expect(list.state.schedules.map((schedule) => schedule.expiresAt)).toEqual([NOW + UNDATED_RECURRING_MS, NOW + UNDATED_ONE_SHOT_MS]);
    run(list, 'CronList', { jobs: [{ id: 'listed', humanSchedule: 'h', prompt: 'p', recurring: true }] });
    expect(list.state.schedules[0].expiresAt).toBe(NOW + UNDATED_RECURRING_MS);
  });

  it.each(['CronCreate', 'CronDelete', 'ScheduleWakeup'])('does not know the whole list after a subagent used %s, and keeps what it has', (name) => {
    const list = tracker();
    recurring(list);
    // As the real one writes it: no `tool_use_result` on a subagent's line.
    list.read({ type: 'assistant', parent_tool_use_id: 'task', message: { content: [{ type: 'tool_use', id: 'sub', name, input: {} }] } }, NOW);
    list.read({ type: 'user', parent_tool_use_id: 'task', message: { content: [{ type: 'tool_result', tool_use_id: 'sub' }] } }, NOW);
    expect(list.state).toMatchObject({ unknown: true, schedules: [{ id: 'a' }] });
    run(list, 'CronList', { jobs: [] });
    expect(list.state).toMatchObject({ unknown: false, schedules: [] });
  });

  it('takes nothing from a listing or a failed call of a subagent', () => {
    const list = tracker();
    for (const [id, name, isError] of [['l', 'CronList', false], ['c', 'CronCreate', true]] as const) {
      list.read({ type: 'assistant', parent_tool_use_id: 'task', message: { content: [{ type: 'tool_use', id, name, input: {} }] } }, NOW);
      list.read({ type: 'user', parent_tool_use_id: 'task', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError }] } }, NOW);
    }
    expect(list.state.unknown).toBe(false);
  });

  it('looks at every result of a line, and does not guess whose the one `tool_use_result` is', () => {
    const list = tracker();
    list.read({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'x', name: 'Bash', input: {} }, { type: 'tool_use', id: 'y', name: 'CronCreate', input: {} }] } }, NOW);
    list.read({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'x' }, { type: 'tool_result', tool_use_id: 'y' }] }, tool_use_result: {} }, NOW);
    expect(list.state.unknown).toBe(true);
  });

  it('knows the list again once claude lists it', () => {
    const list = new ScheduleTracker({ conversationId: 'c1', schedules: [], unknown: true, unconfirmed: [] });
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
