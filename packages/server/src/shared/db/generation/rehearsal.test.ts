import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initSecretBox, seal } from '../../crypto/SecretBox';
import { createSecretFileGuard } from '../../os/secretFileGuard';
import { applyMigrations } from '../Database';
import { seedHardCases } from '../testing/hardCaseFixtures';
import { GENERATION_CHECKS, type GenerationCheck } from './checks';
import { hashContent } from './contentHash';
import { formatReport, rehearseGeneration } from './rehearsal';

const guard = createSecretFileGuard(process.platform, process.env);
let dir: string;
let source: string;
let workDir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-rehearsal-'));
  source = path.join(dir, 'data.db');
  workDir = path.join(dir, 'work');
  initSecretBox(path.join(dir, 'master.key'), guard);
  const db = new Database(source);
  db.pragma('journal_mode = WAL');
  seedHardCases(db);
  db.prepare("INSERT INTO servers (name, type, agent_token) VALUES ('secret-server', 'agent', ?)").run(seal('secret-token'));
  db.close();
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

function contentOf(file: string): string {
  const db = new Database(file, { readonly: true });
  try {
    return hashContent(db);
  } finally {
    db.close();
  }
}

const run = (checks?: readonly GenerationCheck[]) => rehearseGeneration({ source, workDir, secretFileGuard: guard, checks });

describe('rehearsal on a copy', () => {
  it('passes the hard cases, reports numbers only, leaves the source as it was and removes the copies', async () => {
    const before = contentOf(source);
    const report = await run();
    expect(report.failure).toBeNull();
    expect(report.checks.map((c) => c.name)).toEqual(GENERATION_CHECKS.map((c) => c.name));
    expect(report.checks.every((c) => c.passed)).toBe(true);
    expect(report.rows.find((r) => r.table === 'tasks')?.before).toBe(report.rows.find((r) => r.table === 'tasks')?.after);
    expect(formatReport(report)).not.toContain('secret-');
    expect(contentOf(source)).toBe(before);
    expect(fs.readdirSync(workDir)).toEqual([]);
  });

  it('passes a database that already holds runs and has been used since: nothing was moved by this build', async () => {
    const db = new Database(source);
    applyMigrations(db, {});
    db.prepare("UPDATE runs SET status = 'failed' WHERE status = 'review'").run();
    db.prepare("INSERT INTO tasks (project_id, title) VALUES (1, 'secret-later')").run();
    db.prepare('INSERT INTO runs (task_id, number, status) SELECT MAX(id), 1, \'running\' FROM tasks').run();
    db.close();

    const report = await run();

    expect(report.failure).toBeNull();
    expect(report.passed).toBe(true);
  });

  it('compares the moved rows whenever this build moved them: one row off is refused', async () => {
    const oneRowOff: GenerationCheck = {
      name: 'one row off',
      run({ copy }) {
        copy.prepare("UPDATE runs SET plan_markdown = 'x' WHERE id = (SELECT MIN(id) FROM runs)").run();
      },
    };
    const report = await run([oneRowOff, ...GENERATION_CHECKS]);

    expect(report.passed).toBe(false);
    expect(report.checks.at(-1)).toEqual({ name: 'lineage', passed: false });
  });

  it('says which check failed without quoting what is stored, and still removes the copies', async () => {
    const broken: GenerationCheck = {
      name: 'broken',
      run({ copy }) {
        const row = copy.prepare("SELECT title FROM tasks WHERE title LIKE 'secret-%'").get() as { title: string };
        throw new TypeError(`unexpected ${row.title}`);
      },
    };
    const report = await run([broken]);
    expect(report.passed).toBe(false);
    expect(report.checks).toEqual([{ name: 'broken', passed: false }]);
    expect(formatReport(report)).not.toContain('secret-');
    expect(fs.readdirSync(workDir)).toEqual([]);
  });
});
