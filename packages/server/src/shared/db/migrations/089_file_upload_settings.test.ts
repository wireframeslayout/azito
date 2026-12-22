import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSecretFileGuard } from '../../os/secretFileGuard';
import { openDatabase } from '../Database';

const MB = 1024 * 1024;

describe('upload size limits', () => {
  it('starts a new install at 100 MB and leaves a saved storage limit when opened again', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'azito-migration-089-'));
    const dbPath = path.join(dir, 'data.db');
    const secretFileGuard = createSecretFileGuard(process.platform, process.env);
    const storage = 'SELECT max_file_size AS size FROM storage_settings';
    try {
      const db = openDatabase(dbPath, { secretFileGuard });
      expect(db.prepare(storage).get()).toEqual({ size: 100 * MB });
      expect(db.prepare('SELECT max_file_size AS size FROM file_upload_settings').get()).toEqual({ size: 100 * MB });
      db.prepare('UPDATE storage_settings SET max_file_size = ? WHERE id = 1').run(50 * MB);
      db.close();
      const reopened = openDatabase(dbPath, { secretFileGuard });
      expect(reopened.prepare(storage).get()).toEqual({ size: 50 * MB });
      reopened.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
