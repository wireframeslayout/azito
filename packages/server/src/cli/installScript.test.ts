import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { parseEnv } from 'util';
import { readEnvValue } from '../shared/envFile';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// install.sh is a script run once on a user's machine, so its parts are exercised by cutting them out of the file
// (a function, or the CLI wrapper it writes) and running them under bash with stand-ins for uname / node / systemctl.
const INSTALL_PATH = path.resolve(__dirname, '..', '..', '..', '..', 'install.sh');
const INSTALL_SH = fs.readFileSync(INSTALL_PATH, 'utf-8');

function extractFunction(name: string): string {
  const match = new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}\\n`, 'm').exec(INSTALL_SH);
  if (!match) throw new Error(`install.sh has no function ${name}`);
  return match[0];
}

function extractWrapper(): string {
  const match = /<<(?:'WRAPPER'|WRAPPER)\n([\s\S]*?)\nWRAPPER\n/.exec(INSTALL_SH);
  if (!match) throw new Error('install.sh has no CLI wrapper');
  return match[1];
}

/** The released forms of the script, byte for byte. */
const released = (version: 'v0.12' | 'v0.14'): string => fs.readFileSync(path.resolve(__dirname, '..', 'modules', 'system', 'generation', 'testing', `wrapper-${version}.sh`), 'utf-8').replace(/\r\n/g, '\n');

describe('install.sh', () => {
  let dir: string;
  let bin: string;
  let log: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azi-'));
    bin = path.join(dir, 'bin');
    log = path.join(dir, 'calls.log');
    fs.mkdirSync(bin);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  /** An executable that appends its name and arguments to the log and exits with `code`. */
  function stub(file: string, code = 0, output = ''): void {
    fs.writeFileSync(file, `#!/bin/bash\necho "$(basename "$0") $*" >> "${log}"\n${output ? `echo '${output}'\n` : ''}exit ${code}\n`, { mode: 0o755 });
  }

  const calls = (): string[] => (fs.existsSync(log) ? fs.readFileSync(log, 'utf-8').split('\n').filter(Boolean) : []);

  function bash(script: string, env: Record<string, string> = {}): { status: number | null; stdout: string; stderr: string } {
    const result = spawnSync('bash', ['-c', script], { env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, ...env }, encoding: 'utf-8' });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  function scriptStub(file: string, contents: string): void {
    fs.writeFileSync(file, `#!/bin/bash\n${contents}\n`, { mode: 0o755 });
  }

  function prepareInstaller(tailscale: 'hang' | 'empty' | 'dns' | 'fail'): { home: string; prefix: string; callsFile: string; tailPidFile: string } {
    const home = path.join(dir, `home-${tailscale}`);
    const prefix = path.join(dir, `prefix-${tailscale}`);
    const callsFile = path.join(dir, 'installer-calls.log');
    const tailPidFile = path.join(dir, 'tailscale.pid');
    fs.mkdirSync(home, { recursive: true });
    scriptStub(path.join(bin, 'id'), 'echo 1000');
    scriptStub(path.join(bin, 'uname'), 'if [ "$1" = -s ]; then echo Linux; else echo x86_64; fi');
    scriptStub(path.join(bin, 'git'), 'exit 0');
    scriptStub(path.join(bin, 'node'), 'exit 0');
    scriptStub(path.join(bin, 'openssl'), 'echo token-from-openssl');
    // A download is "deadbeef"; what the installer hashes from its input (a script's text) is hashed for real.
    scriptStub(path.join(bin, 'sha256sum'), 'if [ $# -eq 0 ]; then exec /usr/bin/sha256sum; fi\necho "deadbeef  $1"');
    scriptStub(path.join(bin, 'systemctl'), `echo "systemctl $*" >> "${callsFile}"
case "$2" in
  is-enabled) [ "\${AZITO_SYSTEMCTL_ENABLED:-no}" = yes ] ;;
  is-active) [ "\${AZITO_SYSTEMCTL_ACTIVE:-no}" = yes ] ;;
  *) if [ "$2" = start ]; then : > "${callsFile}.started"; fi; exit 0 ;;
esac`);
    scriptStub(path.join(bin, 'launchctl'), `echo "launchctl $*" >> "${callsFile}"; exit 0`);
    scriptStub(path.join(bin, 'loginctl'), 'exit 0');
    scriptStub(path.join(bin, 'curl'), `
if [ "$1" = -fsSL ] && [ "$2" = -o ]; then
  destination="$3"
  case "$destination" in
    */SHA256SUMS) printf 'deadbeef  azito-hub-v9.9.9-linux-x64.tar.gz\\ndeadbeef  azito-hub-v9.9.10-linux-x64.tar.gz\\n' > "$destination" ;;
    *) : > "$destination" ;;
  esac
  exit 0
fi
# A health check: the hub answers once its service has been started, or where it runs already.
[ -e "${callsFile}.started" ] || [ "\${AZITO_SYSTEMCTL_ACTIVE:-no}" = yes ]`);
    scriptStub(path.join(bin, 'tar'), `
echo "tar $*" >> "${callsFile}"
destination="$4"
mkdir -p "$destination/deploy"
printf 'v9.9.9\\n' > "$destination/version.txt"
printf '#!/bin/bash\\nexit 0\\n' > "$destination/node"
chmod +x "$destination/node"
: > "$destination/azito-hub.cjs"
: > "$destination/run.sh"
printf '[Service]\\nExecStart=__AZITO_PREFIX__/hub/current/run.sh\\n' > "$destination/deploy/azito-release.service"
printf '<dict><key>ProgramArguments</key><array><string>__AZITO_PREFIX__/hub/current/run.sh</string></array></dict>' > "$destination/deploy/com.azito.hub.plist"`);
    const tailscaleScript = tailscale === 'hang'
      ? `echo $$ > "${tailPidFile}"; exec sleep 30`
      : tailscale === 'dns'
        ? `printf '{"Self":{"DNSName":"azito-test.ts.net."}}\\n'`
        : tailscale === 'fail' ? 'exit 1' : 'exit 0';
    scriptStub(path.join(bin, 'tailscale'), tailscaleScript);
    return { home, prefix, callsFile, tailPidFile };
  }

  function runFullInstaller(home: string, prefix: string, options: { service?: boolean; version?: string; env?: Record<string, string> } = {}): ReturnType<typeof spawnSync> {
    const args = [INSTALL_PATH, '--version', options.version ?? 'v9.9.9', '--prefix', prefix, '--yes'];
    if (!options.service) args.push('--no-service');
    return spawnSync('bash', args, {
      cwd: dir,
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, TMPDIR: dir, ...options.env },
      encoding: 'utf-8',
      timeout: 15000,
    });
  }

  /** The released script with the marker lines an installer puts into its own. */
  const marked = (quoted: string, real: string): string => released('v0.14').replace('set -euo pipefail\n', `set -euo pipefail\n# AZITO install prefix: ${quoted}\n# AZITO install prefix real: ${real}\n`);

  function prepareCompleteInstall(home: string, prefix: string, version = 'v9.9.9', envContents?: string): string {
    const versionDir = path.join(prefix, 'hub', version);
    fs.mkdirSync(path.join(versionDir, 'deploy'), { recursive: true });
    for (const [file, contents] of Object.entries({
      'azito-hub.cjs': 'bundle', 'version.txt': `${version}\n`, 'run.sh': 'run',
      'deploy/azito-release.service': `[Unit]\nDescription=AZITO\n[Service]\nExecStart=${prefix}/hub/current/run.sh\n`,
      'deploy/com.azito.hub.plist': `<dict><key>ProgramArguments</key><array><string>${prefix}/hub/current/run.sh</string></array></dict>`,
    })) fs.writeFileSync(path.join(versionDir, file), contents);
    fs.writeFileSync(path.join(versionDir, 'node'), `#!/bin/bash\necho "bundle $*" >> "${path.join(dir, 'installer-calls.log')}"\nexit 0\n`, { mode: 0o755 });
    fs.symlinkSync(versionDir, path.join(prefix, 'hub', 'current'));
    if (envContents !== undefined) fs.writeFileSync(path.join(prefix, 'hub', '.env'), envContents);
    return versionDir;
  }

  describe('find_tailscale', () => {
    // `command -v` is shadowed so the test does not depend on what the machine running it has under /opt/homebrew.
    const withOnly = (...present: string[]): string => `command() { if [ "$1" = -v ]; then case " ${present.join(' ')} " in *" $2 "*) echo "$2"; return 0 ;; esac; return 1; fi; builtin command "$@"; }\n`;

    it('takes the one on PATH first', () => {
      const result = bash(`${withOnly('tailscale', '/opt/homebrew/bin/tailscale')}${extractFunction('find_tailscale')}find_tailscale`);
      expect(result.stdout.trim()).toBe('tailscale');
    });

    it("finds Homebrew's tailscale on Apple silicon and on Intel when PATH lacks it", () => {
      expect(bash(`${withOnly('/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale')}${extractFunction('find_tailscale')}find_tailscale`).stdout.trim()).toBe('/opt/homebrew/bin/tailscale');
      expect(bash(`${withOnly('/usr/local/bin/tailscale')}${extractFunction('find_tailscale')}find_tailscale`).stdout.trim()).toBe('/usr/local/bin/tailscale');
    });

    it('fails when there is none', () => {
      const result = bash(`${withOnly()}${extractFunction('find_tailscale')}find_tailscale`);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
    });

    it('is what the script uses to run tailscale, never a bare `tailscale` after the check', () => {
      expect(INSTALL_SH).not.toMatch(/command -v tailscale/);
      expect(INSTALL_SH).toContain('"$TAILSCALE_BIN" status --self --json');
    });
  });

  describe('full installer recovery and optional Tailscale lookup', () => {
    it('inherits the error trap through functions and command substitutions without printing commands', () => {
      const result = bash(`set -eEuo pipefail\nINSTALL_STAGE=probe\n${extractFunction('installer_error')}trap 'installer_error "$?" "$LINENO"' ERR\nprobe() { false; }\nvalue=$(probe)`);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/ERROR: probe failed at line \d+\./);
      expect(result.stderr).not.toContain('false');
    });

    it('continues after a Tailscale CLI that does not respond and leaves no Tailscale process behind', () => {
      const { home, prefix, tailPidFile } = prepareInstaller('hang');
      const started = Date.now();
      const result = runFullInstaller(home, prefix);
      expect(result.status, `${result.stderr}\n${result.stdout}`).toBe(0);
      expect(Date.now() - started).toBeGreaterThanOrEqual(4500);
      expect(result.stderr).toContain('WARNING: Tailscale is installed but its DNS name is unavailable; continuing without Tailscale settings.');
      expect(fs.existsSync(path.join(prefix, 'hub', '.env'))).toBe(true);
      const tailPid = Number(fs.readFileSync(tailPidFile, 'utf-8').trim());
      expect(spawnSync('kill', ['-0', String(tailPid)]).status).not.toBe(0);
    }, 12000);

    it('continues on empty or failed Tailscale output and applies a DNS name when present', () => {
      for (const mode of ['empty', 'fail'] as const) {
        const { home, prefix } = prepareInstaller(mode);
        const result = runFullInstaller(home, prefix);
        expect(result.status, `${result.stderr}\n${result.stdout}`).toBe(0);
        expect(`${result.stderr}\n${result.stdout}`).toContain('WARNING: Tailscale is installed but its DNS name is unavailable; continuing without Tailscale settings.');
        expect(`${result.stderr}\n${result.stdout}`).not.toContain('Tailscale detected, but no MagicDNS name was found.');
        expect(fs.readFileSync(path.join(prefix, 'hub', '.env'), 'utf-8')).not.toContain('azito-test.ts.net');
      }

      const { home, prefix } = prepareInstaller('dns');
      const result = runFullInstaller(home, prefix);
      expect(result.status, `${result.stderr}\n${result.stdout}`).toBe(0);
      const env = fs.readFileSync(path.join(prefix, 'hub', '.env'), 'utf-8');
      expect(env).toContain('AZITO_PUBLIC_URL=https://azito-test.ts.net');
      expect(env).toContain('AZITO_ALLOWED_ORIGINS=http://localhost:3001,https://azito-test.ts.net,http://azito-test.ts.net:3001');
      expect(env).toContain('AZITO_UI_TOKEN=token-from-openssl');
      expect(fs.statSync(path.join(prefix, 'hub', '.env')).mode & 0o777).toBe(0o600);
    });

    it('repairs missing CLI state without replacing an existing .env or touching data', () => {
      const { home, prefix, callsFile } = prepareInstaller('empty');
      const versionDir = path.join(prefix, 'hub', 'v9.9.9');
      const dataDir = path.join(prefix, 'data');
      const cli = path.join(home, '.local', 'bin', 'azito');
      fs.mkdirSync(path.join(versionDir, 'deploy'), { recursive: true });
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(path.join(versionDir, 'version.txt'), 'v9.9.9\n');
      fs.writeFileSync(path.join(versionDir, 'azito-hub.cjs'), 'bundle');
      fs.writeFileSync(path.join(versionDir, 'run.sh'), 'run');
      fs.writeFileSync(path.join(versionDir, 'node'), 'node');
      fs.chmodSync(path.join(versionDir, 'node'), 0o755);
      fs.writeFileSync(path.join(versionDir, 'deploy', 'azito-release.service'), 'service');
      fs.writeFileSync(path.join(versionDir, 'deploy', 'com.azito.hub.plist'), 'plist');
      fs.symlinkSync(versionDir, path.join(prefix, 'hub', 'current'));
      fs.mkdirSync(path.join(prefix, 'hub'), { recursive: true });
      fs.writeFileSync(path.join(prefix, 'hub', '.env'), 'AZITO_UI_TOKEN=keep-this-token\n');
      fs.writeFileSync(path.join(dataDir, 'keep.db'), 'keep-this-data');

      const result = runFullInstaller(home, prefix);
      expect(result.status).toBe(0);
      expect(fs.readFileSync(path.join(prefix, 'hub', '.env'), 'utf-8')).toBe('AZITO_UI_TOKEN=keep-this-token\n');
      expect(fs.readFileSync(path.join(dataDir, 'keep.db'), 'utf-8')).toBe('keep-this-data');
      expect(fs.existsSync(cli)).toBe(true);
      expect(fs.existsSync(callsFile) ? fs.readFileSync(callsFile, 'utf-8') : '').not.toContain('tar ');
      expect(result.stdout).toContain('CLI installed');
      expect(fs.readdirSync(path.join(prefix, 'hub')).some((name) => name.startsWith('.env.tmp.'))).toBe(false);
    });

    it('reports the failing stage and line without printing the command', () => {
      const { home, prefix } = prepareInstaller('empty');
      scriptStub(path.join(bin, 'curl'), 'exit 7');
      const result = runFullInstaller(home, prefix);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toMatch(/ERROR: download failed at line \d+\./);
      expect(result.stderr).not.toContain('curl');
    });

    it('recreates a missing .env and leaves a complete installation untouched on the next run', () => {
      const { home, prefix, callsFile } = prepareInstaller('empty');
      const first = runFullInstaller(home, prefix);
      expect(first.status).toBe(0);
      const installedEnv = path.join(prefix, 'hub', '.env');
      fs.rmSync(installedEnv);

      const repaired = runFullInstaller(home, prefix);
      expect(repaired.status).toBe(0);
      expect(fs.readFileSync(installedEnv, 'utf-8')).toContain('AZITO_UI_TOKEN=token-from-openssl');
      expect(repaired.stdout).toContain('CLI already exists');

      const beforeCompleteRerun = fs.readFileSync(callsFile, 'utf-8');
      const completeRerun = runFullInstaller(home, prefix);
      expect(completeRerun.status).toBe(0);
      expect(completeRerun.stdout).toContain('is already installed');
      expect(fs.readFileSync(callsFile, 'utf-8')).toBe(beforeCompleteRerun);
    });

    it('keeps a complete version in place, including when a different version is requested', () => {
      const { home, prefix, callsFile } = prepareInstaller('empty');
      const versionDir = path.join(prefix, 'hub', 'v9.9.9');
      const service = path.join(home, '.config', 'systemd', 'user', 'azito.service');
      fs.mkdirSync(path.join(versionDir, 'deploy'), { recursive: true });
      fs.mkdirSync(path.dirname(service), { recursive: true });
      fs.mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
      for (const file of ['azito-hub.cjs', 'version.txt', 'run.sh', 'deploy/azito-release.service', 'deploy/com.azito.hub.plist']) {
        fs.writeFileSync(path.join(versionDir, file), 'kept');
      }
      fs.writeFileSync(path.join(versionDir, 'node'), 'node');
      fs.chmodSync(path.join(versionDir, 'node'), 0o755);
      fs.symlinkSync(versionDir, path.join(prefix, 'hub', 'current'));
      fs.writeFileSync(path.join(prefix, 'hub', '.env'), 'AZITO_UI_TOKEN=keep\n');
      fs.writeFileSync(path.join(home, '.local', 'bin', 'azito'), 'keep-cli');
      fs.chmodSync(path.join(home, '.local', 'bin', 'azito'), 0o755);
      fs.writeFileSync(service, 'custom unit line\n');

      const result = spawnSync('bash', [INSTALL_PATH, '--version', 'v9.9.10-rc.1', '--prefix', prefix, '--yes', '--no-service'], {
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, TMPDIR: dir }, encoding: 'utf-8', timeout: 15000,
      });
      expect(result.status, `${result.stderr}\n${result.stdout}`).toBe(0);
      expect(result.stdout).toContain('will not switch versions');
      expect(fs.readlinkSync(path.join(prefix, 'hub', 'current'))).toBe(versionDir);
      expect(fs.readFileSync(service, 'utf-8')).toBe('custom unit line\n');
      expect(fs.readFileSync(path.join(home, '.local', 'bin', 'azito'), 'utf-8')).toBe('keep-cli');
      expect(fs.readFileSync(path.join(prefix, 'hub', '.env'), 'utf-8')).toBe('AZITO_UI_TOKEN=keep\n');
      expect(fs.existsSync(callsFile)).toBe(false);
    });

    it('refuses a real current directory without changing it', () => {
      const { home, prefix } = prepareInstaller('empty');
      fs.mkdirSync(path.join(prefix, 'hub', 'current'), { recursive: true });
      fs.writeFileSync(path.join(prefix, 'hub', 'current', 'user-file'), 'keep');
      const result = runFullInstaller(home, prefix);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('is a real directory, not a symlink');
      expect(fs.readFileSync(path.join(prefix, 'hub', 'current', 'user-file'), 'utf-8')).toBe('keep');
    });

    it('stages a replacement before moving an incomplete current version aside', () => {
      const { home, prefix } = prepareInstaller('empty');
      const versionDir = path.join(prefix, 'hub', 'v9.9.9');
      fs.mkdirSync(versionDir, { recursive: true });
      fs.writeFileSync(path.join(versionDir, 'user-file'), 'old broken contents');
      fs.symlinkSync(versionDir, path.join(prefix, 'hub', 'current'));

      const result = runFullInstaller(home, prefix);
      expect(result.status, `${result.stderr}\n${result.stdout}`).toBe(0);
      const entries = fs.readdirSync(path.join(prefix, 'hub'));
      const broken = entries.find((name) => name.startsWith('v9.9.9.broken-'));
      expect(broken).toBeDefined();
      expect(fs.readFileSync(path.join(prefix, 'hub', broken!, 'user-file'), 'utf-8')).toBe('old broken contents');
      expect(fs.readFileSync(path.join(versionDir, 'version.txt'), 'utf-8')).toBe('v9.9.9\n');
      expect(fs.realpathSync(path.join(prefix, 'hub', 'current'))).toBe(versionDir);
      expect(entries.some((name) => name.startsWith('.staging-'))).toBe(false);
    });

    it('does not replace an existing .env in the version directory when the stable one is missing', () => {
      const { home, prefix } = prepareInstaller('empty');
      const versionDir = path.join(prefix, 'hub', 'v9.9.9');
      fs.mkdirSync(path.join(versionDir, 'deploy'), { recursive: true });
      for (const file of ['azito-hub.cjs', 'version.txt', 'run.sh', 'deploy/azito-release.service', 'deploy/com.azito.hub.plist', '.env']) {
        fs.writeFileSync(path.join(versionDir, file), 'keep');
      }
      fs.writeFileSync(path.join(versionDir, 'node'), 'node');
      fs.chmodSync(path.join(versionDir, 'node'), 0o755);
      fs.mkdirSync(path.join(prefix, 'hub'), { recursive: true });
      fs.symlinkSync(versionDir, path.join(prefix, 'hub', 'current'));

      const result = runFullInstaller(home, prefix);
      expect(result.status, `${result.stderr}\n${result.stdout}`).toBe(0);
      expect(fs.existsSync(path.join(prefix, 'hub', '.env'))).toBe(false);
      expect(fs.readFileSync(path.join(versionDir, '.env'), 'utf-8')).toBe('keep');
    });

    it('repairs a complete install missing .env, azito, and the unit by installing misao and registering the service', () => {
      const { home, prefix, callsFile } = prepareInstaller('empty');
      const versionDir = prepareCompleteInstall(home, prefix);
      const result = runFullInstaller(home, prefix, { service: true });
      expect(result.status, `${result.stderr}\n${result.stdout}`).toBe(0);
      expect(fs.realpathSync(path.join(prefix, 'hub', 'current'))).toBe(versionDir);
      expect(fs.existsSync(path.join(prefix, 'hub', '.env'))).toBe(true);
      expect(fs.existsSync(path.join(home, '.local/bin/azito'))).toBe(true);
      expect(fs.readFileSync(path.join(home, '.config/systemd/user/azito.service'), 'utf-8')).toContain('Description=AZITO');
      const recorded = fs.readFileSync(callsFile, 'utf-8');
      expect(recorded).toContain('bundle ' + prefix + '/hub/current/azito-hub.cjs misao install --prefix ' + prefix);
      expect(recorded).toContain('systemctl --user enable azito');
      expect(recorded).toContain('systemctl --user start azito');

      fs.rmSync(path.join(home, '.config'), { recursive: true, force: true });
      fs.rmSync(callsFile);
      const skipped = runFullInstaller(home, prefix);
      expect(skipped.status).toBe(0);
      expect(fs.existsSync(callsFile)).toBe(false);
    });

    it('keeps an existing unit unchanged and enables and starts it if unregistered or inactive', () => {
      const { home, prefix, callsFile } = prepareInstaller('empty');
      prepareCompleteInstall(home, prefix, 'v9.9.9', 'AZITO_UI_TOKEN=keep\n');
      fs.mkdirSync(path.join(home, '.config/systemd/user'), { recursive: true });
      const unit = path.join(home, '.config/systemd/user/azito.service');
      const unitText = `[Service]\nExecStart=${prefix}/hub/current/run.sh\n`;
      fs.writeFileSync(unit, unitText);
      const result = runFullInstaller(home, prefix, { service: true });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('Existing service configuration differs from the bundled template; leaving it unchanged.');
      expect(fs.readFileSync(unit, 'utf-8')).toBe(unitText);
      expect(fs.readFileSync(callsFile, 'utf-8')).toContain('systemctl --user enable azito');
      expect(fs.readFileSync(callsFile, 'utf-8')).toContain('systemctl --user start azito');
      expect(fs.readdirSync(dir).some((name) => name.startsWith('azito-service.'))).toBe(false);
    });

    it('does not stop or restart an enabled active service', () => {
      const { home, prefix, callsFile } = prepareInstaller('empty');
      prepareCompleteInstall(home, prefix, 'v9.9.9', 'AZITO_UI_TOKEN=keep\n');
      fs.mkdirSync(path.join(home, '.config/systemd/user'), { recursive: true });
      fs.writeFileSync(path.join(home, '.config/systemd/user/azito.service'), `[Service]\nExecStart=${prefix}/hub/current/run.sh\n`);
      const result = runFullInstaller(home, prefix, { service: true, env: { AZITO_SYSTEMCTL_ENABLED: 'yes', AZITO_SYSTEMCTL_ACTIVE: 'yes' } });
      expect(result.status).toBe(0);
      const recorded = fs.readFileSync(callsFile, 'utf-8');
      expect(recorded).not.toMatch(/systemctl --user (restart|stop|start) azito/);
    });

    /** Everything an install has, with a unit the user edited and a bundle whose `misao install` ends with `misaoCode`. */
    function prepareEverything(misaoCode = 0): { home: string; prefix: string; callsFile: string; unit: string; versionDir: string } {
      const { home, prefix, callsFile } = prepareInstaller('empty');
      const versionDir = prepareCompleteInstall(home, prefix, 'v9.9.9-rc.1', 'AZITO_UI_TOKEN=keep\n');
      fs.writeFileSync(path.join(versionDir, 'node'), `#!/bin/bash\necho "bundle $*" >> "${callsFile}"\ncase "$*" in *"misao install"*) exit ${misaoCode} ;; esac\n`, { mode: 0o755 });
      const units = path.join(home, '.config/systemd/user');
      fs.mkdirSync(units, { recursive: true });
      fs.mkdirSync(path.join(home, '.local/bin'), { recursive: true });
      fs.writeFileSync(path.join(units, 'azito-misao.service'), 'misao unit\n');
      fs.writeFileSync(path.join(home, '.local/bin/azito'), 'keep-cli', { mode: 0o755 });
      const unit = path.join(units, 'azito.service');
      fs.writeFileSync(unit, `[Service]\nExecStart=${prefix}/hub/current/run.sh\n`);
      return { home, prefix, callsFile, unit, versionDir };
    }
    const RUNNING = { AZITO_SYSTEMCTL_ENABLED: 'yes', AZITO_SYSTEMCTL_ACTIVE: 'yes' };
    /** No `--version`: what a person who runs the one-liner again does. */
    const rerun = (home: string, prefix: string, env: Record<string, string> = {}) => spawnSync('bash', [INSTALL_PATH, '--prefix', prefix, '--yes'], {
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, TMPDIR: dir, ...env }, encoding: 'utf-8', timeout: 15000,
    });

    it('says a complete running install is there and changes nothing, a pre-release included', () => {
      const { home, prefix, callsFile, unit, versionDir } = prepareEverything();
      const result = rerun(home, prefix, RUNNING);
      expect(result.status, `${result.stderr}\n${result.stdout}`).toBe(0);
      expect(result.stdout).toContain('Already installed');
      expect(result.stdout).toContain('v9.9.9-rc.1');
      expect(fs.readFileSync(callsFile, 'utf-8').trim().split('\n')).toEqual(['systemctl --user is-active azito', 'systemctl --user is-active azito', 'systemctl --user is-enabled azito']);
      expect(fs.readFileSync(unit, 'utf-8')).toBe(`[Service]\nExecStart=${prefix}/hub/current/run.sh\n`);
      expect(fs.readFileSync(path.join(home, '.local/bin/azito'), 'utf-8')).toBe('keep-cli');
      expect(fs.realpathSync(path.join(prefix, 'hub', 'current'))).toBe(versionDir);
    });

    it('adds only the command that is missing, and leaves the running hub and misao alone', () => {
      const { home, prefix, callsFile, versionDir } = prepareEverything();
      fs.rmSync(path.join(home, '.local/bin/azito'));
      const result = rerun(home, prefix, RUNNING);
      expect(result.status, `${result.stderr}\n${result.stdout}`).toBe(0);
      expect(fs.existsSync(path.join(home, '.local/bin/azito'))).toBe(true);
      expect(result.stdout).toContain('it was not restarted');
      expect(fs.readFileSync(callsFile, 'utf-8')).not.toMatch(/misao install|tar |enable azito|start azito|daemon-reload/);
      expect(fs.realpathSync(path.join(prefix, 'hub', 'current'))).toBe(versionDir);
    });

    it('registers the hub even when misao cannot be installed, and says so', () => {
      const { home, prefix, callsFile } = prepareEverything(1);
      fs.rmSync(path.join(home, '.config/systemd/user'), { recursive: true });
      const result = rerun(home, prefix);
      expect(result.status, `${result.stderr}\n${result.stdout}`).toBe(0);
      expect(result.stderr).toContain('the misao service could not be installed');
      expect(fs.readFileSync(callsFile, 'utf-8')).toContain('systemctl --user start azito');
      expect(result.stdout).toContain(`not installed yet: ${path.join(prefix, 'bin/azito')} misao install`);
    });

    it.each(['v0.10.1', 'v0.11.2'])('runs no command of a bundle from before `service` (%s), which would start a second hub', (version) => {
      for (const os of ['Linux', 'Darwin']) {
        const { home, prefix, callsFile } = prepareInstaller('empty');
        scriptStub(path.join(bin, 'uname'), `if [ "$1" = -s ]; then echo ${os}; else echo x86_64; fi`);
        fs.rmSync(prefix, { recursive: true, force: true });
        fs.rmSync(home, { recursive: true, force: true });
        prepareCompleteInstall(home, prefix, version, 'AZITO_UI_TOKEN=keep\n');
        const units = path.join(home, os === 'Linux' ? '.config/systemd/user/azito.service' : 'Library/LaunchAgents/com.azito.hub.plist');
        fs.mkdirSync(path.dirname(units), { recursive: true });
        fs.writeFileSync(units, 'handwritten unit\n');
        // The command is missing, so there is something to repair.
        const repaired = rerun(home, prefix);
        expect(repaired.status, `${repaired.stderr}\n${repaired.stdout}`).toBe(0);
        expect(repaired.stdout).toContain('Update from Settings → System.');
        expect(repaired.stdout).not.toContain('--no-service');
        // What this bundle does not know would start a hub when typed.
        if (version === 'v0.10.1') expect(repaired.stdout).not.toContain('azito misao');
        expect(fs.existsSync(path.join(home, '.local/bin/azito'))).toBe(true);
        const again = rerun(home, prefix);
        expect(again.status, `${again.stderr}\n${again.stdout}`).toBe(0);
        expect(again.stdout).toContain('already installed');
        expect(fs.existsSync(callsFile) ? fs.readFileSync(callsFile, 'utf-8') : '').not.toMatch(/bundle|start azito|enable azito/);
      }
    });

    it('does not register a service beside a hub that already answers, on the port the hub is set to', () => {
      const { home, prefix, callsFile } = prepareEverything();
      fs.rmSync(path.join(home, '.config/systemd/user/azito.service'));
      fs.writeFileSync(path.join(prefix, 'hub', '.env'), 'AZITO_UI_TOKEN=keep\nPORT=4123\n');
      scriptStub(path.join(bin, 'curl'), '[ "${!#}" = http://localhost:4123/ ]');
      const result = rerun(home, prefix);
      expect(result.status, `${result.stderr}\n${result.stdout}`).toBe(0);
      expect(result.stderr).toContain('already answers at http://localhost:4123/');
      expect(fs.existsSync(callsFile)).toBe(false);
      expect(fs.existsSync(path.join(home, '.config/systemd/user/azito.service'))).toBe(false);
    });

    it('enables a service that runs but does not start by itself, and leaves the hub running', () => {
      const { home, prefix, callsFile } = prepareEverything();
      scriptStub(path.join(bin, 'curl'), 'exit 0');
      const result = spawnSync('bash', [INSTALL_PATH, '--prefix', prefix, '--yes'], {
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, TMPDIR: dir, AZITO_SYSTEMCTL_ACTIVE: 'yes' }, encoding: 'utf-8', timeout: 15000,
      });
      expect(result.status, `${result.stderr}\n${result.stdout}`).toBe(0);
      expect(result.stderr).not.toContain('is not the AZITO service');
      const calls = fs.readFileSync(callsFile, 'utf-8');
      expect(calls).toContain('systemctl --user enable azito');
      expect(calls).not.toMatch(/start azito/);
    });

    it('takes the settings of the version folder along before misao writes hub/.env, which hides them', () => {
      const { home, prefix, versionDir } = prepareEverything();
      const hubEnv = path.join(prefix, 'hub', '.env');
      fs.rmSync(hubEnv);
      fs.writeFileSync(path.join(versionDir, '.env'), 'AZITO_UI_TOKEN=mine\nPORT=4123\n');
      fs.rmSync(path.join(home, '.config/systemd/user/azito-misao.service'));
      scriptStub(path.join(versionDir, 'node'), `case "$*" in *"misao install"*) echo MISAO_SOCKET=/s >> "${hubEnv}" ;; esac`);
      const result = rerun(home, prefix, RUNNING);
      expect(result.status, `${result.stderr}\n${result.stdout}`).toBe(0);
      expect(fs.readFileSync(hubEnv, 'utf-8')).toBe('AZITO_UI_TOKEN=mine\nPORT=4123\nMISAO_SOCKET=/s\n');
      expect(fs.statSync(hubEnv).mode & 0o777).toBe(0o600);
      expect(fs.readFileSync(path.join(versionDir, '.env'), 'utf-8')).toBe('AZITO_UI_TOKEN=mine\nPORT=4123\n');
      expect(fs.readdirSync(path.join(prefix, 'hub')).filter((name) => name.includes('.tmp.'))).toEqual([]);
    });

    it('says that a running hub uses a replaced version only from its next start', () => {
      const { home, prefix, callsFile, versionDir } = prepareEverything();
      fs.rmSync(path.join(versionDir, 'run.sh'));
      const result = spawnSync('bash', [INSTALL_PATH, '--version', 'v9.9.9', '--prefix', prefix, '--yes'], {
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, TMPDIR: dir, ...RUNNING }, encoding: 'utf-8', timeout: 15000,
      });
      expect(result.status, `${result.stderr}\n${result.stdout}`).toBe(0);
      expect(fs.realpathSync(path.join(prefix, 'hub', 'current'))).toBe(path.join(prefix, 'hub', 'v9.9.9'));
      expect(result.stdout).toContain(`${path.join(prefix, 'bin/azito')} service reload`);
      expect(fs.readFileSync(callsFile, 'utf-8')).not.toMatch(/restart azito|start azito/);
    });

    it('switches an incomplete vA symlink to requested vB without putting temporary files in vA', () => {
      const { home, prefix } = prepareInstaller('empty');
      const oldDir = path.join(prefix, 'hub', 'v9.9.8');
      fs.mkdirSync(oldDir, { recursive: true });
      fs.writeFileSync(path.join(oldDir, 'user-file'), 'old');
      fs.symlinkSync(oldDir, path.join(prefix, 'hub', 'current'));
      scriptStub(path.join(bin, 'tar'), `destination="$4"
mkdir -p "$destination/deploy"
printf 'v9.9.10\\n' > "$destination/version.txt"
printf '#!/bin/bash\\nexit 0\\n' > "$destination/node"
chmod +x "$destination/node"
: > "$destination/azito-hub.cjs"
: > "$destination/run.sh"
: > "$destination/deploy/azito-release.service"
: > "$destination/deploy/com.azito.hub.plist"`);
      const result = runFullInstaller(home, prefix, { version: 'v9.9.10' });
      expect(result.status, `${result.stderr}\n${result.stdout}`).toBe(0);
      expect(fs.realpathSync(path.join(prefix, 'hub', 'current'))).toBe(path.join(prefix, 'hub', 'v9.9.10'));
      expect(fs.readdirSync(oldDir)).toEqual(['user-file']);
    });

    it('preserves a version-local .env with its contents and mode while replacing an incomplete release', () => {
      const { home, prefix } = prepareInstaller('empty');
      const versionDir = path.join(prefix, 'hub', 'v9.9.9');
      fs.mkdirSync(versionDir, { recursive: true });
      fs.writeFileSync(path.join(versionDir, '.env'), 'AZITO_UI_TOKEN=local-only\n');
      fs.chmodSync(path.join(versionDir, '.env'), 0o640);
      fs.symlinkSync(versionDir, path.join(prefix, 'hub', 'current'));
      const result = runFullInstaller(home, prefix);
      expect(result.status, `${result.stderr}\n${result.stdout}`).toBe(0);
      expect(fs.readFileSync(path.join(versionDir, '.env'), 'utf-8')).toBe('AZITO_UI_TOKEN=local-only\n');
      expect(fs.statSync(path.join(versionDir, '.env')).mode & 0o777).toBe(0o640);
      expect(fs.existsSync(path.join(prefix, 'hub', '.env'))).toBe(false);
    });
  });

  describe('wait_for_hub', () => {
    /** Runs the wait with a hub that answers `after` seconds from now (never when null). */
    function wait(after: number | null, limit: number): { status: number | null; seconds: number } {
      scriptStub(path.join(bin, 'curl'), after === null ? 'exit 1' : `[ $(date +%s%N) -ge $(cat "${path.join(dir, 'ready')}") ]`);
      const began = Date.now();
      if (after !== null) fs.writeFileSync(path.join(dir, 'ready'), `${BigInt(began + after * 1000) * 1_000_000n}`);
      const result = bash(`set -e\n${extractFunction('hub_answers')}${extractFunction('wait_for_hub')}HUB_URL=http://localhost:1/\nwait_for_hub ${limit}`);
      return { status: result.status, seconds: (Date.now() - began) / 1000 };
    }

    // macOS's date has no nanoseconds, and the installer's health check runs on Linux alone.
    it.runIf(process.platform === 'linux').each([1, 5])('goes on as soon as a hub that answers %i s later does', { timeout: 20_000 }, (after) => {
      const { status, seconds } = wait(after, 60);
      expect(status).toBe(0);
      expect(seconds).toBeGreaterThanOrEqual(after);
      expect(seconds).toBeLessThan(after + 3);
    });

    it.runIf(process.platform !== 'win32')('gives up after the limit when nothing answers', () => {
      const { status, seconds } = wait(null, 2);
      expect(status).toBe(1);
      expect(seconds).toBeLessThan(5);
    });

    it('is given a minute by the installer', () => {
      expect(INSTALL_SH).toContain('if wait_for_hub 60; then');
    });
  });

  describe('remove_stale_staging', () => {
    const cleanUp = (): ReturnType<typeof bash> => bash(`set -eu\n${extractFunction('owned_by_me')}${extractFunction('process_is_gone')}`
      + `${extractFunction('remove_stale_staging')}PREFIX="${path.join(dir, 'prefix')}"\nremove_stale_staging`);
    const staging = (name: string): string => {
      const folder = path.join(dir, 'prefix', 'hub', name);
      fs.mkdirSync(folder, { recursive: true });
      return folder;
    };

    // PID 1 is another user's: signalling it is refused, which is not the same as there being no such process.
    it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)('keeps what belongs to a process it may not signal, seen by ps or not', () => {
      const folder = staging('.staging-v1.2.3-1');
      expect(cleanUp().status).toBe(0);
      expect(fs.existsSync(folder)).toBe(true);
      scriptStub(path.join(bin, 'ps'), `[ "$2" != 1 ]`);
      expect(cleanUp().status).toBe(0);
      expect(fs.existsSync(folder)).toBe(true);
    });

    it.runIf(process.platform !== 'win32')('keeps everything where ps cannot say what runs', () => {
      const folder = staging(`.staging-v1.2.3-${spawnSync('true').pid}`);
      scriptStub(path.join(bin, 'ps'), 'exit 1');
      expect(cleanUp().status).toBe(0);
      expect(fs.existsSync(folder)).toBe(true);
    });

    it.runIf(process.platform !== 'win32')("keeps another user's folder", () => {
      const folder = staging(`.staging-v1.2.3-${spawnSync('true').pid}`);
      const result = bash(`set -eu\nowned_by_me() { return 1; }\n${extractFunction('process_is_gone')}${extractFunction('remove_stale_staging')}`
        + `PREFIX="${path.join(dir, 'prefix')}"\nremove_stale_staging`);
      expect(result.status).toBe(0);
      expect(fs.existsSync(folder)).toBe(true);
    });

    it.runIf(process.platform !== 'win32')('warns and goes on when a folder cannot be removed', () => {
      staging(`.staging-v1.2.3-${spawnSync('true').pid}`);
      scriptStub(path.join(bin, 'rm'), 'exit 1');
      const result = cleanUp();
      expect(result.status).toBe(0);
      expect(result.stderr).toContain('WARNING: could not remove');
    });

    it.runIf(process.platform !== 'win32')('removes what an ended install left, and nothing that runs, is a link or is named otherwise', () => {
      const hub = path.join(dir, 'prefix', 'hub');
      const ended = spawnSync('true').pid;
      const make = (name: string): string => {
        fs.mkdirSync(path.join(hub, name), { recursive: true });
        return name;
      };
      make(`.staging-v1.2.3-${ended}`);
      make(`.staging-v1.2.3-rc.1-${ended}`);
      const kept = [make(`.staging-v1.2.3-${process.pid}`), make('.staging-by-hand'), make('v1.2.3')];
      const elsewhere = path.join(dir, 'elsewhere');
      fs.mkdirSync(elsewhere);
      fs.writeFileSync(path.join(elsewhere, 'file'), 'x');
      fs.symlinkSync(elsewhere, path.join(hub, `.staging-v9.9.9-${ended}`));
      const result = cleanUp();
      expect(result.status).toBe(0);
      expect(fs.readdirSync(hub).sort()).toEqual([...kept, `.staging-v9.9.9-${ended}`].sort());
      expect(fs.existsSync(path.join(elsewhere, 'file'))).toBe(true);
    });
  });

  describe('the health check of the service', () => {
    const run = (env: Record<string, string>, envFile?: string): { out: string; seconds: number; checked: string[] } => {
      const { home, prefix, callsFile } = prepareInstaller('empty');
      prepareCompleteInstall(home, prefix, 'v9.9.9', envFile);
      const asked = path.join(dir, 'asked.log');
      scriptStub(path.join(bin, 'curl'), `echo "\${!#}" >> "${asked}"; [ -e "${callsFile}.started" ]`);
      const began = Date.now();
      const result = runFullInstaller(home, prefix, { service: true, env });
      return { out: String(result.stdout), seconds: (Date.now() - began) / 1000, checked: fs.readFileSync(asked, 'utf-8').trim().split('\n') };
    };

    it.runIf(process.platform === 'linux')('asks a service that ran already once, without waiting for it', { timeout: 30_000 }, () => {
      const { out, seconds } = run({ AZITO_SYSTEMCTL_ACTIVE: 'yes', AZITO_SYSTEMCTL_ENABLED: 'yes' });
      expect(seconds).toBeLessThan(10);
      expect(out).not.toContain('Waiting for the hub');
      expect(out).toContain('did not answer');
    });

    it.runIf(process.platform === 'linux')('says it waits, and asks where the settings have the hub listen', { timeout: 30_000 }, () => {
      const { out, checked } = run({}, 'AZITO_BIND="100.64.0.7" # tailnet\nPORT=4001\n');
      expect(out).toContain('Waiting for the hub to start (up to 60 seconds)');
      expect(out).toContain('AZITO is running at http://100.64.0.7:4001/');
      expect(new Set(checked)).toEqual(new Set(['http://100.64.0.7:4001/']));
    });
  });

  describe('register_hub_service_launchd', () => {
    const run = (): ReturnType<typeof bash> => bash(`INSTALL_DIR="${dir}/hub/v1"\n${extractFunction('register_hub_service_launchd')}register_hub_service_launchd`);

    it('reloads the service through the bundled CLI, so the domain is chosen in one place', () => {
      fs.mkdirSync(path.join(dir, 'hub', 'v1'), { recursive: true });
      stub(path.join(dir, 'hub', 'v1', 'node'));
      const result = run();
      expect(result.status).toBe(0);
      expect(calls()).toEqual([`node ${dir}/hub/v1/azito-hub.cjs service reload`]);
    });

    it('reports a failure as an error and returns non-zero instead of carrying on', () => {
      fs.mkdirSync(path.join(dir, 'hub', 'v1'), { recursive: true });
      stub(path.join(dir, 'hub', 'v1', 'node'), 1);
      const result = run();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('ERROR: the AZITO launchd service could not be loaded');
      expect(result.stderr).toContain('azito service start');
    });

    it('is called so that a failure ends the install with a non-zero status', () => {
      expect(INSTALL_SH).toContain('register_hub_service_launchd || fail');
      expect(INSTALL_SH).not.toMatch(/launchctl (load|unload|list)/);
    });
  });

  describe('the azito CLI wrapper', () => {
    function runWrapper(os_: 'Darwin' | 'Linux', command: string, passPrefix = true, prefix = path.join(dir, 'prefix')): ReturnType<typeof bash> {
      fs.mkdirSync(path.join(prefix, 'hub', 'current'), { recursive: true });
      stub(path.join(prefix, 'hub', 'current', 'node'));
      const otherPrefix = path.join(dir, '.azito');
      fs.mkdirSync(path.join(otherPrefix, 'hub', 'current'), { recursive: true });
      stub(path.join(otherPrefix, 'hub', 'current', 'node'));
      fs.writeFileSync(path.join(bin, 'uname'), `#!/bin/bash\necho ${os_}\n`, { mode: 0o755 });
      stub(path.join(bin, 'systemctl'));
      const shellLiteral = `'${prefix.replaceAll("'", () => "'\\''")}'`;
      const wrapper = extractWrapper().replace('AZITO_PREFIX="${AZITO_PREFIX:-$HOME/.azito}"', () => `AZITO_PREFIX="\${AZITO_PREFIX:-}"\nif [ -z "$AZITO_PREFIX" ]; then\n  AZITO_PREFIX=${shellLiteral}\nfi`);
      fs.writeFileSync(path.join(dir, 'azito'), wrapper, { mode: 0o755 });
      return bash(`"${dir}/azito" ${command}`, passPrefix ? { AZITO_PREFIX: prefix } : {});
    }

    it('stops and reports the status on macOS through the bundled CLI (launchd domain chosen there), not launchctl directly', () => {
      register('Darwin', path.join(dir, 'prefix'));
      expect(runWrapper('Darwin', 'stop').status).toBe(0);
      expect(runWrapper('Darwin', 'status').status).toBe(0);
      expect(calls()).toEqual([
        `node ${dir}/prefix/hub/current/azito-hub.cjs service stop`,
        `node ${dir}/prefix/hub/current/azito-hub.cjs service status`,
      ]);
    });

    it('starts through the service on macOS (no second hub in the foreground beside it), and keeps run.sh in the foreground on Linux', () => {
      fs.mkdirSync(path.join(dir, 'prefix', 'hub', 'current'), { recursive: true });
      stub(path.join(dir, 'prefix', 'hub', 'current', 'run.sh'));
      register('Darwin', path.join(dir, 'prefix'));
      expect(runWrapper('Darwin', 'start').status).toBe(0);
      expect(calls()).toEqual([`node ${dir}/prefix/hub/current/azito-hub.cjs service start`]);

      fs.rmSync(log);
      stub(path.join(dir, 'prefix', 'hub', 'current', 'run.sh'));
      expect(runWrapper('Linux', 'start').status).toBe(0);
      expect(calls()).toEqual(['run.sh ']);
    });

    function register(os_: 'Darwin' | 'Linux', prefix: string): void {
      fs.mkdirSync(path.join(prefix, 'hub', 'current'), { recursive: true });
      const run = `${prefix}/hub/current/run.sh`;
      const file = os_ === 'Linux'
        ? path.join(dir, '.config', 'systemd', 'user', 'azito.service')
        : path.join(dir, 'Library', 'LaunchAgents', 'com.azito.hub.plist');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, os_ === 'Linux'
        ? `[Service]\nExecStart=${run}\n`
        : `<dict>\n  <key>ProgramArguments</key>\n  <array>\n    <string>${run}</string>\n  </array>\n</dict>\n`);
    }

    it('keeps using systemctl on Linux for the service registered for its own prefix', () => {
      register('Linux', path.join(dir, 'prefix'));
      for (const command of ['stop', 'status', 'restart']) expect(runWrapper('Linux', command).status).toBe(0);
      expect(calls()).toEqual(['systemctl --user stop azito --no-pager', 'systemctl --user status azito --no-pager', 'systemctl --user restart azito --no-pager']);
    });

    it.runIf(process.platform !== 'win32').each([
      ['Linux', 'stop'], ['Linux', 'status'], ['Linux', 'service restart'], ['Darwin', 'stop'], ['Darwin', 'service start'], ['Linux', 'restart'],
    ] as const)('on %s does not run `%s` against a service registered for another prefix', (os_, command) => {
      register(os_, path.join(dir, '.azito'));
      const result = runWrapper(os_, command);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(path.join(dir, '.azito'));
      expect(calls()).toEqual([]);
    });

    it.runIf(process.platform !== 'win32')('runs the hub in the foreground on macOS when no service of its own is registered', () => {
      register('Darwin', path.join(dir, '.azito'));
      fs.mkdirSync(path.join(dir, 'prefix', 'hub', 'current'), { recursive: true });
      stub(path.join(dir, 'prefix', 'hub', 'current', 'run.sh'));
      const result = runWrapper('Darwin', 'start');
      expect(result.stdout).toContain('Ctrl-C stops it');
      expect(calls()).toEqual(['run.sh ']);
    });

    // A version from before its own commands asked whose service they operate: its cli.sh is not handed a command it would misuse.
    it.runIf(process.platform !== 'win32').each([
      ['Linux', 'stop', 'azito'], ['Linux', 'service restart', 'azito'], ['Linux', 'rollback', 'azito'], ['Darwin', 'stop', 'azito'], ['Linux', 'misao install', 'azito-misao'],
    ] as const)('on %s checks `%s` before an older cli.sh gets it', (os_, command, unit) => {
      register(os_, path.join(dir, '.azito'));
      if (unit === 'azito-misao') fs.writeFileSync(path.join(dir, '.config', 'systemd', 'user', 'azito-misao.service'), `ExecStart=${dir}/.azito/misao/current/misao serve\n`);
      fs.mkdirSync(path.join(dir, 'prefix', 'hub', 'current'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'prefix', 'hub', 'current', 'cli.sh'), `echo "old cli.sh $*" >> "${log}"\n`);
      expect(runWrapper(os_, command).status).toBe(1);
      expect(calls()).toEqual([]);
      // Commands that touch no service are handed over as before.
      expect(runWrapper(os_, 'token show').status).toBe(0);
      expect(calls()).toEqual(['old cli.sh token show']);
    });

    it('passes `azito service ...` to the bundled CLI', () => {
      register('Darwin', path.join(dir, 'prefix'));
      runWrapper('Darwin', 'service reload');
      expect(calls()).toEqual([`node ${dir}/prefix/hub/current/azito-hub.cjs service reload`]);
    });

    it('uses the prefix captured by the installed wrapper when AZITO_PREFIX is absent, even if ~/.azito also exists', () => {
      register('Darwin', path.join(dir, 'prefix'));
      runWrapper('Darwin', 'service reload', false);
      expect(calls()).toEqual([`node ${dir}/prefix/hub/current/azito-hub.cjs service reload`]);
    });

    it('keeps spaces in its captured prefix when AZITO_PREFIX is absent', () => {
      const prefix = path.join(dir, 'install prefix');
      register('Darwin', prefix);
      runWrapper('Darwin', 'service reload', false, prefix);
      expect(calls()).toEqual([`node ${prefix}/hub/current/azito-hub.cjs service reload`]);
    });
  });

  it('runs the full installer for shell-special and relative prefixes without replacing another installation CLI', () => {
    const { home } = prepareInstaller('empty');
    const prefix = `${path.join(dir, "space ' quote 日本")}/`;
    const globalCli = path.join(home, '.local', 'bin', 'azito');
    fs.mkdirSync(path.dirname(globalCli), { recursive: true });
    fs.writeFileSync(globalCli, '#!/bin/bash\n# AZITO install prefix: /other/prefix\necho other\n', { mode: 0o755 });
    const special = runFullInstaller(home, prefix);
    expect(special.status, `${special.stderr}\n${special.stdout}`).toBe(0);
    expect(fs.readFileSync(globalCli, 'utf-8')).toContain('/other/prefix');
    const localCli = path.join(prefix, 'bin', 'azito');
    expect(fs.readFileSync(localCli, 'utf-8')).toContain('# AZITO install prefix:');
    // The command is printed so that it can be pasted as it is.
    const printed = /^Use this installation with: (.*)$/m.exec(String(special.stdout))![1]!;
    const pasted = spawnSync('bash', ['-c', `${printed} version`], { env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home }, encoding: 'utf-8' });
    expect(pasted.stdout.trim(), pasted.stderr).toBe('v9.9.9');
    expect(printed).not.toBe(localCli);
    const repairedSpecial = runFullInstaller(home, prefix);
    expect(repairedSpecial.status).toBe(0);
    expect(repairedSpecial.stdout).toContain('AZITO is already installed');
    const localVersion = spawnSync('bash', [localCli, 'version'], { env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home }, encoding: 'utf-8' });
    expect(localVersion.stdout.trim()).toBe('v9.9.9');

    const relativeHome = path.join(dir, 'relative-home');
    const relative = runFullInstaller(relativeHome, 'relative prefix');
    expect(relative.status).toBe(0);
    const relativeWrapper = path.join(relativeHome, '.local', 'bin', 'azito');
    expect(fs.existsSync(relativeWrapper)).toBe(true);
    expect(bash(`"${relativeWrapper}" version`).stdout.trim()).toBe('v9.9.9');
  });

  it('rewrites a wrapper for the same prefix and an unmarked legacy wrapper only when ~/.azito is absent', () => {
    prepareInstaller('empty');
    const home = path.join(dir, 'same-prefix-home');
    const prefix = path.join(dir, 'same-prefix');
    const globalCli = path.join(home, '.local', 'bin', 'azito');
    fs.mkdirSync(path.dirname(globalCli), { recursive: true });
    const escapedPrefix = bash(`printf '%q' '${prefix}'`).stdout.trim();
    fs.writeFileSync(globalCli, marked(escapedPrefix, prefix), { mode: 0o755 });
    const same = runFullInstaller(home, prefix);
    expect(same.status).toBe(0);
    expect(fs.readFileSync(globalCli, 'utf-8')).toContain('service_owner');
    expect(fs.readFileSync(globalCli, 'utf-8')).toContain('AZITO_PREFIX=');

    const legacyHome = path.join(dir, 'legacy-home');
    const legacyCli = path.join(legacyHome, '.local', 'bin', 'azito');
    fs.mkdirSync(path.dirname(legacyCli), { recursive: true });
    fs.writeFileSync(legacyCli, released('v0.14'), { mode: 0o755 });
    const legacy = runFullInstaller(legacyHome, path.join(dir, 'legacy-prefix'));
    expect(legacy.status).toBe(0);
    expect(fs.readFileSync(legacyCli, 'utf-8')).toContain('# AZITO install prefix:');

    const keptHome = path.join(dir, 'legacy-kept-home');
    const keptCli = path.join(keptHome, '.local', 'bin', 'azito');
    fs.mkdirSync(path.join(keptHome, '.azito', 'hub', 'current'), { recursive: true });
    fs.mkdirSync(path.dirname(keptCli), { recursive: true });
    const legacyText = released('v0.14');
    fs.writeFileSync(keptCli, legacyText, { mode: 0o755 });
    const kept = runFullInstaller(keptHome, path.join(dir, 'kept-prefix'));
    expect(kept.status).toBe(0);
    expect(fs.readFileSync(keptCli, 'utf-8')).toBe(legacyText);
    expect(fs.existsSync(path.join(dir, 'kept-prefix', 'bin', 'azito'))).toBe(true);
  });

  it.each([
    ['missing', false], ['same-prefix marker', true], ['other-prefix marker', true],
    ['v0.14–rc.4 unmarked wrapper', true], ['v0.13 unmarked wrapper', true], ['user wrapper', true],
    ['gone-prefix marker', true], ['wrapper the user changed', true],
  ] as const)('routes %s wrappers correctly for both prefixes and ~/.azito hub presence', (kind, hasGlobalCli) => {
    const table = [
      { defaultPrefix: true, homeHub: false }, { defaultPrefix: true, homeHub: true },
      { defaultPrefix: false, homeHub: false }, { defaultPrefix: false, homeHub: true },
    ];
    for (const { defaultPrefix, homeHub } of table) {
      prepareInstaller('empty');
      const home = path.join(dir, `matrix-${kind}-${defaultPrefix}-${homeHub}`);
      const prefix = defaultPrefix ? `${home}/.azito/` : path.join(dir, `separate-${kind}-${homeHub}`);
      const canonicalPrefix = defaultPrefix ? path.join(home, '.azito') : prefix;
      const globalCli = path.join(home, '.local', 'bin', 'azito');
      fs.mkdirSync(home, { recursive: true });
      if (homeHub) {
        const oldHub = path.join(home, '.azito', 'hub');
        fs.mkdirSync(oldHub, { recursive: true });
        const incomplete = path.join(oldHub, 'incomplete');
        fs.mkdirSync(incomplete);
        fs.symlinkSync(incomplete, path.join(oldHub, 'current'));
      }
      let original: string | null = null;
      if (hasGlobalCli) {
        fs.mkdirSync(path.dirname(globalCli), { recursive: true });
        const escapedPrefix = bash(`printf '%q' '${canonicalPrefix}'`).stdout.trim();
        const other = path.join(dir, 'another-azito');
        fs.mkdirSync(path.join(other, 'hub', 'current'), { recursive: true });
        original = kind === 'same-prefix marker' ? marked(escapedPrefix, canonicalPrefix)
          : kind === 'other-prefix marker' ? marked(other, other)
            : kind === 'gone-prefix marker' ? marked('/gone/azito', '/gone/azito')
              : kind === 'v0.14–rc.4 unmarked wrapper' ? released('v0.14')
                : kind === 'v0.13 unmarked wrapper' ? released('v0.12')
                  : kind === 'wrapper the user changed' ? `${released('v0.14')}# mine\n` : '#!/bin/bash\necho user-owned\n';
        fs.writeFileSync(globalCli, original, { mode: 0o755 });
      }

      const result = runFullInstaller(home, prefix);
      expect(result.status, `${kind}, default=${defaultPrefix}, homeHub=${homeHub}: ${result.stderr}\n${result.stdout}`).toBe(0);

      const separateCli = path.join(canonicalPrefix, 'bin', 'azito');
      const useGlobal = kind === 'missing' || kind === 'same-prefix marker' || kind === 'gone-prefix marker'
        || ((kind === 'v0.14–rc.4 unmarked wrapper' || kind === 'v0.13 unmarked wrapper') && (defaultPrefix || !homeHub));
      const expectedPath = useGlobal ? globalCli : separateCli;
      expect(fs.existsSync(expectedPath), `${kind}, default=${defaultPrefix}, homeHub=${homeHub}: expected ${expectedPath}`).toBe(true);
      // The script written (or rewritten) names this install.
      expect(fs.readFileSync(expectedPath, 'utf-8')).toContain(`# AZITO install prefix real: ${canonicalPrefix}\n`);
      if (hasGlobalCli && !useGlobal) expect(fs.readFileSync(globalCli, 'utf-8')).toBe(original);
    }
  }, 60000);

  it('treats a symlinked ~/.azito spelling with a trailing slash as the same install prefix', () => {
    prepareInstaller('empty');
    const home = path.join(dir, 'canonical-home');
    const realPrefix = path.join(dir, 'real-azito');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(realPrefix);
    fs.symlinkSync(realPrefix, path.join(home, '.azito'));
    const globalCli = path.join(home, '.local', 'bin', 'azito');
    fs.mkdirSync(path.dirname(globalCli), { recursive: true });
    fs.writeFileSync(globalCli, released('v0.14'), { mode: 0o755 });
    const result = runFullInstaller(home, `${path.join(home, '.azito')}/`);
    expect(result.status, `${result.stderr}\n${result.stdout}`).toBe(0);
    expect(fs.readFileSync(globalCli, 'utf-8')).toContain('# AZITO install prefix:');
    expect(fs.existsSync(path.join(realPrefix, 'bin', 'azito'))).toBe(false);
  });

  it.each(['broken symlink', 'non-executable user file'] as const)('preserves a %s at ~/.local/bin/azito when the hub is incomplete', (kind) => {
    const { home: stubHome } = prepareInstaller('empty');
    const home = path.join(dir, `protected-${kind}`);
    const prefix = path.join(home, '.azito');
    fs.mkdirSync(home, { recursive: true });
    const globalCli = path.join(home, '.local', 'bin', 'azito');
    fs.mkdirSync(path.dirname(globalCli), { recursive: true });
    const target = path.join(home, 'operator-cli');
    fs.writeFileSync(target, '#!/bin/bash\necho operator\n', { mode: 0o755 });
    const contents = fs.readFileSync(target, 'utf-8');
    if (kind === 'broken symlink') fs.symlinkSync(path.join(home, 'missing-target'), globalCli);
    else {
      fs.writeFileSync(globalCli, contents, { mode: 0o644 });
      fs.chmodSync(globalCli, 0o644);
    }

    const result = runFullInstaller(home, prefix);
    expect(result.status, `${stubHome}: ${result.stderr}\n${result.stdout}`).toBe(0);
    expect(fs.existsSync(path.join(prefix, 'bin', 'azito'))).toBe(true);
    if (kind === 'broken symlink') {
      expect(fs.lstatSync(globalCli).isSymbolicLink()).toBe(true);
      expect(fs.existsSync(path.join(home, 'missing-target'))).toBe(false);
    } else {
      expect(fs.readFileSync(globalCli, 'utf-8')).toBe(contents);
      expect(fs.statSync(globalCli).mode & 0o777).toBe(0o644);
    }
  });

  it('refuses, before installing anything, a link to a folder with a line break in its name', () => {
    prepareInstaller('empty');
    const real = path.join(dir, 'real\ntouch INJECTED\nx');
    fs.mkdirSync(real);
    const link = path.join(dir, 'linked-prefix');
    fs.symlinkSync(real, link);
    const home = path.join(dir, 'newline-home');
    const result = runFullInstaller(home, link);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('control character');
    expect(fs.readdirSync(real)).toEqual([]);
    expect(fs.existsSync(path.join(home, '.local', 'bin', 'azito'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'INJECTED'))).toBe(false);
  });

  it('refuses, before installing anything, a service under a folder systemd would read apart', () => {
    prepareInstaller('empty');
    const prefix = path.join(dir, 'with blank');
    const result = runFullInstaller(path.join(dir, 'blank-home'), prefix, { service: true });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('--no-service');
    expect(fs.existsSync(prefix)).toBe(false);
  });

  it('beside another install, leaves its hub and misao services alone and names only commands of its own', () => {
    const { home, callsFile } = prepareInstaller('empty');
    const usual = path.join(home, '.azito');
    fs.mkdirSync(path.join(usual, 'hub', 'current'), { recursive: true });
    const units = path.join(home, '.config', 'systemd', 'user');
    fs.mkdirSync(units, { recursive: true });
    const hubUnit = `[Service]\nExecStart=${usual}/hub/current/run.sh\n`;
    const misaoUnit = `[Service]\nExecStart=${usual}/misao/current/misao serve\n`;
    fs.writeFileSync(path.join(units, 'azito.service'), hubUnit);
    fs.writeFileSync(path.join(units, 'azito-misao.service'), misaoUnit);
    // Somebody's own script in the way of both places a script of this install could go.
    const prefix = path.join(dir, 'trial');
    for (const file of [path.join(home, '.local', 'bin', 'azito'), path.join(prefix, 'bin', 'azito')]) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, '#!/bin/bash\necho user-owned\n', { mode: 0o755 });
    }
    const versionDir = prepareCompleteInstall(home, prefix);
    fs.writeFileSync(path.join(versionDir, 'cli.sh'), 'exit 0\n');

    const result = runFullInstaller(home, prefix, { service: true, env: { AZITO_SYSTEMCTL_ACTIVE: 'yes' } });

    expect(result.status, `${result.stderr}\n${result.stdout}`).toBe(0);
    expect(fs.readFileSync(path.join(units, 'azito.service'), 'utf-8')).toBe(hubUnit);
    expect(fs.readFileSync(path.join(units, 'azito-misao.service'), 'utf-8')).toBe(misaoUnit);
    expect(fs.existsSync(callsFile) ? fs.readFileSync(callsFile, 'utf-8') : '').not.toMatch(/misao install|systemctl --user (start|stop|restart|enable|daemon-reload)/);
    expect(result.stderr).toContain(`registered for ${usual}`);
    const closing = String(result.stdout).slice(String(result.stdout).indexOf('Installation complete!'));
    for (const command of ['start', 'status', 'token show']) expect(closing).toContain(`bash ${prefix}/hub/current/cli.sh ${command}`);
    expect(closing).not.toContain(`${home}/.local/bin/azito`);
    expect(closing).not.toContain(`${prefix}/bin/azito`);
  });

  it('does not replace a linked prefix-local CLI target and tells how to run the installed CLI directly', () => {
    prepareInstaller('empty');
    const home = path.join(dir, 'linked-prefix-home');
    const prefix = path.join(dir, 'linked-prefix');
    const target = path.join(dir, 'operator-cli');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(path.join(prefix, 'bin'), { recursive: true });
    fs.writeFileSync(target, '#!/bin/bash\necho keep-me\n', { mode: 0o755 });
    const localCli = path.join(prefix, 'bin', 'azito');
    fs.symlinkSync(target, localCli);
    const global = path.join(home, '.local/bin/azito');
    fs.mkdirSync(path.dirname(global), { recursive: true });
    fs.writeFileSync(global, '# not an AZITO CLI\n', { mode: 0o755 });
    const result = runFullInstaller(home, prefix);
    expect(result.status, `${result.stderr}\n${result.stdout}`).toBe(0);
    expect(fs.lstatSync(localCli).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(target, 'utf-8')).toContain('keep-me');
    expect(result.stderr).toContain('could not install the CLI');
    expect(result.stderr).toContain(`${prefix}/hub/current/run.sh`);
  });

  it.each([
    "data with spaces $(touch SHOULD_NOT_EXIST) `touch SHOULD_NOT_EXIST` $HOME",
    "operator's 日本 folder",
  ])('writes a new hub/.env that every reader gets the same data folder from: %s', (name) => {
    prepareInstaller('empty');
    const home = path.join(dir, 'env-home');
    const prefix = path.join(dir, name);
    const result = runFullInstaller(home, prefix);
    expect(result.status, `${result.stderr}\n${result.stdout}`).toBe(0);
    const envFile = path.join(prefix, 'hub', '.env');
    const sourced = spawnSync('bash', ['-c', 'set -a; . "$1"; printf %s "$AZITO_DATA_DIR"', '_', envFile], { cwd: dir, encoding: 'utf-8' });
    expect(sourced.stdout).toBe(path.join(prefix, 'data'));
    expect(parseEnv(fs.readFileSync(envFile, 'utf-8')).AZITO_DATA_DIR).toBe(path.join(prefix, 'data'));
    expect(readEnvValue(envFile, 'AZITO_DATA_DIR')).toBe(path.join(prefix, 'data'));
    expect(fs.existsSync(path.join(dir, 'SHOULD_NOT_EXIST'))).toBe(false);
  });

  it('refuses, before installing anything, a prefix that .env cannot carry', () => {
    prepareInstaller('empty');
    const prefix = path.join(dir, "it's $HOME");
    const result = runFullInstaller(path.join(dir, 'refused-home'), prefix);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('cannot be written to hub/.env');
    expect(fs.existsSync(prefix)).toBe(false);
  });

  it('copies a .env under a shell-special prefix as literal data without evaluating its contents', () => {
    prepareInstaller('empty');
    const home = path.join(dir, 'special-home');
    const prefix = path.join(dir, 'prefix-with-$(>SHOULD_NOT_EXIST)');
    const versionDir = prepareCompleteInstall(home, prefix, 'v9.9.9');
    const envPath = path.join(versionDir, '.env');
    fs.writeFileSync(envPath, 'TOKEN_VALUE=$(touch SHOULD_NOT_EXIST)\n');
    const result = runFullInstaller(home, prefix, { service: true });
    expect(result.status, `${result.stderr}\n${result.stdout}`).toBe(0);
    expect(fs.readFileSync(path.join(prefix, 'hub', '.env'), 'utf-8')).toContain('TOKEN_VALUE=$(touch SHOULD_NOT_EXIST)');
    expect(fs.existsSync(path.join(dir, 'SHOULD_NOT_EXIST'))).toBe(false);
  });
});

