import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { HostPathApi } from '@azito/shared';
import { useToast } from '../../../hooks/useToast';
import type { StorageDropItem } from '../../storage/storageDrop';
import { useExclusive } from '../../storage/useExclusive';
import { checkUpload, createUploadFolder, sendUpload, type ConflictMode, type UploadCheck, type UploadConflict, type UploadPlace } from './uploadApi';
import { childPath, describeFailure, isInGit, isWholeBatchFailure, type FileUploadFailure, type UploadReason } from './uploadItems';

export interface ConflictQuestion {
  items: Array<{ path: string; existing: UploadConflict; file: File }>;
  answer: (choice: ConflictChoice | null) => void;
}
export type ConflictChoice = 'keepBoth' | 'skip' | 'overwrite';

export interface FileUploadBatch { folderName: string; completed: number; total: number; current: string | null }

/** A file on its way, keyed by where it will appear in the tree. `percent` is null while it waits its turn. */
export interface PendingUpload { folder: string; name: string; percent: number | null }

interface UseFileUploadOptions {
  serverName: string;
  projectId: number | undefined;
  pathApi: HostPathApi;
  expandDir: (path: string) => Promise<void>;
  syncDirs: (paths: ReadonlySet<string>) => Promise<void>;
}

type FileItem = Extract<StorageDropItem, { type: 'file' }>;
interface QueuedUpload { item: FileItem; conflict: ConflictMode; existing?: UploadConflict }
interface Batch { destination: string; items: StorageDropItem[] }

