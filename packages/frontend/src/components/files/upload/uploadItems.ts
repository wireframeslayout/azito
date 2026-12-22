import type { HostPathApi } from '@azito/shared';
import type { StorageDropItem } from '../../storage/storageDrop';
import { UploadRefused } from './uploadApi';

export interface UploadReason {
  code: string | undefined;
  /** The hub's (or browser's) own words, shown when the screen has none for the code. */
  message?: string;
  /** For `too_large`. */
  limit?: number;
}

export interface FileUploadFailure { item: StorageDropItem; destination: string; reason: UploadReason }

/** The path of an entry of `folder`, spelled as the hub's listing spells it (the tree is keyed by it). */
export function childPath(pathApi: HostPathApi, folder: string, name: string): string {
  return /[\\/]$/.test(folder) ? folder + name : folder + pathApi.sep + name;
}

/** `.git` is never sent: it is a repository's own, whatever the case it is written in. */
export function isInGit(path: string): boolean {
  return path.split('/').some((segment) => segment.toLowerCase() === '.git');
}

export function describeFailure(error: unknown): UploadReason {
  if (error instanceof UploadRefused) return { code: error.code, message: error.message };
  if (error instanceof DOMException && error.name === 'AbortError') return { code: 'cancelled' };
  if (error instanceof TypeError) return { code: 'network', message: error.message };
  return { code: undefined, message: error instanceof Error ? error.message : String(error) };
}

export function isWholeBatchFailure(reason: UploadReason): boolean {
  return reason.code === 'agent_outdated' || reason.code === 'unreachable' || reason.code === 'network';
}
