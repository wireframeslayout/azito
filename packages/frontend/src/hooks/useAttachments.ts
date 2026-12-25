import { useEffect, useRef, useState } from 'react';
import type { WindowAttachmentError } from '../lib/windowAttachment';

export interface AttachmentFailure {
  fileName: string;
  error: WindowAttachmentError | Error;
}

interface UseAttachmentsOptions {
  /** Stores one file where the conversation's agent can read it, and says where that is. */
  upload: (file: File) => Promise<{ path: string }>;
  /**
   * Called with the absolute path of each file once it is stored, in the order the files were given. It is called also after the
   * component that started the upload is gone (the file is on the host by then: the caller decides where its path goes); only this
   * hook's own state is left alone from then on.
   */
  onStored: (path: string) => void;
}

export interface Attachments {
  attach: (files: File[]) => Promise<void>;
  /** Uploads in progress: files stored so far and files in all, over every batch not yet finished. 0 / 0 when idle. */
  progress: { done: number; total: number };
  failures: AttachmentFailure[];
  dismissFailures: () => void;
}

/** Uploads files one after another, reporting progress and every failure (a failed file does not stop the rest). */
export function useAttachments({ upload, onStored }: UseAttachmentsOptions): Attachments {
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [failures, setFailures] = useState<AttachmentFailure[]>([]);

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const finishOne = () => {
    if (mounted.current) setProgress((p) => (p.done + 1 >= p.total ? { done: 0, total: 0 } : { ...p, done: p.done + 1 }));
  };

  const attach = async (files: File[]): Promise<void> => {
    if (files.length === 0) return;
    setFailures([]);
    setProgress((p) => ({ ...p, total: p.total + files.length }));
    for (const file of files) {
      try {
        const stored = await upload(file);
        onStored(stored.path);
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        if (mounted.current) setFailures((list) => [...list, { fileName: file.name, error }]);
      } finally {
        finishOne();
      }
    }
  };

  return { attach, progress, failures, dismissFailures: () => setFailures([]) };
}
