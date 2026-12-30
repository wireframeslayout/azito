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
