import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HUB_SERVICE, type ServiceManager, type ServiceSpec } from './serviceManager';
import { MISAO_SERVICE } from './misao/misaoPaths';
import { ServiceOwnershipError } from './serviceOwnership';
import { serviceManagerOfKind } from './createServiceManager';

// POSIX paths: systemd and launchd definitions.
describe.skipIf(process.platform === 'win32')('a service of this machine and the install that asks', () => {
  let home: string;
  let calls: string[];
  beforeEach(() => { home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'azso-'))); calls = []; });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  const definitionFile = (kind: 'systemd' | 'launchd', spec: ServiceSpec): string => (kind === 'systemd'
    ? path.join(home, '.config', 'systemd', 'user', `${spec.systemdUnit}.service`)
    : path.join(home, 'Library', 'LaunchAgents', `${spec.launchdLabel}.plist`));

  function register(kind: 'systemd' | 'launchd', spec: ServiceSpec, words: string[]): void {
    const file = definitionFile(kind, spec);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, kind === 'systemd'
      ? `[Service]\nExecStart=${words.join(' ')}\n`
      : `<key>ProgramArguments</key>\n<array>\n${words.map((word) => `<string>${word}</string>`).join('\n')}\n</array>\n`);
  }

  const managerFor = (kind: 'systemd' | 'launchd', spec: ServiceSpec, prefix: string | null): ServiceManager => serviceManagerOfKind(
    kind, spec, async (file, args) => { calls.push(`${file} ${args.join(' ')}`); return { code: 0, stdout: '', stderr: '' }; }, { homeDir: home, uid: 501 }, prefix,
  );
  const changes = (): string[] => calls.filter((call) => !/ print | is-active /.test(call));

  const cases = (['systemd', 'launchd'] as const).flatMap((kind) => [
    [kind, 'hub', HUB_SERVICE, (place: string) => [`${place}/hub/current/run.sh`]],
    [kind, 'misao', MISAO_SERVICE, (place: string) => [`${place}/misao/current/misao`, 'serve', '--socket', `${place}/misao/misao.sock`]],
  ] as const);

  it.each(cases)('%s / %s: changes nothing of another install\'s, nor of one it cannot place, and names both', async (kind, _name, spec, words) => {
    for (const [registered, said] of [[words('/elsewhere/.azito'), '/elsewhere/.azito'], [['/usr/bin/other'], 'could not be confirmed']] as const) {
      register(kind, spec, [...registered]);
      const manager = managerFor(kind, spec, path.join(home, '.azito'));
      for (const operation of [() => manager.start(), () => manager.stop(), () => manager.restart(), () => manager.reload(), () => manager.install('new')]) {
        const refusal = await operation().then(() => null, (err: unknown) => err);
        expect(refusal).toBeInstanceOf(ServiceOwnershipError);
        expect((refusal as Error).message).toContain(said);
        expect((refusal as Error).message).toContain(path.join(home, '.azito'));
      }
    }
    expect(changes()).toEqual([]);
    expect(fs.readFileSync(definitionFile(kind, spec), 'utf-8')).not.toContain('new');
  });

  it.each(cases)('%s / %s: its own is the one whose definition names the same real folder; with none, only installing goes on', async (kind, _name, spec, words) => {
    const prefix = path.join(home, '.azito');
    fs.mkdirSync(prefix);
    const manager = managerFor(kind, spec, prefix);
    expect(manager.ownership!()).toEqual({ kind: 'absent' });
    await expect(manager.stop()).rejects.toThrow('is not installed');

    fs.symlinkSync(prefix, path.join(home, 'linked'));
    register(kind, spec, words(path.join(home, 'linked')));
    expect(manager.ownership!()).toMatchObject({ kind: 'same' });
    await manager.install(fs.readFileSync(definitionFile(kind, spec), 'utf-8'));
  });

  // Units a person edited by hand: the hub and the shell copy of the rule have to read each of them the same way.
  it.each([
    ['ExecStart=%h/.azito/hub/current/run.sh', 'same'],
    ['ExecStart=-@:+!{home}/.azito/hub/current/run.sh argv0', 'same'],
    ["ExecStart=/bin/bash -lc '{home}/.azito/hub/current/run.sh'", 'same'],
    ['ExecStart=/bin/bash -c "{home}/.azito/hub/current/run.sh"', 'same'],
    ['ExecStart=!!%h/other/hub/current/run.sh', 'different'],
    ['ExecStart=.azito/hub/current/run.sh', 'unknown'],
    ['ExecStart=/bin/sh -c "exec {home}/.azito/hub/current/run.sh"', 'unknown'],
    ['ExecStart=${AZITO_HOME}/hub/current/run.sh', 'unknown'],
    ['ExecStart=/home/%u/.azito/hub/current/run.sh', 'unknown'],
  ])('reads `%s` as %s, in the hub and in the shell', (line, expected) => {
    const prefix = path.join(home, '.azito');
    fs.mkdirSync(prefix);
    register('systemd', HUB_SERVICE, [line.replace('ExecStart=', '').replaceAll('{home}', home)]);
    expect(managerFor('systemd', HUB_SERVICE, prefix).ownership!().kind).toBe(expected);

    const script = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'scripts', 'cli-wrapper.sh'), 'utf-8');
    const owner = /^service_owner\(\) \{\n[\s\S]*?\n\}\n/m.exec(script)![0];
    fs.writeFileSync(path.join(home, 'uname'), '#!/bin/bash\necho Linux\n', { mode: 0o755 });
    const shell = spawnSync('bash', ['-c', `set -euo pipefail\n${owner}service_owner hub "$1"`, '_', prefix], { env: { PATH: `${home}:/usr/bin:/bin`, HOME: home }, encoding: 'utf-8' });
    expect(shell.stdout.trim().split(' ')[0], shell.stderr).toBe(expected);
  });

  it('a program that runs from no release install owns nothing', () => {
    register('systemd', HUB_SERVICE, ['/opt/azito/hub/current/run.sh']);
    expect(managerFor('systemd', HUB_SERVICE, null).ownership!()).toMatchObject({ kind: 'unknown' });
  });
});
