import type { FileEntry } from '../files/backend/FilesBackend';

export type StorageSortKey = 'name' | 'date' | 'size';
export interface StorageSort { key: StorageSortKey; direction: 'asc' | 'desc' }

/** A folder may not go into itself or a folder under it; nothing needs to move to where it already is. */
export type MoveBlock = 'same' | 'inside';

/** The folder an entry is in: `''` for the root, otherwise it ends with `/`. */
export function parentPath(path: string): string {
  const trimmed = path.endsWith('/') ? path.slice(0, -1) : path;
  return trimmed.slice(0, trimmed.lastIndexOf('/') + 1);
}

export function moveBlock(entries: FileEntry[], destination: string): MoveBlock | null {
  if (entries.some((entry) => entry.type === 'directory' && destination.startsWith(entry.path))) return 'inside';
  return entries.every((entry) => parentPath(entry.path) === destination) ? 'same' : null;
}

/** Entries without the value go last in either direction. */
function compareOptional<T>(a: T | undefined, b: T | undefined, compare: (a: T, b: T) => number): number {
  if (a === undefined || b === undefined) return a === b ? 0 : a === undefined ? 1 : -1;
  return compare(a, b);
}

function compareEntries(a: FileEntry, b: FileEntry, { key, direction }: StorageSort): number {
  if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
  const sign = direction === 'asc' ? 1 : -1;
  const byName = a.name.localeCompare(b.name);
  if (key === 'date') return compareOptional(a.lastModified, b.lastModified, (x, y) => sign * x.localeCompare(y)) || byName;
  if (key === 'size') return compareOptional(a.size, b.size, (x, y) => sign * (x - y)) || byName;
  return sign * byName;
}

export function arrangeEntries(entries: FileEntry[], filter: string, sort: StorageSort): FileEntry[] {
  const needle = filter.toLocaleLowerCase();
  return entries.filter((entry) => entry.name.toLocaleLowerCase().includes(needle)).sort((a, b) => compareEntries(a, b, sort));
}

/** `無題.md`, then `無題 2.md`, … : the first name that is not taken. */
export function untakenName(stem: string, extension: string, taken: string[]): string {
  let name = `${stem}${extension}`;
  for (let n = 2; taken.includes(name); n++) name = `${stem} ${n}${extension}`;
  return name;
}
