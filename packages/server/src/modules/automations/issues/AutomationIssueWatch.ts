// The watch's part ends with the record of a fire that waits for a person: it reads, then takes the lock, looks again and
// writes. No lock is held while the provider is waited for.
import { randomUUID } from 'crypto';
import type { Clock } from '../../held-answers/HeldAnswerService';
import type { NotificationBus } from '../../notifications/NotificationBus';
import { GitProviderHttpError } from '../../git/providers/types';
import type { IProjectRepository } from '../../projects/Project';
import type { SqliteThreadRepository } from '../../threads/SqliteThreadRepository';
import type { ThreadArchiveService } from '../../threads/ThreadArchiveService';
import type { Automation } from '../Automation';
import type { FireInput } from '../AutomationFire';
import type { AutomationFireRunner } from '../AutomationFireRunner';
import { inTheWay, type DueCheckDeps } from '../checkDueFire';
import { dueTime } from '../dueTime';
import type { SqliteAutomationFireRepository } from '../SqliteAutomationFireRepository';
import type { SqliteAutomationRepository } from '../SqliteAutomationRepository';
import { issueInput, issueKey, type IssuesTarget } from './issueInput';
import { isReadHeld, readHoldUntil } from './readHold';
import { openIssuePages, readFailure, type IssueReader } from './readOpenIssues';
import type { SqliteAutomationIssueRepository } from './SqliteAutomationIssueRepository';

/** How long after one look the next one comes. */
export const WATCH_EVERY_MS = 30_000;
/** How often the issues of an automation started by them are read. */
export const READ_EVERY_MS = 5 * 60_000;
/** The most fires of one automation that wait for a person. */
export const WAITING_MAX = 20;
/** Reads in a row that fail before it is told of. */
const FAILURES_TO_TELL = 3;

export interface AutomationIssueWatchDeps {
  automations: Pick<SqliteAutomationRepository, 'transaction' | 'enabledIds' | 'find' | 'approvalNo' | 'nextAt' | 'setNextAt'>;
  issues: Pick<SqliteAutomationIssueRepository, 'seen' | 'readState' | 'noteRead' | 'noteReadFailure' | 'holdReads'>;
  fires: Pick<SqliteAutomationFireRepository, 'markSeen' | 'nextNumber' | 'insertIssue' | 'countWaitingApproval'>;
  reader: Pick<IssueReader, 'listIssues'>;
  projectRepo: Pick<IProjectRepository, 'findRepositoryById'>;
  threads: Pick<SqliteThreadRepository, 'find'>;
  threadArchive: Pick<ThreadArchiveService, 'isArchiving'>;
  runner: Pick<AutomationFireRunner, 'locked' | 'isHeld' | 'atWork' | 'runOf'>;
  /** What says whether a time finds the automation waiting for a person or at its most. */
  check: Pick<DueCheckDeps, 'fires' | 'store'>;
  isBlocked(): boolean;
  notificationBus: Pick<NotificationBus, 'emit'>;
  clock: Clock;
  warn(message: string): void;
}

type IssueAutomation = Automation & { target: IssuesTarget };

interface Found {
  key: string;
  input: FireInput;
  tooLarge: boolean;
}

/** What one read came to. */
interface Read {
  found: Found[];
  /** The page to go on from: one that was not read to its end or at all. Null when the last one was read. */
  resume: number | null;
  /** How long the provider asked to be left alone where the read was cut short. */
  waitMs: number | null;
}

/** What a read was made for: what is written has to be for the same. */
interface Since {
  rev: number;
  approvalNo: number;
}

const sinceKey = ({ rev, approvalNo }: Since): string => `${rev}:${approvalNo}`;

export class AutomationIssueWatch {
  private timer: unknown = null;
  private readonly lookedAt = new Set<number>();
  /** Where the next read of an automation goes on from, for the settings and approval it was reading for. Memory only. */
  private readonly places = new Map<number, { since: string; page: number }>();
  private closed = false;
  private started = false;

