import { describe, expect, it } from 'vitest';
import { runRollback, type RollbackHost } from './rollback';
import type { RollbackState } from './rollbackState';

function machine() {
  const world = { version: 'v0.14.0', hub: true, active: [] as string[], state: null as RollbackState | null, calls: [] as string[] };
  /** Set to a call's name to end the process there. */
  const cut = { at: '' };
  const step = (name: string): void => {
    world.calls.push(name);
    if (cut.at === name) throw new Error(`cut at ${name}`);
  };
  const host: RollbackHost = {
    currentVersion: () => world.version,
    isInstalled: (version) => version === 'v0.13.0',
    activeWork: () => world.active,
    readState: () => world.state,
    writeState: (state) => { world.state = state; },
    clearState: () => { world.state = null; },
    stopHub: async () => { step('stop'); world.hub = false; },
    startHub: async () => { step('start'); world.hub = true; },
    confirmStopped: () => { step('locked'); expect(world.hub).toBe(false); return () => undefined; },
    switchTo: async (version) => { step('switch'); world.version = version; },
    log: () => undefined,
  };
  return { world, host, cut };
}

describe('rollback', () => {
  it('stops the hub, sees it stopped, switches and starts', async () => {
    const { world, host } = machine();
    await runRollback(host, 'v0.13.0');
    expect(world.calls).toEqual(['stop', 'locked', 'switch', 'start']);
    expect(world).toMatchObject({ version: 'v0.13.0', hub: true, state: null });
  });

  it('refuses while work is active and changes nothing', async () => {
    const { world, host } = machine();
    world.active = ['task 1 (running): x'];
    await expect(runRollback(host, 'v0.13.0')).rejects.toThrow(/task 1/);
    expect(world).toMatchObject({ version: 'v0.14.0', hub: true, state: null, calls: [] });
  });

  it('starts the hub again when work began before it stopped', async () => {
    const { world, host } = machine();
    host.stopHub = async () => { world.hub = false; world.active = ['task 2 (running): y']; };
    await expect(runRollback(host, 'v0.13.0')).rejects.toThrow(/task 2/);
    expect(world).toMatchObject({ version: 'v0.14.0', hub: true, state: null });
  });

  it.each(['stop', 'locked', 'switch', 'start'])('goes on after being cut at "%s"', async (at) => {
    const { world, host, cut } = machine();
    cut.at = at;
    await expect(runRollback(host, 'v0.13.0')).rejects.toThrow('cut');
    cut.at = '';
    await runRollback(host, undefined);
    expect(world).toMatchObject({ version: 'v0.13.0', hub: true, state: null });
  });

  it('refuses a version that is not installed', async () => {
    const { host } = machine();
    await expect(runRollback(host, 'v0.1.0')).rejects.toThrow(/not installed/);
  });
});
