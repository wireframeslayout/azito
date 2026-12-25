import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { uploadFile } from '../../api/client';
import { useToast } from '../../hooks/useToast';
import type { StorageFilesBackend } from '../files/backend/StorageFilesBackend';
import type { RunExclusive } from './useExclusive';
import { uploadStorageDrop, type StorageDropFailure, type StorageDropItem } from './storageDrop';
import { contractPathAt } from '../../api/contractClient';

export interface UploadPreview { url: string; name: string }
export interface UploadProgress { completed: number; total: number; current: string | null; isCancelled: boolean }
/** What was not sent (it failed, or the upload was stopped before it), why, and where it was going, so it can be sent again. */
export interface UploadFailure { item: StorageDropItem; destination: string; error: string }

/** Items going to one folder. */
interface UploadBatch { items: StorageDropItem[]; destination: string }

interface UseStorageUploadOptions {
  projectId: number;
  backend: StorageFilesBackend;
  runExclusive: RunExclusive;
  reload: () => Promise<void>;
}

function previewImages(items: StorageDropItem[]): UploadPreview[] {
  return items.flatMap((item) => item.type === 'file' && item.file.type.startsWith('image/') ? [{ url: URL.createObjectURL(item.file), name: item.file.name }] : []);
}

function withItems(failures: StorageDropFailure[], items: StorageDropItem[], destination: string): UploadFailure[] {
  return failures.map(({ path, error }) => ({ item: items.find((item) => item.path === path) ?? { type: 'error', path, error }, destination, error }));
}

/** The failures that `batches` did not send anew. What was tried again counts with its new outcome, whichever way it got here. */
function untried(failures: UploadFailure[], batches: UploadBatch[]): UploadFailure[] {
  const tried = new Set(batches.flatMap(({ items, destination }) => items.filter((item) => item.path).map((item) => destination + item.path)));
  return failures.filter(({ item, destination }) => !tried.has(destination + item.path));
}

function byDestination(failures: UploadFailure[]): UploadBatch[] {
  return [...new Set(failures.map((failure) => failure.destination))]
    .map((destination) => ({ destination, items: failures.filter((failure) => failure.destination === destination).map((failure) => failure.item) }));
}

/** Sends files and folders one after another, showing how far it is; what could not be sent can be tried again. */
export function useStorageUpload({ projectId, backend, runExclusive, reload }: UseStorageUploadOptions) {
  const { t } = useTranslation('storage');
  const { showToast } = useToast();
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [failures, setFailures] = useState<UploadFailure[]>([]);
  const [previews, setPreviews] = useState<UploadPreview[]>([]);
  const cancelled = useRef(false);

  async function sendFile(file: File, prefix: string): Promise<void> {
    const response = await uploadFile<{ error?: string }>(contractPathAt('POST /api/projects/:id/storage/upload', `/projects/${projectId}/storage/upload?prefix=${encodeURIComponent(prefix)}`), file);
    if (response.error) throw new Error(response.error);
  }

  async function send({ items, destination }: UploadBatch, onProgress: (completed: number) => void): Promise<UploadFailure[]> {
    const result = await uploadStorageDrop(items, destination, {
      createFolder: (folder) => backend.ensureFolder(folder),
      uploadFile: sendFile,
      onProgress,
      isCancelled: () => cancelled.current,
    });
    // An item that could not be read keeps its own reason: sending it again would not help.
    const unsent = result.unsent.map((item) => ({ item, destination, error: item.type === 'error' ? item.error : t('list.unsent') }));
    return [...withItems(result.failures, items, destination), ...unsent];
  }

  async function sendAll(batches: UploadBatch[]): Promise<UploadFailure[]> {
    const all = batches.flatMap((batch) => batch.items);
    const failed: UploadFailure[] = [];
    let sent = 0;
    for (const batch of batches) {
      const before = sent;
      failed.push(...await send(batch, (completed) => setProgress({ completed: before + completed, total: all.length, current: all[before + completed]?.path ?? null, isCancelled: cancelled.current })));
      sent += batch.items.length;
    }
    return failed;
  }

  /**
   * `collect` is called at once when nothing else is running: the files of a drop can only be read during its event.
   * Earlier failures stay listed until they are sent or dismissed.
   */
  async function run(collect: () => Promise<UploadBatch[]>): Promise<void> {
    await runExclusive(async () => {
      cancelled.current = false;
      let images: UploadPreview[] = [];
      try {
        const batches = await collect();
        images = previewImages(batches.flatMap((batch) => batch.items));
        setPreviews(images);
        const failed = await sendAll(batches);
        setFailures((previous) => [...untried(previous, batches), ...failed]);
      } catch (error) {
        showToast(error instanceof Error ? error.message : t('list.operationError'));
      } finally {
        images.forEach((image) => URL.revokeObjectURL(image.url));
        setPreviews([]);
        setProgress(null);
        await reload();
      }
    });
  }

  return {
    progress,
    failures,
    previews,
    upload: (collect: () => Promise<StorageDropItem[]>, destination: string) => run(async () => [{ items: await collect(), destination }]),
    /** To where each was going, whatever folder is shown now. */
    retry: (again: UploadFailure[]) => run(async () => byDestination(again)),
    cancel: () => { cancelled.current = true; setProgress((previous) => previous && { ...previous, isCancelled: true }); },
    dismissFailures: () => setFailures([]),
  };
}
