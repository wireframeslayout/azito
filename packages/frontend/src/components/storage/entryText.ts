import { formatSize, formatSizeCompact } from '../../utils/formatSize';
import { fileIconFor } from '../files/fileIconFor';
import type { FileEntry } from '../files/backend/FilesBackend';
import type { Translate } from './storageMenuItems';

export function entryKind(entry: FileEntry, t: Translate): string {
  return t(`kinds.${entry.type === 'directory' ? 'folder' : fileIconFor(entry.name).icon}`);
}

/** `表計算（.xlsx）`: the extension says which one of the kind it is. */
export function kindWithExtension(entry: FileEntry, t: Translate): string {
  const extension = entry.type === 'file' ? /\.[^.]+$/.exec(entry.name)?.[0] : undefined;
  return extension ? t('info.kindValue', { kind: entryKind(entry, t), extension }) : entryKind(entry, t);
}

export function formatDateTime(value: string, language: string): string {
  return new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}

/** What a screen reader says for a row: name, kind, size. */
export function describeEntry(entry: FileEntry, t: Translate): string {
  return [entry.name, entryKind(entry, t), entry.size === undefined ? null : formatSize(entry.size)].filter(Boolean).join(', ');
}

export function entryTooltip(entry: FileEntry, t: Translate, language: string): string {
  return entry.lastModified ? `${entry.name}\n${t('info.modified')}: ${formatDateTime(entry.lastModified, language)}` : entry.name;
}

/** The second line of the phone's sheet: size and time. */
export function entryDetails(entry: FileEntry, language: string): string {
  return [entry.size === undefined ? null : formatSizeCompact(entry.size), entry.lastModified ? formatDateTime(entry.lastModified, language) : null].filter(Boolean).join(' · ');
}

/** How many entries, and their size when all are files (a folder's size is not known here). */
export function selectionSummary(entries: FileEntry[], t: Translate): string {
  const count = t('selection.items', { count: entries.length });
  return entries.every((entry) => entry.size !== undefined) ? `${count} · ${formatSizeCompact(entries.reduce((sum, entry) => sum + (entry.size ?? 0), 0))}` : count;
}

/** The dim line of a menu: what it is about. */
export function entrySummary(entry: FileEntry): string {
  return entry.size === undefined ? entry.name : `${entry.name} · ${formatSizeCompact(entry.size)}`;
}