  constructor(private readonly deps: AutomationIssueWatchDeps) {}

  start(): void {
    if (this.closed || this.started) return;
    this.started = true;
    this.tick();
  }

  close(): void {
    this.closed = true;
    if (this.timer !== null) this.deps.clock.clearTimeout(this.timer);
  }

  /** One look. An automation still being read for is left out, so that a slow repository holds up only its own. */
  async look(): Promise<void> {
    if (this.closed || this.deps.isBlocked()) return;
    const ids = this.deps.automations.enabledIds().filter((id) => !this.lookedAt.has(id));
    await Promise.all(ids.map((id) => this.takeUp(id)));
  }

  private tick(): void {
    this.look().catch((err) => this.deps.warn(`[automations] the issues could not be looked at: ${readFailure(err)}`));
    this.timer = this.deps.clock.setTimeout(() => this.tick(), WATCH_EVERY_MS);
  }

  private async takeUp(id: number): Promise<void> {
    this.lookedAt.add(id);
    try {
      const automation = this.deps.automations.find(id);
      if (!automation?.enabled || automation.target.kind !== 'issues') return;
      const { retryAt } = this.deps.issues.readState(id);
      if (isReadHeld(retryAt, this.deps.clock.now())) return;
      const issues = automation as IssueAutomation;
      if (issues.trigger.kind === 'schedule') await this.atItsTime(issues);
      else await this.watch(issues);
    } catch (err) {
      this.deps.warn(`[automations] the issues of automation ${id} could not be looked at: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.lookedAt.delete(id);
    }
  }

  private async watch(automation: IssueAutomation): Promise<void> {
    const { lastCheckedAt } = this.deps.issues.readState(automation.id);
    // A time ahead of the clock is of one that was set back since: it says nothing of how long ago the read was.
    const ago = lastCheckedAt === null ? null : this.deps.clock.now() - Date.parse(lastCheckedAt);
    if (ago !== null && ago >= 0 && ago < READ_EVERY_MS) return;
    const free = WAITING_MAX - this.deps.fires.countWaitingApproval(automation.id);
    // With no room nothing is read: what is there is taken by a later look, oldest first.
    if (free <= 0) return;
    const since = this.sinceOf(automation);
    const read = await this.read(automation, since, free);
    if (!read) return;
    const { found } = read;
    await this.write(automation.id, since, (current) => {
      const taken: number[] = [];
      for (const issue of found) {
        this.deps.automations.transaction(() => {
          if (!issue.tooLarge && this.deps.fires.countWaitingApproval(current.id) >= WAITING_MAX) return;
          if (!this.deps.fires.markSeen(current.id, issue.key)) return;
          this.record(current, since, issue, null);
          if (!issue.tooLarge) taken.push(issue.input.issue!.number);
        });
      }
      this.keepPlace(current.id, since, read.resume);
      this.noteRead(current.id, read);
      this.tell(current, taken, found.length > 0);
    });
  }

  /** A scheduled time: one issue, the oldest nothing was made of. */
  private async atItsTime(automation: IssueAutomation): Promise<void> {
    const { trigger } = automation;
    if (trigger.kind !== 'schedule') return;
    const waitingFor = this.deps.automations.nextAt(automation.id);
    if (waitingFor === null) throw new Error(`Automation ${automation.id} is on and waits for no time`);
    const time = dueTime(trigger, new Date(waitingFor), new Date(this.deps.clock.now()));
    if (!time) return;
    const since = this.sinceOf(automation);
    const { due } = time;
    const nextAt = time.nextAt.toISOString();
    if (!due) return this.write(automation.id, since, () => this.deps.automations.setNextAt(automation.id, nextAt));
    const at = due.at.toISOString();

    // Looked at before anything is read: a time that is passed over takes no issue.
    let passedOver = false;
    await this.write(automation.id, since, (current) => {
      const skipped = due.missed ? 'hub_was_stopped' : this.skippedAs(current);
      if (skipped === null) return;
      passedOver = true;
      this.deps.automations.transaction(() => {
        this.deps.automations.setNextAt(current.id, nextAt);
        if (this.deps.fires.markSeen(current.id, `at:${at}`)) this.recordNothing(current, since, at, skipped);
      });
      this.tell(current, [], true);
    });
    if (passedOver) return;

    const read = await this.read(automation, since, 1);
    if (!read) return;
    const { found } = read;
    await this.write(automation.id, since, (current) => {
      // Another save or an earlier look took the time.
      if (this.deps.automations.nextAt(current.id) !== waitingFor) return;
      // Nothing to choose and more to read: the time stays, and the next look goes on before anything is said of it.
      if (read.resume !== null && !found.some((issue) => !issue.tooLarge)) {
        this.keepPlace(current.id, since, read.resume);
        return this.noteRead(current.id, read);
      }
      const taken: number[] = [];
      this.deps.automations.transaction(() => {
        this.deps.automations.setNextAt(current.id, nextAt);
        // The oldest is chosen, so the next time starts from the first page.
        this.places.delete(current.id);
        this.noteRead(current.id, read);
        if (!this.deps.fires.markSeen(current.id, `at:${at}`)) return;
        const skipped = this.skippedAs(current);
        if (skipped !== null) return this.recordNothing(current, since, at, skipped);
        for (const issue of found) {
          if (!this.deps.fires.markSeen(current.id, issue.key)) continue;
          this.record(current, since, issue, at);
          if (issue.tooLarge) continue;
          taken.push(issue.input.issue!.number);
          return;
        }
        this.recordNothing(current, since, at, 'no_target');
      });
      this.tell(current, taken, true);
    });
  }

  private skippedAs(automation: Automation): string | null {
    const refusal = inTheWay(automation, this.deps.runner, this.deps.check);
    return refusal?.type === 'skip' ? refusal.reason : null;
  }

  /**
   * The issues nothing was made of, oldest first, until `wanted` of them can be taken: those dealt with are read past,
   * however many they are. It goes on from where the read before stopped, and a read cut short keeps what it got. Null
   * when no page could be read, which is written down as a failure.
   */
  private async read(automation: IssueAutomation, since: Since, wanted: number): Promise<Read | null> {
    const { target } = automation;
    const place = this.places.get(automation.id);
    let next = place?.since === sinceKey(since) ? place.page : 1;
    const from = next;
    const found = new Map<string, Found>();
    const read = (resume: number | null, waitMs: number | null): Read => ({ found: [...found.values()], resume, waitMs });
    try {
      const repository = this.deps.projectRepo.findRepositoryById(target.repositoryId);
      if (!repository) throw new Error('The repository is not registered any more');
      const seen = this.deps.issues.seen(automation.id);
      let usable = 0;
      for await (const { page, issues, last } of openIssuePages(this.deps.reader, repository, target.labels, from)) {
        next = page;
        const byNumber = new Map(issues.map((issue) => [issue.number, issue]));
        for (const number of [...byNumber.keys()].sort((a, b) => a - b)) {
          const key = issueKey(repository.id, number);
          if (seen.has(key) || found.has(key)) continue;
          const copy = issueInput(repository, byNumber.get(number)!, this.isoNow());
          found.set(key, { key, ...copy });
          if (!copy.tooLarge) usable += 1;
          // The rest of this page is for the next read.
          if (usable === wanted) return read(page, null);
        }
        next = page + 1;
        if (last) return read(null, null);
      }
      return read(null, null);
    } catch (err) {
      if (next === from) {
        await this.readFailed(automation.id, since, err);
        return null;
      }
      this.deps.warn(`[automations] the read of automation ${automation.id} stopped at page ${next} (${readFailure(err)})`);
      return read(next, err instanceof GitProviderHttpError ? err.retryAfterMs : null);
    }
  }

  private keepPlace(id: number, since: Since, page: number | null): void {
    if (page === null) this.places.delete(id);
    else this.places.set(id, { since: sinceKey(since), page });
  }

  /** A read that got somewhere is no failure, also one the provider cut short and asked to be waited for. */
  private noteRead(id: number, { waitMs }: Read): void {
    this.deps.issues.noteRead(id, this.isoNow());
    if (waitMs !== null) this.deps.issues.holdReads(id, readHoldUntil(this.deps.clock.now(), waitMs));
  }

  private async readFailed(id: number, since: Since, err: unknown): Promise<void> {
    this.deps.warn(`[automations] the issues of automation ${id} could not be read (${readFailure(err)})`);
    const asked = err instanceof GitProviderHttpError ? err.retryAfterMs : null;
    await this.write(id, since, (current) => {
      const retryAt = readHoldUntil(this.deps.clock.now(), Math.max(READ_EVERY_MS, asked ?? 0));
      if (this.deps.issues.noteReadFailure(current.id, this.isoNow(), retryAt) !== FAILURES_TO_TELL) return;
      const { threadId, projectId } = current;
      this.deps.notificationBus.emit({ type: 'automation:issues_unreadable', payload: { automationId: current.id, threadId, projectId } });
    });
  }

  private sinceOf({ id, rev }: Automation): Since {
    return { rev, approvalNo: this.deps.automations.approvalNo(id) };
  }

  /** Runs `write` in the automation's lock, if it is still on as it was read for and nothing is taking it away. */
  private write(id: number, since: Since, write: (automation: Automation) => void): Promise<void> {
    return this.deps.runner.locked(id, async () => {
      if (this.closed || this.deps.isBlocked()) return;
      const automation = this.deps.automations.find(id);
      if (!automation?.enabled || automation.rev !== since.rev || this.deps.automations.approvalNo(id) !== since.approvalNo) return;
      if (this.deps.threads.find(automation.threadId)?.archivedAt !== null) return;
      if (this.deps.runner.isHeld(id) || this.deps.threadArchive.isArchiving(automation.threadId)) return;
      write(automation);
    });
  }

  private record(automation: Automation, since: Since, issue: Found, dueAt: string | null): void {
    this.deps.fires.insertIssue({
      automationId: automation.id, number: this.deps.fires.nextNumber(automation.id), automationRev: since.rev,
      approvalNo: since.approvalNo, dueAt, sourceKey: issue.key, input: issue.input, startRequestId: randomUUID(),
    }, issue.tooLarge ? 'skipped' : 'waiting_approval', issue.tooLarge ? 'input_too_large' : null);
  }

  /** A time nothing was chosen at. */
  private recordNothing(automation: Automation, since: Since, at: string, reason: string): void {
    const number = this.deps.fires.nextNumber(automation.id);
    this.deps.fires.insertIssue({
      automationId: automation.id, number, automationRev: since.rev, approvalNo: since.approvalNo, dueAt: at, sourceKey: `at:${at}`,
      input: { title: `${automation.name} #${number}`, request: '', author: null, fetchedAt: this.isoNow() },
      startRequestId: randomUUID(),
    }, 'skipped', reason);
  }

  /** One notice for all a look found waiting. */
  private tell(automation: Automation, numbers: number[], recorded: boolean): void {
    const { id, threadId, projectId } = automation;
    if (recorded) this.deps.notificationBus.emit({ type: 'thread:updated', payload: { threadId } });
    if (numbers.length === 0) return;
    this.deps.notificationBus.emit({ type: 'automation:approval_waiting', payload: { automationId: id, threadId, projectId, numbers } });
  }

  private isoNow(): string {
    return new Date(this.deps.clock.now()).toISOString();
  }
}
