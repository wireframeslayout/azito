/** Something was to begin in a folder while it is being removed. */
export class FolderBeingRemovedError extends Error {
  readonly code = 'folder_being_removed';

  constructor(folder: string) {
    super(`${folder} is being removed: nothing is started in it`);
    this.name = 'FolderBeingRemovedError';
  }
}
