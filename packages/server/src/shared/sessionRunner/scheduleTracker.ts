// The list of what `claude` has scheduled (`CronCreate`, `ScheduleWakeup`), copied from the lines it writes. `claude` is the
// authority: a `CronList` result replaces the whole list.
import { z } from 'zod';
import type { RunnerSchedule } from './protocol';
import { wakeupSourceOf } from './records';

export const WAKEUP_ID = 'wakeup';
/** A one-shot that no turn was seen to begin for stops counting this long after its time. */
export const ONE_SHOT_GRACE_MS = 10 * 60_000;
/** How long one counts when nothing says when it ends: a recurring one, and a one-shot without a time. */
export const UNDATED_RECURRING_MS = 30 * 24 * 60 * 60_000;
export const UNDATED_ONE_SHOT_MS = 24 * 60 * 60_000;
/** `claude` may run a one-shot job (not a wakeup) a little before its time: a turn of its own that begins from here on is taken for it. */
const EARLY_FIRE_MS = 2 * 60_000;
const DESCRIPTION_LIMIT = 200;

export const scheduleSchema = z.object({
  id: z.string(),
  description: z.string(),
  humanSchedule: z.string(),
  recurring: z.boolean(),
  nextFireAt: z.number().nullable(),
  expiresAt: z.number(),
  survivesRestart: z.boolean(),
});

const createdSchema = z.object({
  id: z.string(), humanSchedule: z.string(), recurring: z.boolean(), nextFireAt: z.number().optional(), maxAgeMs: z.number().optional(),
});
const listedSchema = z.object({
  jobs: z.array(z.object({
    id: z.string(), humanSchedule: z.string(), prompt: z.string(), recurring: z.boolean().optional(), nextFireAt: z.number().optional(),
  })),
});
const deletedSchema = z.object({ id: z.string(), endedLoopWakeup: z.boolean().optional() });
const wakeupSchema = z.object({ scheduledFor: z.number(), stopped: z.boolean().optional() });

const TOOLS = new Set(['CronCreate', 'CronList', 'CronDelete', 'ScheduleWakeup']);

interface ToolCall {
  name: string;
  input: Record<string, unknown>;
}

export interface ScheduleState {
  /** The conversation `claude` is in: what a later start may go on with. */
  conversationId: string;
  schedules: RunnerSchedule[];
  /** The list could not be read: it is not known to be empty until `claude` lists it. */
  unknown: boolean;
  /**
   * The IDs of those a CLI may have deleted since they were written down: shown, but they keep the runner only as an unknown
   * list does, until `claude` lists them.
   */
  unconfirmed: string[];
}

const described = (value: unknown): string => (typeof value === 'string' ? value.slice(0, DESCRIPTION_LIMIT) : '');
/** `known`: what was said of it before, kept over a later line that says less. */
function endOf(recurring: boolean, nextFireAt: number | null, known: number | undefined, now: number): number {
  if (recurring) return known ?? now + UNDATED_RECURRING_MS;
  return nextFireAt === null ? known ?? now + UNDATED_ONE_SHOT_MS : nextFireAt + ONE_SHOT_GRACE_MS;
}

function blocksOf(data: Record<string, unknown>): Record<string, unknown>[] {
  const content = (data.message as { content?: unknown } | null | undefined)?.content;
  return Array.isArray(content) ? content.filter((block): block is Record<string, unknown> => typeof block === 'object' && block !== null) : [];
}

export class ScheduleTracker {
  private readonly calls = new Map<string, ToolCall>();
  private current: ScheduleState;
  /** This `claude` has said what a turn of a schedule is: nothing is guessed from a turn that begins any more. */
  private announces = false;

  constructor(initial: ScheduleState) {
    this.current = initial;
  }

  get state(): ScheduleState {
    return this.current;
  }

  /** Takes in one line of `claude`. `now`: epoch ms. */
  read(data: Record<string, unknown>, now: number): void {
    const source = wakeupSourceOf(data);
    if (source !== null) this.fired(source, now);
    if (data.type === 'system' && data.subtype === 'init' && typeof data.session_id === 'string') this.moveTo(data.session_id);
    if (data.type === 'assistant') this.noteCalls(data);
    if (data.type === 'user') this.takeResult(data, now);
  }

