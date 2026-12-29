import fs from 'fs/promises';
import path from 'path';
import { replaceFile } from '../../../../shared/fs/replaceFile';
import type { SnapshotSkillFile } from '../../snapshot/RunSnapshotContent';

/** Windows has no executable bit: there the content alone says whether a file is as it should be. */
async function isAsWanted(target: string, { content, executable }: SnapshotSkillFile): Promise<boolean> {
  try {
    if (!(await fs.readFile(target)).equals(Buffer.from(content, 'utf8'))) return false;
    return process.platform === 'win32' || ((await fs.stat(target)).mode & 0o100) !== 0 === executable;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

/**
 * Leaves a file that is as the snapshot has it alone: partners beside each other may be reading it. Another one is
 * written beside and renamed over, so that a reader never sees half of it. One writer at a time (the run's lock), so the
 * name beside can be fixed, and what a stop of the hub leaves there is written over.
 */
export async function writeSkillFile(target: string, file: SnapshotSkillFile): Promise<void> {
  if (await isAsWanted(target, file)) return;
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const beside = path.join(path.dirname(target), `.${path.basename(target)}.azito-tmp`);
  const mode = file.executable ? 0o700 : 0o600;
  await fs.writeFile(beside, file.content, { mode });
  await fs.chmod(beside, mode);
  replaceFile(beside, target);
}
