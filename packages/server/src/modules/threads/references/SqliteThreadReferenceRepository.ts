import type { AddReferenceBody, ThreadReference, UpdateReferenceBody } from '@azito/contract';
import type { SqliteDatabase } from '../../../shared/db/Database';
import { SqliteThreadRepository } from '../SqliteThreadRepository';
import { ThreadError } from '../Thread';
import { ThreadReferenceError, type ReferenceAuthor } from './ThreadReference';
import { automaticIssueTarget, automaticPullRequestTarget, issueLookupKeys, normalizeTarget, type NormalizedTarget } from './referenceTarget';

const MAX_REFERENCES = 500;

export interface ReferenceRow {
  id: number;
  thread_id: number;
  kind: string;
  target: string;
  target_key: string;
  title: string;
  automatic: number;
  artifact: number;
  created_by_kind: string;
  created_by_id: number | null;
  created_at: string;
}

export function toReference(row: ReferenceRow): ThreadReference {
  return {
    id: row.id,
    threadId: row.thread_id,
    // Only normalized targets are written.
    kind: row.kind,
    target: JSON.parse(row.target) as unknown,
    title: row.title,
    automatic: row.automatic === 1,
    artifact: row.artifact === 1,
    createdBy: { kind: row.created_by_kind, id: row.created_by_id },
    createdAt: row.created_at,
  } as ThreadReference;
}

const identity = (kind: string, key: string): string => `${kind} ${key}`;

export class SqliteThreadReferenceRepository {
  private readonly threads: SqliteThreadRepository;

  constructor(private readonly db: SqliteDatabase) {
    this.threads = new SqliteThreadRepository(db);
  }

  /** The threads that refer to the issue at `url`, those put away last. */
  findIssueThreads(url: string): Array<{ id: number; title: string; archived: boolean }> {
    const keys = issueLookupKeys(url);
    const rows = this.db.prepare(`SELECT t.id, COALESCE(NULLIF(t.title, ''), MAX(r.title)) AS title, t.archived_at AS archived_at
      FROM thread_references r JOIN tasks t ON t.id = r.thread_id
      WHERE (r.kind = 'issue' AND r.target_key IN (SELECT value FROM json_each(?))) OR (r.kind = 'url' AND r.target_key = ?)
      GROUP BY t.id ORDER BY (t.archived_at IS NOT NULL), t.updated_at DESC, t.id DESC`)
      .all(JSON.stringify(keys.issue), keys.url) as Array<{ id: number; title: string; archived_at: string | null }>;
    return rows.map(({ id, title, archived_at }) => ({ id, title, archived: archived_at !== null }));
  }

  list(threadId: number): ThreadReference[] {
    this.requireThread(threadId);
    const rows = this.db.prepare('SELECT * FROM thread_references WHERE thread_id = ? ORDER BY id').all(threadId) as ReferenceRow[];
    return rows.map(toReference);
  }

  /** A target already there stays one reference; `artifact: true` marks it, and nothing here takes a mark away. */
  add(threadId: number, input: AddReferenceBody, by: ReferenceAuthor): { reference: ThreadReference; created: boolean; changed: boolean } {
    return this.db.transaction(() => {
      this.requireWritableThread(threadId);
      const normalized = normalizeTarget(input);
      this.assertTargetExists(threadId, normalized);
      const existing = this.db
        .prepare('SELECT * FROM thread_references WHERE thread_id = ? AND kind = ? AND target_key = ?')
        .get(threadId, normalized.kind, normalized.key) as ReferenceRow | undefined;
      if (existing) {
        const reference = toReference(existing);
        if (!input.artifact || reference.artifact) return { reference, created: false, changed: false };
        this.db.prepare('UPDATE thread_references SET artifact = 1 WHERE id = ?').run(existing.id);
        return { reference: { ...reference, artifact: true }, created: false, changed: true };
      }
      const { n } = this.db.prepare('SELECT COUNT(*) AS n FROM thread_references WHERE thread_id = ?').get(threadId) as { n: number };
      if (n >= MAX_REFERENCES) {
        throw new ThreadReferenceError('reference_limit', `A thread holds at most ${MAX_REFERENCES} references`);
      }
      const id = this.insert(threadId, normalized, {
        title: input.title ?? '',
        automatic: false,
        artifact: input.artifact === true,
        createdByKind: by.kind,
        createdById: by.kind === 'session' ? by.sessionId : null,
      });
      return { reference: this.require(threadId, id), created: true, changed: true };
    })();
  }

  update(threadId: number, referenceId: number, input: UpdateReferenceBody): { reference: ThreadReference; changed: boolean } {
    return this.db.transaction(() => {
      this.requireWritableThread(threadId);
      const before = this.require(threadId, referenceId);
      const { title = before.title, artifact = before.artifact } = input;
      if (before.title === title && before.artifact === artifact) return { reference: before, changed: false };
      this.db.prepare('UPDATE thread_references SET title = ?, artifact = ? WHERE id = ?').run(title, artifact ? 1 : 0, referenceId);
      return { reference: { ...before, title, artifact }, changed: true };
    })();
  }

