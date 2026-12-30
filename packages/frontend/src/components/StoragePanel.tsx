import { uploadFile } from '../api/client';
import { StorageBrowser } from './storage/StorageBrowser';
import { StorageStatusGate } from './storage/StorageStatusGate';
import { contractPathAt } from '../api/contractClient';
import type { FileChange } from './files/fileChange';

export interface StoredFile { key: string; originalName: string; size: number; lastModified: string }

interface StoragePanelProps {
  projectId: number;
  onFilePreview?: (file: StoredFile) => void;
  activeTabId?: string | null;
  /** A change made in the list: an entry renamed, moved or deleted. */
  onChange?: (change: FileChange) => void;
  /** The list is read again each time this turns true again, as far as it had been read. */
  isSeen?: boolean;
}

/** The storage sidebar: the browser once storage answers, otherwise how to connect it or what is wrong. */
export default function StoragePanel(props: StoragePanelProps) {
  return <StorageStatusGate projectId={props.projectId}><StorageBrowser key={props.projectId} {...props} /></StorageStatusGate>;
}

export async function uploadAndGetUrl(projectId: number, file: File): Promise<string | null> {
  try { const res = await uploadFile<{ file?: StoredFile; error?: string }>(contractPathAt('POST /api/projects/:id/storage/upload', `/projects/${projectId}/storage/upload`), file); if (res.error || !res.file) return null; const filename = res.file.key.split('/').pop() || ''; return `${window.location.origin}/api/projects/${projectId}/storage/${encodeURIComponent(filename)}/raw`; } catch { return null; }
}
