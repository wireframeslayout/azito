import fs from 'fs';
import { z } from 'zod';
import { ScheduleTracker, scheduleSchema, type ScheduleState } from '../shared/sessionRunner/scheduleTracker';

const fileSchema = z.object({
  conversationId: z.string(),
  /** The turn of ownership it was written in: it goes up when the conversation goes to a CLI window or comes back. */
  generation: z.number(),
  unknown: z.boolean(),
  schedules: z.array(scheduleSchema),
});

export interface OpenedSchedules {
  tracker: ScheduleTracker;
  /** What the earlier process had scheduled and this one will not run, by description. */
  lost: string[];
  /** Why the file could not be read; null when it was, or when there is none. */
  unreadable: string | null;
}

/** A conversation's `schedules.json`: what one runner leaves for the next. */
export class ScheduleFile {
  /** Not written yet: tried again until it is. */
  private pending: ScheduleState | null = null;
  private reported = false;

  constructor(private readonly file: string, private readonly generation: number, private readonly onFailure: (reason: string) => void) {}

  /**
   * What an earlier runner wrote down. Taken only for a resume of the conversation it was written for. Writes nothing:
   * the caller saves the tracker's state.
   */
  open(start: { conversationId: string; resumed: boolean }, now: number): OpenedSchedules {
    const empty: ScheduleState = { conversationId: start.conversationId, schedules: [], unknown: false };
    const opened = (state: ScheduleState, lost: string[] = [], unreadable: string | null = null): OpenedSchedules => (
      { tracker: new ScheduleTracker(state), lost, unreadable }
    );
    if (!start.resumed) return opened(empty);
    let saved: z.infer<typeof fileSchema>;
    try {
      saved = fileSchema.parse(JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return opened(empty);
      // Not "nothing is scheduled": it is not known until `claude` lists what it has.
      return opened({ ...empty, unknown: true }, [], err instanceof Error ? err.message : String(err));
    }
    if (saved.conversationId !== start.conversationId) return opened(empty);
    // A one-shot whose time has passed was either run or missed while nothing ran; a wakeup ends with its process.
    const runs = (schedule: (typeof saved.schedules)[number]): boolean => (
      schedule.survivesRestart && now < schedule.expiresAt && (schedule.recurring || schedule.nextFireAt === null || now < schedule.nextFireAt)
    );
    // A CLI had the conversation in between: what it made or deleted of a list that was not empty is not known.
    const unknown = saved.unknown || (saved.generation !== this.generation && saved.schedules.length > 0);
    const state = opened(
      { ...empty, unknown, schedules: saved.schedules.filter(runs) },
      saved.schedules.filter((schedule) => !runs(schedule)).map((schedule) => schedule.description || schedule.id),
    );
    state.tracker.expire(now);
    return state;
  }

  save(state: ScheduleState): void {
    this.pending = state;
    this.retry();
  }

  /** Written beside and renamed. A failure does not stop the conversation. */
  retry(): void {
    if (!this.pending) return;
    const { conversationId, unknown, schedules } = this.pending;
    try {
      fs.writeFileSync(`${this.file}.tmp`, JSON.stringify({ conversationId, generation: this.generation, unknown, schedules }), { mode: 0o600 });
      fs.renameSync(`${this.file}.tmp`, this.file);
      this.pending = null;
    } catch (err) {
      this.report(err);
      // The list that is there is old: a later runner must not take it for the current one.
      try {
        fs.rmSync(this.file, { force: true });
      } catch (removal) {
        this.report(removal);
      }
    }
  }

  private report(err: unknown): void {
    if (this.reported) return;
    this.reported = true;
    this.onFailure(err instanceof Error ? err.message : String(err));
  }
}
