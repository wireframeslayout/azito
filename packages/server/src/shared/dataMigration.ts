import fs from 'fs';
import path from 'path';
import type { DataPaths, LegacyPaths } from './dataDir';
import type { SecretFileGuard } from './os/secretFileGuard';
import { anyGenerationExists, CURRENT_GENERATION, generationDbPath } from './db/generation/generations';
import { DatabaseInUseError, LockHolder } from './db/generation/lockHolder';
import { ensurePrivateFile } from './db/generation/privateFile';

function exists(p: string): boolean {
  return fs.existsSync(p);
}

function copyFileSecure(src: string, dest: string, guard: SecretFileGuard): void {
  fs.copyFileSync(src, dest);
  guard.protectFile(dest);
}

function copyDirRecursiveSecure(src: string, dest: string, guard: SecretFileGuard): void {
  guard.ensureProtectedDir(dest);
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursiveSecure(srcPath, destPath, guard);
    } else {
      copyFileSecure(srcPath, destPath, guard);
    }
  }
}

function rmRecursive(dir: string): void {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}

const LEGACY_WAIT_MS = 5000;

function removeFiles(filePaths: string[]): void {
  for (const p of filePaths) {
    try { fs.rmSync(p, { recursive: true, force: true }); } catch {}
  }
}

/**
 * Copies every generation's database found at the old location into `stagingDir`, through SQLite's backup from a held
 * connection: what is in the WAL is included and the old files' content is not changed. Another process using one aborts.
 */
async function copyLegacyDatabases(legacyDb: string, stagingDir: string, guard: SecretFileGuard): Promise<void> {
  const holder = new LockHolder();
  try {
    for (let generation = 1; generation <= CURRENT_GENERATION; generation++) {
      const source = generationDbPath(legacyDb, generation);
      if (!exists(source)) continue;
      const held = await holder.hold(source, LEGACY_WAIT_MS);
      const destination = generationDbPath(path.join(stagingDir, 'data.db'), generation);
      ensurePrivateFile(destination, guard);
      await held.backup(destination);
    }
  } finally {
    await holder.stop();
  }
}

export async function migrateDataIfNeeded(paths: DataPaths, legacy: LegacyPaths, guard: SecretFileGuard): Promise<void> {
  if (paths.db === legacy.db && paths.masterKey === legacy.masterKey) return;

  const newDbExists = anyGenerationExists(paths.db);
  const newKeyExists = exists(paths.masterKey);
  const oldDbExists = anyGenerationExists(legacy.db);
  const oldKeyExists = exists(legacy.masterKey);

  if (newDbExists && newKeyExists) return;

  if (newDbExists && !newKeyExists && oldKeyExists) {
    console.error(
      `[data-migration] Fatal: a database (data.db or a later generation) exists in ${paths.dir} but master.key is missing. ` +
      `The old master.key exists at ${legacy.masterKey}. ` +
      `This split state would make encrypted columns unrecoverable. ` +
      `Manually copy master.key to ${paths.masterKey} or remove data.db to start fresh.`,
    );
    process.exit(1);
  }

  if (!newDbExists && newKeyExists && oldDbExists) {
    console.error(
      `[data-migration] Fatal: master.key exists at ${paths.masterKey} but there is no database in ${paths.dir}. ` +
      `The old data.db exists at ${legacy.db}. ` +
      `This split state would make encrypted columns unrecoverable. ` +
      `Manually copy data.db (with -wal/-shm) to ${paths.db} or remove master.key to start fresh.`,
    );
    process.exit(1);
  }

  if (!oldDbExists && !oldKeyExists) return;

  // Only one of db/key exists at legacy location — partial legacy state, nothing to migrate
  if (!oldDbExists || !oldKeyExists) return;

  console.log('[data-migration] Migrating persistent data to new location...');

  const stagingDir = path.join(paths.dir, `.migrating-${process.pid}`);
  try {
    guard.ensureProtectedDir(stagingDir);

    try {
      await copyLegacyDatabases(legacy.db, stagingDir, guard);
    } catch (err) {
      if (!(err instanceof DatabaseInUseError)) throw err;
      console.error(
        `[data-migration] Cannot acquire exclusive lock on ${err.file}. ` +
        `Is another AZITO instance running? Migration aborted.`,
      );
      rmRecursive(stagingDir);
      process.exit(1);
    }

    try {
      copyFileSecure(legacy.masterKey, path.join(stagingDir, 'master.key'), guard);

      if (exists(legacy.vapidKeys)) {
        copyFileSecure(legacy.vapidKeys, path.join(stagingDir, 'vapid-keys.json'), guard);
        console.log(`[data-migration]   vapid-keys.json copied`);
      } else {
        console.warn(`[data-migration]   vapid-keys.json not found at ${legacy.vapidKeys} (will be regenerated)`);
      }

      if (exists(legacy.wiki)) {
        copyDirRecursiveSecure(legacy.wiki, path.join(stagingDir, 'wiki'), guard);
        console.log(`[data-migration]   wiki/ copied`);
      }

      if (exists(legacy.browserProfile)) {
        copyDirRecursiveSecure(legacy.browserProfile, path.join(stagingDir, 'browser-profile'), guard);
        console.log(`[data-migration]   browser-profile/ copied`);
      } else {
        console.warn(`[data-migration]   browser-profile/ not found at ${legacy.browserProfile} (will be recreated on use)`);
      }
    } catch (err) {
      rmRecursive(stagingDir);
      throw err;
    }

    const movedPaths: string[] = [];
    try {
      for (const name of fs.readdirSync(stagingDir)) {
        const src = path.join(stagingDir, name);
        const dest = path.join(paths.dir, name);
        fs.renameSync(src, dest);
        movedPaths.push(dest);
      }
    } catch (err) {
      removeFiles(movedPaths);
      rmRecursive(stagingDir);
      throw err;
    }

    rmRecursive(stagingDir);

    console.log(`[data-migration] Migration complete. Data now at ${paths.dir}`);
    console.log(`[data-migration] Old files at ${path.dirname(legacy.masterKey)} are preserved for rollback.`);

  } catch (err) {
    rmRecursive(stagingDir);
    console.error(`[data-migration] Migration failed:`, err);
    process.exit(1);
  }
}
