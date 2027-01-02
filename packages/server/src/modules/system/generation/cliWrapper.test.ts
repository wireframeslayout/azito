import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { inspectCliWrapper, RELEASED_WRAPPERS, updateCliWrapper, type CliWrapperHost } from './cliWrapper';

const REPO = path.resolve(__dirname, '../../../../../..');
const SCRIPTS = path.join(REPO, 'packages/server/scripts');
const read = (file: string): string => fs.readFileSync(file, 'utf-8').replace(/\r\n/g, '\n');
const sha = (text: string): string => crypto.createHash('sha256').update(text).digest('hex');
const current = read(path.join(SCRIPTS, 'cli-wrapper.sh'));
/** What install.sh of v0.14 wrote: today's script without the check of whose service it operates. */
const handOver = current
  .replace(/# The service has one name[\s\S]*?\n}\n\n/, '')
  .replace(/^ +require_own_service\n/gm, '')
  .replace(/^ +case "\$\{1:-}" in start\|.*require_own_service ;; esac\n/m, '');
/** What install.sh of v0.12 / v0.13 wrote: the same without the hand-over. */
const released = handOver.replace(/# v0\.14 and later carry[\s\S]*?\nfi\n\n/, '');

let dir: string;
let host: CliWrapperHost;
let installed: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-cli-wrapper-'));
  host = { platform: 'linux', homeDir: path.join(dir, 'home'), bundleRoot: SCRIPTS };
  installed = path.join(host.homeDir, '.local', 'bin', 'azito');
  fs.mkdirSync(path.dirname(installed), { recursive: true });
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('the installed azito script', () => {
  it('is the text the installers write', () => {
    const install = read(path.join(REPO, 'install.sh'));
    const wrapper = /<<(?:'WRAPPER'|WRAPPER)\n([\s\S]*?)\nWRAPPER\n/.exec(install)?.[1];
    expect(wrapper).toBeDefined();
  const normalized = wrapper!
      .replaceAll('\\$', '$')
      .replace(/^# AZITO install prefix(?: real)?: .*\n/gm, '')
      .replace('AZITO_PREFIX="${AZITO_PREFIX:-}"\nif [ -z "$AZITO_PREFIX" ]; then\n  AZITO_PREFIX=${DEFAULT_PREFIX}\nfi', 'AZITO_PREFIX="${AZITO_PREFIX:-$HOME/.azito}"');
    expect(normalized.trimEnd()).toBe(current.trimEnd());
    expect(read(path.join(REPO, 'install.ps1'))).toContain(`$CliWrapper = @'\n${read(path.join(SCRIPTS, 'cli-wrapper.cmd'))}'@\n`);
  });

  it('is replaced when it is one that was released', () => {
    expect(RELEASED_WRAPPERS.has(sha(released))).toBe(true);
    fs.writeFileSync(installed, released);
    expect(updateCliWrapper(host)).toBe('outdated');
    expect(read(installed)).toBe(current);
    expect(inspectCliWrapper(host)).toBe('current');
    if (process.platform !== 'win32') expect(fs.statSync(installed).mode & 0o111).not.toBe(0);
  });

  it('replaces the hand-over form that v0.14 wrote', () => {
    fs.writeFileSync(installed, handOver);
    expect(updateCliWrapper(host)).toBe('outdated');
    expect(read(installed)).toBe(current);
  });

  it('is left alone when it is not one', () => {
    fs.writeFileSync(installed, `${released}# mine\n`);
    expect(updateCliWrapper(host)).toBe('unrecognized');
    expect(read(installed)).toBe(`${released}# mine\n`);
  });

  it('recognizes the installer prefix marker before the current released wrapper body', () => {
    fs.writeFileSync(installed, `#!/bin/bash\n# AZITO install prefix: /home/person/.azito\n${current.slice('#!/bin/bash\n'.length)}`);
    expect(inspectCliWrapper(host)).toBe('current');
  });

  it('is not made where there is none', () => {
    expect(updateCliWrapper(host)).toBe('absent');
    expect(fs.existsSync(installed)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('hands every command to the version in use, and an older version keeps its own', async () => {
    const { spawnSync } = await import('child_process');
    const version = path.join(dir, 'prefix', 'hub', 'current');
    fs.mkdirSync(version, { recursive: true });
    fs.writeFileSync(installed, current, { mode: 0o755 });
    const run = (...args: string[]) => spawnSync('bash', [installed, ...args], { encoding: 'utf-8', env: { PATH: process.env.PATH, AZITO_PREFIX: path.join(dir, 'prefix') } });
    // Without cli.sh (a version before v0.14): `db` is not known and nothing is started.
    expect(run('db', 'status').stdout).toContain('Usage: azito');
    fs.writeFileSync(path.join(version, 'cli.sh'), 'echo "handed over: $*"\n');
    expect(run('db', 'status').stdout).toContain('handed over: db status');
  });
});
