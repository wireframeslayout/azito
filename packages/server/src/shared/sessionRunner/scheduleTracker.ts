// The list of what `claude` has scheduled (`CronCreate`, `ScheduleWakeup`), copied from the lines it writes. `claude` is the
// authority: a `CronList` result replaces the whole list.
import { z } from 'zod';
import type { RunnerSchedule } from './protocol';

export const WAKEUP_ID = 'wakeup';
/** A one-shot that no turn was seen to begin for stops counting this long after its time. */
export const ONE_SHOT_GRACE_MS = 10 * 60_000;
/** `claude` may run a one-shot job (not a wakeup) a little before its time: a turn of its own that begins from here on is taken for it. */
const EARLY_FIRE_MS = 2 * 60_000;
const DESCRIPTION_LIMIT = 200;

export const scheduleSchema = z.object({
  id: z.string(),
  description: z.string(),
  humanSchedule: z.string(),
  recurring: z.boolean(),
  nextFireAt: z.number().nullable(),
  expiresAt: z.number().nullable(),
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
const deletedSchema = z.object({ id: z.string() });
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
}

const described = (value: unknown): string => (typeof value === 'string' ? value.slice(0, DESCRIPTION_LIMIT) : '');
const oneShotEnd = (nextFireAt: number | null): number | null => (nextFireAt === null ? null : nextFireAt + ONE_SHOT_GRACE_MS);

function blocksOf(data: Record<string, unknown>): Record<string, unknown>[] {
  const content = (data.message as { content?: unknown } | null | undefined)?.content;
  return Array.isArray(content) ? content.filter((block): block is Record<string, unknown> => typeof block === 'object' && block !== null) : [];
}

export class ScheduleTracker {
  private readonly calls = new Map<string, ToolCall>();
  private current: ScheduleState;

  constructor(initial: ScheduleState) {
    this.current = initial;
  }

  get state(): ScheduleState {
    return this.current;
  }

  /** Takes in one line of `claude`. `now`: epoch ms. */
  read(data: Record<string, unknown>, now: number): void {
    if (data.type === 'system' && data.subtype === 'init' && typeof data.session_id === 'string') this.moveTo(data.session_id);
    if (data.type === 'assistant') this.noteCalls(data);
    if (data.type === 'user') this.takeResult(data, now);
  }

  /** A turn `claude` started by itself began: what was due has fired. */
  selfTurnStarted(now: number): void {
    // A wakeup never runs early: taken for fired too soon, a restart for new settings would lose it.
    this.keep((schedule) => (
      schedule.recurring || schedule.nextFireAt === null || now < schedule.nextFireAt - (schedule.id === WAKEUP_ID ? 0 : EARLY_FIRE_MS)
    ));
  }

  /** Drops what no longer counts; a recurring one's next time that has passed is not known any more. */
  expire(now: number): void {
    this.keep((schedule) => schedule.expiresAt === null || now < schedule.expiresAt);
    this.current = {
      ...this.current,
      schedules: this.current.schedules.map((schedule) => (
        schedule.recurring && schedule.nextFireAt !== null && schedule.nextFireAt <= now ? { ...schedule, nextFireAt: null } : schedule
      )),
    };
  }

  /** `claude` has ended: nothing of this list is running. */
  clear(): void {
    this.current = { ...this.current, schedules: [], unknown: false };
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

  private takeResult(data: Record<string, unknown>, now: number): void {
    const block = blocksOf(data).find((each) => each.type === 'tool_result');
    if (!block || typeof block.tool_use_id !== 'string') return;
    const call = this.calls.get(block.tool_use_id);
    if (!call) return;
    this.calls.delete(block.tool_use_id);
    if (block.is_error === true) return;
    const result = data.tool_use_result;
    if (call.name === 'CronCreate') this.created(call, result, now);
    else if (call.name === 'CronList') this.listed(result);
    else if (call.name === 'CronDelete') this.deleted(result);
    else this.woken(call, result);
  }

  private created(call: ToolCall, result: unknown, now: number): void {
    const parsed = createdSchema.safeParse(result);
    if (!parsed.success) return;
    const { id, humanSchedule, recurring, maxAgeMs } = parsed.data;
    const nextFireAt = parsed.data.nextFireAt ?? null;
    const recurringEnd = maxAgeMs === undefined ? null : now + maxAgeMs;
    this.put({
      id, humanSchedule, recurring, nextFireAt, description: described(call.input.prompt),
      expiresAt: recurring ? recurringEnd : oneShotEnd(nextFireAt), survivesRestart: true,
    });
  }

  private listed(result: unknown): void {
    const parsed = listedSchema.safeParse(result);
    if (!parsed.success) return;
    const known = new Map(this.current.schedules.map((schedule) => [schedule.id, schedule]));
    const jobs = parsed.data.jobs.map((job): RunnerSchedule => {
      const recurring = job.recurring === true;
      const before = known.get(job.id);
      // Not said by every listing: what is known stays, or a one-shot would be counted for ever.
      const nextFireAt = job.nextFireAt ?? before?.nextFireAt ?? null;
      return {
        id: job.id, humanSchedule: job.humanSchedule, recurring, nextFireAt, description: described(job.prompt),
        // The listing does not say how long a recurring one lasts: what its creation said stays.
        expiresAt: recurring ? before?.expiresAt ?? null : oneShotEnd(nextFireAt),
        survivesRestart: before?.survivesRestart ?? true,
      };
    });
    // A wakeup is not in the listing.
    const wakeup = this.current.schedules.filter((schedule) => schedule.id === WAKEUP_ID);
    this.current = { ...this.current, schedules: [...jobs, ...wakeup], unknown: false };
  }

  private deleted(result: unknown): void {
    const parsed = deletedSchema.safeParse(result);
    if (parsed.success) this.keep((schedule) => schedule.id !== parsed.data.id);
  }

  private woken(call: ToolCall, result: unknown): void {
    const parsed = wakeupSchema.safeParse(result);
    if (!parsed.success) return;
    const { scheduledFor, stopped } = parsed.data;
    if (stopped === true || scheduledFor <= 0) return this.keep((schedule) => schedule.id !== WAKEUP_ID);
    this.put({
      id: WAKEUP_ID, description: described(call.input.reason), humanSchedule: '', recurring: false,
      nextFireAt: scheduledFor, expiresAt: oneShotEnd(scheduledFor), survivesRestart: false,
    });
  }

  private put(schedule: RunnerSchedule): void {
    this.keep((each) => each.id !== schedule.id);
    this.current = { ...this.current, schedules: [...this.current.schedules, schedule] };
  }

  private keep(test: (schedule: RunnerSchedule) => boolean): void {
    this.current = { ...this.current, schedules: this.current.schedules.filter(test) };
  }
}
