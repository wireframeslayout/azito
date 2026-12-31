import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { LocalFileOps, localFileOpsHost } from '../../shared/fs/LocalFileOps';
import { resolveCurrentHostEnv } from '../../shared/os/hostEnv';
import { FolderGuard } from './FolderGuard';

const hostEnv = resolveCurrentHostEnv();
let root: string;
let db: SqliteDatabase;

beforeEach(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'azito-guard-')));
  db = openDatabase(':memory:');
});

afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('a folder being removed', () => {
  it('is kept for a thread and a window of no project, also when the removal is of a task alone', async () => {
    const folder = path.join(root, 'worktree');
    fs.mkdirSync(folder);
    const files = new LocalFileOps(localFileOpsHost(hostEnv));
    const thread = Number(db.prepare("INSERT INTO tasks (title, working_directory) VALUES ('t', ?)").run(folder).lastInsertRowid);
    const removal = () => new FolderGuard(db).whileUnused('local', files, folder, { taskId: thread + 1 }, async () => null);

    await expect(removal()).resolves.toMatchObject({ code: 'in_use_elsewhere', detail: `- / #${thread}` });

    db.prepare('UPDATE tasks SET working_directory = NULL WHERE id = ?').run(thread);
    db.prepare(`INSERT INTO windows (owner_type, task_id, server_name, tmux_target, label, window_type, working_directory)
      VALUES ('task', ?, 'local', 'a:b', 'w', 'terminal', ?)`).run(thread, folder);
    await expect(removal()).resolves.toMatchObject({ code: 'in_use_elsewhere', detail: '- / w' });
  });

  it('takes no start in it or below it until the removal is over', async () => {
    const folder = path.join(root, 'worktree');
    fs.mkdirSync(folder);
    const guard = new FolderGuard(db);
    const files = new LocalFileOps(localFileOpsHost(hostEnv));
    const asked = () => [
      guard.isBeingRemoved('local', folder), guard.isBeingRemoved('local', path.join(folder, 'sub')),
      guard.isBeingRemoved('local', root), guard.isBeingRemoved('other', folder),
    ];
    let during: boolean[] = [];

    await guard.whileUnused('local', files, folder, { taskId: 1 }, async () => {
      during = asked();
      return null;
    });

    expect(during).toEqual([true, true, false, false]);
    expect(asked()).toEqual([false, false, false, false]);
  });
});
