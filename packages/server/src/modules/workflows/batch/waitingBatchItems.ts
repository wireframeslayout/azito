import { createHash } from 'crypto';
import type { SqliteDatabase } from '../../../shared/db/Database';
import { SqliteStepsRunStore } from '../steps/SqliteStepsRunStore';
import { fixUsed } from './applyMerge';
import { dependentsOf } from './decideBatch';
import { runPlace } from './mergePlaces';
import { SqliteRunItemRepository, type RunAttempt, type RunItem } from './SqliteRunItemRepository';

/** An item as it is shown to the person who is asked about it, or was. */
export interface WaitingBatchItem {
  item: RunItem;
  /** False once it waits for nothing any more. */
  open: boolean;
  rev: string;
  parentThreadId: number;
  projectId: number;
  threadTitle: string;
  attempt: RunAttempt | null;
  /** A conflict of a merge would be put to the person: the item's one fix has been made. */
  fixUsed: boolean;
  /** The unsettled sub-threads that wait for this one, directly or through others. */
  dependents: Array<{ threadId: number; title: string }>;
  createdAt: string;
}

/** What an answer is bound to: the attempt, the reason it failed with, and what else a choice would take with it. */
function revOf(item: RunItem, attempt: RunAttempt | null, dependents: readonly RunItem[]): string {
  const asked = JSON.stringify([item.reason, item.seenHead, dependents.map((each) => each.threadId)]);
  return `${attempt?.id ?? 0}:${createHash('sha256').update(asked).digest('hex').slice(0, 16)}`;
}

/** The folders and commits a person is shown about a merge that stopped. */
export interface WaitingMerge {
  parent: { path: string | null; branch: string | null };
  sub: { path: string | null; branch: string | null };
  /** The commit the batch takes the parent's branch to be at, and the one it was found at instead. */
  knownHead: string | null;
  seenHead: string | null;
}

/** The items of the batches that wait for a person. */
export class WaitingBatchItems {
  private readonly items: SqliteRunItemRepository;
  private readonly store: SqliteStepsRunStore;

  constructor(private readonly db: SqliteDatabase) {
    this.items = new SqliteRunItemRepository(db);
    this.store = new SqliteStepsRunStore(db);
  }

  list(): WaitingBatchItem[] {
    const ids = this.db.prepare("SELECT id FROM run_items WHERE state = 'confirm' AND ended_at IS NULL ORDER BY id").all() as Array<{ id: number }>;
    return ids.map(({ id }) => this.find(id)!).filter((entry) => entry.open);
  }

  /** Null for an item that did not stop at its merge. */
  merge({ item, attempt }: WaitingBatchItem): WaitingMerge | null {
    const childRunId = attempt?.childRunId;
    if (!item.reason?.startsWith('merge_') || !childRunId) return null;
    const row = this.db.prepare('SELECT run_id AS runId, batch_head AS head FROM run_steps WHERE id = ?')
      .get(item.runStepId) as { runId: number; head: string | null };
    const folderOf = (runId: number) => {
      const { path, branch } = runPlace(this.db, runId);
      return { path, branch };
    };
    return { parent: folderOf(row.runId), sub: folderOf(childRunId), knownHead: row.head, seenHead: item.seenHead };
  }

  find(itemId: number): WaitingBatchItem | null {
    const item = this.items.get(itemId);
    if (!item) return null;
    const parent = this.db.prepare(`
      SELECT r.id AS runId, r.task_id AS threadId, t.project_id AS projectId, t.archived_at AS archivedAt, s.state AS rowState
      FROM run_steps s JOIN runs r ON r.id = s.run_id JOIN tasks t ON t.id = r.task_id WHERE s.id = ?
    `).get(item.runStepId) as { runId: number; threadId: number; projectId: number; archivedAt: string | null; rowState: string };
    const titles = new Map((this.db.prepare('SELECT t.id, t.title FROM run_items i JOIN tasks t ON t.id = i.thread_id WHERE i.run_step_id = ?')
      .all(item.runStepId) as Array<{ id: number; title: string }>).map((row) => [row.id, row.title]));
    const attempt = this.items.latestAttempt(itemId);
    const dependents = dependentsOf(this.items.list(item.runStepId), item.threadId);
    const open = item.state === 'confirm' && item.endedAt === null && parent.rowState === 'running' && parent.archivedAt === null
      && this.store.isActive({ taskId: parent.threadId, runId: parent.runId });
    return {
      item,
      open,
      rev: revOf(item, attempt, dependents),
      parentThreadId: parent.threadId,
      projectId: parent.projectId,
      threadTitle: titles.get(item.threadId)!,
      attempt,
      fixUsed: fixUsed(this.items, itemId),
      dependents: dependents.map((each) => ({ threadId: each.threadId, title: titles.get(each.threadId)! })),
      createdAt: attempt?.endedAt ?? item.createdAt,
    };
  }
}
