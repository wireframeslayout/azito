import { describe, expect, it, vi } from 'vitest';
import { needsSystemdScope, scopeCommand } from './posixLaunch';

const probe = (cgroup: string, mode: string, possible = true) => ({ cgroup, killMode: vi.fn(async () => mode), canScope: vi.fn(async () => possible) });
const USER_SERVICE = '0::/user.slice/user-1000.slice/user@1000.service/app.slice/azito.service\n';

describe('whether the runner needs a scope of its own', () => {
  it('does not in a service that ends only its main process (the units AZITO installs)', async () => {
    const p = probe(USER_SERVICE, 'process');
    expect(await needsSystemdScope(p)).toEqual({ scope: false });
    expect(p.killMode).toHaveBeenCalledWith('azito.service', true);
  });

  it('does in a service that ends its whole control group', async () => {
    expect(await needsSystemdScope(probe(USER_SERVICE, 'control-group'))).toEqual({ scope: true, userManager: true });
    expect(await needsSystemdScope(probe('0::/system.slice/azito.service\n', 'mixed'))).toEqual({ scope: true, userManager: false });
    expect(scopeCommand(['node', 'r'], true)).toEqual(['systemd-run', '--user', '--no-ask-password', '--scope', '--collect', '--quiet', '--', 'node', 'r']);
  });

  it('takes a scope when the KillMode cannot be read and one can be made', async () => {
    const p = { ...probe(USER_SERVICE, ''), killMode: vi.fn(async () => { throw new Error('Failed to connect to bus'); }) };
    expect(await needsSystemdScope(p)).toEqual({ scope: true, userManager: true });
  });

  it.each([['control-group', 'control-group'], ['unknown', '']])('refuses, saying what to change, when the KillMode is %s and no scope can be made', async (_name, mode) => {
    const p = probe('0::/system.slice/hosted.service\n', mode, false);
    if (mode === '') p.killMode.mockRejectedValue(new Error('no bus'));
    expect(await needsSystemdScope(p)).toEqual({ refused: expect.stringMatching(/hosted\.service.*KillMode=process/) });
  });

  it('does not outside a service (a terminal), and systemd is not asked', async () => {
    const p = probe('0::/user.slice/user-1000.slice/user@1000.service/tmux-spawn-1.scope\n', 'control-group');
    expect(await needsSystemdScope(p)).toEqual({ scope: false });
    expect(p.killMode).not.toHaveBeenCalled();
  });
});
