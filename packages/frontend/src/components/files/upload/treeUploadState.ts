import type { HostPathApi } from '@azito/shared';
import type { PendingUpload } from './useFileUpload';
import type { TreeDropTarget } from './useTreeDrop';

/** What an upload has to show on the rows of the tree. */
export interface TreeUploadState {
  dropFolder: string | null;
  sent: ReadonlySet<string>;
  /** Keyed by the path the file will have. */
  pending: ReadonlyMap<string, PendingUpload>;
}

export function treeUploadState(target: TreeDropTarget | null, sent: ReadonlySet<string>, pending: ReadonlyMap<string, PendingUpload>): TreeUploadState {
  return { dropFolder: target?.folder ?? null, sent, pending };
}

/** The class of a row: the folder a drop would go to, what is inside it, or a file that has just arrived. */
export function uploadRowClass(state: TreeUploadState, pathApi: HostPathApi, rootPath: string, path: string, isDirectory: boolean): string {
  const { dropFolder, sent } = state;
  if (dropFolder !== null && dropFolder !== rootPath) {
    if (isDirectory && path === dropFolder) return ' is-drop-target';
    if (path.startsWith(dropFolder + pathApi.sep)) return ' is-drop-inside';
  }
  return sent.has(path) ? ' is-uploaded' : '';
}
