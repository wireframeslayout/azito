import type { IFileOps } from '../../shared/fs/fileOps';
import { resolveShellDirectory } from '../../shared/os/changeDirectoryLine';
import { assertDirectoryContained } from '../git/PathContainment';

/**
 * The folder a window without an agent is recorded with, so that making it again starts it there; null where a respawn would be
 * refused for it (outside the project's folder), which a window with no folder never is.
 */
export async function plainWindowFolder(files: IFileOps, allowedRoot: string | null, directory: string): Promise<string | null> {
  const expanded = await resolveShellDirectory(() => files, directory);
  try {
    return await assertDirectoryContained(files, { target: expanded, allowedRoot }, 'window working directory');
  } catch (err) {
    console.warn('[plainWindowFolder] not recorded:', err instanceof Error ? err.message : err);
    return null;
  }
}
