// A window without an agent, made again after it is gone, starts in the folder it was made in, where that can be done; where
// it cannot (outside the project, or gone), it is still made again. Real hub, a tmux of its own.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { Harness } from '../fixtures/harness';

test('a window without an agent comes back in its folder, and is never refused for it', async () => {
  const harness = await Harness.start({ ownHome: true, env: { SHELL: '/bin/sh', LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' } });
  try {
    const root = path.join(harness.rootDir, 'project');
    const inside = path.join(root, "作業 it's (1) & $x;");
    const gone = path.join(root, 'gone later');
    const outside = path.join(harness.rootDir, 'outside');
    for (const dir of [inside, gone, outside]) fs.mkdirSync(dir, { recursive: true });
    const projectId = await harness.createProject('respawn');
    await harness.api(`/projects/${projectId}/servers/local`, { method: 'PUT', body: JSON.stringify({ working_directory: root }) });

    let asked = 0;
    const startedIn = async (target: string) => {
      const file = path.join(harness.rootDir, `pwd-${asked += 1}`);
      await expect.poll(async () => {
        await harness.tmux(['send-keys', '-t', target, `pwd -P > ${file}`, 'Enter']);
        await new Promise((resolve) => setTimeout(resolve, 500));
        return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '';
      }).not.toBe('');
      return fs.readFileSync(file, 'utf8').trim();
    };
    const respawned = async (folder: string, name: string) => {
      const made = await harness.api<{ ref: string; target: string }>('/servers/local/mux/workspaces', { method: 'POST', body: JSON.stringify({ name, windowName: 'w', cwd: folder }) });
      const { id } = await harness.api<{ id: number }>(`/projects/${projectId}/windows`, {
        method: 'POST', body: JSON.stringify({ server_name: 'local', tmux_target: made.target, ref: made.ref, working_directory: folder }),
      });
      await harness.tmux(['new-window', '-d', '-t', `${name}:`, '-n', 'stays']);
      await harness.tmux(['kill-window', '-t', made.target]);
      if (folder === gone) fs.rmSync(gone, { recursive: true });
      const again = await harness.api<{ tmuxTarget: string }>(`/windows/${id}/respawn`, { method: 'POST', body: '{}' });
      return startedIn(again.tmuxTarget);
    };

    expect(await respawned(inside, 'a')).toBe(fs.realpathSync(inside));
    // Made again all the same, in the folder a window starts in by itself.
    for (const [folder, name] of [[outside, 'b'], [gone, 'c']] as const) {
      expect(await respawned(folder, name), folder).not.toBe(folder);
    }
  } finally {
    await harness.stop();
  }
});
