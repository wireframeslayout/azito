/** Something that happened to an entry in a list: it was renamed or moved (`to`), or deleted (`to` null). */
export interface FileChange {
  from: string;
  to: string | null;
  /** What the entry is called now, where its path does not say it (a stored file keeps its key when renamed). */
  name?: string;
  isFolder: boolean;
}

export type ChangedFile = { removed: true } | { removed: false; path: string; name?: string };

/** What the change did to the file at `path`; null when it is not about that file. */
export function changeOf(path: string, { from, to, name, isFolder }: FileChange): ChangedFile | null {
  if (!isFolder) {
    if (path !== from) return null;
    return to === null ? { removed: true } : { removed: false, path: to, name };
  }
  // A folder of the storage ends with its separator; one of a server does not.
  const base = from.replace(/[\\/]$/, '');
  if (!path.startsWith(`${base}/`) && !path.startsWith(`${base}\\`)) return null;
  if (to === null) return { removed: true };
  return { removed: false, path: to.replace(/[\\/]$/, '') + path.slice(base.length) };
}
