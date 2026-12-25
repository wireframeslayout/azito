import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PaneOrdinal } from '@azito/shared';
import { TmuxClient } from './TmuxClient';
import { TransportFactory } from '../servers/transport/TransportFactory';
import type { ServerConfig } from '../servers/Server';
import { TaskTempFiles } from '../../shared/os/taskTempFiles';
import { testLocalHost } from '../../shared/os/testing/testLocalHost';

// Every API names a pane by its ordinal (1-based position); tmux's `pane_index` starts at 0 unless the person's
// configuration says otherwise. The same calls must reach the same pane with either, on a window AZITO did not make.
const SERVER = { name: 'local', type: 'local', defaultMux: 'tmux', muxRuntime: 'system' } as ServerConfig;

describe.each([0, 1])('panes by ordinal on a tmux with pane-base-index %i', (base) => {
  const saved = { TMUX: process.env.TMUX, TMUX_TMPDIR: process.env.TMUX_TMPDIR };
  let dir: string;
  const tmux = (...args: string[]): string => execFileSync('tmux', args, { encoding: 'utf8' }).trim();
  const ref = { kind: 'tmux' as const, workspace: 'mine', window: 'own' };
  const client = new TmuxClient(
    new TransportFactory('http://127.0.0.1:1', testLocalHost(), new TaskTempFiles('/tmp', 'linux'), { platform: 'linux', arch: 'x64' }),
    'http://127.0.0.1:1', '', 'http://127.0.0.1:1', 'wh-tok', '',
  );
  const listed = async () => (await client.listSessions(SERVER)).find((s) => s.name === 'mine')!.windows.find((w) => w.name === 'own')!.panes;
  const handle = (ordinal: number) => client.resolvePane(SERVER, ref, ordinal as PaneOrdinal);
  const ids = () => tmux('list-panes', '-t', 'mine:own', '-F', '#{pane_id}').split('\n');

  beforeAll(() => {
    // A tmux server of its own: the person's is never touched.
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-panes-'));
    delete process.env.TMUX;
    process.env.TMUX_TMPDIR = dir;
    const conf = path.join(dir, 'tmux.conf');
    fs.writeFileSync(conf, `set -g base-index ${base}\nset -g pane-base-index ${base}\n`);
    tmux('-f', conf, 'new-session', '-d', '-s', 'mine', '-n', 'own', '-x', '200', '-y', '50');
    tmux('split-window', '-t', 'mine:own', '-h');
  });

  afterAll(() => {
    if (process.env.TMUX_TMPDIR === dir) {
      try { tmux('kill-server'); } catch { /* already gone */ }
    }
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('lists each pane with its ordinal and its tmux number', async () => {
    expect((await listed()).map((p) => [p.ordinal, p.index])).toEqual([[1, base], [2, base + 1]]);
    expect((await listed()).map((p) => p.handle)).toEqual(ids());
  });

  it('reaches the pane of an ordinal to rename, zoom and read it', async () => {
    const second = await handle(2);
    expect(second).toBe(ids()[1]);
    await client.setPaneTitle(SERVER, second, 'second');
    expect((await client.listPanesByRef(SERVER, ref))[1]).toMatchObject({ ordinal: 2, title: 'second' });
    await client.zoomPaneByHandle(SERVER, second);
    expect(tmux('display-message', '-p', '-t', 'mine:own', '#{window_zoomed_flag} #{pane_id}')).toBe(`1 ${second}`);
    await client.unzoomPaneByHandle(SERVER, second);
    expect(tmux('display-message', '-p', '-t', 'mine:own', '#{window_zoomed_flag}')).toBe('0');
    await expect(client.refFromPaneHandle(SERVER, second)).resolves.toMatchObject({ ordinal: 2 });
  });

  it('attaches a terminal to the window', async () => {
    const stream = await client.openTerminal(SERVER, ref, 2 as PaneOrdinal, 100, 30);
    const first = await new Promise<string>((resolve) => stream.on('data', resolve));
    expect(first.length).toBeGreaterThan(0);
    stream.close();
  });

  it('splits and closes the pane of an ordinal', async () => {
    const before = ids();
    await client.splitPaneByHandle(SERVER, await handle(1), 'v');
    expect((await listed()).map((p) => p.ordinal)).toEqual([1, 2, 3]);
    await client.closePane(SERVER, await handle(2));
    expect(ids()).toEqual([before[0], before[1]]);
    expect((await listed()).map((p) => p.ordinal)).toEqual([1, 2]);
  });
});
