// The watch's part ends with the record of a fire that waits for a person: it reads, then takes the lock, looks again and
// writes. No lock is held while the provider is waited for.
import { randomUUID } from 'crypto';
import type { Clock } from '../../held-answers/HeldAnswerService';
import type { NotificationBus } from '../../notifications/NotificationBus';
import { GitProviderHttpError, type RemoteIssue } from '../../git/providers/types';
import type { IProjectRepository, ProjectRepositoryWithToken } from '../../projects/Project';
import type { SqliteThreadRepository } from '../../threads/SqliteThreadRepository';
import type { ThreadArchiveService } from '../../threads/ThreadArchiveService';
import type { Automation } from '../Automation';
import type { AutomationFireRunner } from '../AutomationFireRunner';
import { inTheWay, type DueCheckDeps } from '../checkDueFire';
import { dueTime } from '../dueTime';
import type { SqliteAutomationFireRepository } from '../SqliteAutomationFireRepository';
import type { SqliteAutomationRepository } from '../SqliteAutomationRepository';
import { selectedAuthor } from './allowedAuthors';
import { approvalNeed, type ApprovalNeed, type ApprovalWhy } from './approvalNeed';
import type { IssuesTarget } from './issueInput';
import { ReadPlaces, type LeftBehind, type RoomKind } from './ReadPlaces';
import { isReadHeld, readHoldUntil } from './readHold';
import { readFailure, type IssueReader } from './readOpenIssues';
import { readUnseen, type Room, type Unseen, type UnseenRead } from './readUnseen';
import type { SqliteAutomationIssueRepository } from './SqliteAutomationIssueRepository';

/** How long after one look the next one comes. */
export const WATCH_EVERY_MS = 30_000;
/** How often the issues of an automation started by them are read. */
export const READ_EVERY_MS = 5 * 60_000;
/** The most fires of one automation that wait for a person. */
export const WAITING_MAX = 20;
/** The most fires of one automation started without approval that wait to be started. */
export const UNATTENDED_MAX = 30;
/** Reads in a row that fail before it is told of. */
const FAILURES_TO_TELL = 3;

export interface AutomationIssueWatchDeps {
  automations: Pick<SqliteAutomationRepository, 'transaction' | 'enabledIds' | 'find' | 'approvalNo' | 'nextAt' | 'setNextAt'>;
  issues: Pick<SqliteAutomationIssueRepository, 'seen' | 'readState' | 'noteRead' | 'noteReadFailure' | 'holdReads'>;
  fires: Pick<SqliteAutomationFireRepository, 'markSeen' | 'nextNumber' | 'insertIssue' | 'countWaitingApproval' | 'countQueuedUnattended'>;
  reader: Pick<IssueReader, 'listIssues' | 'getIssueProvenance'>;
  projectRepo: Pick<IProjectRepository, 'findRepositoryById'>;
  threads: Pick<SqliteThreadRepository, 'find'>;
  threadArchive: Pick<ThreadArchiveService, 'isArchiving'>;
  runner: Pick<AutomationFireRunner, 'locked' | 'isHeld' | 'atWork' | 'runOf' | 'recover'>;
  /** What says whether a time finds the automation waiting for a person or at its most. */
  check: Pick<DueCheckDeps, 'fires' | 'store'>;
  isBlocked(): boolean;
  notificationBus: Pick<NotificationBus, 'emit'>;
  clock: Clock;
  warn(message: string): void;
}

type IssueAutomation = Automation & { target: IssuesTarget };

/** An issue a read found, with whether a person is asked about it. */
type Judged = Unseen & { need: ApprovalNeed };

type Read = UnseenRead & { repository: ProjectRepositoryWithToken; from: number };

type Free = Record<RoomKind, number>;

const ASKED: ApprovalNeed = { required: true, why: null, retryAfterMs: null };

/** What a read was made for: what is written has to be for the same. */
interface Since {
  rev: number;
  approvalNo: number;
}

const sinceKey = ({ rev, approvalNo }: Since): string => `${rev}:${approvalNo}`;

