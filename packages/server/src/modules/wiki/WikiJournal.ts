// A change of a page touches the database, the file and git, which cannot be written at once. Each change is written down
// first and its key goes into the commit, so a change cut short at any point is settled later. A change that was answered
// as failed never happens; one the process died in is finished, unless something else changed the page since.
import { randomBytes } from 'node:crypto';
import { parsePage } from './pageFormat';
import { rebasePending } from './proposalRebase';
import type { SqliteWikiIndexRepository } from './SqliteWikiIndexRepository';
import type { SqliteWikiRepository } from './SqliteWikiRepository';
import { pagePath, type WikiFiles } from './WikiFiles';
import type { WikiGit } from './WikiGit';
import type { OperationRecord } from './wikiRecords';
import type { OperationKind, PageContent } from './wikiTypes';

export interface PlannedChange {
  folder: string;
  pageId: string;
  kind: OperationKind;
  /** The file as it shall be; null removes it. */
  content: string | null;
  proposalId?: number;
  targetOperationId?: number;
  auto?: boolean;
  /** What a person has seen once it is in; omitted leaves it. */
  seenAfter?: string;
  autoApply?: 'block' | 'allow';
}

export class WikiJournal {
  constructor(
    private readonly store: SqliteWikiRepository,
    private readonly index: SqliteWikiIndexRepository,
    private readonly files: WikiFiles,
    private readonly git: WikiGit,
    private readonly log: { warn(message: string): void },
  ) {}

  /** Returns the operation's number. The caller holds the wiki's lock. */
  async execute(change: PlannedChange): Promise<number> {
    this.git.assertNotLocked();
    const id = await this.record(change);
    await this.attempt(this.store.findOperation(id)!);
    return id;
  }

  /** Settles what a dead process (or a failed clean-up) left behind. */
  async reconcile(): Promise<void> {
    for (const op of this.store.unfinishedOperations()) {
      const commit = await this.git.findCommit(op.key);
      if (commit) await this.completeFound(op, commit);
      else if (op.status === 'cancelling') this.putBack(op);
      else if (await this.changedSince(op)) this.conflict(op);
      else if (op.auto && !this.isAutoStillAllowed(op)) this.putBack(op);
      else await this.redo(op);
    }
  }

  private async record(change: PlannedChange): Promise<number> {
    const file = pagePath(change.folder, change.pageId);
    return this.store.insertOperation({
      key: `op-${Date.now()}-${randomBytes(6).toString('hex')}`,
      folder: change.folder,
      pageId: change.pageId,
      kind: change.kind,
      proposalId: change.proposalId ?? null,
      targetOperationId: change.targetOperationId ?? null,
      auto: change.auto === true,
      beforeContent: this.files.read(file),
      afterContent: change.content,
      committedBefore: await this.git.committed(file),
      seenAfter: change.seenAfter ?? null,
      autoApply: change.autoApply ?? null,
    });
  }

  /**
   * Performs the change; throws when it did not happen. Before anything else is asked, it is written down that the change
   * was answered as failed: from then on a commit that is found completes it, and nothing performs it.
   */
  private async attempt(op: OperationRecord): Promise<void> {
    try {
      const file = pagePath(op.folder, op.pageId);
      this.files.write(file, op.afterContent);
      this.complete(op, await this.git.commit(file, op.afterContent, `${op.kind}${op.auto ? ' (auto)' : ''}: ${file}`, op.key));
    } catch (err) {
      this.answerFailed(op);
      const commit = await this.findCommitAfter(op, err);
      // It is in after all: saying "failed" would be wrong.
      if (commit) {
        await this.completeFound(op, commit);
        return;
      }
      this.tryPutBack(op);
      throw err;
    }
  }

  /** When even looking fails, the caller gets the first error; the next `reconcile` looks again. */
  private async findCommitAfter(op: OperationRecord, failure: unknown): Promise<string | null> {
    try {
      return await this.git.findCommit(op.key);
    } catch (err) {
      this.log.warn(`[wiki] operation ${op.id}: could not check its commit: ${(err as Error).message}`);
      throw failure;
    }
  }

