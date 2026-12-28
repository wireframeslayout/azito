import { spawn, spawnSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initSecretBox, seal } from '../../crypto/SecretBox';
import type { DataPaths, LegacyPaths } from '../../dataDir';
import { createSecretFileGuard } from '../../os/secretFileGuard';
import { applyMigrations } from '../Database';
import { hashContent, listTables } from './contentHash';
import { GenerationsDivergedError } from './currentGeneration';
import { generationDbPath } from './generations';
import { DatabaseInUseError } from './lockHolder';
import { openHubData, type HubData } from './openHubData';
import { readRecord } from './record';
import { HubAlreadyRunningError } from './runLock';

const WAIT_MS = 100;
// Several tests start processes that compile TypeScript first; under the full suite that takes well over the default 5 s.
vi.setConfig({ testTimeout: 60_000 });
const guard = createSecretFileGuard(process.platform, process.env);
const SERVER_ROOT = path.resolve(__dirname, '../../../..');

let dir: string;
let opened: HubData[];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-generation-'));
  opened = [];
});

afterEach(async () => {
  for (const data of opened) await data.release();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function pathsOf(root: string): { paths: DataPaths; legacy: LegacyPaths } {
  const db = path.join(root, 'data.db');
  const masterKey = path.join(root, 'master.key');
  const vapidKeys = path.join(root, 'vapid-keys.json');
  const browserProfile = path.join(root, 'browser-profile');
  const other = (name: string): string => path.join(root, name);
  return {
    paths: {
      dir: root, db, masterKey, vapidKeys, browserProfile, uiToken: other('ui-token'), webhookToken: other('webhook-token'),
      sidekicks: other('sidekicks'), wiki: other('wiki'), workflows: other('workflows'), updateState: other('update-state.json'), updateLog: other('update.log'), updateChannel: other('update-channel.json'),
    },
    legacy: { db, masterKey, vapidKeys, browserProfile, wiki: other('wiki') },
  };
}

async function open(options: Partial<Parameters<typeof openHubData>[0]> = {}): Promise<HubData> {
  const data = await openHubData({ ...pathsOf(dir), secretFileGuard: guard, waitMs: WAIT_MS, ...options });
  opened.push(data);
  return data;
}

const oldDb = (): string => path.join(dir, 'data.db');
const newDb = (): string => path.join(dir, 'data.g2.db');

/** A database as an older version leaves it. */
function makeOld(): void {
  const db = new Database(oldDb());
  db.pragma('journal_mode = WAL');
  applyMigrations(db, {}, 90);
  db.prepare("INSERT INTO projects (name) VALUES ('p')").run();
  db.prepare("INSERT INTO tasks (project_id, title) VALUES (1, 'first')").run();
  db.close();
}

function query<T>(file: string, use: (db: Database.Database) => T): T {
  const db = new Database(file, { fileMustExist: true });
  try {
    return use(db);
  } finally {
    db.close();
  }
}

const titles = (file: string): string[] => query(file, (db) => (db.prepare('SELECT title FROM tasks ORDER BY id').all() as Array<{ title: string }>).map((r) => r.title));
const addTask = (file: string, title: string): void => query(file, (db) => { db.prepare('INSERT INTO tasks (project_id, title) VALUES (1, ?)').run(title); });
const contentOf = (file: string): string => query(file, hashContent);
const confirmNew = (): void => query(newDb(), (db) => { db.prepare("UPDATE _generation SET confirmed_at = 'now', confirmed_by = 'operator' WHERE id = 1").run(); });
const leftovers = (): string[] => fs.readdirSync(dir).filter((name) => name.includes('.tmp-'));

describe('the current generation', () => {
  it('is made directly on a new install, confirmed, with no older file', async () => {
    const data = await open({ freshLocalDefaultMux: 'misao' });
    expect(data.dbPath).toBe(newDb());
    expect(fs.existsSync(oldDb())).toBe(false);
    expect(query(newDb(), readRecord)?.confirmedBy).toBe('new-install');
    expect(query(newDb(), (db) => db.prepare("SELECT default_mux FROM servers WHERE name = 'local'").get())).toEqual({ default_mux: 'misao' });
  });

  it('is a migrated copy of the older one, which is left as it was', async () => {
    makeOld();
    const before = contentOf(oldDb());
    await (await open()).release();
    opened = [];
    expect(titles(newDb())).toEqual(['first']);
    expect(contentOf(oldDb())).toBe(before);
    expect(query(newDb(), readRecord)).toMatchObject({ generation: 2, confirmedAt: null, sources: { '1': { hash: before } } });
    expect(leftovers()).toEqual([]);
  });

  it('needs no confirmation when the older file is empty', async () => {
    fs.writeFileSync(oldDb(), '');
    await open();
    expect(query(newDb(), readRecord)?.confirmedBy).toBe('new-install');
  });

  it('includes what is only in the older WAL', async () => {
    makeOld();
    // The writer exits without closing, so the rows stay in the WAL.
    runChild(`
      const db = new Database(${JSON.stringify(oldDb())});
      db.pragma('wal_autocheckpoint = 0');
      db.prepare("INSERT INTO tasks (project_id, title) VALUES (1, 'in the wal')").run();
      process.kill(process.pid, 'SIGKILL');
    `);
    expect(fs.statSync(`${oldDb()}-wal`).size).toBeGreaterThan(0);
    await open();
    expect(titles(newDb())).toEqual(['first', 'in the wal']);
  });

  it('keeps the older file unreadable to other processes while it runs', async () => {
    makeOld();
    await open();
    expect(oldHubStarts()).toContain('SQLITE_BUSY');
  });

  it('keeps holding when this process opens and closes the held files itself (the file screen does)', async () => {
    makeOld();
    await open();
    for (const name of ['data.db', 'hub-run.lock']) fs.closeSync(fs.openSync(path.join(dir, name), 'r'));
    expect(oldHubStarts()).toContain('SQLITE_BUSY');
    const second = runChild(`
      const { openHubData } = await import(${moduleUrl('openHubData.ts')});
      try { await openHubData(${childInput()}); console.log('opened'); } catch (err) { console.log(err.name); }
      process.exit(0);
    `);
    expect(second.output).toContain('HubAlreadyRunningError');
  });

  it.skipIf(process.platform === 'win32')('makes every file readable by the owner only, from the start', async () => {
    const previous = process.umask(0o022);
    try {
      makeOld();
      fs.chmodSync(oldDb(), 0o644);
      const modes: number[] = [];
      await open({ onStep: (step) => {
        if (step !== 'migrate' && step !== 'rename') return;
        const tmp = fs.readdirSync(dir).find((name) => name.includes('.tmp-'))!;
        modes.push(fs.statSync(path.join(dir, tmp)).mode & 0o777);
      } });
      const files = [newDb(), oldDb(), path.join(dir, 'hub-run.lock')];
      expect([...modes, ...files.map((file) => fs.statSync(file).mode & 0o777)]).toEqual([0o600, 0o600, 0o600, 0o600, 0o600]);
    } finally {
      process.umask(previous);
    }
  });

  /** The changes of one hub's locks, and a promise of the next `count`. */
  function changes(data: HubData, count: number): Promise<boolean[]> {
    const seen: boolean[] = [];
    return new Promise((resolve) => data.onLocksChange((held) => { seen.push(held); if (seen.length === count) resolve(seen); }));
  }

  it('says the locks are gone the moment the holder dies, and takes them again over unchanged data', async () => {
    makeOld();
    const data = await open();
    const seen = changes(data, 2);
    process.kill(data.holderPid()!, 'SIGKILL');
    expect(await seen).toEqual([false, true]);
    await data.verifyLocks();
    expect(oldHubStarts()).toContain('SQLITE_BUSY');
  });

  it('stays unprotected when an older version wrote while the locks were gone', async () => {
    makeOld();
    const data = await open({ waitMs: 3000 });
    const seen: boolean[] = [];
    data.onLocksChange((held) => {
      seen.push(held);
      // Written the instant the locks are reported gone, before they can be taken back.
      if (!held) addTask(oldDb(), 'written while unprotected');
    });
    process.kill(data.holderPid()!, 'SIGKILL');
    await expect.poll(() => seen, { timeout: 10_000 }).toEqual([false]);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(seen).toEqual([false]);
  });

  it('tells a handler registered after the holder had already died', async () => {
    makeOld();
    const data = await open();
    process.kill(data.holderPid()!, 'SIGKILL');
    await expect(data.verifyLocks()).rejects.toThrow();
    const first = await new Promise<boolean>((resolve) => data.onLocksChange(resolve));
    expect(first).toBe(false);
  });

  it.skipIf(process.platform !== 'linux')('starts over, and keeps the older version out, when the holder dies while the operator chooses', async () => {
    makeOld();
    await (await open()).release();
    opened = [];
    addTask(newDb(), 'new');
    confirmNew();
    addTask(oldDb(), 'old');
    let asked = 0;
    await open({
      choose: async () => {
        asked++;
        if (asked === 1) {
          // The holder is this process's only child that holds the files.
          const children = fs.readFileSync(`/proc/${process.pid}/task/${process.pid}/children`, 'utf-8').trim().split(' ').map(Number);
          for (const child of children) {
            if (fs.readFileSync(`/proc/${child}/cmdline`, 'utf-8').includes('BEGIN EXCLUSIVE')) process.kill(child, 'SIGKILL');
          }
        }
        return 2;
      },
    });
    expect(asked).toBe(2);
    expect(oldHubStarts()).toContain('SQLITE_BUSY');
  });

  it('lets the locks go when this process is killed', async () => {
    makeOld();
    const hub = await startChild(`
      const { openHubData } = await import(${moduleUrl('openHubData.ts')});
      await openHubData(${childInput()});
      console.log('ready');
      setInterval(() => {}, 1000);
    `);
    await hub.stop();
    await open({ waitMs: 5000 });
  });

  it('does not start while an older hub is running, and makes nothing', async () => {
    makeOld();
    const old = await startOldHub();
    try {
      await expect(open()).rejects.toBeInstanceOf(DatabaseInUseError);
      expect(fs.existsSync(newDb())).toBe(false);
    } finally {
      await old.stop();
    }
    await open();
    expect(titles(newDb())).toEqual(['first']);
  });

  it('refuses a second hub until the first one has ended, however it ended', async () => {
    const holder = await startChild(`
      const { openHubData } = await import(${moduleUrl('openHubData.ts')});
      await openHubData(${childInput()});
      console.log('ready');
      setInterval(() => {}, 1000);
    `);
    await expect(open()).rejects.toBeInstanceOf(HubAlreadyRunningError);
    await holder.stop();
    await open();
  });
});

describe('when the older database changed afterwards', () => {
  async function upgradeThenOldWrites(confirmed: boolean): Promise<void> {
    makeOld();
    await (await open()).release();
    opened = [];
    addTask(newDb(), 'written by the new version');
    if (confirmed) confirmNew();
    addTask(oldDb(), 'written by the old version');
  }

  it('copies it again before the confirmation, keeping the file it replaces', async () => {
    await upgradeThenOldWrites(false);
    await open();
    expect(titles(newDb())).toEqual(['first', 'written by the old version']);
    const aside = fs.readdirSync(dir).find((name) => name.startsWith('data.g2.db.replaced-'));
    expect(titles(path.join(dir, aside!))).toEqual(['first', 'written by the new version']);
  });

  it('stops after the confirmation and changes neither', async () => {
    await upgradeThenOldWrites(true);
    const before = [contentOf(oldDb()), contentOf(newDb())];
    await expect(open()).rejects.toBeInstanceOf(GenerationsDivergedError);
    expect([contentOf(oldDb()), contentOf(newDb())]).toEqual(before);
  });

  it('sees a change that touches no timestamp column', async () => {
    makeOld();
    await (await open()).release();
    opened = [];
    confirmNew();
    query(oldDb(), (db) => db.prepare("UPDATE servers SET default_mux = 'misao' WHERE name = 'local'").run());
    await expect(open()).rejects.toBeInstanceOf(GenerationsDivergedError);
  });

  it('goes on when only the file time changed', async () => {
    makeOld();
    await (await open()).release();
    opened = [];
    confirmNew();
    fs.utimesSync(oldDb(), new Date(), new Date(Date.now() + 5000));
    await open();
  });
});

describe('a build that cannot be trusted', () => {
  it('stops without making a key when sealed values have none', async () => {
    makeOld();
    query(oldDb(), (db) => db.prepare("UPDATE servers SET agent_token = 'v1.a.b.c' WHERE name = 'local'").run());
    await expect(open()).rejects.toThrow(/no master key/);
    expect(fs.existsSync(path.join(dir, 'master.key'))).toBe(false);
    expect(fs.existsSync(newDb())).toBe(false);
  });

  it('stops when sealed values do not open with this key', async () => {
    makeOld();
    initSecretBox(path.join(dir, 'other.key'), guard);
    const sealed = seal('secret');
    query(oldDb(), (db) => db.prepare('UPDATE servers SET agent_token = ? WHERE name = ?').run(sealed, 'local'));
    fs.writeFileSync(path.join(dir, 'master.key'), crypto.randomBytes(32).toString('hex'));
    await expect(open()).rejects.toThrow(/cannot be decrypted/);
    expect(fs.existsSync(newDb())).toBe(false);
    expect(leftovers()).toEqual([]);
  });

  it('accepts a broken reference the older file already had', async () => {
    makeOld();
    query(oldDb(), (db) => {
      db.pragma('foreign_keys = OFF');
      db.prepare("INSERT INTO tasks (project_id, title) VALUES (999, 'orphan')").run();
    });
    await open();
    expect(titles(newDb())).toContain('orphan');
  });
});

describe('a process that ends during the build', () => {
  it.each(['copy', 'migrate', 'check', 'record', 'set-aside', 'rename', 'done'])('at "%s" leaves the older version able to run', async (step) => {
    makeOld();
    const before = contentOf(oldDb());
    const result = runChild(`
      const { openHubData } = await import(${moduleUrl('openHubData.ts')});
      const fs = await import('fs');
      await openHubData({ ...${childInput()}, onStep: (s) => {
        if (s !== ${JSON.stringify(step)}) return;
        fs.writeSync(1, 'killed at ' + s);
        process.kill(process.pid, 'SIGKILL');
      } });
    `);
    expect(result.output).toContain(`killed at ${step}`);
    expect(result.status).not.toBe(0);
    expect(contentOf(oldDb())).toBe(before);
    expect(oldHubStarts()).toContain('ran');
    await open();
    expect(titles(newDb())).toEqual(['first', 'started']);
    expect(leftovers()).toEqual([]);
  });
});

describe('data at the old location', () => {
  it('is brought over without changing it', async () => {
    const old = path.join(dir, 'legacy');
    const next = path.join(dir, 'next');
    fs.mkdirSync(old);
    fs.mkdirSync(next);
    const db = new Database(path.join(old, 'data.db'));
    applyMigrations(db, {}, 90);
    db.close();
    fs.writeFileSync(path.join(old, 'master.key'), crypto.randomBytes(32).toString('hex'));
    await open({ paths: pathsOf(next).paths, legacy: pathsOf(old).legacy });
    // Closed again by `query`: an open connection keeps Windows from removing the folder afterwards.
    expect(query(path.join(next, 'data.g2.db'), listTables)).toContain('_generation');
    expect(fs.existsSync(generationDbPath(path.join(next, 'data.db'), 1))).toBe(true);
    expect(fs.existsSync(path.join(old, 'data.g2.db'))).toBe(false);
  });
});

// ─── Other processes ───

function moduleUrl(file: string): string {
  return JSON.stringify(pathToFileURL(path.join(__dirname, file)).href);
}

function childInput(): string {
  const guardUrl = JSON.stringify(pathToFileURL(path.join(__dirname, '../../os/secretFileGuard.ts')).href);
  return `{ ...${JSON.stringify(pathsOf(dir))}, secretFileGuard: (await import(${guardUrl})).createSecretFileGuard(process.platform, process.env), waitMs: ${WAIT_MS} }`;
}

function childFile(body: string): string {
  const file = path.join(dir, `child-${crypto.randomBytes(4).toString('hex')}.mts`);
  const sqlite = pathToFileURL(require.resolve('better-sqlite3')).href;
  fs.writeFileSync(file, `const Database = (await import(${JSON.stringify(sqlite)})).default;\n${body}`);
  return file;
}

function runChild(body: string): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, ['--import', 'tsx', childFile(body)], { cwd: SERVER_ROOT, encoding: 'utf-8', timeout: 60_000 });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

async function startChild(body: string, flags: string[] = []): Promise<{ stop(): Promise<void> }> {
  const child = spawn(process.execPath, [...flags, '--import', 'tsx', childFile(body)], { cwd: SERVER_ROOT, stdio: ['ignore', 'pipe', 'inherit'] });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  await new Promise<void>((resolve, reject) => {
    child.stdout.on('data', (chunk: Buffer) => { if (chunk.toString().includes('ready')) resolve(); });
    void exited.then(() => reject(new Error('the child ended before it was ready')));
  });
  return { stop: async () => { child.kill('SIGKILL'); await exited; } };
}

/** The order an older version opens in: open, WAL, read `_migrations`; then it writes. */
const OLD_HUB_OPEN = (): string => `
  const db = new Database(${JSON.stringify(oldDb())}, { timeout: 100 });
  db.pragma('journal_mode = WAL');
  db.prepare('SELECT version FROM _migrations').all();
  db.prepare("INSERT INTO tasks (project_id, title) VALUES (1, 'started')").run();
`;

function oldHubStarts(): string {
  return runChild(`try { ${OLD_HUB_OPEN()} db.close(); console.log('ran'); } catch (err) { console.log(err.code); }`).output;
}

function startOldHub(): Promise<{ stop(): Promise<void> }> {
  return startChild(`
    const db = new Database(${JSON.stringify(oldDb())});
    db.pragma('journal_mode = WAL');
    db.prepare('SELECT version FROM _migrations').all();
    console.log('ready');
    // The connection has to stay referenced, as a running hub's does: a collected one is closed.
    setInterval(() => db.open, 1000);
  `);
}
