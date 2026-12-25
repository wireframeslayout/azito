import crypto from 'crypto';
import fs from 'fs';
import Database from 'better-sqlite3';
import type { SecretFileGuard } from '../../os/secretFileGuard';
import type { SqliteDatabase } from '../Database';
import type { HeldDatabase } from './lockHolder';
import { ensurePrivateFile } from './privateFile';

/** The name prefix of a build's temporary files beside `target`; leftovers of a process that died are removed at the next start. */
export const TMP_MARK = '.tmp-';

export function temporaryName(target: string): string {
  return `${target}${TMP_MARK}${crypto.randomBytes(6).toString('hex')}`;
}

/** Reads a held database through a copy (only the holder can open it). `scratch` names where the copy is put. */
export async function withSnapshot<T>(held: HeldDatabase, scratch: string, guard: SecretFileGuard, use: (db: SqliteDatabase) => T): Promise<T> {
  const copy = temporaryName(scratch);
  try {
    ensurePrivateFile(copy, guard);
    await held.backup(copy);
    const db = new Database(copy, { fileMustExist: true });
    try {
      return use(db);
    } finally {
      db.close();
    }
  } finally {
    for (const suffix of ['', '-wal', '-shm', '-journal']) fs.rmSync(`${copy}${suffix}`, { force: true });
  }
}