  /** A commit found after the fact: the shared index may not have been brought up to it. */
  private async completeFound(op: OperationRecord, commit: string): Promise<void> {
    this.complete(op, commit);
    await this.git.syncIndex();
  }

  private async redo(op: OperationRecord): Promise<void> {
    this.git.assertNotLocked();
    try {
      await this.attempt(op);
    } catch (err) {
      this.log.warn(`[wiki] operation ${op.id} could not be finished: ${(err as Error).message}`);
    }
  }

  /** The last commit or the file is no longer what the change started from (or had already written). */
  private async changedSince(op: OperationRecord): Promise<boolean> {
    const file = pagePath(op.folder, op.pageId);
    const current = this.files.read(file);
    if (current !== op.beforeContent && current !== op.afterContent) return true;
    return await this.git.committed(file) !== op.committedBefore;
  }

  private isAutoStillAllowed(op: OperationRecord): boolean {
    return this.store.getSettings().autoApplyEnabled && !this.store.pageState(op.folder, op.pageId).autoBlocked;
  }

  /** Written down before any clean-up, so that it is never performed later. */
  private answerFailed(op: OperationRecord): void {
    this.store.transaction(() => {
      this.store.setOperationStatus(op.id, 'cancelling');
      if (op.auto && op.proposalId !== null) this.store.setProposalStatus(op.proposalId, 'failed');
    });
  }

  private tryPutBack(op: OperationRecord): void {
    try {
      this.putBack(op);
    } catch (err) {
      this.log.warn(`[wiki] operation ${op.id} could not be cleaned up yet: ${(err as Error).message}`);
    }
  }

  /** Takes back the file the change wrote, and nothing somebody else wrote. */
  private putBack(op: OperationRecord): void {
    const file = pagePath(op.folder, op.pageId);
    if (this.files.read(file) === op.afterContent) this.files.write(file, op.beforeContent);
    this.store.setOperationStatus(op.id, 'failed');
  }

  private conflict(op: OperationRecord): void {
    this.log.warn(`[wiki] operation ${op.id} was not finished and ${pagePath(op.folder, op.pageId)} was changed since: left as it is`);
    this.store.transaction(() => {
      this.store.setOperationStatus(op.id, 'conflict');
      this.store.setAutoBlocked(op.folder, op.pageId, true);
      if (op.proposalId !== null) this.store.setProposalStatus(op.proposalId, 'stale');
    });
  }

  /** Everything the database learns from a commit, at once. */
  private complete(op: OperationRecord, commit: string): void {
    const current = this.files.read(pagePath(op.folder, op.pageId));
    this.store.transaction(() => {
      this.store.finishOperation(op.id, commit);
      this.recordDecision(op, commit);
      const page = this.parseOrNull(current);
      if (page) this.index.upsert(op.folder, op.pageId, page);
      else this.index.remove(op.folder, op.pageId);
      rebasePending(this.store, op.folder, op.pageId, page);
    });
  }

  private recordDecision(op: OperationRecord, commit: string): void {
    const { folder, pageId } = op;
    // A person saw the whole page as it now is: a review, or an apply that moved what was seen onto the result.
    if (op.kind === 'review' || (op.kind === 'apply' && !op.auto && op.seenAfter === op.afterContent)) this.store.markReviewed(folder, pageId);
    if (op.kind === 'revert' && op.targetOperationId !== null) this.store.markReverted(op.targetOperationId);
    if (op.kind === 'revert' && op.targetOperationId === null) this.store.markUnreviewedReverted(folder, pageId);
    if (op.kind === 'apply' && op.proposalId !== null) this.store.setProposalStatus(op.proposalId, 'applied');
    if (op.afterContent === null) this.store.setSeen(folder, pageId, null, commit);
    else if (op.seenAfter !== null) this.store.setSeen(folder, pageId, op.seenAfter, commit);
    if (op.autoApply !== null) this.store.setAutoBlocked(folder, pageId, op.autoApply === 'block');
  }

  private parseOrNull(content: string | null): PageContent | null {
    if (content === null) return null;
    try {
      return parsePage(content);
    } catch (err) {
      this.log.warn(`[wiki] a page is not readable: ${(err as Error).message}`);
      return null;
    }
  }
}
