import fs from 'fs';
import { z } from 'zod';
import { ScheduleTracker, scheduleSchema, type ScheduleState } from '../shared/sessionRunner/scheduleTracker';

const fileSchema = z.object({ conversationId: z.string(), schedules: z.array(scheduleSchema) });

export interface OpenedSchedules {
  tracker: ScheduleTracker;
  /** What the earlier process had scheduled and this one will not run, by description. */
  lost: string[];
  /** Why the file could not be read; null when it was, or when there is none. */
  unreadable: string | null;
}

/**
 * The schedules an earlier runner of this conversation wrote down. Read only for a resume of the conversation they were
 * written for: any other start has none, and the file goes.
 */
export function openSchedules(file: string, start: { conversationId: string; resumed: boolean }, now: number): OpenedSchedules {
  const empty: ScheduleState = { conversationId: start.conversationId, schedules: [], unknown: false };
  const opened = (state: ScheduleState, lost: string[] = [], unreadable: string | null = null): OpenedSchedules => (
    { tracker: new ScheduleTracker(state), lost, unreadable }
  );
  if (!start.resumed) {
    fs.rmSync(file, { force: true });
    return opened(empty);
  }
  let saved: z.infer<typeof fileSchema>;
  try {
    saved = fileSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return opened(empty);
    // Not "nothing is scheduled": the file stays as it is until `claude` lists what it has.
    return opened({ ...empty, unknown: true }, [], err instanceof Error ? err.message : String(err));
  }
  if (saved.conversationId !== start.conversationId) {
    fs.rmSync(file, { force: true });
    return opened(empty);
  }
  // A one-shot whose time has passed was either run or missed while nothing ran; a wakeup ends with its process.
  const runs = (schedule: (typeof saved.schedules)[number]): boolean => (
    schedule.survivesRestart
    && (schedule.expiresAt === null || now < schedule.expiresAt)
    && (schedule.recurring || schedule.nextFireAt === null || now < schedule.nextFireAt)
  );
  const tracker = opened(
    { ...empty, schedules: saved.schedules.filter(runs) },
    saved.schedules.filter((schedule) => !runs(schedule)).map((schedule) => schedule.description || schedule.id),
  );
  tracker.tracker.expire(now);
  saveSchedules(file, tracker.tracker.state);
  return tracker;
}

/** Written beside and renamed. A list that is not known is not written: the unreadable file says so to the next start. */
export function saveSchedules(file: string, { conversationId, schedules, unknown }: ScheduleState): void {
  if (unknown) return;
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({ conversationId, schedules }), { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}
