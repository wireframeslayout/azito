import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { parseEnv } from 'util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { windowsMisaoPipe } from '../../servers/transport/agentMisaoSocket';
import { buildServicePath, hasMisaoToRelyOn, resolveInstallPrefix, resolveMisaoPaths } from './misaoPaths';
import { formatEnvValue, readEnvValue, upsertEnvValue } from '../../../shared/envFile';
import { createSecretFileGuard } from '../../../shared/os/secretFileGuard';

const secretFileGuard = createSecretFileGuard(process.platform, process.env);

describe('misaoPaths', () => {
  // Windows では動かない: POSIX のパス連結前提（/home/u）
  it.skipIf(process.platform === 'win32')('keeps the misao directory beside hub/, not inside it, so a hub update cannot touch it', () => {
    const paths = resolveMisaoPaths('/home/u/.azito', undefined);
    expect(paths).toMatchObject({ root: '/home/u/.azito/misao', current: '/home/u/.azito/misao/current', socket: '/home/u/.azito/misao/misao.sock', hubEnvFile: '/home/u/.azito/hub/.env' });
  });

  it('rejects a prefix whose socket path would exceed the unix socket limit', () => {
    expect(() => resolveMisaoPaths(`/${'a'.repeat(100)}`, undefined)).toThrow(/107-byte limit/);
  });

  it.each(['/home/my user/.azito', '/home/u/50%/.azito', '/home/u/a&b', '/home/u/<x>', '/home/u/it\'s', '/home/u/"q"', '/home/u/a\\b', '/home/u/$HOME'])('rejects the prefix %s (it would be re-interpreted in the unit / plist)', (prefix) => {
    expect(() => resolveMisaoPaths(prefix, undefined)).toThrow(/must not contain/);
  });

  it('rejects a relative prefix', () => {
    expect(() => resolveMisaoPaths('azito', undefined)).toThrow(/absolute/);
  });

  it('derives the prefix from where the hub bundle lives (AZITO_PREFIX is the harness prefix, not the install location)', () => {
    expect(resolveInstallPrefix('/home/u/.azito/hub/current')).toBe('/home/u/.azito');
    expect(resolveInstallPrefix('/home/u/.azito/hub/v0.11.0')).toBe('/home/u/.azito');
    expect(resolveInstallPrefix('/repo/packages/server')).toBeNull();
    expect(resolveInstallPrefix(null)).toBeNull();
  });

  // Windows では動かない: PATH の区切りが : 前提（Windows は ;）
  it.skipIf(process.platform === 'win32')('builds a PATH with the existing tool locations first, without duplicates', () => {
    const result = buildServicePath({ PATH: '/usr/bin:/opt/x/bin' }, '/home/u', (dir) => dir === '/home/u/.local/bin' || dir === '/usr/local/bin');
    expect(result).toBe('/home/u/.local/bin:/usr/local/bin:/usr/bin:/opt/x/bin:/bin:/usr/sbin:/sbin');
  });
});

describe('hasMisaoToRelyOn', () => {
  const none = (): boolean => false;
  it('is false with neither a service definition nor MISAO_SOCKET, so a fresh install without misao starts on tmux', () => {
    expect(hasMisaoToRelyOn({}, '/home/u', none, false)).toBe(false);
  });
  // Windows では動かない: POSIX のパス連結前提（/home/u）
  it.skipIf(process.platform === 'win32')('is true once MISAO_SOCKET is set or either service definition exists', () => {
    expect(hasMisaoToRelyOn({ MISAO_SOCKET: '/s' }, '/home/u', none, false)).toBe(true);
    expect(hasMisaoToRelyOn({}, '/home/u', (f) => f === '/home/u/.config/systemd/user/azito-misao.service', false)).toBe(true);
    expect(hasMisaoToRelyOn({}, '/home/u', (f) => f === '/home/u/Library/LaunchAgents/com.azito.misao.plist', false)).toBe(true);
  });
});

