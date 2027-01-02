import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import misaoRoutes from '../../../agent/misaoRoutes';
import { agentMisaoManagedSocket, MISAO_RELEASE_FILE_NAMES, readMisaoSocketStatus, type AgentMisaoHost } from '../../servers/transport/agentMisaoSocket';
import { readMisaoBundle, type MisaoBundle } from './MisaoBundle';
import { fakeBinaryFor, writeHubBundle as writeBundle } from './misaoBundleFixture';
import { LocalFileOps, localFileOpsHost } from '../../../shared/fs/LocalFileOps';
import { MisaoAgentInstaller, sanitizeServicePath, type MisaoInstallTarget } from './MisaoAgentInstaller';
import { MisaoServiceError } from './MisaoServiceError';

const VERSION = '0.3.0';
const LINUX_X64 = 'x86_64-unknown-linux-musl';

/** A "daemon": listens on --socket until it is killed. Stands in for the misao binary, which this test does not need to run for real. */
const FAKE_DAEMON_BODY = `
const net = require('net'); const fs = require('fs');
const args = process.argv.slice(2);
const socket = args[args.indexOf('--socket') + 1];
fs.rmSync(socket, { force: true });
net.createServer().listen(socket);
`;

/** The bundle's `misao`: an executable script, since the installer starts it directly (a real one is a native binary). */
const FAKE_BINARY = `#!${process.execPath}${FAKE_DAEMON_BODY}`;

/** The previous (Node-era) release's daemon: an ES module run by a node. */
const OLD_DAEMON = FAKE_DAEMON_BODY.replace("const net = require('net'); const fs = require('fs');", "import net from 'net'; import fs from 'fs';");

/** The same as one line, for `node -e`. */
const FAKE_DAEMON_CJS = FAKE_DAEMON_BODY.replace(/\n/g, ' ');

function runShell(script: string, env: NodeJS.ProcessEnv): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve) => {
    execFile('/bin/sh', ['-c', script], { env, timeout: 30_000 }, (err, stdout, stderr) => {
      const raw = (err as { code?: unknown } | null)?.code;
      resolve({ stdout, stderr, code: err ? (typeof raw === 'number' ? raw : 1) : 0 });
    });
  });
}

