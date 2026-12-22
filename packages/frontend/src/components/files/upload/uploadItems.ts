import type { HostPathApi } from '@azito/shared';
import type { StorageDropItem } from '../../storage/storageDrop';
import { UploadRefused, type UploadPlace } from './uploadApi';

/**
 * Where an upload was started: all of it, fixed then. What the screen shows later (another server, another worktree) has no
 * say in where it goes, or in where it is sent again.
 */
export interface UploadOrigin extends UploadPlace {
  /** The root of the tree it was started in: the tree that shows this upload on its rows. */
  rootPath: string;
  pathApi: HostPathApi;
}

/** A tree, as far as an upload is concerned. */
export interface UploadScope { serverName: string; rootPath: string }

export function isSameScope(a: UploadScope, b: UploadScope): boolean {
  return a.serverName === b.serverName && a.rootPath === b.rootPath;
}

export function originKey({ serverName, projectId, rootPath, destination }: UploadOrigin): string {
  return JSON.stringify([serverName, projectId, rootPath, destination]);
}

export interface UploadReason {
  code: string | undefined;
  /** The hub's (or browser's) own words, shown when the screen has none for the code. */
  message?: string;
  /** For `too_large`. */
  limit?: number;
}

export interface FileUploadFailure { item: StorageDropItem; origin: UploadOrigin; reason: UploadReason }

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
