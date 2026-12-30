import fs from 'fs';
import path from 'path';
import { z } from 'zod';
import { ScheduleTracker, scheduleSchema, type ScheduleState } from '../shared/sessionRunner/scheduleTracker';
import { replaceFile } from '../shared/fs/replaceFile';

const fileSchema = z.object({
  conversationId: z.string(),
  /** The turn of ownership it was written in: it goes up when the conversation goes to a CLI window or comes back. */
  generation: z.number(),
  /** The runner that wrote it. Not in a list of v0.15.0-rc.1. */
  instance: z.number().optional(),
  unknown: z.boolean(),
  unconfirmed: z.array(z.string()),
  schedules: z.array(scheduleSchema),
});

const ownerSchema = fileSchema.pick({ conversationId: true });

/** What a launch wrote of itself (`runner-<instance>.json`), as far as it is asked here. */
const launchSchema = z.object({ claudePid: z.number().nullable(), startMs: z.number().nullable(), pending: z.boolean().optional() });
const LAUNCH_FILE = /^runner-([0-9]+)\.json$/;
/** By how much the start of a runner and the time of a file it wrote may disagree. */
const CLOCK_SLACK_MS = 2000;

interface Launch {
  instance: number;
  /** Null: its record cannot be read. */
  record: z.infer<typeof launchSchema> | null;
}

export interface OpenedSchedules {
  tracker: ScheduleTracker;
  /** What the earlier process had scheduled and this one will not run, by description. */
  lost: string[];
  /** Why the file could not be read; null when it was, or when there is none. */
  unreadable: string | null;
  /** A fork of a conversation known to have something scheduled, which `claude` gives the fork too. */
  copied: boolean;
}

export interface ConversationStart {
  conversationId: string;
  resumed: boolean;
  /** The conversation a fork reads; null for any other start. */
  forkedFrom: string | null;
}

/** A conversation's `schedules.json`: what one runner leaves for the next. */
export class ScheduleFile {
  /** Not written yet: tried again until it is. */
  private pending: ScheduleState | null = null;
  private reported = false;

  constructor(
    private readonly file: string,
    private readonly generation: number,
    private readonly instance: number,
    private readonly onFailure: (reason: string) => void,
  ) {}

  /**
   * What an earlier runner wrote down. Taken only for a resume of the conversation it was written for. Writes nothing:
   * the caller saves the tracker's state. `doubted`: something may be scheduled that no file says.
   */
  open(start: ConversationStart, now: number, doubted: boolean): OpenedSchedules {
    const empty: ScheduleState = { conversationId: start.conversationId, schedules: [], unknown: false, unconfirmed: [] };
    const opened = (state: ScheduleState, lost: string[] = [], unreadable: string | null = null, copied = false): OpenedSchedules => (
      { tracker: new ScheduleTracker(doubted ? { ...state, unknown: true } : state), lost, unreadable, copied }
    );
    if (start.forkedFrom !== null) {
      const copied = this.hasSchedules(start.forkedFrom, now);
      return opened({ ...empty, unknown: copied !== false }, [], null, copied === true);
    }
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
    const passed = saved.generation !== this.generation;
    // So did a runner that wrote no list (an earlier version's): it may also have made one, where there was none.
    // Where only the times say so, it is said to be unsure but its schedules still keep the runner: a clock that was put
    // back looks the same, and a schedule that silently stops firing is worse than one that is not there holding a place.
    const overtaken = this.ranSince(saved.instance);
    const unknown = saved.unknown || overtaken !== 'no' || (passed && saved.schedules.length > 0);
    const unconfirmed = passed || overtaken === 'yes' ? saved.schedules.map((schedule) => schedule.id) : saved.unconfirmed;
    const state = opened(
      { ...empty, unknown, unconfirmed, schedules: saved.schedules.filter(runs) },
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
    const { conversationId, unknown, unconfirmed, schedules } = this.pending;
    try {
      fs.writeFileSync(`${this.file}.tmp`, JSON.stringify({ conversationId, generation: this.generation, instance: this.instance, unknown, unconfirmed, schedules }), { mode: 0o600 });
      replaceFile(`${this.file}.tmp`, this.file);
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

  /**
   * Whether a runner that did not write the list has run since it was written. Where the list does not say who did: every
   * runner writes it as it starts, so the last one to run wrote it, unless that one started after the time of the file,
   * which says no more than `perhaps`.
   */
  private ranSince(writer: number | undefined): 'yes' | 'no' | 'perhaps' {
    const mayHaveRun = this.earlierLaunches().filter(({ record }) => record === null || record.claudePid !== null || record.pending);
    if (writer !== undefined) return mayHaveRun.some(({ instance }) => instance > writer) ? 'yes' : 'no';
    const last = mayHaveRun.filter(({ record }) => !record?.pending).at(-1);
    if (!last) return 'no';
    const startMs = last.record?.startMs ?? null;
    return startMs === null || startMs > fs.statSync(this.file).mtimeMs + CLOCK_SLACK_MS ? 'perhaps' : 'no';
  }

  /** The starts of this conversation before this one, in every turn of ownership, oldest first. */
  private earlierLaunches(): Launch[] {
    const folder = path.dirname(this.file);
    return fs.readdirSync(folder, { recursive: true, encoding: 'utf8' })
      .flatMap((entry): Launch[] => {
        const instance = Number(LAUNCH_FILE.exec(path.basename(entry))?.[1]);
        if (!(instance < this.instance)) return [];
        try {
          return [{ instance, record: launchSchema.parse(JSON.parse(fs.readFileSync(path.join(folder, entry), 'utf8'))) }];
        } catch {
          return [{ instance, record: null }]; // not "it did nothing": that cannot be told
        }
      })
      .sort((a, b) => a.instance - b.instance);
  }

  /**
   * Whether a conversation of this machine has something a resume of it brings back; null when that cannot be told. Looked
   * for in the files of the other conversations (`<root>/<conversation>/schedules.json`). None there tells nothing: the
   * source may have been archived or cleared since, while `claude` still has what was scheduled in it.
   */
  private hasSchedules(conversationId: string, now: number): boolean | null {
    const root = path.dirname(path.dirname(this.file));
    const found = fs.readdirSync(root).flatMap((entry) => {
      try {
        const saved: unknown = JSON.parse(fs.readFileSync(path.join(root, entry, path.basename(this.file)), 'utf8'));
        return ownerSchema.safeParse(saved).data?.conversationId === conversationId ? [fileSchema.safeParse(saved).data] : [];
      } catch {
        return []; // no list there, or one that does not say whose it is
      }
    });
    if (found.some((saved) => saved?.schedules.some((schedule) => schedule.survivesRestart && now < schedule.expiresAt))) return true;
    return found.length > 0 && found.every((saved) => saved?.unknown === false) ? false : null;
  }

  private report(err: unknown): void {
    if (this.reported) return;
    this.reported = true;
    this.onFailure(err instanceof Error ? err.message : String(err));
  }
}
