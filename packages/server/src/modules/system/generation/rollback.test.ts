import { describe, expect, it } from 'vitest';
import { runRollback, unfinishedRollback, type RollbackHost } from './rollback';
import type { RollbackState } from './rollbackState';

function machine() {
  const world = { version: 'v0.14.0', hub: true, active: [] as string[], state: null as RollbackState | null, noDatabase: null as string | null, calls: [] as string[] };
  /** Set to a call's name to end the process there. */
  const cut = { at: '' };
  const step = (name: string): void => {
    world.calls.push(name);
    if (cut.at === name) throw new Error(`cut at ${name}`);
  };
  const host: RollbackHost = {
    currentVersion: () => world.version,
    isInstalled: (version) => version === 'v0.13.0',
    installedVersions: () => ['v0.13.0', 'v0.14.0'],
    usesSameDatabase: () => false,
    databaseProblem: () => world.noDatabase,
    activeWork: async () => world.active,
    readState: () => world.state,
    writeState: (state) => { world.state = state; },
    clearState: () => { world.state = null; },
    stopHub: async () => { step('stop'); world.hub = false; },
    startHub: async () => { step('start'); world.hub = true; return true; },
    confirmStopped: async () => { step('locked'); expect(world.hub).toBe(false); return async () => undefined; },
    stopRunners: async () => { step('runners'); },
    switchTo: async (version) => { step('switch'); world.version = version; },
    log: () => undefined,
  };
  return { world, host, cut };
}

describe('rollback', () => {
  it('stops the hub, sees it stopped, switches and starts', async () => {
    const { world, host } = machine();
    await runRollback(host, 'v0.13.0');
    expect(world.calls).toEqual(['stop', 'locked', 'runners', 'switch', 'start']);
    expect(world).toMatchObject({ version: 'v0.13.0', hub: true, state: null });
  });

  it('says it asked the hub to start only when something could', async () => {
    const said = async (started: boolean): Promise<string> => {
      const { host } = machine();
      const lines: string[] = [];
      host.startHub = async () => started;
      host.log = (line) => { lines.push(line); };
      await runRollback(host, 'v0.13.0');
      return lines.at(-1)!;
    };
    expect(await said(true)).toContain('asked it to start');
    const byHand = await said(false);
    expect(byHand).toContain('Switched to v0.13.0.');
    expect(byHand).not.toContain('asked');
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

  it('starts the hub again, without switching, when an idle runner does not end', async () => {
    const { world, host } = machine();
    host.stopRunners = async () => { throw new Error('conversation 3 did not end'); };
    await expect(runRollback(host, 'v0.13.0')).rejects.toThrow(/conversation 3/);
    expect(world).toMatchObject({ version: 'v0.14.0', hub: true, state: null });
  });

  // A runner that does not end is a failure the command handles (the test above), not a cut.
  it.each(['stop', 'locked', 'switch', 'start'])('goes on after being cut at "%s"', async (at) => {
    const { world, host, cut } = machine();
    cut.at = at;
    await expect(runRollback(host, 'v0.13.0')).rejects.toThrow('cut');
    cut.at = '';
    await runRollback(host, undefined);
    expect(world).toMatchObject({ version: 'v0.13.0', hub: true, state: null });
  });

  it('refuses when the version has no database to go back to, before anything is stopped, also when resumed', async () => {
    const { world, host } = machine();
    world.noDatabase = 'data.db does not exist';
    await expect(runRollback(host, 'v0.13.0')).rejects.toThrow('does not exist');
    expect(world).toMatchObject({ version: 'v0.14.0', hub: true, state: null, calls: [] });
    world.state = { fromVersion: 'v0.14.0', toVersion: 'v0.13.0', step: 'stopping' };
    await expect(runRollback(host, undefined)).rejects.toThrow('does not exist');
    expect(world.version).toBe('v0.14.0');
  });

  it('starts the hub again when a resumed rollback finds work after the hub was stopped', async () => {
    const { world, host } = machine();
    world.state = { fromVersion: 'v0.14.0', toVersion: 'v0.13.0', step: 'stopping' };
    world.hub = false;
    world.active = ['window W-1 is running claude'];
    await expect(runRollback(host, undefined)).rejects.toThrow('W-1');
    expect(world).toMatchObject({ version: 'v0.14.0', hub: true, state: null });
  });

  it('refuses a version that is not installed', async () => {
    const { host } = machine();
    await expect(runRollback(host, 'v0.1.0')).rejects.toThrow(/not installed/);
  });

  it('has the person choose among the other installed versions when the version is not known', async () => {
    const { world, host } = machine();
    await expect(runRollback(host, undefined)).rejects.toThrow(/--to <version> --yes`: v0\.13\.0$/);
    expect(world).toMatchObject({ version: 'v0.14.0', hub: true, state: null, calls: [] });
  });

  it('says that later writes are not shown only when the databases differ', async () => {
    const said = async (same: boolean): Promise<string> => {
      const { host } = machine();
      const lines: string[] = [];
      host.usesSameDatabase = () => same;
      host.log = (line) => { lines.push(line); };
      await runRollback(host, 'v0.13.0');
      return lines.at(-1)!;
    };
    expect(await said(false)).toContain('is not shown by v0.13.0');
    expect(await said(true)).not.toContain('not shown');
  });

  it.each(['checking', 'stopping', 'switching', 'starting'] as const)(
    'drops the record of a rollback cut off at "%s" once another version has been installed', async (step) => {
      const { world, host } = machine();
      world.state = { fromVersion: 'v0.14.0', toVersion: 'v0.13.0', step };
      world.version = 'v0.16.0';
      expect(unfinishedRollback(host)).toBeNull();
      await expect(runRollback(host, undefined)).rejects.toThrow('not known');
      expect(world).toMatchObject({ version: 'v0.16.0', state: null, calls: [] });
    },
  );

  it('keeps the record while one of its versions is in use', () => {
    const { world, host } = machine();
    const state = { fromVersion: 'v0.14.0', toVersion: 'v0.13.0', step: 'stopping' as const };
    world.state = state;
    expect(unfinishedRollback(host)).toEqual(state);
    world.version = 'v0.13.0';
    expect(unfinishedRollback(host)).toEqual(state);
  });
});
