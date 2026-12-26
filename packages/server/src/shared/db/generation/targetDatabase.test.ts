import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { targetDatabaseProblem } from './targetDatabase';

let dir: string;
let oldVersion: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-target-db-'));
  oldVersion = path.join(dir, 'v0.13.0');
  fs.mkdirSync(oldVersion);
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('the database a version would go back to', () => {
  const problem = (read = true): string | null => targetDatabaseProblem(path.join(dir, 'data.db'), oldVersion, read);

  it('is missing on an installation that started with this version', () => {
    fs.writeFileSync(path.join(dir, 'data.g2.db'), 'x');
    expect(problem()).toMatch(/data\.db, which does not exist/);
  });

  it('has to be readable as a database', () => {
    fs.writeFileSync(path.join(dir, 'data.db'), 'not a database at all, but long enough to be read as one');
    expect(problem(false)).toBeNull();
    expect(problem()).toMatch(/cannot be read/);
    fs.rmSync(path.join(dir, 'data.db'));
    const db = new Database(path.join(dir, 'data.db'));
    db.exec('CREATE TABLE _migrations (version INTEGER)');
    db.close();
    expect(problem()).toBeNull();
  });

  it('is the generation the version names', () => {
    fs.writeFileSync(path.join(oldVersion, 'db-generation'), '2\n');
    expect(problem(false)).toMatch(/data\.g2\.db/);
  });
});
