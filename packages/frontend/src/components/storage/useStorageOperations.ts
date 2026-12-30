import { useTranslation } from 'react-i18next';
import { useConfirm } from '../../hooks/useConfirm';
import { useToast } from '../../hooks/useToast';
import { formatSize } from '../../utils/formatSize';
import type { FileEntry } from '../files/backend/FilesBackend';
import { StorageApiError, type StorageFilesBackend, type StorageStat } from '../files/backend/StorageFilesBackend';
import type { RunExclusive } from './useExclusive';
import { copyText, saveEntryToDisk, storageRawPath } from './storageFiles';
import type { FileChange } from '../files/fileChange';
import { parentPath } from './storageList';

const EXPLAINED_CODES = ['exists', 'folder_too_large', 'partial_failure', 'invalid_path'];

interface UseStorageOperationsOptions {
  projectId: number;
  backend: StorageFilesBackend;
  runExclusive: RunExclusive;
  /** Reads the list again after a change, also after one that failed half way. */
  reload: () => Promise<void>;
  /** Called with a sentence once a change is done. */
  onDone: (message: string) => void;
  onChange?: (change: FileChange) => void;
}

function sumStats(stats: StorageStat[]): StorageStat {
  return stats.reduce((sum, item) => ({ count: sum.count + item.count, totalSize: sum.totalSize + item.totalSize, truncated: sum.truncated || item.truncated }), { count: 0, totalSize: 0, truncated: false });
}

/** The changes a user can make to entries. One runs at a time; failures are explained in a toast. */
export function useStorageOperations({ projectId, backend, runExclusive, reload, onDone, onChange }: UseStorageOperationsOptions) {
  const { t } = useTranslation('storage');
  const { t: filesT } = useTranslation('files');
  const { showToast } = useToast();
  const confirm = useConfirm();

  function explain(error: unknown): string {
    if (error instanceof StorageApiError && error.code && EXPLAINED_CODES.includes(error.code)) return t(`list.errors.${error.code}`);
    return error instanceof Error ? error.message : t('list.operationError');
  }

  /** Runs one change; `true` when it was made. A change that was cancelled returns `false` from `change`. */
  async function run(change: () => Promise<boolean | void>, done: string): Promise<boolean> {
    return await runExclusive(async () => {
      try {
        if (await change() === false) return false;
        await reload();
        onDone(done);
        return true;
      } catch (error) {
        showToast(explain(error));
        await reload();
        return false;
      }
    }) ?? false;
  }

  async function confirmRemoval(entries: FileEntry[]): Promise<boolean> {
    const folders = entries.filter((entry) => entry.type === 'directory');
    const names = entries.map((entry) => entry.name).join(', ');
    if (!folders.length) return confirm({ title: t('list.deleteTitle'), message: t('list.deleteMessageFiles', { names }), danger: true });
    const { count, totalSize, truncated } = sumStats(await Promise.all(folders.map((entry) => backend.stat(entry.path))));
    const message = t(truncated ? 'list.deleteMessageAtLeast' : 'list.deleteMessage', { names, count, size: formatSize(totalSize) });
    return confirm({ title: t('list.deleteTitle'), message, danger: true });
  }

  async function withErrorToast(action: () => Promise<void>): Promise<void> {
    try { await action(); } catch { showToast(t('list.operationError')); }
  }

  return {
    createFolder: (prefix: string, name: string) => run(async () => { await backend.create(`${prefix}${name}/`, 'directory'); }, t('done.created', { name })),
    /** For a dialog that shows the folder and its errors itself: `null` when something else is running; fails with the explained reason. */
    makeFolder: (path: string) => runExclusive(async () => {
      try {
        const created = await backend.create(path, 'directory');
        await reload();
        return created;
      } catch (error) { throw new Error(explain(error)); }
    }),
    /** Resolves to the new file's path, or `null` when it could not be made. */
    createFile: async (prefix: string, name: string): Promise<string | null> => {
      let created: string | null = null;
      await run(async () => { created = await backend.create(`${prefix}${name}`, 'file'); }, t('done.created', { name }));
      return created;
    },
    rename: (entry: FileEntry, name: string) => run(async () => {
      await backend.rename(entry.path, name);
      // A renamed folder moves to a new prefix; a renamed file keeps its key and changes what it is called.
      const isFolder = entry.type === 'directory';
      onChange?.({ from: entry.path, to: isFolder ? `${parentPath(entry.path)}${name}/` : entry.path, name: isFolder ? undefined : name, isFolder });
    }, t('done.renamed', { name })),
    move: (entries: FileEntry[], destination: string) => run(
      async () => {
        await backend.moveMany(entries, destination);
        for (const entry of entries) {
          const isFolder = entry.type === 'directory';
          onChange?.({ from: entry.path, to: `${destination}${entry.path.slice(parentPath(entry.path).length)}`, isFolder });
        }
      },
      t('done.moved', { count: entries.length, folder: destination ? destination.slice(0, -1).split('/').pop() : t('list.root') }),
    ),
    remove: (entries: FileEntry[]) => run(async () => {
      if (!await confirmRemoval(entries)) return false;
      await backend.deleteMany(entries);
      for (const entry of entries) onChange?.({ from: entry.path, to: null, isFolder: entry.type === 'directory' });
    }, t('done.deleted', { count: entries.length })),
    download: (entries: FileEntry[]) => withErrorToast(async () => { for (const entry of entries) await saveEntryToDisk(projectId, entry); }),
    copyUrl: (entry: FileEntry) => withErrorToast(async () => {
      await copyText(`${window.location.origin}/api${storageRawPath(projectId, entry.path)}`);
      showToast(filesT('storage.copiedUrl'));
    }),
  };
}
