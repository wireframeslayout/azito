import { writeStepsRun } from '../../../runs/runWrite';
import type { SqliteDatabase } from '../../../../shared/db/Database';
import { KeyedMutex } from '../../../../shared/keyedMutex';
import type { GitDiffService } from '../../../git/GitDiffService';
import type { TreeChanges, TreeState } from '../../../git/readTreeState';
import type { RunRef } from '../../../runs/Run';
import type { IServerRepository, ServerConfig } from '../../../servers/Server';
import { approvalsOf, fileList, keepApproved, remembered, REMEMBERED_FILES, shortName, visibleName } from '../stepFiles';
import { SqliteStepsRunStore } from '../SqliteStepsRunStore';
import type { TreeReport } from '../StepRuntime';
import type { SqliteStepSessionRepository } from './SqliteStepSessionRepository';

export interface ReadOnlyGuardDeps {
  db: SqliteDatabase;
  rows: Pick<SqliteStepSessionRepository, 'get'>;
  git: Pick<GitDiffService, 'getTreeState' | 'getTreeChanges' | 'getHeadMark' | 'getTrackedSince'>;
  serverRepo: Pick<IServerRepository, 'findByName'>;
  warn(message: string): void;
}

const written = (char: string): string => `<U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`;

/**
 * Between backquotes, which the screen draws as a name: what is quoted of an error, paths in it, cannot then pass for the
 * sentence it stands in. A backquote of its own, or a `;` that would split the reason, is written out.
 */
const named = (text: string): string => `\`${visibleName(text).replace(/[`;]/g, written)}\``;

const unreadable = (err: unknown): string => (
  `書かないステップの前後を比べられなかった: ${named(err instanceof Error ? err.message : String(err))}`
);

const cannotTell = (err: unknown): TreeReport => ({ reason: unreadable(err), files: {}, untracked: null });

/**
 * What of the changes a person has to look at. A new file a person approved by name may change again: that is said, and
 * stops nothing. One git tracks since, or that is no plain file now, is not that file any more.
 */
function reportOf({ files, untrackedFiles, branch, head }: TreeChanges, approved: ReadonlySet<string>): TreeReport {
  const untracked = new Set(untrackedFiles);
  const again = files.filter((path) => approved.has(path) && untracked.has(path));
  const rest = files.filter((path) => !again.includes(path));
  const changedAgain = again.length > 0 ? { changedAgain: fileList(again) } : {};
  if (rest.length === 0 && branch === null && head === null) return { reason: null, files: changedAgain, untracked: null };
  const newFiles = rest.filter((path) => untracked.has(path));
  // The list a person reads where they approve, the new files first. Only what stands in it in full is remembered.
  const listed = [...newFiles, ...rest.filter((path) => !untracked.has(path))];
  const kept = remembered(listed.slice(0, REMEMBERED_FILES).filter((path) => untracked.has(path) && shortName(path) === path));
  const changed = {
    ...fileList(listed, REMEMBERED_FILES),
    branch,
    head: head && { from: head.from?.slice(0, 7) ?? null, to: head.to?.slice(0, 7) ?? null },
    newFiles: newFiles.length,
    remembered: kept?.length === newFiles.length,
  };
  return { reason: 'read_only_changed', files: { changed, ...changedAgain }, untracked: kept };
}

/** Keeps the worktree of a run as it was before its read-only steps, and says what became of it. */
export class ReadOnlyGuard {
  private locks = new KeyedMutex();
  private store: SqliteStepsRunStore;

  constructor(private deps: ReadOnlyGuardDeps) {
    this.store = new SqliteStepsRunStore(deps.db);
  }

  /** Partners beside each other ask at once: the first takes it, before any of them is handed its message. */
  async capture(run: RunRef, serverName: string, cwd: string): Promise<void> {
    await this.locks.withLock(String(run.runId), async () => {
      if (this.store.readOnlyBaseline(run) !== null) return;
      let state: TreeState;
      try {
        state = await this.deps.git.getTreeState(this.server(serverName), cwd);
      } catch (err) {
        throw new Error(unreadable(err));
      }
      this.store.setReadOnlyBaseline(run, { serverName, cwd, state, flagged: [] });
    });
  }

  async compare(run: RunRef, stepRowId: number, calledOff: AbortSignal): Promise<TreeReport | null> {
    try {
      const baseline = this.store.readOnlyBaseline(run);
      if (baseline === null) {
        // Nothing was handed to a conversation for this row, so it changed nothing.
        if ((this.deps.rows.get(stepRowId)?.commandId ?? null) === null) return null;
        return cannotTell(new Error('始める前の状態がありません'));
      }
      const approved = await this.stillApproved(run, this.server(baseline.serverName), baseline.cwd);
      const changes = await this.deps.git.getTreeChanges(this.server(baseline.serverName), baseline.cwd, baseline.state, calledOff);
      if (changes === null) return null;
      // The names are for the person who decides; the log gets how many.
      this.deps.warn(`[steps] run ${run.runId}: the worktree changed during a read-only step (${changes.files.length} files)`);
      const report = reportOf(changes, approved);
      if (report.files.changed && report.untracked?.length) {
        report.files.changed.since = await this.deps.git.getHeadMark(this.server(baseline.serverName), baseline.cwd);
      }
      return report;
    } catch (err) {
      return cannotTell(err);
    }
  }

  /** The approved new files git has not had since they were approved: one it had needs a new approval. */
  private async stillApproved(run: RunRef, server: ServerConfig, cwd: string): Promise<Set<string>> {
    const held = new Set<string>();
    for (const { rowId, names, since } of approvalsOf(this.deps.db, run.runId)) {
      if (names.length === 0) continue;
      const tracked = await this.deps.git.getTrackedSince(server, cwd, since ?? null, names);
      const left = names.filter((path) => !tracked.has(path));
      if (left.length < names.length) writeStepsRun(this.deps.db, run, () => keepApproved(this.deps.db, rowId, left));
      for (const path of left) held.add(path);
    }
    return held;
  }

  async treeNow(run: RunRef, calledOff: AbortSignal): Promise<TreeState | null> {
    const baseline = this.store.readOnlyBaseline(run);
    if (baseline === null) return null;
    try {
      return await this.deps.git.getTreeState(this.server(baseline.serverName), baseline.cwd, calledOff);
    } catch (err) {
      // The baseline is then left as it is: the steps still running find the approved change again.
      this.deps.warn(`[steps] run ${run.runId}: the worktree could not be read after an approval: ${err instanceof Error ? err.name : 'error'}`);
      return null;
    }
  }

  private server(name: string): ServerConfig {
    const server = this.deps.serverRepo.findByName(name);
    if (!server) throw new Error(`Server "${name}" is not registered`);
    return server;
  }
}