// No PowerShell runs here: what install.ps1 says is read from its text, and it runs as a whole on Windows CI.
describe.runIf(process.platform !== 'win32')('cli.sh', () => {
  it.each([
    ['Linux', 'stop'], ['Linux', 'status'], ['Darwin', 'stop'], ['Darwin', 'status'],
  ])('on %s sends `%s` through the bundled CLI, which checks whose service it is', (os_, command) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azc-'));
    try {
      const log = path.join(dir, 'calls.log');
      for (const name of ['node', 'systemctl']) {
        fs.writeFileSync(path.join(dir, name), `#!/bin/bash\necho "${name} $*" >> "${log}"\n`, { mode: 0o755 });
      }
      fs.writeFileSync(path.join(dir, 'uname'), `#!/bin/bash\necho ${os_}\n`, { mode: 0o755 });
      fs.copyFileSync(path.resolve(__dirname, '..', '..', 'scripts', 'cli.sh'), path.join(dir, 'cli.sh'));
      const result = spawnSync('bash', [path.join(dir, 'cli.sh'), command], { env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir }, encoding: 'utf-8' });
      expect(result.status, result.stderr).toBe(0);
      expect(fs.readFileSync(log, 'utf-8').trim()).toBe(`node ${dir}/azito-hub.cjs service ${command}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// The source checkout's daemon scripts write and remove the same unit name as a release install.
describe.runIf(process.platform !== 'win32')('deploy/daemon-*.sh', () => {
  it.each(['daemon-install.sh', 'daemon-uninstall.sh'])('%s leaves a unit of another install alone', (script) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azd-'));
    try {
      const log = path.join(dir, 'calls.log');
      for (const name of ['systemctl', 'loginctl', 'npm', 'ss', 'curl', 'sleep']) {
        fs.writeFileSync(path.join(dir, name), `#!/bin/bash\necho "${name} $*" >> "${log}"\n`, { mode: 0o755 });
      }
      const unit = path.join(dir, '.config', 'systemd', 'user', 'azito.service');
      fs.mkdirSync(path.dirname(unit), { recursive: true });
      const theirs = '[Service]\nExecStart=/home/u/.azito/hub/current/run.sh\n';
      fs.writeFileSync(unit, theirs);

      const result = spawnSync('bash', [path.resolve(path.dirname(INSTALL_PATH), 'deploy', script)], { env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir }, encoding: 'utf-8' });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain('belongs to another install');
      expect(fs.existsSync(log) ? fs.readFileSync(log, 'utf-8') : '').toBe('');
      expect(fs.readFileSync(unit, 'utf-8')).toBe(theirs);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('install.ps1', () => {
  const script = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'install.ps1'), 'utf-8').replaceAll('\r\n', '\n');

  it('says that the panes run on misao only where misao was installed', () => {
    expect(script).toMatch(/Invoke-Node \$node @\(\$hub, 'misao', 'install', '--prefix', \$Prefix\)\n\s+\$misaoInstalled = \$true\n/);
    expect(script).toMatch(/if \(\$misaoInstalled\) \{\n\s+Write-Host '\s+Its panes run on misao/);
    expect(script.match(/Its panes run on misao/g)).toHaveLength(1);
  });
});