  remove(threadId: number, referenceId: number): void {
    this.db.transaction(() => {
      this.requireWritableThread(threadId);
      if (this.require(threadId, referenceId).automatic) {
        throw new ThreadReferenceError('automatic_reference', 'A reference made from the issue or a pull request cannot be removed');
      }
      this.db.prepare('DELETE FROM thread_references WHERE id = ?').run(referenceId);
    })();
  }

  /**
   * Makes the automatic references match the thread's issue and the pull requests of all its runs. An archived thread is
   * kept matching too.
   */
  syncAutomatic(threadId: number): void {
    this.db.transaction(() => {
      const wanted = this.automaticTargets(threadId);
      const rows = this.db.prepare('SELECT * FROM thread_references WHERE thread_id = ?').all(threadId) as ReferenceRow[];
      const present = new Map(rows.map((row) => [identity(row.kind, row.target_key), row]));
      for (const [id, target] of wanted) {
        const row = present.get(id);
        if (!row) this.insert(threadId, target, { title: '', automatic: true, artifact: false, createdByKind: 'system', createdById: null });
        else if (row.automatic === 0) this.db.prepare('UPDATE thread_references SET automatic = 1 WHERE id = ?').run(row.id);
      }
      for (const [id, row] of present) {
        if (row.automatic === 0 || wanted.has(id)) continue;
        // What a person added stays theirs.
        if (row.created_by_kind === 'system') this.db.prepare('DELETE FROM thread_references WHERE id = ?').run(row.id);
        else this.db.prepare('UPDATE thread_references SET automatic = 0 WHERE id = ?').run(row.id);
      }
    })();
  }

  private automaticTargets(threadId: number): Map<string, NormalizedTarget> {
    const targets: NormalizedTarget[] = [];
    const task = this.db.prepare('SELECT source, source_ref FROM tasks WHERE id = ?').get(threadId) as
      | { source: string; source_ref: string | null }
      | undefined;
    if (task?.source_ref) targets.push(automaticIssueTarget(task.source, task.source_ref));
    // A successor taken away before it started holds only what it was handed: its pull request may since have been corrected.
    const runs = this.db
      .prepare("SELECT pr_url FROM runs WHERE task_id = ? AND pr_url != '' AND (end_reason IS NOT 'withdrawn' OR started_at IS NOT NULL) ORDER BY number")
      .all(threadId) as { pr_url: string }[];
    targets.push(...runs.map((run) => automaticPullRequestTarget(run.pr_url)));
    const byIdentity = new Map<string, NormalizedTarget>();
    for (const target of targets) {
      const id = identity(target.kind, target.key);
      if (!byIdentity.has(id)) byIdentity.set(id, target);
    }
    return byIdentity;
  }

  private insert(
    threadId: number,
    { kind, target, key }: NormalizedTarget,
    values: { title: string; automatic: boolean; artifact: boolean; createdByKind: ReferenceAuthor['kind'] | 'system'; createdById: number | null },
  ): number {
    const made = this.db
      .prepare(
        'INSERT INTO thread_references (thread_id, kind, target, target_key, title, automatic, artifact, created_by_kind, created_by_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(threadId, kind, JSON.stringify(target), key, values.title, values.automatic ? 1 : 0, values.artifact ? 1 : 0, values.createdByKind, values.createdById);
    return Number(made.lastInsertRowid);
  }

  private require(threadId: number, referenceId: number): ThreadReference {
    const row = this.db.prepare('SELECT * FROM thread_references WHERE id = ? AND thread_id = ?').get(referenceId, threadId) as
      | ReferenceRow
      | undefined;
    if (!row) throw new ThreadReferenceError('reference_not_found', `Thread ${threadId} has no reference ${referenceId}`);
    return toReference(row);
  }

  private requireThread(threadId: number): { archivedAt: string | null } {
    const thread = this.threads.find(threadId);
    if (!thread) throw new ThreadError('thread_not_found', `Thread ${threadId} does not exist`);
    return thread;
  }

  private requireWritableThread(threadId: number): void {
    if (this.requireThread(threadId).archivedAt !== null) {
      throw new ThreadError('thread_archived', `Thread ${threadId} is archived`);
    }
  }

  /** Only a thread and a window are looked up: a file, a page or an object may be out of reach now. */
  private assertTargetExists(threadId: number, normalized: NormalizedTarget): void {
    if (normalized.kind === 'thread') {
      const { threadId: other } = normalized.target;
      if (other === threadId) throw new ThreadReferenceError('self_reference', 'A thread cannot refer to itself');
      if (!this.threads.find(other)) throw new ThreadReferenceError('target_not_found', `Thread ${other} does not exist`);
    }
    if (normalized.kind === 'window') {
      const { number } = normalized.target;
      // A window and a chat take their numbers from the same sequence.
      const found = this.db
        .prepare('SELECT 1 FROM windows WHERE id = ? UNION ALL SELECT 1 FROM sessions WHERE number = ?')
        .get(number, number);
      if (!found) throw new ThreadReferenceError('target_not_found', `W-${number} does not exist`);
    }
  }
}
