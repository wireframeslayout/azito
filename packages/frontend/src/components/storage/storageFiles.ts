import { fetchBlob } from '../../api/client';
import type { FileEntry } from '../files/backend/FilesBackend';
import { contractPathAt } from '../../api/contractClient';

const IMAGE_NAME = /\.(jpe?g|png|gif|webp|svg|bmp|ico)$/i;

export function isImageName(name: string): boolean {
  return IMAGE_NAME.test(name);
}

export function storageRawPath(projectId: number, path: string): `/projects/${number}/storage/${string}/raw` {
  return `/projects/${projectId}/storage/${encodeURIComponent(path)}/raw`;
}

export async function saveEntryToDisk(projectId: number, entry: FileEntry): Promise<void> {
  const url = URL.createObjectURL(await fetchBlob(contractPathAt('GET /api/projects/:id/storage/:filename/raw', storageRawPath(projectId, entry.path))));
  const link = document.createElement('a');
  link.href = url;
  link.download = entry.name;
  link.click();
  URL.revokeObjectURL(url);
}

/** Falls back to a selected field where the Clipboard API is missing (a plain-http address). */
export async function copyText(value: string): Promise<void> {
  if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(value); return; }
  const field = document.createElement('textarea');
  field.value = value;
  field.style.position = 'fixed';
  field.style.opacity = '0';
  document.body.appendChild(field);
  field.select();
  const copied = document.execCommand('copy');
  field.remove();
  if (!copied) throw new Error('Copy failed');
}
