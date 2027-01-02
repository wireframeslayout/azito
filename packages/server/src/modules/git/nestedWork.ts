import { hostPathFor } from '@azito/shared';
import { FileOpsError, type IFileOps } from '../../shared/fs/fileOps';
import { isHostPathContained } from '../../shared/os/hostPath';
import { keptFor, type KeptReason } from './keptReason';
import type { WorktreeEntry } from './parseWorktreePorcelain';

/**
 * Work of its own inside a worktree, which `git status` does not speak of when it lies in an ignored folder: another
 * worktree of the repository anywhere below it, or another repository that is an ignored folder or directly in one (no
 * deeper: ignored folders are not searched through). Null when there is none.
 */
export async function nestedWork(
  files: IFileOps, { worktrees, target, ignored }: { worktrees: readonly WorktreeEntry[]; target: string; ignored: readonly string[] },
): Promise<KeptReason | null> {
  const api = hostPathFor(files.platform);
  for (const { path } of worktrees) {
    if (await files.stat(path) === null) continue;
    // Both as the host spells them: git may print a short name or another case than `target` has.
    // A worktree removed since it was listed (another one being cleared beside this) is no work inside this one.
    const real = await files.realpath(path).catch((err: unknown) => {
      if (err instanceof FileOpsError && err.code === 'NOT_FOUND') return null;
      throw err;
    });
    if (real === null || api.samePath(real, target) || !isHostPathContained(files.platform, { target: real, allowedRoot: target })) continue;
    return keptFor('nested_worktree', `another worktree is inside it (${path})`, path);
  }
  const isRepository = async (folder: string) => await files.stat(api.join(folder, '.git'), { followLinks: false }) !== null;
  for (const name of ignored) {
    const folder = api.join(target, name);
    const inside = (await files.list(folder)).filter((entry) => entry.kind === 'directory').map((entry) => api.join(folder, entry.name));
    for (const candidate of [folder, ...inside]) {
      if (await isRepository(candidate)) return keptFor('nested_repository', `another repository is in an ignored folder of it (${candidate})`, candidate);
    }
  }
  return null;
}
