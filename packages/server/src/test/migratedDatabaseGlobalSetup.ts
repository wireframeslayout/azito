// Applies all migrations once for the whole test run; migratedDatabaseSetup.ts opens copies of the result.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openDatabase } from '../shared/db/Database';

declare module 'vitest' {
  export interface ProvidedContext {
    migratedDatabase: string;
  }
}

export default function setup(project: { provide(key: 'migratedDatabase', value: string): void }): () => void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-migrated-db-'));
  const file = path.join(dir, 'data.db');
  const log = console.log;
  console.log = () => {};
  try {
    const db = openDatabase(':memory:');
    fs.writeFileSync(file, db.serialize());
    db.close();
  } finally {
    console.log = log;
  }
  project.provide('migratedDatabase', file);
  return () => fs.rmSync(dir, { recursive: true, force: true });
}
