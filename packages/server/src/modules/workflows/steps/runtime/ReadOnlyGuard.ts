import type { SqliteDatabase } from '../../../../shared/db/Database';
import { KeyedMutex } from '../../../../shared/keyedMutex';
import type { GitDiffService } from '../../../git/GitDiffService';
import type { TreeChanges, TreeState } from '../../../git/readTreeState';
import type { RunRef } from '../../../runs/Run';
import { writeStepsRun } from '../../../runs/runWrite';
import type { IServerRepository, ServerConfig } from '../../../servers/Server';
import type { SqliteStepSessionRepository } from './SqliteStepSessionRepository';

export interface ReadOnlyGuardDeps {
  db: SqliteDatabase;
  rows: Pick<SqliteStepSessionRepository, 'get'>;
  git: Pick<GitDiffService, 'getTreeState' | 'getTreeChanges'>;
  serverRepo: Pick<IServerRepository, 'findByName'>;
  warn(message: string): void;
}

/** `runs.read_only_baseline`: the worktree as it was before the read-only steps that run now. */
interface Baseline {
  serverName: string;
  cwd: string;
  state: TreeState;
}

const NAMES_SHOWN = 10;
const NAME_LENGTH = 200;
/** What would break the line or turn the text around is written out, so that a name reads as what it is. */
const UNSHOWABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const PEOPLE_TOO = '人が同じ作業ツリーを触ったときも、ここに出ます';

const visible = (name: string): string => [...name].slice(0, NAME_LENGTH).join('')
  .replace(UNSHOWABLE, (char) => `<U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`);

const moved = (what: string, change: { from: string | null; to: string | null } | null, short: (name: string) => string): string[] => {
  if (change === null) return [];
  const name = (value: string | null) => (value === null ? 'なし' : short(value));
  return [`${what}が ${name(change.from)} から ${name(change.to)} に変わりました`];
};

function changedText({ files, branch, head }: TreeChanges): string {
  const names = files.slice(0, NAMES_SHOWN).map(visible).join(', ');
  const more = files.length > NAMES_SHOWN ? ` ほか ${files.length - NAMES_SHOWN} 件` : '';
  const sentences = [
    `書かないステップがファイルを変えた${files.length > 0 ? `: ${names}${more}` : ''}`,
    ...moved('ブランチ', branch, visible),
    ...moved('コミット', head, (commit) => commit.slice(0, 7)),
    PEOPLE_TOO,
  ];
  return `${sentences.join('。')}。`;
}

const unreadable = (err: unknown): string => (
  `書かないステップの前後を比べられなかった: ${visible(err instanceof Error ? err.message : String(err))}`
);

/** Keeps the worktree of a run as it was before its read-only steps, and says what became of it. */
export class ReadOnlyGuard {
  private locks = new KeyedMutex();

  constructor(private deps: ReadOnlyGuardDeps) {}

  /** Partners beside each other ask at once: the first takes it, before any of them is handed its message. */
  async capture(run: RunRef, serverName: string, cwd: string): Promise<void> {
    await this.locks.withLock(String(run.runId), async () => {
      if (this.baseline(run) !== null) return;
      let state: TreeState;
      try {
        state = await this.deps.git.getTreeState(this.server(serverName), cwd);
      } catch (err) {
        throw new Error(unreadable(err));
      }
      const baseline: Baseline = { serverName, cwd, state };
      writeStepsRun(this.deps.db, run, () => this.deps.db.prepare('UPDATE runs SET read_only_baseline = ? WHERE id = ?')
        .run(JSON.stringify(baseline), run.runId));
    });
  }

  async compare(run: RunRef, stepRowId: number): Promise<string | null> {
    try {
      const baseline = this.baseline(run);
      if (baseline === null) {
        // Nothing was handed to a conversation for this row, so it changed nothing.
        if ((this.deps.rows.get(stepRowId)?.commandId ?? null) === null) return null;
        return unreadable(new Error('始める前の状態がありません'));
      }
      const changes = await this.deps.git.getTreeChanges(this.server(baseline.serverName), baseline.cwd, baseline.state);
      if (changes === null) return null;
      // The names are for the person who decides; the log gets how many.
      this.deps.warn(`[steps] run ${run.runId}: the worktree changed during a read-only step (${changes.files.length} files)`);
      return changedText(changes);
    } catch (err) {
      return unreadable(err);
    }
  }

  private baseline(run: RunRef): Baseline | null {
    const { baseline } = this.deps.db.prepare('SELECT read_only_baseline AS baseline FROM runs WHERE id = ?')
      .get(run.runId) as { baseline: string | null };
    return baseline === null ? null : JSON.parse(baseline) as Baseline;
  }

  private server(name: string): ServerConfig {
    const server = this.deps.serverRepo.findByName(name);
    if (!server) throw new Error(`Server "${name}" is not registered`);
    return server;
  }
}
