// A test that opens a database that is not there yet gets a copy of one all migrations were applied to. Applying them
// takes 70 ms in memory, and far longer in a file on Windows, for each of more than a thousand databases of the suite.
// On Windows, restricting a database to its owner starts PowerShell six times for each opening (ten seconds on a busy
// machine), which is left out too. The tests of the database itself (src/shared/db) and of the restriction
// (src/shared/os) do both for real.
import * as fs from 'node:fs';
import Database from 'better-sqlite3';
import { expect, inject, vi } from 'vitest';
import type { OpenDatabaseOptions, SqliteDatabase } from '../shared/db/Database';
import { UnixSecretFileGuard } from '../shared/os/secretFileGuard';
import { WindowsSecretFileGuard } from '../shared/os/windowsSecretFileGuard';

vi.mock('../shared/db/Database', async (importOriginal) => {
  const original = await importOriginal<typeof import('../shared/db/Database')>();
  let image: Buffer | undefined;

  const openDatabase = (dbPath: string, asked: OpenDatabaseOptions = {}): SqliteDatabase => {
    if (/[\\/]src[\\/]shared[\\/](?:db|os)[\\/]/.test(expect.getState().testPath ?? '')) return original.openDatabase(dbPath, asked);
    // A guard of a test's own is used as it is. `chmod` restricts nobody on Windows, and costs nothing.
    const options = asked.secretFileGuard instanceof WindowsSecretFileGuard ? { ...asked, secretFileGuard: new UnixSecretFileGuard() } : asked;
    const inMemory = dbPath === ':memory:';
    // Without a guard the call is refused, and that is for the original to say.
    if (!inMemory && (options.secretFileGuard === undefined || fs.existsSync(dbPath))) {
      return original.openDatabase(dbPath, options);
    }
    image ??= fs.readFileSync(inject('migratedDatabase'));
    let db: SqliteDatabase;
    if (inMemory) {
      db = new Database(image);
      db.pragma('foreign_keys = ON');
    } else {
      options.secretFileGuard!.prepareFile(dbPath);
      fs.writeFileSync(dbPath, image);
      db = original.openDatabase(dbPath, options);
    }
    if (options.freshLocalDefaultMux) {
      db.prepare("UPDATE servers SET default_mux = ? WHERE name = 'local' AND type = 'local'").run(options.freshLocalDefaultMux);
    }
    return db;
  };
  return { ...original, openDatabase };
});