describe('MisaoAgentInstaller (against a sandboxed agent host)', () => {
  let tmp: string;
  let home: string;
  let app: FastifyInstance;
  let host: AgentMisaoHost;
  let bundle: MisaoBundle;
  let systemctlLog: string;
  const daemons: number[] = [];

  /** `systemctl` as a script on PATH: this test must never talk to the developer's real user manager. */
  function installFakeSystemctl(mode: 'absent' | 'ok'): void {
    const bin = path.join(tmp, 'bin');
    fs.mkdirSync(bin, { recursive: true });
    const script = mode === 'absent'
      ? '#!/bin/sh\necho "Failed to connect to bus" >&2\nexit 1\n'
      : `#!/bin/sh\necho "$@" >> ${systemctlLog}\nif [ "$2" = start ]; then\n  UNIT="${home}/.config/systemd/user/azito-misao.service"\n  EXEC=$(sed -n 's/^ExecStart=//p' "$UNIT")\n  setsid sh -c "$EXEC" >/dev/null 2>&1 < /dev/null &\nfi\nexit 0\n`;
    fs.writeFileSync(path.join(bin, 'systemctl'), script, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'loginctl'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  }

  function target(overrides: Partial<MisaoInstallTarget> = {}): MisaoInstallTarget {
    const env = { PATH: `${path.join(tmp, 'bin')}:${process.env.PATH}`, HOME: home };
    return {
      exec: (command) => runShell(command, env),
      files: () => new LocalFileOps(localFileOpsHost({ platform: process.platform, homeDir: home })),
      hostProfile: { platform: 'linux', arch: 'x64' },
      fetchMisaoStatus: async () => {
        const res = await app.inject({ method: 'GET', url: '/api/misao/status' });
        return res.json();
      },
      uploadMisaoFile: async (version, name, data) => {
        const res = await app.inject({ method: 'PUT', url: `/api/misao/upload?version=${version}&name=${name}`, headers: { 'content-type': 'application/octet-stream' }, payload: data });
        if (res.statusCode !== 200) throw new Error(`upload ${res.statusCode}: ${res.body}`);
        return res.json();
      },
      ...overrides,
    } as MisaoInstallTarget;
  }

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'azmi-'));
    home = path.join(tmp, 'home');
    fs.mkdirSync(home, { recursive: true });
    systemctlLog = path.join(tmp, 'systemctl.log');
    writeBundle(path.join(tmp, 'hub'), VERSION, FAKE_BINARY);
    bundle = readMisaoBundle(path.join(tmp, 'hub'))!;
    host = { homeDir: home, nodePath: process.execPath, servicePath: '/usr/bin:/bin', platform: 'linux', arch: 'x64' };
    app = Fastify();
    await app.register(misaoRoutes, { socket: { path: agentMisaoManagedSocket(home) }, host });
    await app.ready();
  });

  afterEach(async () => {
    for (const pid of daemons.splice(0)) { try { process.kill(pid); } catch { /* already gone */ } }
    // Daemons started by the installer (nohup / the fake systemctl) are found by their socket path, which is unique to this run.
    await runShell(`pkill -f -- ${JSON.stringify(path.join(home, '.azito', 'misao', 'misao.sock'))} || true`, process.env);
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const installer = (b: MisaoBundle | null = bundle) => new MisaoAgentInstaller(b, { readyTimeoutMs: 8_000, pollIntervalMs: 50 });

  it('puts the bundled release on the host, runs it as a background process when there is no user systemd, and a second install changes nothing', async () => {
    installFakeSystemctl('absent');
    const progress: string[] = [];
    const result = await installer().install(target(), (m) => progress.push(m));

    expect(result).toEqual({ version: VERSION, runningVersion: VERSION, startMethod: 'nohup', updateAvailable: false });
    const root = path.join(home, '.azito', 'misao');
    expect(fs.readFileSync(path.join(root, VERSION, 'misao'), 'utf-8')).toBe(fakeBinaryFor(LINUX_X64, FAKE_BINARY));
    expect(fs.statSync(path.join(root, VERSION, 'misao')).mode & 0o777).toBe(0o755);
    expect(fs.readFileSync(path.join(root, VERSION, 'NOTICE'), 'utf-8')).toBe('notice\n');
    expect(fs.readdirSync(path.join(root, VERSION)).sort()).toEqual([...MISAO_RELEASE_FILE_NAMES].sort());
    expect(fs.readlinkSync(path.join(root, 'current'))).toBe(VERSION);
    expect(fs.statSync(root).mode & 0o777).toBe(0o700);
    expect(fs.existsSync(path.join(root, `${VERSION}.upload`))).toBe(false);
    expect(await readMisaoSocketStatus({ path: agentMisaoManagedSocket(home) }, host)).toMatchObject({ socketPresent: true, installedVersion: VERSION });
    expect(progress).toEqual(['inspect', 'transfer', 'prepare', 'start']);

    // Already running the bundled release: nothing is transferred, started or switched.
    const upload = vi.fn();
    const again = await installer().install(target({ uploadMisaoFile: upload }));
    expect(again).toEqual({ version: VERSION, runningVersion: VERSION, startMethod: 'running', updateAvailable: false });
    expect(upload).not.toHaveBeenCalled();
  });

  it('leaves a unit of another install on the host alone', async () => {
    installFakeSystemctl('ok');
    const unit = path.join(home, '.config', 'systemd', 'user', 'azito-misao.service');
    fs.mkdirSync(path.dirname(unit), { recursive: true });
    const theirs = '[Service]\nExecStart=/srv/other/misao/current/misao serve\n';
    fs.writeFileSync(unit, theirs);

    await expect(installer().install(target())).rejects.toMatchObject({ code: 'other_install', message: expect.stringContaining('/srv/other') });

    expect(fs.readFileSync(unit, 'utf-8')).toBe(theirs);
    expect(fs.existsSync(path.join(home, '.azito', 'misao', VERSION))).toBe(false);
    expect(fs.existsSync(systemctlLog)).toBe(false);
  });

  it('takes a unit that spells its folder through a link as its own', async () => {
    installFakeSystemctl('ok');
    const alias = path.join(tmp, 'alias');
    fs.mkdirSync(path.join(home, '.azito'), { recursive: true });
    fs.symlinkSync(path.join(home, '.azito'), alias);
    const unit = path.join(home, '.config', 'systemd', 'user', 'azito-misao.service');
    fs.mkdirSync(path.dirname(unit), { recursive: true });
    fs.writeFileSync(unit, `[Service]\nExecStart=${alias}/misao/current/misao serve\n`);

    expect((await installer().install(target())).startMethod).toBe('systemd');
  });

  it('writes the systemd unit (the binary runs directly, no node) and starts it through systemctl --user', async () => {
    installFakeSystemctl('ok');
    const result = await installer().install(target());

    expect(result.startMethod).toBe('systemd');
    const unit = fs.readFileSync(path.join(home, '.config', 'systemd', 'user', 'azito-misao.service'), 'utf-8');
    const root = path.join(home, '.azito');
    expect(unit).toContain(`ExecStart=${root}/misao/current/misao serve --socket ${root}/misao/misao.sock --data ${root}/misao`);
    expect(unit).toContain('Environment=PATH=/usr/bin:/bin');
    expect(unit).toContain('KillMode=process');
    expect(unit).not.toContain('__');
    expect(fs.readFileSync(systemctlLog, 'utf-8')).toBe('--user daemon-reload\n--user enable azito-misao\n--user start azito-misao\n');
  });

  it('starts the background process with a cleared environment, so nothing of the agent reaches its panes', async () => {
    installFakeSystemctl('absent');
    const exec = vi.fn(target().exec);
    // The agent's own secrets are in the environment the exec runs in; the daemon must not see them.
    const env = { PATH: `${path.join(tmp, 'bin')}:${process.env.PATH}`, HOME: home, AZITO_AGENT_TOKEN: 'agent-secret', AZITO_WEBHOOK_TOKEN: 'hook-secret' };
    exec.mockImplementation((command) => runShell(command, env));
    await installer().install(target({ exec }));

    const socket = agentMisaoManagedSocket(home);
    const { stdout } = await runShell(`pid=$(pgrep -f -- ${JSON.stringify(socket)} | head -1); tr '\\0' '\\n' < /proc/$pid/environ`, process.env);
    expect(stdout).toContain(`HOME=${home}`);
    expect(stdout).not.toContain('agent-secret');
    expect(stdout).not.toContain('hook-secret');
    expect(stdout).not.toContain('AZITO_AGENT_TOKEN');
  });

  it('leaves a running older release alone and reports the update that is left to do', async () => {
    installFakeSystemctl('absent');
    const root = path.join(home, '.azito', 'misao');
    fs.mkdirSync(path.join(root, '0.1.0'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(root, '0.1.0', 'misao.mjs'), OLD_DAEMON);
    fs.symlinkSync('0.1.0', path.join(root, 'current'));
    const old = await runShell(`setsid ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(root, '0.1.0', 'misao.mjs'))} serve --socket ${JSON.stringify(agentMisaoManagedSocket(home))} --data ${JSON.stringify(root)} >/dev/null 2>&1 < /dev/null & echo $!`, process.env);
    daemons.push(Number(old.stdout.trim()));
    await vi.waitFor(() => expect(fs.existsSync(agentMisaoManagedSocket(home))).toBe(true), { timeout: 5000 });

    const result = await installer().install(target());

    expect(result).toEqual({ version: VERSION, runningVersion: '0.1.0', startMethod: 'running', updateAvailable: true });
    expect(fs.readlinkSync(path.join(root, 'current'))).toBe('0.1.0');
    expect(fs.existsSync(path.join(root, VERSION, 'misao'))).toBe(true);
  });

  it('switches a stopped Node-era install to the bundled release: current moves to the bundled binary release and the old directory stays', async () => {
    installFakeSystemctl('ok');
    const root = path.join(home, '.azito', 'misao');
    fs.mkdirSync(path.join(root, '0.2.0', 'node_modules'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(root, '0.2.0', 'misao.mjs'), OLD_DAEMON);
    fs.symlinkSync('0.2.0', path.join(root, 'current'));

    const result = await installer().install(target());

    expect(result).toEqual({ version: VERSION, runningVersion: VERSION, startMethod: 'systemd', updateAvailable: false });
    expect(fs.readlinkSync(path.join(root, 'current'))).toBe(VERSION);
    expect(fs.existsSync(path.join(root, '0.2.0', 'misao.mjs'))).toBe(true);
    expect(fs.readFileSync(path.join(home, '.config', 'systemd', 'user', 'azito-misao.service'), 'utf-8')).toContain(`ExecStart=${root}/current/misao serve`);
  });

  /** A Node-era 0.2.0 install: its directory, `current`, and (with `unit`) the unit file that runs it with a node; optionally its daemon, running. */
  async function installNodeEra(options: { unit: boolean; running: boolean }): Promise<string> {
    const root = path.join(home, '.azito', 'misao');
    fs.mkdirSync(path.join(root, '0.2.0'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(root, '0.2.0', 'misao.mjs'), OLD_DAEMON);
    fs.symlinkSync('0.2.0', path.join(root, 'current'));
    const socket = agentMisaoManagedSocket(home);
    const legacyUnit = `[Service]\nExecStart=${process.execPath} ${root}/current/misao.mjs serve --socket ${socket} --data ${root}\n`;
    if (options.unit) {
      fs.mkdirSync(path.join(home, '.config', 'systemd', 'user'), { recursive: true });
      fs.writeFileSync(path.join(home, '.config', 'systemd', 'user', 'azito-misao.service'), legacyUnit);
    }
    if (options.running) {
      const started = await runShell(`setsid ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(root, 'current', 'misao.mjs'))} serve --socket ${JSON.stringify(socket)} --data ${JSON.stringify(root)} >/dev/null 2>&1 < /dev/null & echo $!`, process.env);
      daemons.push(Number(started.stdout.trim()));
      await vi.waitFor(() => expect(fs.existsSync(socket)).toBe(true), { timeout: 5000 });
    }
    return legacyUnit;
  }

  const unitFile = (): string => path.join(home, '.config', 'systemd', 'user', 'azito-misao.service');
  const listening = async (): Promise<boolean> => (await target().exec(`${JSON.stringify(process.execPath)} -e ${JSON.stringify("require('net').connect(process.argv[1]).once('connect',()=>process.exit(0)).once('error',()=>process.exit(1))")} ${JSON.stringify(agentMisaoManagedSocket(home))}`)).code === 0;

  /** pids of Node-era daemons (`misao.mjs serve`) of this sandbox; `[m]` keeps the grep from matching the shell that runs it. */
  const runningNodeEraDaemons = async (): Promise<string> => (await runShell(`pgrep -f -- ${JSON.stringify(`[m]isao.mjs serve --socket ${agentMisaoManagedSocket(home)}`)} || true`, process.env)).stdout.trim();

  /** The target with the commands matching `fails` refused (exit 1), to make one step of a switch fail. */
  function failing(fails: RegExp, onlyFirst = false): MisaoInstallTarget {
    const base = target();
    let refused = 0;
    return target({
      exec: async (command, timeout) => {
        if (fails.test(command) && !(onlyFirst && refused > 0)) {
          refused += 1;
          return { code: 1, stdout: '', stderr: 'injected failure' };
        }
        return base.exec(command, timeout);
      },
    });
  }

  describe('update (the explicit switch of a running release)', { timeout: 30_000 }, () => {
    it('stops a running Node-era daemon under systemd, switches current and the unit, and starts the bundled one', async () => {
      installFakeSystemctl('ok');
      const root = path.join(home, '.azito', 'misao');
      await installNodeEra({ unit: true, running: true });
      const steps: string[] = [];

      const result = await installer().update(target(), (s) => steps.push(s));

      expect(result).toEqual({ version: VERSION, runningVersion: VERSION, startMethod: 'systemd', updateAvailable: false });
      expect(steps).toEqual(['inspect', 'transfer', 'prepare', 'stop', 'start']);
      expect(fs.readlinkSync(path.join(root, 'current'))).toBe(VERSION);
      expect(fs.readFileSync(unitFile(), 'utf-8')).toContain(`ExecStart=${root}/current/misao serve`);
      expect(fs.existsSync(path.join(root, '0.2.0', 'misao.mjs'))).toBe(true);
      expect(await listening()).toBe(true);
      expect(await runningNodeEraDaemons()).toBe('');
    });

    it('stops a daemon that runs as a background process (no unit) by its socket, and starts the bundled one the same way', async () => {
      installFakeSystemctl('absent');
      const root = path.join(home, '.azito', 'misao');
      await installNodeEra({ unit: false, running: true });

      const result = await installer().update(target());

      expect(result.startMethod).toBe('nohup');
      expect(fs.readlinkSync(path.join(root, 'current'))).toBe(VERSION);
      expect(await listening()).toBe(true);
      expect(await runningNodeEraDaemons()).toBe('');
    });

    it('puts the previous link and unit back and starts the previous release when the switch fails', async () => {
      installFakeSystemctl('ok');
      const root = path.join(home, '.azito', 'misao');
      const legacyUnit = await installNodeEra({ unit: true, running: true });

      await expect(installer().update(failing(/ln -sfn '?0\.3\.0/))).rejects.toMatchObject({ code: 'update_failed', message: expect.stringContaining('was restored and started') });

      expect(fs.readlinkSync(path.join(root, 'current'))).toBe('0.2.0');
      expect(fs.readFileSync(unitFile(), 'utf-8')).toBe(legacyUnit);
      expect(await listening()).toBe(true);
    });

    it('also restores when the new daemon never opens its socket', async () => {
      installFakeSystemctl('ok');
      const root = path.join(home, '.azito', 'misao');
      const legacyUnit = await installNodeEra({ unit: true, running: true });
      // A bundle whose binary exits at once: the unit "starts" it and nothing ever listens.
      writeBundle(path.join(tmp, 'hub-broken'), VERSION, '#!/bin/sh\nexit 1\n');
      const broken = new MisaoAgentInstaller(readMisaoBundle(path.join(tmp, 'hub-broken')), { readyTimeoutMs: 800, pollIntervalMs: 50 });

      await expect(broken.update(target())).rejects.toMatchObject({ code: 'update_failed', message: expect.stringContaining('was restored and started') });

      expect(fs.readlinkSync(path.join(root, 'current'))).toBe('0.2.0');
      expect(fs.readFileSync(unitFile(), 'utf-8')).toBe(legacyUnit);
      expect(await listening()).toBe(true);
    });

    it('stops nothing when the new release cannot be put on the host (the daemon keeps running)', async () => {
      installFakeSystemctl('ok');
      await installNodeEra({ unit: true, running: true });
      const damaged = target({ uploadMisaoFile: async (_v, name) => ({ name, size: 1, sha256: 'f'.repeat(64) }) });

      await expect(installer().update(damaged)).rejects.toMatchObject({ code: 'transfer_failed' });
      expect(await listening()).toBe(true);
    });

    it('does nothing when the bundled release is already the running one', async () => {
      installFakeSystemctl('absent');
      await installer().install(target());
      const upload = vi.fn();

      const result = await installer().update(target({ uploadMisaoFile: upload }));

      expect(result).toEqual({ version: VERSION, runningVersion: VERSION, startMethod: 'running', updateAvailable: false });
      expect(upload).not.toHaveBeenCalled();
    });

    it('refuses a host where AZITO has not installed misao', async () => {
      installFakeSystemctl('absent');
      await expect(installer().update(target())).rejects.toMatchObject({ code: 'not_installed' });
    });

    it('refuses without a bundled misao', async () => {
      await expect(installer(null).update(target())).rejects.toMatchObject({ code: 'not_managed' });
    });
  });

  it('puts the old link and unit back when moving a stopped older install fails while writing the unit', async () => {
    installFakeSystemctl('ok');
    const root = path.join(home, '.azito', 'misao');
    const legacyUnit = await installNodeEra({ unit: true, running: false });

    await expect(installer().install(failing(/base64 -d/, true))).rejects.toMatchObject({ code: 'transfer_failed' });

    expect(fs.readlinkSync(path.join(root, 'current'))).toBe('0.2.0');
    expect(fs.readFileSync(unitFile(), 'utf-8')).toBe(legacyUnit);
  });

  it('reports update_failed with what could not be restored, both errors and the manual steps when putting the old install back fails too', async () => {
    installFakeSystemctl('ok');
    const root = path.join(home, '.azito', 'misao');
    await installNodeEra({ unit: true, running: false });

    // Writing the new unit fails, and so does everything that would put the old link and unit back.
    const failure = await installer().install(failing(/base64 -d|ln -sfn '?0\.2\.0/)).then(() => undefined, (err: unknown) => err as MisaoServiceError);

    expect(failure).toBeInstanceOf(MisaoServiceError);
    expect(failure!.code).toBe('update_failed');
    expect(failure!.message).toContain('Writing the misao service unit failed');
    expect(failure!.message).toContain(`the link ${root}/current`);
    expect(failure!.message).toContain('the service unit file');
    expect(failure!.message).toContain(`ln -sfn 0.2.0 ${root}/current`);
    expect(failure!.message).toContain('put the previous unit file back');
  });

  it('does not call it a recovery when the daemon cannot be confirmed stopped: nothing is put back, and the stop error, the cause and the manual steps are reported', async () => {
    installFakeSystemctl('ok');
    const root = path.join(home, '.azito', 'misao');
    await installNodeEra({ unit: true, running: true });
    const base = target();
    const commands: string[] = [];
    let switchFailed = false;
    const stuck = target({
      exec: async (command, timeout) => {
        commands.push(command);
        if (/ln -sfn '?0\.3\.0/.test(command)) { switchFailed = true; return { code: 1, stdout: '', stderr: 'injected failure' }; }
        // After the failed switch the daemon "keeps answering" whatever is done to it.
        if (switchFailed && command.includes('.connect(process.argv[1])')) return { code: 0, stdout: '', stderr: '' };
        return base.exec(command, timeout);
      },
    });

    const failure = await new MisaoAgentInstaller(bundle, { readyTimeoutMs: 400, pollIntervalMs: 20 }).update(stuck).then(() => undefined, (err: unknown) => err as MisaoServiceError);

    expect(failure!.code).toBe('update_failed');
    expect(failure!.message).toContain('Updating misao to 0.3.0 failed');
    expect(failure!.message).toContain('stopping the daemon on');
    expect(failure!.message).toContain('make sure no daemon answers');
    expect(failure!.message).not.toContain('was restored');
    expect(commands.some((c) => /ln -sfn '?0\.2\.0/.test(c))).toBe(false);
    expect(fs.readlinkSync(path.join(root, 'current'))).toBe('0.2.0');
  });

  it('treats a failing systemctl daemon-reload during the restore as a restore failure', async () => {
    installFakeSystemctl('ok');
    await installNodeEra({ unit: true, running: false });
    const base = target();
    let unitWrites = 0;
    const reloadFails = target({
      exec: async (command, timeout) => {
        if (command.includes('base64 -d') && unitWrites++ === 0) return { code: 1, stdout: '', stderr: 'injected failure' };
        if (command === 'systemctl --user daemon-reload') return { code: 1, stdout: '', stderr: 'Failed to connect to bus' };
        return base.exec(command, timeout);
      },
    });

    const failure = await installer().install(reloadFails).then(() => undefined, (err: unknown) => err as MisaoServiceError);

    expect(failure!.code).toBe('update_failed');
    expect(failure!.message).toContain('the service unit file');
    expect(failure!.message).toContain('Failed to connect to bus');
    expect(failure!.message).toContain('systemctl --user daemon-reload');
  });

  it('puts the old link and unit back when the new daemon cannot be started after moving a stopped older install', async () => {
    installFakeSystemctl('ok');
    const root = path.join(home, '.azito', 'misao');
    const legacyUnit = await installNodeEra({ unit: true, running: false });
    // The unit is rewritten and the service "starts", but the new daemon never listens (and the background start fails too).
    const base = failing(/nohup/);
    fs.writeFileSync(path.join(tmp, 'bin', 'systemctl'), '#!/bin/sh\n[ "$2" = start ] && exit 1\nexit 0\n', { mode: 0o755 });

    await expect(new MisaoAgentInstaller(bundle, { readyTimeoutMs: 600, pollIntervalMs: 50 }).install(base)).rejects.toMatchObject({ code: 'daemon_not_ready' });

    expect(fs.readlinkSync(path.join(root, 'current'))).toBe('0.2.0');
    expect(fs.readFileSync(unitFile(), 'utf-8')).toBe(legacyUnit);
  });

  it.each([
    ['linux', 'arm64', 'aarch64-unknown-linux-musl'],
    ['darwin', 'arm64', 'aarch64-apple-darwin'],
    ['darwin', 'x64', 'x86_64-apple-darwin'],
  ])('sends the binary that fits a %s/%s agent (%s), whatever the hub runs on, and on macOS runs it as a background process (no systemd unit)', async (platform, arch, expectedTarget) => {
    installFakeSystemctl('ok');
    const status = await target().fetchMisaoStatus();
    const sent: string[] = [];
    const base = target();
    const result = await installer().install(target({
      fetchMisaoStatus: async () => ({ ...status, host: { ...status.host, platform: platform as NodeJS.Platform, arch } }),
      uploadMisaoFile: async (version, name, data) => { if (name === 'misao') sent.push(data.toString()); return base.uploadMisaoFile(version, name, data); },
    }));

    expect(sent).toEqual([fakeBinaryFor(expectedTarget, FAKE_BINARY)]);
    expect(result.startMethod).toBe(platform === 'darwin' ? 'nohup' : 'systemd');
    expect(fs.existsSync(path.join(home, '.config', 'systemd', 'user', 'azito-misao.service'))).toBe(platform !== 'darwin');
  });

  it('refuses a daemon AZITO did not install, and starts nothing', async () => {
    installFakeSystemctl('absent');
    const root = path.join(home, '.azito', 'misao');
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const foreign = await runShell(`setsid ${JSON.stringify(process.execPath)} -e ${JSON.stringify(FAKE_DAEMON_CJS)} serve --socket ${JSON.stringify(agentMisaoManagedSocket(home))} >/dev/null 2>&1 < /dev/null & echo $!`, process.env);
    daemons.push(Number(foreign.stdout.trim()));
    await vi.waitFor(() => expect(fs.existsSync(agentMisaoManagedSocket(home))).toBe(true), { timeout: 5000 });

    await expect(installer().install(target())).rejects.toMatchObject({ code: 'custom_socket' });
    expect(fs.existsSync(path.join(root, VERSION))).toBe(false);
  });

  it('refuses when the agent relays to a socket other than the managed one', async () => {
    installFakeSystemctl('absent');
    const status = { ...(await target().fetchMisaoStatus()), socketPath: '/run/user/1000/other.sock' };
    await expect(installer().install(target({ fetchMisaoStatus: async () => status }))).rejects.toMatchObject({ code: 'custom_socket' });
  });

  it.each([
    ['on an architecture without a binary', { arch: 'riscv64' }],
    ['on FreeBSD', { platform: 'freebsd' as const }],
    ['with a home directory that cannot go in a unit', { homeDir: '/home/my user' }],
  ])('refuses an agent host %s with no binary or no usable layout, and sends nothing', async (_label, change) => {
    installFakeSystemctl('absent');
    const status = { ...(await target().fetchMisaoStatus()) };
    status.host = { ...status.host, ...change };
    const upload = vi.fn();
    await expect(installer().install(target({ fetchMisaoStatus: async () => status, uploadMisaoFile: upload }))).rejects.toMatchObject({ code: 'unsupported_host' });
    expect(upload).not.toHaveBeenCalled();
  });

  it('refuses an agent that reports win32 even though the hub registered no OS for it (unsupported_os, nothing sent)', async () => {
    installFakeSystemctl('absent');
    const status = { ...(await target().fetchMisaoStatus()) };
    status.host = { ...status.host, platform: 'win32' };
    const upload = vi.fn();
    await expect(installer().install(target({ hostProfile: null, fetchMisaoStatus: async () => status, uploadMisaoFile: upload }))).rejects.toMatchObject({ code: 'unsupported_os' });
    expect(upload).not.toHaveBeenCalled();
  });

  it('says to update the agent when it has no misao status route', async () => {
    installFakeSystemctl('absent');
    const old = target({ fetchMisaoStatus: async () => { throw new Error('Agent /api/misao/status failed (404)'); } });
    await expect(installer().install(old)).rejects.toMatchObject({ code: 'unsupported_host', message: expect.stringContaining('update the agent') });
  });

  it('refuses without a bundled misao', async () => {
    await expect(installer(null).install(target())).rejects.toMatchObject({ code: 'not_managed' });
  });

  it('rejects a file that arrives damaged and does not prepare the release', async () => {
    installFakeSystemctl('absent');
    const damaged = target({ uploadMisaoFile: async (_v, name) => ({ name, size: 1, sha256: 'f'.repeat(64) }) });
    const error = await installer().install(damaged).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MisaoServiceError);
    expect((error as MisaoServiceError).code).toBe('transfer_failed');
    expect(fs.existsSync(path.join(home, '.azito', 'misao', VERSION))).toBe(false);
  });

  it('refuses to send a bundled file that changed on disk after the bundle was read', async () => {
    installFakeSystemctl('absent');
    fs.writeFileSync(bundle.targets[LINUX_X64].files.misao, '// tampered\n');
    const upload = vi.fn();
    await expect(installer().install(target({ uploadMisaoFile: upload }))).rejects.toMatchObject({ code: 'transfer_failed' });
    expect(upload).not.toHaveBeenCalled();
  });

  it('transfers again when the version directory on the host is damaged', async () => {
    installFakeSystemctl('absent');
    const root = path.join(home, '.azito', 'misao');
    fs.mkdirSync(path.join(root, VERSION), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(root, VERSION, 'misao'), '// not the bundled file\n');
    const upload = vi.fn(target().uploadMisaoFile);
    await installer().install(target({ uploadMisaoFile: upload }));
    expect(upload).toHaveBeenCalledTimes(MISAO_RELEASE_FILE_NAMES.length);
    expect(fs.readFileSync(path.join(root, VERSION, 'misao'), 'utf-8')).toBe(fakeBinaryFor(LINUX_X64, FAKE_BINARY));
  });
});

describe('sanitizeServicePath', () => {
  it('keeps plain absolute directories', () => {
    expect(sanitizeServicePath('/usr/bin:/home/u/.nvm/versions/node/v24/bin:/bin', null)).toBe('/usr/bin:/home/u/.nvm/versions/node/v24/bin:/bin');
  });

  it.each([
    ['a relative entry', 'bin:/usr/bin'],
    ['an entry with whitespace', '/opt/my dir:/usr/bin'],
    ['an entry with a newline (a second unit line)', '/x\nExecStartPre=/bin/evil:/usr/bin'],
    ['an entry with a control character', '/x\u0007y:/usr/bin'],
    ['an entry with $ or quotes', '/a$b:/c"d:/usr/bin'],
    ['an empty entry', ':/usr/bin'],
    ['a parent reference', '/usr/../etc:/usr/bin'],
  ])('drops %s and keeps the rest', (_label, input) => {
    expect(sanitizeServicePath(input, { platform: 'linux', arch: 'x64' })).toBe('/usr/bin');
  });

  it('refuses a PATH none of whose entries is usable', () => {
    expect(() => sanitizeServicePath('bin:/a b', null)).toThrow(MisaoServiceError);
  });

  it('splits on the delimiter of the agent host, not the hub: ":" for an unrecorded (Unix) agent and Unix hosts', () => {
    expect(sanitizeServicePath('/usr/bin:/bin', null)).toBe('/usr/bin:/bin');
    expect(sanitizeServicePath('/usr/bin:/bin', { platform: 'darwin', arch: 'arm64' })).toBe('/usr/bin:/bin');
  });

  it('splits a Windows agent PATH on ";" (a ":" inside an entry is not a separator there)', () => {
    expect(sanitizeServicePath('/opt/a:b;/usr/bin', { platform: 'win32', arch: 'x64' })).toBe('/opt/a:b;/usr/bin');
    expect(sanitizeServicePath('/opt/a b;/usr/bin', { platform: 'win32', arch: 'x64' })).toBe('/usr/bin');
  });
});
