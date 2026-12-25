import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { afterAll, beforeAll } from 'vitest';

/**
 * Gives the surrounding file or `describe` a tmux server of its own (a socket folder of its own, `TMUX` unset), for real-tmux
 * tests: the person's default socket is never used. Call it before the hooks that start tmux.
 */
export function useIsolatedTmux(): void {
  const saved = { TMUX: process.env.TMUX, TMUX_TMPDIR: process.env.TMUX_TMPDIR };
  let dir: string | undefined;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-tmux-'));
    delete process.env.TMUX;
    process.env.TMUX_TMPDIR = dir;
  });
  afterAll(() => {
    if (!dir) return;
    if (process.env.TMUX_TMPDIR === dir) {
      try { execFileSync('tmux', ['kill-server'], { stdio: 'ignore' }); } catch { /* no server was started */ }
    }
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
}
