import type { IFileOps } from '../../shared/fs/fileOps';

export interface FreeWait {
  timeoutMs: number;
  everyMs: number;
}

export const FREE_WAIT: FreeWait = { timeoutMs: 5_000, everyMs: 250 };

const asideOf = (folder: string): string => `${folder}.in-use-check`;

/** Puts a folder back that a check left under its other name, as when the hub went away in the middle of one. */
export async function putBackAside(files: Pick<IFileOps, 'rename' | 'stat'>, folder: string): Promise<void> {
  if (await files.stat(folder) !== null || await files.stat(asideOf(folder)) === null) return;
  await files.rename(asideOf(folder), folder);
}

/** Where a worktree's folder is. `aside`: left under the name of a check of whether it is free. */
export type FolderState = { state: 'gone' } | { state: 'there' } | { state: 'aside'; aside: string };

/** As it is seen now; nothing is changed. */
export async function seeFolder(files: Pick<IFileOps, 'stat'>, folder: string): Promise<FolderState> {
  const aside = asideOf(folder);
  if (await files.stat(aside) !== null) return { state: 'aside', aside };
  return await files.stat(folder) === null ? { state: 'gone' } : { state: 'there' };
}

/**
 * The one look before a folder is taken to be gone: one left under its other name is put back first, and where that cannot
 * be done it is said to be there still.
 */
export async function lookForFolder(files: Pick<IFileOps, 'rename' | 'stat'>, folder: string): Promise<FolderState> {
  // A failure to rename it back is what `aside` says.
  await putBackAside(files, folder).catch((err: unknown) => {
    console.warn(`[folders] ${asideOf(folder)} could not be renamed back: ${err instanceof Error ? err.message : String(err)}`);
  });
  return seeFolder(files, folder);
}

/**
 * Whether no process has the folder, or anything in it, open. Windows does not remove such a folder, and a removal tried
 * anyway stops half way; it does not rename it either, so it is renamed and renamed back. A process that was just ended
 * lets go a moment later: this is tried again until the time is up. Nothing in the folder is changed.
 */
export async function waitUntilFree(files: Pick<IFileOps, 'rename'>, folder: string, { timeoutMs, everyMs }: FreeWait = FREE_WAIT): Promise<boolean> {
  const aside = asideOf(folder);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await files.rename(folder, aside);
      break;
    } catch {
      if (Date.now() >= deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, everyMs));
    }
  }
  // It has to come back: a failure here says where the folder is.
  for (;;) {
    try {
      await files.rename(aside, folder);
      return true;
    } catch (err) {
      if (Date.now() >= deadline + timeoutMs) {
        throw new Error(`${folder} is at ${aside} and could not be renamed back: ${err instanceof Error ? err.message : String(err)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, everyMs));
    }
  }
}
