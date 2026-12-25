// A change of a page touches the database, the file and git, which cannot be written at once. Each change is written down
// first and its key goes into the commit, so a change cut short at any point is finished (or undone) later.
import { randomBytes } from 'node:crypto';
import { parsePage } from './pageFormat';
import type { SqliteWikiIndexRepository } from './SqliteWikiIndexRepository';
import type { SqliteWikiRepository } from './SqliteWikiRepository';
import { pagePath, type WikiFiles } from './WikiFiles';
import type { WikiGit } from './WikiGit';
import type { OperationRecord } from './wikiRecords';
import type { OperationKind } from './wikiTypes';

export interface PlannedChange {
  folder: string;
  pageId: string;
  kind: OperationKind;
  /** The file as it shall be; null removes it. */
  content: string | null;
  proposalId?: number;
  targetOperationId?: number;
  auto?: boolean;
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
    const file = pagePath(change.folder, change.pageId);
    const id = this.store.insertOperation({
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
    });
    const op = this.store.findOperation(id)!;
    try {
      await this.perform(op);
    } catch (err) {
      // The caller learns of the failure, so the change must not happen later by itself.
      await this.abandon(op);
      throw err;
    }
    return id;
  }

  /** Finishes what a dead process (or a failed cleanup) left behind. */
  async reconcile(): Promise<void> {
    for (const op of this.store.unfinishedOperations()) {
      const commit = await this.git.findCommit(op.key);
      if (commit) {
        this.complete(op, commit);
      } else if (await this.git.committed(pagePath(op.folder, op.pageId)) !== op.committedBefore) {
        this.log.warn(`[wiki] operation ${op.id} was not finished and the page changed since: dropped`);
        await this.abandon(op);
      } else {
        await this.redo(op);
      }
    }
  }

  private async redo(op: OperationRecord): Promise<void> {
    try {
      await this.perform(op);
    } catch (err) {
      this.log.warn(`[wiki] operation ${op.id} could not be finished: ${(err as Error).message}`);
      await this.abandon(op);
    }
  }

  private async perform(op: OperationRecord): Promise<void> {
    const file = pagePath(op.folder, op.pageId);
    this.files.write(file, op.afterContent);
    const commit = await this.git.commit(file, `${op.kind}${op.auto ? ' (auto)' : ''}: ${file}`, op.key);
    this.complete(op, commit);
  }

  private async abandon(op: OperationRecord): Promise<void> {
    const commit = await this.git.findCommit(op.key);
    if (commit) {
      this.complete(op, commit);
      return;
    }
    const file = pagePath(op.folder, op.pageId);
    await this.git.unstage(file);
    this.files.write(file, op.beforeContent);
    this.store.failOperation(op.id);
  }

  /** Everything the database learns from a commit, at once. */
  private complete(op: OperationRecord, commit: string): void {
    this.store.transaction(() => {
      this.store.finishOperation(op.id, commit);
      if (op.kind === 'review') this.store.markReviewed(op.folder, op.pageId);
      if (op.kind === 'revert' && op.targetOperationId !== null) this.store.markReverted(op.targetOperationId);
      if (op.kind === 'apply' && op.proposalId !== null) this.store.setProposalStatus(op.proposalId, 'applied');
      if (op.afterContent === null) this.index.remove(op.folder, op.pageId);
      else this.index.upsert(op.folder, op.pageId, parsePage(op.afterContent));
    });
  }
}
