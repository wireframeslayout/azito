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
  issues: Pick<SqliteAutomationIssueRepository, 'seen' | 'readState' | 'noteRead' | 'noteReadFailure'>;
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

/** What a read was made for: what is written has to be for the same. */
interface Since {
  rev: number;
  approvalNo: number;
}

export class AutomationIssueWatch {
  private timer: unknown = null;
  private readonly lookedAt = new Set<number>();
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
      if (retryAt !== null && Date.parse(retryAt) > this.deps.clock.now()) return;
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
    if (lastCheckedAt !== null && this.deps.clock.now() - Date.parse(lastCheckedAt) < READ_EVERY_MS) return;
    const free = WAITING_MAX - this.deps.fires.countWaitingApproval(automation.id);
    // With no room nothing is read: what is there is taken by a later look, oldest first.
    if (free <= 0) return;
    const since = this.sinceOf(automation);
    const found = await this.read(automation, since, free);
    if (!found) return;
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
      this.deps.issues.noteRead(current.id, this.isoNow());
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

    const found = await this.read(automation, since, 1);
    if (!found) return;
    await this.write(automation.id, since, (current) => {
      // Another save or an earlier look took the time.
      if (this.deps.automations.nextAt(current.id) !== waitingFor) return;
      const taken: number[] = [];
      this.deps.automations.transaction(() => {
        this.deps.automations.setNextAt(current.id, nextAt);
        this.deps.issues.noteRead(current.id, this.isoNow());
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
   * however many they are. Null when the read failed, which is written down.
   */
  private async read(automation: IssueAutomation, since: Since, wanted: number): Promise<Found[] | null> {
    const { target } = automation;
    try {
      const repository = this.deps.projectRepo.findRepositoryById(target.repositoryId);
      if (!repository) throw new Error('The repository is not registered any more');
      const seen = this.deps.issues.seen(automation.id);
      const found = new Map<string, Found>();
      let usable = 0;
      for await (const page of openIssuePages(this.deps.reader, repository, target.labels)) {
        for (const issue of [...page].sort((a, b) => a.number - b.number)) {
          const key = issueKey(repository.id, issue.number);
          if (seen.has(key) || found.has(key)) continue;
          const copy = issueInput(repository, issue, this.isoNow());
          found.set(key, { key, ...copy });
          if (!copy.tooLarge) usable += 1;
          if (usable === wanted) return [...found.values()];
        }
      }
      return [...found.values()];
    } catch (err) {
      await this.readFailed(automation.id, since, err);
      return null;
    }
  }

  private async readFailed(id: number, since: Since, err: unknown): Promise<void> {
    this.deps.warn(`[automations] the issues of automation ${id} could not be read (${readFailure(err)})`);
    const asked = err instanceof GitProviderHttpError ? err.retryAfterMs : null;
    await this.write(id, since, (current) => {
      const retryAt = new Date(this.deps.clock.now() + Math.max(READ_EVERY_MS, asked ?? 0)).toISOString();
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
