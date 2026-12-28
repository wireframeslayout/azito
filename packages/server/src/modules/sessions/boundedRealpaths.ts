import type { IFileOps } from '../../shared/fs/fileOps';

/** Realpaths asked of a host at once by one folder check: an agent with many worktrees is not sent hundreds of requests. */
export const REALPATHS_AT_ONCE = 16;

/**
 * The host's realpaths as one folder check asks for them: each path is resolved once (the check names the same worktree folders
 * several times over) and at most {@link REALPATHS_AT_ONCE} are under way. Made anew for every check: nothing is kept after it.
 */
export function boundedRealpaths(files: Pick<IFileOps, 'platform' | 'realpath'>): Pick<IFileOps, 'platform' | 'realpath'> {
  const asked = new Map<string, Promise<string>>();
  const waiting: Array<() => void> = [];
  let running = 0;
  const resolve = async (path: string): Promise<string> => {
    if (running < REALPATHS_AT_ONCE) running++;
    else await new Promise<void>((turn) => waiting.push(turn));
    try {
      return await files.realpath(path);
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
  return {
    platform: files.platform,
    realpath(path) {
      let answer = asked.get(path);
      if (!answer) asked.set(path, answer = resolve(path));
      return answer;
    },
  };
}
