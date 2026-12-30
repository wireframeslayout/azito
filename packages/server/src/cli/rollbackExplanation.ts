import fs from 'fs';
import Database from 'better-sqlite3';

function columns(db: Database.Database, table: string): Set<string> {
  return new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((row) => row.name));
}

/** Counts decided answers that have not reached their conversation, without making a missing old schema an error. */
export function undeliveredAnswerCount(file: string): number | undefined {
  if (!fs.existsSync(file)) return undefined;
  let db: Database.Database | undefined;
  try {
    db = new Database(file, { readonly: true, fileMustExist: true, timeout: 0 });
    const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((row) => row.name));
    let total = 0;
    const actionColumns = tables.has('actions') ? columns(db, 'actions') : new Set<string>();
    if (['state', 'answer_id', 'delivered_at'].every((column) => actionColumns.has(column))) {
      total += (db.prepare("SELECT COUNT(*) AS n FROM actions WHERE state = 'answered' AND delivered_at IS NULL").get() as { n: number }).n;
    }
    const heldColumns = tables.has('held_answers') ? columns(db, 'held_answers') : new Set<string>();
    if (['id', 'source', 'item_id', 'state'].every((column) => heldColumns.has(column))) {
      const excludeActionDuplicates = actionColumns.has('answer_id')
        ? "AND NOT (h.source = 'action' AND EXISTS (SELECT 1 FROM actions a WHERE CAST(a.id AS TEXT) = h.item_id AND a.answer_id = h.id))"
        : '';
      total += (db.prepare(`SELECT COUNT(*) AS n FROM held_answers h WHERE h.state IN ('held', 'sending') ${excludeActionDuplicates}`).get() as { n: number }).n;
    }
    return total;
  } catch {
    return undefined;
  } finally {
    db?.close();
  }
}

export function rollbackDatabaseNote(sameDatabase: boolean | undefined, pending: number | undefined, target?: string): string {
  const version = target ? ` ${target}` : '';
  const database = sameDatabase === true
    ? ` It uses the same database${version}. Writes made after the upgrade remain. Answers and confirmations the earlier version does not know about are not shown there; they will appear after upgrading again.`
    : sameDatabase === false
      ? ` It uses a different database${version}. What was written after the upgrade stays in the current version's database and is not shown by the earlier version.`
      : ' What you see after rolling back depends on whether the earlier version uses the same database file; this cannot be determined here.';
  const answers = pending === undefined || pending === 0
    ? ''
    : ` ${pending} decided answer${pending === 1 ? ' has' : 's have'} not reached their conversation; they will be delivered after upgrading again.`;
  return `${database}${answers}`;
}