describe('resolveMisaoPaths on Windows', () => {
  const user = { userName: 'runneradmin', resolvePath: (folder: string): string => folder };
  const base = 'C:\\Users\\Foo Bar (Work)\\.azito';

  it('lays the install out as an agent on the same host does, with the pipe of that folder and a current file', () => {
    const paths = resolveMisaoPaths(base, user);
    expect(paths).toMatchObject({
      prefix: base,
      root: `${base}\\misao`,
      current: `${base}\\misao\\current`,
      log: `${base}\\misao\\misao.log`,
      hubEnvFile: `${base}\\hub\\.env`,
    });
    expect(paths.socket).toBe(windowsMisaoPipe(`${base}\\misao`, 'runneradmin'));
    expect(paths.socket).toMatch(/^\\\\\.\\pipe\\misao-runneradmin-[0-9a-f]{16}$/);
  });

  it.each(['C:\\a b\\x', 'C:\\a&b\\x', 'C:\\a (b)\\x', "C:\\a'b\\x", 'C:\\50%\\x', 'C:\\hi!\\x', 'C:/a/b'])('accepts the prefix %s (the task carries the paths in environment variables, so none of these is re-read as command syntax)', (prefix) => {
    expect(() => resolveMisaoPaths(prefix, user)).not.toThrow();
  });

  it('normalizes slashes and a trailing separator', () => {
    expect(resolveMisaoPaths('C:/a/b/', user).root).toBe('C:\\a\\b\\misao');
  });

  it.each(['C:\\a"b', 'C:\\a\nb'])('rejects the prefix %j (a quote is not a Windows path character; a line break breaks the task definition)', (prefix) => {
    expect(() => resolveMisaoPaths(prefix, user)).toThrow(/must not contain/);
  });

  it.each(['azito', '\\Users\\x', '\\\\server\\share'])('rejects %s, which is not a path on a drive', (prefix) => {
    expect(() => resolveMisaoPaths(prefix, user)).toThrow(/on a drive/);
  });

  it('resolves the root itself (misao may be a junction): the root, the pipe and the log all follow where it really is', () => {
    const resolvePath = (folder: string): string => folder.endsWith('\\misao') ? `${folder.slice(0, -'misao'.length)}elsewhere\\misao-real` : folder;
    const paths = resolveMisaoPaths('C:\\Users\\dev\\.azito', { userName: 'dev', resolvePath });
    expect(paths.root).toBe('C:\\Users\\dev\\.azito\\elsewhere\\misao-real');
    expect(paths.socket).toBe(windowsMisaoPipe(paths.root, 'dev'));
    expect(paths.current).toBe(`${paths.root}\\current`);
    expect(paths.hubEnvFile).toBe('C:\\Users\\dev\\.azito\\hub\\.env');
  });

  it('keeps the root of a drive as a root (C: alone is the current folder of the drive)', () => {
    expect(resolveMisaoPaths('C:\\', user).root).toBe('C:\\misao');
  });

  it('does not apply the unix socket length limit to a pipe', () => {
    expect(() => resolveMisaoPaths(`C:\\${'a'.repeat(150)}`, user)).not.toThrow();
  });
});

describe('hasMisaoToRelyOn on Windows', () => {
  it('counts a registered misao task as a misao to rely on', () => {
    expect(hasMisaoToRelyOn({}, 'C:\\Users\\u', () => false, true)).toBe(true);
    expect(hasMisaoToRelyOn({}, 'C:\\Users\\u', () => false, false)).toBe(false);
  });
});

describe('upsertEnvValue', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aze-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('tightens an existing file that was more permissive to owner-only', () => {
    const file = path.join(dir, '.env');
    fs.writeFileSync(file, 'A=1\n', { mode: 0o644 });
    expect(secretFileGuard.inspect(file, 'file').ok).toBe(false);
    upsertEnvValue(file, 'MISAO_SOCKET', '/s', secretFileGuard);
    expect(secretFileGuard.inspect(file, 'file')).toEqual({ ok: true });
  });

  it('creates a missing file restricted to the owner', () => {
    const file = path.join(dir, 'hub', '.env');
    upsertEnvValue(file, 'MISAO_SOCKET', '/s', secretFileGuard);
    expect(fs.readFileSync(file, 'utf-8')).toBe('MISAO_SOCKET=/s\n');
    expect(secretFileGuard.inspect(file, 'file')).toEqual({ ok: true });
  });

  it('replaces an existing assignment in place and appends otherwise, keeping other lines and comments', () => {
    const file = path.join(dir, '.env');
    fs.writeFileSync(file, '# c\nA=1\nMISAO_SOCKET=/old\nB=2\n');
    upsertEnvValue(file, 'MISAO_SOCKET', '/new', secretFileGuard);
    expect(fs.readFileSync(file, 'utf-8')).toBe('# c\nA=1\nMISAO_SOCKET=/new\nB=2\n');

    upsertEnvValue(file, 'C', '3', secretFileGuard);
    expect(fs.readFileSync(file, 'utf-8')).toBe('# c\nA=1\nMISAO_SOCKET=/new\nB=2\nC=3\n');
    expect(readEnvValue(file, 'C')).toBe('3');
  });

  it.skipIf(process.platform === 'win32').each([
    '/home/u/a b/misao.sock', '/home/u/$(touch PWNED)/`id`/misao.sock', "/home/u/it's here/misao.sock",
  ])('writes %s so that sh, node and the hub all read the same value', (value) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azenv-'));
    try {
      const file = path.join(dir, '.env');
      upsertEnvValue(file, 'MISAO_SOCKET', value, secretFileGuard);
      const sourced = spawnSync('bash', ['-c', 'set -a; . "$1"; printf %s "$MISAO_SOCKET"', '_', file], { cwd: dir, encoding: 'utf-8' });
      expect(sourced.stdout).toBe(value);
      expect(fs.existsSync(path.join(dir, 'PWNED'))).toBe(false);
      expect(parseEnv(fs.readFileSync(file, 'utf-8')).MISAO_SOCKET).toBe(value);
      expect(readEnvValue(file, 'MISAO_SOCKET')).toBe(value);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a value no form of .env carries to every reader', () => {
    for (const value of ['/a\nb', "/it's $HOME"]) expect(() => formatEnvValue(value)).toThrow(/cannot be written/);
    expect(formatEnvValue('\\\\.\\pipe\\azito misao')).toBe('\\\\.\\pipe\\azito misao');
  });
});
