import path from 'path';
import { describe, expect, it } from 'vitest';
import { FileOpsError, type IFileOps } from '../../shared/fs/fileOps';
import { resolveCurrentHostEnv } from '../../shared/os/hostEnv';
import { nestedWork } from './nestedWork';

const target = path.resolve('repo', '.worktrees', 'g2-1');
const neighbour = path.resolve('repo', '.worktrees', 'g2-2');
const worktree = (at: string) => ({ path: at, branch: null });

/** Files where `neighbour` is there when it is looked for and gone when its real path is asked. */
const files = (failure: FileOpsError['code']): IFileOps => ({
  platform: resolveCurrentHostEnv().platform,
  stat: async () => ({ kind: 'directory' }),
  realpath: async (asked: string) => {
    if (asked === neighbour) throw new FileOpsError(failure, neighbour);
    return asked;
  },
}) as unknown as IFileOps;

describe('work inside a worktree', () => {
  it('takes no neighbour that went away while it was looked at for a reason to say nothing', async () => {
    await expect(nestedWork(files('NOT_FOUND'), { worktrees: [worktree(target), worktree(neighbour)] as never, target, ignored: [] }))
      .resolves.toBeNull();
  });

  it('still says when a neighbour cannot be looked at', async () => {
    await expect(nestedWork(files('PERMISSION_DENIED'), { worktrees: [worktree(neighbour)] as never, target, ignored: [] })).rejects.toThrow();
  });
});
