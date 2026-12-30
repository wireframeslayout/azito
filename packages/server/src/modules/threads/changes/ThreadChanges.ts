import { z } from 'zod';
import type { ChangePlace } from '@azito/contract';
import { CommandSpawnError, CommandTimeoutError, GitNotFoundError } from '../../../shared/exec/commandSpec';
import { DeadlineExceededError, raceDeadline } from '../../../shared/fs/deadline';
import type { HostPlatform } from '../../../shared/os/hostEnv';
import { hostPathKey } from '../../../shared/os/hostPath';
import type { GitDiffService, GitStat } from '../../git/GitDiffService';
import type { IServerRepository, ServerConfig } from '../../servers/Server';
import { AgentUnreachableError } from '../../servers/transport/AgentUnreachableError';
import type { SqliteThreadPlaceRepository } from './SqliteThreadPlaceRepository';
import { collectThreadPlaces, type ThreadPlace } from './threadPlaces';

/** Under the 15 seconds the caller is promised an answer in, leaving room for the answer itself. */
const DEADLINE_MS = 14_000;
const MAX_PLACES = 20;
const REUSE_MS = 10_000;
/** Places counted at once on one server: an unreachable server does not keep the others' places waiting. */
const COUNTED_AT_ONCE_PER_SERVER = 4;
/** After this a counting that does not come back gives its turn up, and is kept as timed out. */
const COUNTING_LIMIT_MS = 30_000;

const changedFilesSchema = z.array(z.object({ status: z.string(), file: z.string() }));

export interface ThreadChangesDeps {
  places: Pick<SqliteThreadPlaceRepository, 'runs' | 'conversations'>;
  servers: Pick<IServerRepository, 'findByName'>;
  git: Pick<GitDiffService, 'getStat'>;
}

interface Counting {
  result: Promise<GitStat>;
  /** Null while it is under way. */
  expiresAt: number | null;
}

/** An agent with no recorded OS is a Unix one; a server that is gone has its paths compared as they are written. */
function platformOf(server: ServerConfig | null): HostPlatform {
  return server?.hostProfile?.platform ?? 'linux';
}

/** The number of files on record; null when nothing readable is on record (the column can be written by an API caller). */
function recordedFileCount(recorded: string | null): number | null {
  if (recorded === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(recorded);
  } catch {
    return null;
  }
  const files = changedFilesSchema.safeParse(value);
  return files.success ? files.data.length : null;
}

function problemOf(err: unknown, place: ThreadPlace): NonNullable<ChangePlace['problem']> {
  if (err instanceof AgentUnreachableError) return err.reason === 'timeout' ? 'timeout' : 'unreachable';
  if (err instanceof CommandTimeoutError || err instanceof DeadlineExceededError) return 'timeout';
  // git is run without a working directory, so ENOENT is the program itself.
  if (err instanceof GitNotFoundError || (err instanceof CommandSpawnError && err.code === 'ENOENT')) return 'git_missing';
  console.warn(`[thread-changes] counting ${place.path} on ${place.serverName} failed: ${err instanceof Error ? err.message : String(err)}`);
  return 'failed';
}

/** The counts of the places of a thread. What is counted is kept for a short time in memory, never stored. */
export class ThreadChanges {
  private readonly countings = new Map<string, Counting>();
  private readonly turns = new Map<string, { running: number; waiting: Array<() => void> }>();

  constructor(private readonly deps: ThreadChangesDeps) {}

  async list(threadId: number, { fresh }: { fresh: boolean }): Promise<{ places: ChangePlace[]; omitted: number }> {
    const deadlineAt = Date.now() + DEADLINE_MS;
    const serverOf = this.serversByName();
    const places = collectThreadPlaces(
      this.deps.places.runs(threadId),
      this.deps.places.conversations(threadId),
      (serverName) => platformOf(serverOf(serverName)),
    );
    const shown = places.slice(0, MAX_PLACES);
    return {
      places: await Promise.all(shown.map((place) => this.describe(place, serverOf(place.serverName), fresh, deadlineAt))),
      omitted: places.length - shown.length,
    };
  }

  /** Each server is read once per request, however many of its rows are compared. */
  private serversByName(): (name: string) => ServerConfig | null {
    const read = new Map<string, ServerConfig | null>();
    return (name) => {
      let server = read.get(name);
      if (server === undefined) read.set(name, server = this.deps.servers.findByName(name));
      return server;
    };
  }

  private async describe(place: ThreadPlace, server: ServerConfig | null, fresh: boolean, deadlineAt: number): Promise<ChangePlace> {
    const { threadId, projectId, serverName, path, run } = place;
    const base = run?.baseBranch ?? null;
    const identity = { threadId, projectId, serverName, path };
    const uncounted = (problem: NonNullable<ChangePlace['problem']>): ChangePlace => ({
      ...identity, branch: run?.branch ?? null, counted: base === null ? 'uncommitted' : 'base', baseBranch: base,
      files: null, additions: null, deletions: null, untracked: null, problem,
    });

    if (!server) return uncounted('unreachable');
    try {
      const worktree = run !== null;
      const key = JSON.stringify([serverName, hostPathKey(platformOf(server), path), base, worktree]);
      const counting = this.reuse(key, fresh, () => this.inTurn(serverName, () => this.deps.git.getStat(server, path, base, { worktree })));
      const stat = await raceDeadline(counting, deadlineAt, 'counting changes');
      if (stat.problem === 'gone' && run) {
        return { ...uncounted('gone'), counted: 'recorded', baseBranch: null, files: recordedFileCount(run.changedFiles) };
      }
      if (stat.problem !== null) return uncounted(stat.problem);
      const { branch, files, additions, deletions, untracked } = stat;
      return { ...identity, branch, counted: base === null ? 'uncommitted' : 'base', baseBranch: base, files, additions, deletions, untracked, problem: null };
    } catch (err) {
      return uncounted(problemOf(err, place));
    }
  }

  /**
   * One counting per key: callers join the one under way, and a finished one (a failed one too) is given again for
   * {@link REUSE_MS} unless `fresh`. A counting nobody waits for any more runs to its end and is kept the same way.
   */
  private reuse(key: string, fresh: boolean, count: () => Promise<GitStat>): Promise<GitStat> {
    const now = Date.now();
    for (const [held, { expiresAt }] of this.countings) {
      if (expiresAt !== null && expiresAt <= now) this.countings.delete(held);
    }
    const held = this.countings.get(key);
    if (held && (held.expiresAt === null || !fresh)) return held.result;
    const counting: Counting = { result: count(), expiresAt: null };
    this.countings.set(key, counting);
    const settled = (): void => { counting.expiresAt = Date.now() + REUSE_MS; };
    counting.result.then(settled, settled);
    return counting.result;
  }

  private async inTurn<T>(serverName: string, work: () => Promise<T>): Promise<T> {
    let turn = this.turns.get(serverName);
    if (!turn) this.turns.set(serverName, turn = { running: 0, waiting: [] });
    if (turn.running < COUNTED_AT_ONCE_PER_SERVER) turn.running++;
    else await new Promise<void>((resume) => turn.waiting.push(resume));
    try {
      return await raceDeadline(work(), Date.now() + COUNTING_LIMIT_MS, 'counting changes');
    } finally {
      const next = turn.waiting.shift();
      if (next) next();
      else turn.running--;
    }
  }
}
