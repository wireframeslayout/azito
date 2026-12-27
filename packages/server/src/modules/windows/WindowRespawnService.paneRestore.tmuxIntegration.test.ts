// A saved layout names its panes by tmux's numbers (from 0, or from 1 where `pane-base-index` says so), and the window made
// again is numbered from 1: each saved pane goes to the pane at its place, whatever either numbering is.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WindowRespawnService } from './WindowRespawnService';
import type { PaneLayout } from './Window';
import { TmuxClient } from '../tmux/TmuxClient';
import { TransportFactory } from '../servers/transport/TransportFactory';
import type { ServerConfig } from '../servers/Server';
import { TaskTempFiles } from '../../shared/os/taskTempFiles';
import { testLocalHost } from '../../shared/os/testing/testLocalHost';
import { useIsolatedTmux } from '../../test/isolatedTmux';

const SERVER = { name: 'local', type: 'local', defaultMux: 'tmux', muxRuntime: 'system' } as ServerConfig;

describe.skipIf(process.platform === 'win32')('restoring a saved pane layout on a real tmux', () => {
  useIsolatedTmux();
  const tmux = (...args: string[]): string => execFileSync('tmux', args, { encoding: 'utf8' }).trim();
  const factory = new TransportFactory('http://127.0.0.1:1', testLocalHost(), new TaskTempFiles('/tmp', 'linux'), { platform: 'linux', arch: 'x64' });
  const client = new TmuxClient(factory, 'http://127.0.0.1:1', '', 'http://127.0.0.1:1', 'wh-tok', '');
  const service = Object.assign(Object.create(WindowRespawnService.prototype), { muxDriverRegistry: { resolve: () => client }, transportFactory: factory });
  let folders: string[];

  beforeAll(() => {
    folders = ['one', 'two'].map((name) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `azpane-${name}-`))));
    tmux('new-session', '-d', '-s', 'mine', '-n', 'keep', '-x', '200', '-y', '50');
  });
  afterAll(() => folders.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

  /** A window of one pane numbered from 1 (as AZITO makes it), and the layout restored into it. */
  async function restore(name: string, layout: PaneLayout): Promise<string[]> {
    tmux('new-window', '-d', '-t', 'mine:', '-n', name);
    tmux('set-window-option', '-t', `mine:${name}`, 'pane-base-index', '1');
    const cwds = new Map(layout.panes.map((pane) => [pane.index, pane.workingDirectory!]));
    const ref = { kind: 'tmux' as const, workspace: 'mine', window: name };
    await service.restorePaneLayout(SERVER, ref, `mine:${name}`, layout, {}, {}, cwds, undefined, true);
    const paths = () => tmux('list-panes', '-t', `mine:${name}`, '-F', '#{pane_current_path}').split('\n');
    await vi.waitFor(() => expect(paths()).toEqual(folders), { timeout: 10_000, interval: 200 }).catch(() => undefined);
    return paths();
  }

  const pane = (index: number, folder: number) => ({ index, command: null, title: null, workingDirectory: folders[folder] });

  it.each([0, 1])('restores a layout saved on a window numbered from %i', async (base) => {
    const name = `saved${base}`;
    tmux('new-window', '-d', '-t', 'mine:', '-n', name, '-c', folders[0]);
    tmux('set-window-option', '-t', `mine:${name}`, 'pane-base-index', String(base));
    tmux('split-window', '-d', '-h', '-t', `mine:${name}`, '-c', folders[1]);
    const layout = await service.capturePaneLayout(SERVER, `mine:${name}`);
    expect(layout.panes.map((p: { index: number }) => p.index)).toEqual([base, base + 1]);
    expect(await restore(`again${base}`, layout)).toEqual(folders);
  });

  // As saved before a pane had an ordinal.
  it.each([0, 1])('restores a layout without ordinals numbered from %i', async (base) => {
    expect(await restore(`old${base}`, { layout: '', panes: [pane(base, 0), pane(base + 1, 1)] })).toEqual(folders);
  });
});
