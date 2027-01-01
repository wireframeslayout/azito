import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { LocalFileOps, localFileOpsHost } from '../../shared/fs/LocalFileOps';
import { resolveCurrentHostEnv } from '../../shared/os/hostEnv';
import { FolderGuard } from './FolderGuard';
import { FolderBeingRemovedError } from '../../shared/folderBeingRemoved';
import { guardMuxClient } from '../system/generation/guardMuxClient';
import { SqliteWindowRepository } from '../windows/SqliteWindowRepository';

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
    const removal = () => new FolderGuard(db, async () => true).whileUnused('local', files, folder, { taskId: thread + 1 }, async () => null);

    await expect(removal()).resolves.toMatchObject({ code: 'in_use_elsewhere', detail: `- / #${thread}` });

    db.prepare('UPDATE tasks SET working_directory = NULL WHERE id = ?').run(thread);
    db.prepare(`INSERT INTO windows (owner_type, task_id, server_name, tmux_target, label, window_type, working_directory)
      VALUES ('task', ?, 'local', 'a:b', 'w', 'terminal', ?)`).run(thread, folder);
    await expect(removal()).resolves.toMatchObject({ code: 'in_use_elsewhere', detail: '- / w' });
  });

  it('takes no window written down or opened in it, also through another path, while it is being removed', async () => {
    const folder = path.join(root, 'worktree');
    fs.mkdirSync(folder);
    const link = path.join(root, 'link');
    fs.symlinkSync(folder, link, 'junction');
    db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'P', 'p')").run();
    const guard = new FolderGuard(db, async () => true);
    const windows = new SqliteWindowRepository(db);
    windows.refuseFoldersBeingRemoved((server, cwd) => guard.assertStays(server, cwd));
    const opened: unknown[] = [];
    const mux = guardMuxClient(
      { openWindow: async (...args: unknown[]) => { opened.push(args); } }, () => null, (server, cwd) => guard.assertStays(server, cwd),
    );
    const window = (workingDirectory: string) => ({
      ownerType: 'project' as const, projectId: 1, taskId: null, serverName: 'local', tmuxTarget: 'a:b', label: 'w', isPrimary: false,
      windowType: 'terminal' as const, workerType: null, workerModel: null, agentSessionId: null, launchCommand: null, workingDirectory,
      paneLayout: null, sleeping: false,
    });

    // Registered after the users were read: the removal is under way.
    await guard.whileUnused('local', new LocalFileOps(localFileOpsHost(hostEnv)), folder, { taskId: 1 }, async () => {
      expect(() => windows.add(window(folder))).toThrow(FolderBeingRemovedError);
      expect(() => windows.add(window(link))).toThrow(FolderBeingRemovedError);
      await expect(mux.openWindow({ name: 'local' }, 'ws', undefined, { cwd: folder })).rejects.toMatchObject({ code: 'folder_being_removed' });
      await expect(mux.openWindow({ name: 'local' }, 'ws', undefined, { program: { cwd: link } })).rejects.toMatchObject({ code: 'folder_being_removed' });
      return null;
    });

    expect(opened).toEqual([]);
    expect(() => windows.add(window(folder))).not.toThrow();
  });

  it('counts a window of what is being removed only while it is on its server', async () => {
    const folder = path.join(root, 'worktree');
    fs.mkdirSync(folder);
    db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'P', 'p')").run();
    db.prepare(`INSERT INTO windows (owner_type, project_id, server_name, tmux_target, label, window_type, working_directory)
      VALUES ('project', 1, 'local', 'a:b', 'w', 'terminal', ?)`).run(folder);
    const removal = (gone: boolean) => new FolderGuard(db, async () => gone)
      .whileUnused('local', new LocalFileOps(localFileOpsHost(hostEnv)), folder, { taskId: 9, deletingProjectId: 1 }, async () => null);

    await expect(removal(false)).resolves.toMatchObject({ code: 'in_use_elsewhere', detail: 'P / w' });
    await expect(removal(true)).resolves.toBeNull();
  });

  it('is not kept by a registered folder that cannot be read and has nothing to do with it', async () => {
    const folder = path.join(root, 'worktree');
    fs.mkdirSync(folder);
    db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'P', 'p')").run();
    db.prepare("INSERT INTO servers (name, type) VALUES ('s', 'local')").run();
    db.prepare("INSERT INTO project_servers (project_id, server_name, working_directory, tmux_session) VALUES (1, 's', ?, 'p')")
      .run(path.join(root, 'elsewhere'));
    const files = {
      platform: hostEnv.platform === 'win32' ? 'win32' as const : 'linux' as const,
      realpath: async (asked: string) => {
        if (asked === folder) return folder;
        throw new Error('permission denied');
      },
    };
    const removal = () => new FolderGuard(db, async () => true).whileUnused('s', files, folder, { taskId: 9 }, async () => null);

    await expect(removal()).resolves.toBeNull();

    // As it is written it still counts.
    db.prepare('UPDATE project_servers SET working_directory = ? WHERE project_id = 1').run(path.join(folder, 'inside'));
    await expect(removal()).resolves.toMatchObject({ code: 'in_use_elsewhere' });
  });

  it('refuses a window brought back after it was judged gone, and keeps the folder of one being brought back', async () => {
    const folder = path.join(root, 'worktree');
    fs.mkdirSync(folder);
    db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'P', 'p')").run();
    db.prepare(`INSERT INTO windows (owner_type, project_id, server_name, tmux_target, label, window_type, working_directory, sleeping)
      VALUES ('project', 1, 'local', 'a:b', 'w', 'terminal', ?, 1)`).run(folder);
    const files = new LocalFileOps(localFileOpsHost(hostEnv));
    const removal = { taskId: 9, deletingProjectId: 1 };
    const typed: string[] = [];
    const guard = new FolderGuard(db, async () => true);
    const resume = () => guard.resuming('local', [folder], async () => { typed.push('cd'); });

    // The window was judged gone; it is resumed before the folder is removed.
    await guard.whileUnused('local', files, folder, removal, async () => {
      await expect(resume()).rejects.toBeInstanceOf(FolderBeingRemovedError);
      return null;
    });
    expect(typed).toEqual([]);

    // The other order: the resume is under way when the removal asks who is there.
    await guard.resuming('local', [folder], async () => {
      await expect(guard.whileUnused('local', files, folder, removal, async () => null)).resolves.toMatchObject({ code: 'in_use_elsewhere' });
    });
    await expect(guard.whileUnused('local', files, folder, removal, async () => null)).resolves.toBeNull();
  });

  it('says a window of the task itself apart, and only when nothing else holds the folder', async () => {
    const folder = path.join(root, 'worktree');
    fs.mkdirSync(folder);
    const task = Number(db.prepare("INSERT INTO tasks (title) VALUES ('t')").run().lastInsertRowid);
    const window = Number(db.prepare(`INSERT INTO windows (owner_type, task_id, server_name, tmux_target, label, window_type, working_directory)
      VALUES ('task', ?, 'local', 'a:b', 'second', 'terminal', ?)`).run(task, folder).lastInsertRowid);
    const holder = () => new FolderGuard(db, async () => false)
      .holderOf('local', new LocalFileOps(localFileOpsHost(hostEnv)), folder, { taskId: task });

    await expect(holder()).resolves.toMatchObject({ code: 'own_window_open', detail: 'second', window: { serverName: 'local', windowId: window } });

    db.prepare("INSERT INTO tasks (title, working_directory) VALUES ('other', ?)").run(folder);
    await expect(holder()).resolves.toMatchObject({ code: 'in_use_elsewhere' });
  });

  it('takes no start in it or below it until the removal is over', async () => {
    const folder = path.join(root, 'worktree');
    fs.mkdirSync(folder);
    const guard = new FolderGuard(db, async () => true);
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