  /**
   * For a `claude` from before it said so: a turn it started by itself began, and what was due is taken to have fired. A
   * wakeup never runs early: taken for fired too soon, a restart for new settings would lose it.
   */
  selfTurnStarted(now: number): void {
    if (this.announces) return;
    this.keep((schedule) => (
      schedule.recurring || schedule.nextFireAt === null || now < schedule.nextFireAt - (schedule.id === WAKEUP_ID ? 0 : EARLY_FIRE_MS)
    ));
  }

  /** Drops what no longer counts; a recurring one's next time that has passed is not known any more. */
  expire(now: number): void {
    this.keep((schedule) => now < schedule.expiresAt);
    this.forgetPassedTimes(now);
  }

  /** The time of a recurring one that has passed is not known any more. */
  private forgetPassedTimes(now: number): void {
    const passed = (schedule: RunnerSchedule): boolean => schedule.recurring && schedule.nextFireAt !== null && schedule.nextFireAt <= now;
    this.current = {
      ...this.current,
      schedules: this.current.schedules.map((schedule) => (passed(schedule) ? { ...schedule, nextFireAt: null } : schedule)),
    };
  }

  /** `claude` has ended: nothing of this list is running. */
  clear(): void {
    this.current = { ...this.current, schedules: [], unknown: false, unconfirmed: [] };
  }

  private fired(source: string, now: number): void {
    this.announces = true;
    if (source === 'loop_wakeup') this.keep((schedule) => schedule.id !== WAKEUP_ID);
    if (source !== 'schedule_wakeup') return;
    this.takeFired(now);
  }

  /**
   * Which job it is is not said, and one line is one job: the one-shot with the earliest time that is due (or all but) is
   * taken to be it. With a recurring one whose next time is not known, only a one-shot whose time has come can be: the
   * line may be about the recurring one, again and again.
   */
  private takeFired(now: number): void {
    this.forgetPassedTimes(now);
    const untimed = this.current.schedules.some((schedule) => schedule.recurring && schedule.nextFireAt === null);
    const latest = untimed ? now : now + EARLY_FIRE_MS;
    let fired: { id: string; at: number } | null = null;
    for (const { id, recurring, nextFireAt } of this.current.schedules) {
      if (id === WAKEUP_ID || recurring || nextFireAt === null || nextFireAt > latest) continue;
      if (fired === null || nextFireAt < fired.at) fired = { id, at: nextFireAt };
    }
    const gone = fired?.id;
    if (gone !== undefined) this.keep((schedule) => schedule.id !== gone);
  }

  /**
   * `/clear`: the schedules go on in this process, but a resume of the new conversation does not bring them back (the real
   * one keeps them with the conversation they were made in).
   */
  private moveTo(conversationId: string): void {
    if (conversationId === this.current.conversationId) return;
    this.current = { ...this.current, conversationId, schedules: this.current.schedules.map((schedule) => ({ ...schedule, survivesRestart: false })) };
  }

  private noteCalls(data: Record<string, unknown>): void {
    for (const block of blocksOf(data)) {
      if (block.type !== 'tool_use' || typeof block.id !== 'string' || typeof block.name !== 'string' || !TOOLS.has(block.name)) continue;
      this.calls.set(block.id, { name: block.name, input: (block.input ?? {}) as Record<string, unknown> });
    }
  }

