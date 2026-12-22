import type { StorageDropItem } from '../../storage/storageDrop';
import { checkUpload, createUploadFolder, sendUpload, type ConflictMode, type UploadCheck, type UploadConflict } from './uploadApi';
import { childPath, describeFailure, isWholeBatchFailure, type FileUploadFailure, type UploadOrigin, type UploadReason } from './uploadItems';

export interface ConflictItem { path: string; existing: UploadConflict; file: File }
export type ConflictChoice = 'keepBoth' | 'skip' | 'overwrite';

/** A file on its way, keyed by where it will appear in the tree. `percent` is null while it waits its turn. */
export interface PendingUpload { folder: string; name: string; percent: number | null; isDone?: boolean }

/** What a running batch tells the screen, and what it asks of it. */
export interface BatchScreen {
  signal: AbortSignal;
  ask: (items: ConflictItem[]) => Promise<ConflictChoice | null>;
  /** Before the first byte: the files that will keep their name. */
  start: (total: number, pending: Map<string, PendingUpload>) => void;
  progress: (completed: number, current: string) => void;
  row: (path: string, upload: PendingUpload | null) => void;
  arrived: (path: string) => void;
  /** These folders have changed; `now` is for the listing that must not wait. */
  changed: (folders: Set<string>, now?: boolean) => Promise<void>;
  open: (folder: string) => Promise<void>;
}

type FileItem = Extract<StorageDropItem, { type: 'file' }>;
interface Queued { item: FileItem; conflict: ConflictMode; existing?: UploadConflict }

/** The folder of the tree a relative path lands in, and its name there. */
function placeOf({ pathApi, destination }: UploadOrigin, path: string): { folder: string; name: string; full: string } {
  const segments = path.replace(/\/$/, '').split('/');
  const folder = segments.slice(0, -1).reduce((parent, segment) => childPath(pathApi, parent, segment), destination);
  const name = segments[segments.length - 1];
  return { folder, name, full: childPath(pathApi, folder, name) };
}

/** Every folder from the destination down to where these items go: what has to be listed again. */
function foldersOf({ pathApi, destination }: UploadOrigin, items: StorageDropItem[]): Set<string> {
  const folders = new Set([destination]);
  for (const item of items) {
    item.path.split('/').slice(0, -1).reduce((parent, segment) => {
      const next = childPath(pathApi, parent, segment);
      folders.add(next);
      return next;
    }, destination);
  }
  return folders;
}

/** Why a taken name cannot be written over, or null when it can. Only a file whose content was checked. */
function overwriteRefusal(existing: UploadConflict): string | null {
  if (existing.kind !== 'file') return existing.kind === 'symlink' ? 'symlink' : 'not_file';
  return existing.sha256 === undefined ? `unverifiable_${existing.unverifiable ?? 'failed'}` : null;
}

/** What to send and how, after the hub has looked: null when the person closed the question. */
async function plan(screen: BatchScreen, items: StorageDropItem[], check: UploadCheck, refuse: (item: StorageDropItem, reason: UploadReason) => void): Promise<Queued[] | null> {
  const rejected = new Map(check.rejected.map((entry) => [entry.path, entry.code]));
  const files: FileItem[] = [];
  for (const item of items) {
    if (item.type === 'error') refuse(item, { code: 'unreadable', message: item.error });
    if (item.type !== 'file') continue;
    const code = rejected.get(item.path);
    if (code) refuse(item, { code });
    else if (item.file.size > check.maxFileSize) refuse(item, { code: 'too_large', limit: check.maxFileSize });
    else files.push(item);
  }
  const conflicts = new Map(check.conflicts.map((conflict) => [conflict.path, conflict]));
  const clashing = files.flatMap((item) => { const existing = conflicts.get(item.path); return existing ? [{ path: item.path, existing, file: item.file }] : []; });
  const choice = clashing.length ? await screen.ask(clashing) : 'keepBoth';
  if (choice === null) return null;
  return files.flatMap((item): Queued[] => {
    const existing = conflicts.get(item.path);
    if (!existing) return [{ item, conflict: 'fail' }];
    if (choice === 'skip') return [];
    const refusal = choice === 'overwrite' ? overwriteRefusal(existing) : null;
    if (refusal) {
      refuse(item, { code: refusal });
      return [];
    }
    return [{ item, conflict: choice, existing }];
  });
}

/**
 * Sends one batch into one folder, a file at a time. Answers what could not be sent, or null when nothing was tried (the
 * question was closed, or it was stopped before anything started).
 */
export async function runUploadBatch(origin: UploadOrigin, items: StorageDropItem[], screen: BatchScreen): Promise<FileUploadFailure[] | null> {
  const { signal } = screen;
  const refused: FileUploadFailure[] = [];
  const refuse = (item: StorageDropItem, reason: UploadReason) => { refused.push({ item, origin, reason }); };
  let check: UploadCheck;
  try {
    check = await checkUpload(origin, items.flatMap((item) => (item.type === 'file' ? [item.path] : [])));
  } catch (error) {
    return signal.aborted ? null : items.map((item) => ({ item, origin, reason: describeFailure(error) }));
  }
  if (signal.aborted) return null;
  const queue = await plan(screen, items, check, refuse);
  if (queue === null || signal.aborted) return null;

  // A renamed file gets its row once its name is known; the others show up right away.
  const targets = queue.map(({ item, conflict }) => ({ ...placeOf(origin, item.path), isRenamed: conflict === 'keepBoth' }));
  screen.start(queue.length, new Map(targets.filter((target) => !target.isRenamed).map((target) => [target.full, { folder: target.folder, name: target.name, percent: null }])));
  await screen.open(origin.destination);
  for (const item of items) {
    if (item.type !== 'directory' || signal.aborted) continue;
    try {
      await createUploadFolder(origin, item.path.replace(/\/$/, ''));
    } catch (error) {
      refuse(item, describeFailure(error));
    }
  }
  await screen.changed(foldersOf(origin, items), true);

  for (const [index, { item, conflict, existing }] of queue.entries()) {
    if (signal.aborted) {
      queue.slice(index).forEach((rest) => refuse(rest.item, { code: 'cancelled' }));
      break;
    }
    const { folder, name, full } = targets[index];
    let percent = 0;
    screen.progress(index, item.path);
    screen.row(full, { folder, name, percent });
    try {
      const written = await sendUpload(origin, { path: item.path, file: item.file, conflict, expected: existing }, {
        signal,
        onProgress: (fraction) => { percent = Math.floor(fraction * 100); screen.row(full, { folder, name, percent }); },
      });
      screen.row(full, conflict === 'keepBoth' ? null : { folder, name, percent: 100, isDone: true });
      screen.arrived(childPath(origin.pathApi, folder, written.name));
    } catch (error) {
      screen.row(full, null);
      const reason = describeFailure(error);
      // Stopped after all of it had gone: the hub may have put it in place already.
      const shown = reason.code === 'cancelled' && percent >= 100 ? { code: 'cancelled_late' } : reason;
      refuse(item, shown);
      // Nothing after this one can fare better: say so for all of them without sending.
      if (isWholeBatchFailure(reason)) {
        queue.slice(index + 1).forEach((rest) => refuse(rest.item, reason));
        break;
      }
    }
    await screen.changed(foldersOf(origin, [item]));
  }
  await screen.changed(foldersOf(origin, items), true);
  return refused;
}
