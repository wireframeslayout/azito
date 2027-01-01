import type { SqliteDatabase } from '../../../../shared/db/Database';
import { KeyedMutex } from '../../../../shared/keyedMutex';
import type { GitDiffService } from '../../../git/GitDiffService';
import type { TreeChanges, TreeState } from '../../../git/readTreeState';
import type { RunRef } from '../../../runs/Run';
import type { IServerRepository, ServerConfig } from '../../../servers/Server';
import { approvedFiles, fileList, remembered, REMEMBERED_FILES, SHOWN_FILES, visibleName } from '../stepFiles';
import { SqliteStepsRunStore } from '../SqliteStepsRunStore';
import type { TreeReport } from '../StepRuntime';
import type { SqliteStepSessionRepository } from './SqliteStepSessionRepository';

export interface ReadOnlyGuardDeps {
  db: SqliteDatabase;
  rows: Pick<SqliteStepSessionRepository, 'get'>;
  git: Pick<GitDiffService, 'getTreeState' | 'getTreeChanges'>;
  serverRepo: Pick<IServerRepository, 'findByName'>;
  warn(message: string): void;
}

const unreadable = (err: unknown): string => (
  `書かないステップの前後を比べられなかった: ${visibleName(err instanceof Error ? err.message : String(err))}`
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
  const kept = remembered(newFiles);
  const changed = {
    // All that can be approved is to be seen where it is approved.
    ...fileList(rest, kept === null ? SHOWN_FILES : REMEMBERED_FILES),
    branch,
    head: head && { from: head.from?.slice(0, 7) ?? null, to: head.to?.slice(0, 7) ?? null },
    remembered: kept !== null,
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
      const changes = await this.deps.git.getTreeChanges(this.server(baseline.serverName), baseline.cwd, baseline.state, calledOff);
      if (changes === null) return null;
      // The names are for the person who decides; the log gets how many.
      this.deps.warn(`[steps] run ${run.runId}: the worktree changed during a read-only step (${changes.files.length} files)`);
      return reportOf(changes, approvedFiles(this.deps.db, run.runId));
    } catch (err) {
      return cannotTell(err);
    }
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
