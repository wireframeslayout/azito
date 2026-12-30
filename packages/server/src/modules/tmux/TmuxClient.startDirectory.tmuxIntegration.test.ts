import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TmuxClient } from './TmuxClient';
import { TransportFactory } from '../servers/transport/TransportFactory';
import type { ServerConfig } from '../servers/Server';
import { TaskTempFiles } from '../../shared/os/taskTempFiles';
import { testLocalHost } from '../../shared/os/testing/testLocalHost';
import { useIsolatedTmux } from '../../test/isolatedTmux';

const SERVER = { name: 'local', type: 'local', defaultMux: 'tmux', muxRuntime: 'system' } as ServerConfig;
// Folder names with spaces and symbols.
const NAMES = ['with space', '日本語', "it's", 'say "hi"', '$HOME', 'a;b', 'ends;', 'ends\\;', 'a & b', '(1)', '#{session_name}', '#(touch ran)', 'C#', '#[fg=red]', 'a#[b', '##[x', '##{x}', 'a##', '#'];

describe('a window made in a folder', () => {
  useIsolatedTmux();
  const client = new TmuxClient(
    new TransportFactory('http://127.0.0.1:1', testLocalHost(), new TaskTempFiles('/tmp', 'linux'), { platform: 'linux', arch: 'x64' }),
    'http://127.0.0.1:1', '', 'http://127.0.0.1:1', 'wh-tok', '',
  );
  let root: string;
  let asked = 0;
  // Asked of the shell itself: tmux writes some characters of a path differently where it prints one.
  const startPath = async (target: string) => {
    const file = path.join(root, `pwd-${asked += 1}`);
    execFileSync('tmux', ['send-keys', '-t', target, `pwd -P > ${file}`, 'Enter']);
    await expect.poll(() => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''), { timeout: 15_000 }).toMatch(/\n$/);
    return fs.readFileSync(file, 'utf8').replace(/\n$/, '');
  };

  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'azito-cwd-')));
    for (const name of NAMES) fs.mkdirSync(path.join(root, name));
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it.each(NAMES)('starts there, as a new session and as another window: %s', async (name) => {
    const cwd = path.join(root, name);
    const session = `s${NAMES.indexOf(name)}`;
    const first = await client.openWorkspace(SERVER, session, { cwd });
    const second = await client.openWindow(SERVER, session, undefined, { cwd });
    for (const opened of [first, second]) {
      expect(await startPath(`${session}:${opened.ref.window}`)).toBe(cwd);
    }
  });
});
