import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { uploadFile } from '../../api/client';
import { useToast } from '../../hooks/useToast';
import type { StorageFilesBackend } from '../files/backend/StorageFilesBackend';
import { uploadStorageDrop, type StorageDropFailure, type StorageDropItem } from './storageDrop';

export interface UploadPreview { url: string; name: string }
export interface UploadProgress { completed: number; total: number; current: string | null; isCancelled: boolean }
/** What was not sent, why, and where it was going, so it can be sent again. */
export interface UploadFailure { item: StorageDropItem; destination: string; error: string }

interface UseStorageUploadOptions {
  projectId: number;
  backend: StorageFilesBackend;
  setBusy: (busy: boolean) => void;
  reload: () => Promise<void>;
}

function previewImages(items: StorageDropItem[]): UploadPreview[] {
  return items.flatMap((item) => item.type === 'file' && item.file.type.startsWith('image/') ? [{ url: URL.createObjectURL(item.file), name: item.file.name }] : []);
}

function withItems(failures: StorageDropFailure[], items: StorageDropItem[], destination: string): UploadFailure[] {
  return failures.map(({ path, error }) => ({ item: items.find((item) => item.path === path) ?? { type: 'error', path, error }, destination, error }));
}

/** Sends files and folders one after another, showing how far it is; what could not be sent can be tried again. */
export function useStorageUpload({ projectId, backend, setBusy, reload }: UseStorageUploadOptions) {
  const { t } = useTranslation('storage');
  const { showToast } = useToast();
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [failures, setFailures] = useState<UploadFailure[]>([]);
  const [previews, setPreviews] = useState<UploadPreview[]>([]);
  const cancelled = useRef(false);

  async function sendFile(file: File, prefix: string): Promise<void> {
    const response = await uploadFile<{ error?: string }>(`/projects/${projectId}/storage/upload?prefix=${encodeURIComponent(prefix)}`, file);
    if (response.error) throw new Error(response.error);
  }

  async function send(items: StorageDropItem[], destination: string): Promise<UploadFailure[]> {
    const result = await uploadStorageDrop(items, destination, {
      createFolder: (folder) => backend.ensureFolder(folder),
      uploadFile: sendFile,
      onProgress: (completed, total) => setProgress({ completed, total, current: items[completed]?.path ?? null, isCancelled: cancelled.current }),
      isCancelled: () => cancelled.current,
    });
    return withItems(result.failures, items, destination);
  }

  async function upload(pending: Promise<StorageDropItem[]>, destination: string, kept: UploadFailure[] = []): Promise<void> {
    setBusy(true);
    setFailures(kept);
    cancelled.current = false;
    let images: UploadPreview[] = [];
    try {
      const items = await pending;
      images = previewImages(items);
      setPreviews(images);
      setFailures([...kept, ...await send(items, destination)]);
    } catch (error) {
      showToast(error instanceof Error ? error.message : t('list.operationError'));
    } finally {
      images.forEach((image) => URL.revokeObjectURL(image.url));
      setPreviews([]);
      setProgress(null);
      await reload();
      setBusy(false);
    }
  }

  return {
    progress,
    failures,
    previews,
    upload,
    /** Every failure of one list was going to the same place. */
    retry: (again: UploadFailure[]) => upload(Promise.resolve(again.map((failure) => failure.item)), again[0].destination, failures.filter((failure) => !again.includes(failure))),
    cancel: () => { cancelled.current = true; setProgress((previous) => previous && { ...previous, isCancelled: true }); },
    dismissFailures: () => setFailures([]),
  };
}