  /**
   * A line has one `tool_use_result`: with several results it is not said whose it is. A subagent's line has none, while
   * what it schedules is the conversation's: then the list is not known to be whole until `claude` lists it.
   */
  private takeResult(data: Record<string, unknown>, now: number): void {
    const results = blocksOf(data).filter((block) => block.type === 'tool_result');
    const done = results.flatMap((block) => {
      const call = typeof block.tool_use_id === 'string' ? this.calls.get(block.tool_use_id) : undefined;
      if (!call) return [];
      this.calls.delete(block.tool_use_id as string);
      return block.is_error === true ? [] : [call];
    });
    if (done.length === 0) return;
    const fromSubagent = typeof data.parent_tool_use_id === 'string';
    if (fromSubagent || results.length > 1) {
      // A subagent's listing changes nothing.
      if (!fromSubagent || done.some((call) => call.name !== 'CronList')) this.current = { ...this.current, unknown: true };
      return;
    }
    const [call] = done;
    const result = data.tool_use_result;
    if (call.name === 'CronCreate') this.created(call, result, now);
    else if (call.name === 'CronList') this.listed(result, now);
    else if (call.name === 'CronDelete') this.deleted(result);
    else this.woken(call, result, now);
  }

  private created(call: ToolCall, result: unknown, now: number): void {
    const parsed = createdSchema.safeParse(result);
    if (!parsed.success) return;
    const { id, humanSchedule, recurring, maxAgeMs } = parsed.data;
    const nextFireAt = parsed.data.nextFireAt ?? null;
    this.put({
      id, humanSchedule, recurring, nextFireAt, description: described(call.input.prompt),
      expiresAt: endOf(recurring, nextFireAt, maxAgeMs === undefined ? undefined : now + maxAgeMs, now), survivesRestart: true,
    });
  }

  private listed(result: unknown, now: number): void {
    const parsed = listedSchema.safeParse(result);
    if (!parsed.success) return;
    const known = new Map(this.current.schedules.map((schedule) => [schedule.id, schedule]));
    // The wakeup is listed as a one-shot of the same time under an ID of its own: it is not counted twice.
    const wakeup = known.get(WAKEUP_ID);
    const listed = parsed.data.jobs.filter((job) => known.has(job.id) || job.recurring === true || !wakeup || job.nextFireAt !== wakeup.nextFireAt);
    const jobs = listed.map((job): RunnerSchedule => {
      const recurring = job.recurring === true;
      const before = known.get(job.id);
      // Not said by every listing: what is known stays, or a one-shot would be counted for ever.
      const nextFireAt = job.nextFireAt ?? before?.nextFireAt ?? null;
      return {
        id: job.id, humanSchedule: job.humanSchedule, recurring, nextFireAt, description: described(job.prompt),
        // The listing does not say how long a recurring one lasts: what its creation said stays.
        expiresAt: endOf(recurring, nextFireAt, before?.expiresAt, now),
        survivesRestart: before?.survivesRestart ?? true,
      };
    });
    this.current = { ...this.current, schedules: wakeup ? [...jobs, wakeup] : jobs, unknown: false, unconfirmed: [] };
  }

  private deleted(result: unknown): void {
    const parsed = deletedSchema.safeParse(result);
    if (!parsed.success) return;
    const { id, endedLoopWakeup } = parsed.data;
    this.keep((schedule) => schedule.id !== id && !(endedLoopWakeup === true && schedule.id === WAKEUP_ID));
  }

  private woken(call: ToolCall, result: unknown, now: number): void {
    const parsed = wakeupSchema.safeParse(result);
    if (!parsed.success) return;
    const { scheduledFor, stopped } = parsed.data;
    if (stopped === true || scheduledFor <= 0) return this.keep((schedule) => schedule.id !== WAKEUP_ID);
    this.put({
      id: WAKEUP_ID, description: described(call.input.reason), humanSchedule: '', recurring: false,
      nextFireAt: scheduledFor, expiresAt: endOf(false, scheduledFor, undefined, now), survivesRestart: false,
    });
  }

  private put(schedule: RunnerSchedule): void {
    this.keep((each) => each.id !== schedule.id);
    this.current = {
      ...this.current, schedules: [...this.current.schedules, schedule], unconfirmed: this.current.unconfirmed.filter((id) => id !== schedule.id),
    };
  }

  private keep(test: (schedule: RunnerSchedule) => boolean): void {
    this.current = { ...this.current, schedules: this.current.schedules.filter(test) };
  }
}
