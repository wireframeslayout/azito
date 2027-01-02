// The names of files that are shown to a person, and the untracked ones that have been accepted. A name is text anyone may
// have chosen: it is cut to a length, and written out where it would break a line or turn the text around.

import type { FileList } from '@azito/contract';
import type { SqliteDatabase } from '../../../shared/db/Database';

export const SHOWN_FILES = 10;
/** How many paths of one row are kept, to be shown in full and told again later. */
export const REMEMBERED_FILES = 2000;
const REMEMBERED_BYTES = 256 * 1024;
const NAME_LENGTH = 200;
const UNSHOWABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

export function shortName(name: string): string {
  const chars = [...name];
  return chars.length > NAME_LENGTH ? `${chars.slice(0, NAME_LENGTH).join('')}…` : name;
}

/** For a text that is not drawn by a component that does this itself. */
export const visibleName = (name: string): string => shortName(name)
  .replace(UNSHOWABLE, (char) => `<U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`);

export const fileList = (names: readonly string[], shown: number = SHOWN_FILES): FileList => (
  { total: names.length, names: names.slice(0, shown).map(shortName) }
);

/**
 * The paths that can be told again later, all of them; null when there are too many to be kept. One that did not come
 * through as UTF-8 is left out: it cannot be told from another.
 */
export function remembered(paths: readonly string[]): string[] | null {
  const kept = paths.filter((path) => !path.includes('\uFFFD'));
  const fits = kept.length <= REMEMBERED_FILES && Buffer.byteLength(JSON.stringify(kept)) <= REMEMBERED_BYTES;
  return fits ? kept : null;
}

/** A name as it is, as a JSON string with what cannot be seen escaped: what reads it gets the very same name back. */
export const jsonName = (name: string): string => JSON.stringify(name)
  .replace(UNSHOWABLE, (char) => char.split('').map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`).join(''));

/**
 * The names as they stand in a reason, whose parts are told apart by `; `: none of them holds a `;`, and the rest is
 * counted.
 */
export function namesInReason(files: readonly string[]): string {
  const names = files.slice(0, SHOWN_FILES).map((name) => visibleName(name).replaceAll(';', '<U+003B>')).join(', ');
  return files.length > SHOWN_FILES ? `${names} (+${files.length - SHOWN_FILES})` : names;
}

/**
 * What the last push step left out in the worktree of the run, by that run or one before it there: what a later run does is
 * not of this one. Null when it left nothing, or nothing is known.
 */
export function leftOfWorktree(db: SqliteDatabase, runId: number): FileList | null {
  const runs = db.prepare(`
    SELECT r.id FROM runs r JOIN runs own ON own.id = ? AND own.task_id = r.task_id AND own.worktree_path = r.worktree_path
    WHERE r.id <= own.id
  `).all(runId) as Array<{ id: number }>;
  const row = db.prepare(`
    SELECT files -> '$.left' AS names FROM run_steps
    WHERE run_id IN (SELECT value FROM json_each(?)) AND (push_check IS NOT NULL OR files -> '$.left' IS NOT NULL)
    ORDER BY id DESC LIMIT 1
  `).get(JSON.stringify(runs.map(({ id }) => id))) as { names: string | null } | undefined;
  return row?.names ? JSON.parse(row.names) as FileList : null;
}

/** Takes paths off what a person approved in the worktree of the run: they need a new approval from now on. */
export function forgetApproved(db: SqliteDatabase, runId: number, paths: ReadonlySet<string>): void {
  const rows = db.prepare(`
    SELECT s.id, s.untracked_files AS names FROM run_steps s JOIN runs r ON r.id = s.run_id
    JOIN runs own ON own.id = ? AND own.task_id = r.task_id AND own.worktree_path IS r.worktree_path
    WHERE s.untracked_files IS NOT NULL AND s.files ->> '$.changed.approved' = 1
  `).all(runId) as Array<{ id: number; names: string }>;
  const update = db.prepare('UPDATE run_steps SET untracked_files = ? WHERE id = ?');
  for (const { id, names } of rows) {
    update.run(JSON.stringify((JSON.parse(names) as string[]).filter((name) => !paths.has(name))), id);
  }
}

const namesOf = (rows: unknown[]): Set<string> => new Set(
  (rows as Array<{ names: string }>).flatMap(({ names }) => JSON.parse(names) as string[]),
);

/** The untracked files of the run that a person was shown by name and approved. */
export function approvedFiles(db: SqliteDatabase, runId: number): Set<string> {
  return namesOf(db.prepare(`
    SELECT untracked_files AS names FROM run_steps
    WHERE run_id = ? AND state = 'done' AND untracked_files IS NOT NULL AND files ->> '$.changed.approved' = 1
  `).all(runId));
}

/**
 * The untracked files that may lie in the worktree of the run without its work counting as uncommitted: what a person
 * approved there, and what a push step that is done left out.
 */
export function acceptedFiles(db: SqliteDatabase, runId: number): Set<string> {
  return namesOf(db.prepare(`
    SELECT s.untracked_files AS names FROM run_steps s JOIN runs r ON r.id = s.run_id
    JOIN runs own ON own.id = ? AND own.task_id = r.task_id AND own.worktree_path = r.worktree_path
    WHERE s.state = 'done' AND s.untracked_files IS NOT NULL
      AND (s.files -> '$.changed' IS NULL OR s.files ->> '$.changed.approved' = 1)
  `).all(runId));
}