/** Sends files and folders into one folder of the tree, one file at a time, asking once about names already taken. */
export function useFileUpload({ serverName, projectId, pathApi, expandDir, syncDirs }: UseFileUploadOptions) {
  const { t } = useTranslation('files');
  const { showToast } = useToast();
  const { runExclusive } = useExclusive();
  const [batch, setBatch] = useState<FileUploadBatch | null>(null);
  const [failures, setFailures] = useState<FileUploadFailure[]>([]);
  const [pending, setPending] = useState<ReadonlyMap<string, PendingUpload>>(new Map());
  const [sent, setSent] = useState<ReadonlySet<string>>(new Set());
  const [question, setQuestion] = useState<ConflictQuestion | null>(null);
  const controller = useRef(new AbortController());

  const failure = (item: StorageDropItem, destination: string, reason: UploadReason): FileUploadFailure => ({ item, destination, reason });
  /** The folder of the tree a relative path lands in, and its name there. */
  function placeOf(destination: string, path: string): { folder: string; name: string; full: string } {
    const segments = path.replace(/\/$/, '').split('/');
    const folder = segments.slice(0, -1).reduce((parent, segment) => childPath(pathApi, parent, segment), destination);
    const name = segments[segments.length - 1];
    return { folder, name, full: childPath(pathApi, folder, name) };
  }

  function ask(items: ConflictQuestion['items']): Promise<ConflictChoice | null> {
    return new Promise((resolve) => setQuestion({ items, answer: (choice) => { setQuestion(null); resolve(choice); } }));
  }

  /** Every folder from the destination down to where these items go: what has to be listed again. */
  function foldersOf(destination: string, items: StorageDropItem[]): Set<string> {
    const folders = new Set([destination]);
    for (const item of items) {
      const segments = item.path.split('/').slice(0, -1);
      segments.reduce((parent, segment) => { const next = childPath(pathApi, parent, segment); folders.add(next); return next; }, destination);
    }
    return folders;
  }

  /** What to send and how, after the hub has looked: null when the person closed the question. */
  async function plan(destination: string, items: StorageDropItem[], check: UploadCheck, refused: FileUploadFailure[]): Promise<QueuedUpload[] | null> {
    const rejected = new Map(check.rejected.map((entry) => [entry.path, entry.code]));
    const files: FileItem[] = [];
    for (const item of items) {
      if (item.type === 'error') refused.push(failure(item, destination, { code: 'unreadable', message: item.error }));
      if (item.type !== 'file') continue;
      const code = rejected.get(item.path);
      if (code) refused.push(failure(item, destination, { code }));
      else if (item.file.size > check.maxFileSize) refused.push(failure(item, destination, { code: 'too_large', limit: check.maxFileSize }));
      else files.push(item);
    }
    const conflicts = new Map(check.conflicts.map((conflict) => [conflict.path, conflict]));
    const clashing = files.flatMap((item) => { const existing = conflicts.get(item.path); return existing ? [{ path: item.path, existing, file: item.file }] : []; });
    const choice = clashing.length ? await ask(clashing) : 'keepBoth';
    if (choice === null) return null;
    return files.flatMap((item): QueuedUpload[] => {
      const existing = conflicts.get(item.path);
      if (!existing) return [{ item, conflict: 'fail' }];
      if (choice === 'skip') return [];
      // Only a file can be written over: a folder or a link under that name is left as it is.
      if (choice === 'overwrite' && existing.kind !== 'file') {
        refused.push(failure(item, destination, { code: existing.kind === 'symlink' ? 'symlink' : 'not_file' }));
        return [];
      }
      return [{ item, conflict: choice, existing }];
    });
  }

  /** What could not be sent; null when the person closed the question, so nothing was tried. */
  async function sendBatch(place: UploadPlace, items: StorageDropItem[]): Promise<FileUploadFailure[] | null> {
    const { destination } = place;
    const signal = controller.current.signal;
    const refused: FileUploadFailure[] = [];
    let check: UploadCheck;
    try {
      check = await checkUpload(place, items.flatMap((item) => (item.type === 'file' ? [item.path] : [])));
    } catch (error) {
      return items.map((item) => failure(item, destination, describeFailure(error)));
    }
    const queue = await plan(destination, items, check, refused);
    if (queue === null) return null;
    const folderName = pathApi.basename(destination);
    const targets = queue.map(({ item, conflict }) => ({ ...placeOf(destination, item.path), renames: conflict === 'keepBoth' }));
    // A renamed file gets its row once its name is known; the others show up right away.
    setPending(new Map(targets.filter((target) => !target.renames).map((target) => [target.full, { folder: target.folder, name: target.name, percent: null }])));
    setBatch({ folderName, completed: 0, total: queue.length, current: null });
    await expandDir(destination);

    for (const item of items) {
      if (item.type !== 'directory' || signal.aborted) continue;
      try {
        await createUploadFolder(place, item.path.replace(/\/$/, ''));
      } catch (error) {
        refused.push(failure(item, destination, describeFailure(error)));
      }
    }
    await syncDirs(foldersOf(destination, items));

    for (const [index, { item, conflict, existing }] of queue.entries()) {
      if (signal.aborted) return [...refused, ...queue.slice(index).map((rest) => failure(rest.item, destination, { code: 'cancelled' }))];
      const target = targets[index];
      const show = (percent: number) => setPending((previous) => new Map(previous).set(target.full, { folder: target.folder, name: target.name, percent }));
      setBatch({ folderName, completed: index, total: queue.length, current: item.path });
      show(0);
      try {
        const written = await sendUpload(place, { path: item.path, file: item.file, conflict, expected: existing }, { signal, onProgress: (fraction) => show(Math.floor(fraction * 100)) });
        setSent((previous) => new Set(previous).add(childPath(pathApi, target.folder, written.name)));
      } catch (error) {
        const reason = describeFailure(error);
        refused.push(failure(item, destination, reason));
        // Nothing after this one can fare better: say so for all of them without sending.
        if (isWholeBatchFailure(reason)) return [...refused, ...queue.slice(index + 1).map((rest) => failure(rest.item, destination, reason))];
      } finally {
        setPending((previous) => { const next = new Map(previous); next.delete(target.full); return next; });
        await syncDirs(foldersOf(destination, [item]));
      }
    }
    return refused;
  }

  /** `collect` is called at once when nothing else is running: the files of a drop can only be read during its event. */
  async function run(collect: () => Promise<Batch[]>): Promise<void> {
    if (projectId === undefined) return;
    await runExclusive(async () => {
      controller.current = new AbortController();
      setSent(new Set());
      try {
        for (const { destination, items } of await collect()) {
          const kept = items.filter((item) => !isInGit(item.path));
          if (kept.length < items.length) showToast(t('upload.gitSkipped'));
          if (!kept.length) continue;
          const failed = await sendBatch({ serverName, projectId, destination }, kept);
          if (failed) {
            const tried = new Set(kept.map((item) => destination + item.path));
            setFailures((previous) => [...previous.filter((entry) => !tried.has(entry.destination + entry.item.path)), ...failed]);
          }
          setBatch(null);
        }
      } catch (error) {
        showToast(error instanceof Error ? error.message : t('upload.reasons.failed'));
      } finally {
        setBatch(null);
        setPending(new Map());
      }
    });
  }

  return {
    batch,
    failures,
    pending,
    sent,
    question,
    upload: (collect: () => Promise<StorageDropItem[]>, destination: string) => run(async () => [{ destination, items: await collect() }]),
    retry: (again: FileUploadFailure[]) => run(async () => [...new Set(again.map((entry) => entry.destination))]
      .map((destination) => ({ destination, items: again.filter((entry) => entry.destination === destination).map((entry) => entry.item) }))),
    /** Cuts the file being sent (the hub discards it) and leaves the rest unsent. */
    cancel: () => controller.current.abort(),
    dismissFailures: () => setFailures([]),
  };
}
