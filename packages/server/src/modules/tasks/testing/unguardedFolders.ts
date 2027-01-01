import type { FolderGuard } from '../FolderGuard';

/** For a test whose worktrees nothing else could be working in. */
export const UNGUARDED_FOLDERS: Pick<FolderGuard, 'whileUnused' | 'holderOf' | 'resuming'> = {
  whileUnused: (_server, _files, _folder, _removal, remove) => remove(),
  holderOf: async () => null,
  resuming: (_server, _folders, run) => run(),
};