export class AutomationIssueWatch {
  private timer: unknown = null;
  private readonly lookedAt = new Set<number>();
  private readonly places = new ReadPlaces();
  /**
   * Issues of allowed authors that have to be asked about and found no room to be: their record is not read again. Memory
   * only, and of the settings and approval as `places`.
   */
  private readonly toAsk = new Map<number, { since: string; why: Map<string, ApprovalWhy | null> }>();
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
    // Those waiting for a person can be more than the most: one asked about again is not turned away.
    const free: Free = {
      toAsk: Math.max(0, WAITING_MAX - this.deps.fires.countWaitingApproval(automation.id)),
      toStart: automation.target.allowedAuthors.length > 0
        ? Math.max(0, UNATTENDED_MAX - this.deps.fires.countQueuedUnattended(automation.id)) : 0,
    };
    // With no room nothing is read: what is there is taken by a later look, oldest first.
    if (free.toAsk === 0 && free.toStart === 0) return;
    const since = this.sinceOf(automation);
    const read = await this.read(automation, since, free, (repository) => this.roomFor(automation, since, repository, free));
    if (!read) return;
    const judged = await this.judge(automation, since, read);
    let toStart = false;
    await this.write(automation.id, since, (current) => {
      const taken: number[] = [];
      // Those whose record was not read are of allowed authors.
      const left: LeftBehind[] = [
        ...read.left,
        ...read.found.filter(({ key }) => !judged.some((issue) => issue.key === key))
          .map(({ page }) => ({ page, kind: 'toStart' as const })),
      ];
      for (const issue of judged) {
        this.deps.automations.transaction(() => {
          if (!issue.tooLarge && !this.hasRoom(current.id, issue.need)) {
            left.push({ page: issue.page, kind: issue.need.required ? 'toAsk' : 'toStart' });
            if (issue.need.required) this.remember(current.id, since, issue.key, issue.need.why);
            return;
          }
          if (!this.deps.fires.markSeen(current.id, issue.key)) return;
          this.record(current, since, issue, null);
          if (issue.tooLarge) return;
          if (issue.need.required) taken.push(issue.input.issue!.number);
          else toStart = true;
        });
      }
      this.keepPlace(current.id, since, read, left);
      this.noteRead(current.id, read, judged);
      this.tell(current, taken, judged.length > 0);
    });
    // Outside the lock, which the runner takes.
    if (toStart) void this.deps.runner.recover();
  }

  private hasRoom(automationId: number, need: ApprovalNeed): boolean {
    return need.required
      ? this.deps.fires.countWaitingApproval(automationId) < WAITING_MAX
      : this.deps.fires.countQueuedUnattended(automationId) < UNATTENDED_MAX;
  }

  /** An allowed author's issue takes room among those to start, unless it is known to need a person. */
  private roomFor({ id, target }: IssueAutomation, since: Since, repository: ProjectRepositoryWithToken, free: Free): Room {
    const left = { ...free };
    const known = this.knownToAsk(id, since);
    return {
      take: (issue: RemoteIssue, key: string) => {
        const kind: RoomKind = !known.has(key) && selectedAuthor(repository, target.allowedAuthors, issue.user.id) ? 'toStart' : 'toAsk';
        const taken = left[kind] > 0;
        if (taken) left[kind] -= 1;
        return { kind, taken };
      },
      full: () => left.toAsk === 0 && left.toStart === 0,
    };
  }

  private knownToAsk(automationId: number, since: Since): Map<string, ApprovalWhy | null> {
    const kept = this.toAsk.get(automationId);
    return kept?.since === sinceKey(since) ? kept.why : new Map();
  }

  private remember(automationId: number, since: Since, key: string, why: ApprovalWhy | null): void {
    this.toAsk.set(automationId, { since: sinceKey(since), why: this.knownToAsk(automationId, since).set(key, why) });
  }

  /**
   * Whether a person is asked about each, outside the lock. Once the provider asks to be left alone the rest of the allowed
   * authors' issues are left for a later look.
   */
  private async judge({ id, target }: IssueAutomation, since: Since, { found, repository }: Read): Promise<Judged[]> {
    const known = this.knownToAsk(id, since);
    const judged: Judged[] = [];
    let held = false;
    for (const unseen of found) {
      if (unseen.tooLarge) judged.push({ ...unseen, need: ASKED });
      else if (known.has(unseen.key)) judged.push({ ...unseen, need: { required: true, why: known.get(unseen.key)!, retryAfterMs: null } });
      else if (!held || !selectedAuthor(repository, target.allowedAuthors, unseen.issue.user.id)) {
        const need = await approvalNeed(unseen.issue, repository, target.allowedAuthors, this.deps);
        if (need.required && need.retryAfterMs !== null) held = true;
        judged.push({ ...unseen, need });
      }
    }
    return judged;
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
      // The next time chooses the oldest again, from the first page.
      this.places.forget(current.id);
      this.deps.automations.transaction(() => {
        this.deps.automations.setNextAt(current.id, nextAt);
        if (this.deps.fires.markSeen(current.id, `at:${at}`)) this.recordNothing(current, since, at, skipped);
      });
      this.tell(current, [], true);
    });
    if (passedOver) return;

    let chosen = false;
    const oldest: Room = { take: () => ({ kind: 'toAsk', taken: !chosen && (chosen = true) }), full: () => chosen };
    const read = await this.read(automation, since, { toAsk: 1, toStart: 1 }, () => oldest);
    if (!read) return;
    const { found } = read;
    const judged = await this.judge(automation, since, read);
    let toStart = false;
    await this.write(automation.id, since, (current) => {
      // Another save or an earlier look took the time.
      if (this.deps.automations.nextAt(current.id) !== waitingFor) return;
      // Nothing to choose and more to read: the time stays, and the next look goes on before anything is said of it.
      if (read.resume !== null && !found.some((issue) => !issue.tooLarge)) {
        this.keepPlace(current.id, since, read, read.left);
        return this.noteRead(current.id, read, judged);
      }
      const taken: number[] = [];
      this.deps.automations.transaction(() => {
        this.deps.automations.setNextAt(current.id, nextAt);
        // The oldest is chosen, so the next time starts from the first page.
        this.places.forget(current.id);
        this.noteRead(current.id, read, judged);
        if (!this.deps.fires.markSeen(current.id, `at:${at}`)) return;
        const skipped = this.skippedAs(current);
        if (skipped !== null) return this.recordNothing(current, since, at, skipped);
        for (const issue of judged) {
          if (!issue.tooLarge && !issue.need.required && !this.hasRoom(current.id, issue.need)) {
            return this.recordNothing(current, since, at, 'busy');
          }
          if (!this.deps.fires.markSeen(current.id, issue.key)) continue;
          this.record(current, since, issue, at);
          if (issue.tooLarge) continue;
          if (issue.need.required) taken.push(issue.input.issue!.number);
          else toStart = true;
          return;
        }
        this.recordNothing(current, since, at, 'no_target');
      });
      this.tell(current, taken, true);
    });
    if (toStart) void this.deps.runner.recover();
  }

  private skippedAs(automation: Automation): string | null {
    const refusal = inTheWay(automation, this.deps.runner, this.deps.check);
    return refusal?.type === 'skip' ? refusal.reason : null;
  }

  /**
   * Goes on from where the read before stopped. Null when no page could be read, which is written down as a failure; the
   * next read then starts over, as the page it was at may never be read.
   */
  private async read(
    automation: IssueAutomation, since: Since, free: Free, roomIn: (repository: ProjectRepositoryWithToken) => Room,
  ): Promise<Read | null> {
    const { id, target } = automation;
    const from = this.places.from(id, sinceKey(since), free);
    try {
      const repository = this.deps.projectRepo.findRepositoryById(target.repositoryId);
      if (!repository) throw new Error('The repository is not registered any more');
      const read = await readUnseen({
        reader: this.deps.reader, repository, labels: target.labels, from,
        seen: this.deps.issues.seen(id), room: roomIn(repository), fetchedAt: () => this.isoNow(), warn: this.deps.warn,
      });
      return { ...read, repository, from };
    } catch (err) {
      this.places.forget(id);
      await this.readFailed(id, since, err);
      return null;
    }
  }

  private keepPlace(id: number, since: Since, { from, resume }: Read, left: LeftBehind[]): void {
    this.places.keep(id, sinceKey(since), { from, resume, left });
  }

  /**
   * A read that got somewhere is no failure, also one the provider cut short and asked to be waited for. The wait asked for,
   * by the pages or by a record of edits, is written after the read, which clears the one before.
   */
  private noteRead(id: number, { waitMs }: Read, judged: Judged[]): void {
    this.deps.issues.noteRead(id, this.isoNow());
    const waits = [waitMs, ...judged.map(({ need }) => (need.required ? need.retryAfterMs : null))].filter((wait) => wait !== null);
    if (waits.length > 0) this.deps.issues.holdReads(id, readHoldUntil(this.deps.clock.now(), Math.max(...waits)));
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

  private record(automation: Automation, since: Since, issue: Judged, dueAt: string | null): void {
    const { tooLarge, need } = issue;
    const made = {
      automationId: automation.id, number: this.deps.fires.nextNumber(automation.id), automationRev: since.rev,
      approvalNo: since.approvalNo, dueAt, sourceKey: issue.key, input: issue.input, startRequestId: randomUUID(),
      unattendedAuthorId: tooLarge || need.required ? null : need.authorId,
    };
    if (tooLarge) this.deps.fires.insertIssue(made, 'skipped', 'input_too_large');
    else if (need.required) this.deps.fires.insertIssue(made, 'waiting_approval', need.why);
    else this.deps.fires.insertIssue(made, 'reserved', null);
  }

  /** A time nothing was chosen at. */
  private recordNothing(automation: Automation, since: Since, at: string, reason: string): void {
    const number = this.deps.fires.nextNumber(automation.id);
    this.deps.fires.insertIssue({
      automationId: automation.id, number, automationRev: since.rev, approvalNo: since.approvalNo, dueAt: at, sourceKey: `at:${at}`,
      input: { title: `${automation.name} #${number}`, request: '', author: null, fetchedAt: this.isoNow() },
      startRequestId: randomUUID(), unattendedAuthorId: null,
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
