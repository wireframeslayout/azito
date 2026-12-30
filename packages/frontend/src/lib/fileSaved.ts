export interface SavedFile {
  serverName: string;
  path: string;
}

/** A file of a server was written: what was said of it being gone no longer holds. */
export const savedFiles = new EventTarget();

export function reportFileSaved(serverName: string, path: string): void {
  savedFiles.dispatchEvent(new CustomEvent<SavedFile>('saved', { detail: { serverName, path } }));
}
