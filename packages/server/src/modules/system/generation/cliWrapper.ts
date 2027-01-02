import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { resolveInstallPrefix } from '../misao/misaoPaths';

/**
 * The installed `azito` script (`~/.local/bin/azito`, `<prefix>\bin\azito.cmd`) is written by the installer, not by an
 * in-app update. One that an earlier installer wrote knows neither `db` nor `rollback`, so the hub replaces it with the
 * form that hands everything to the version in use. Only a script that is exactly one AZITO released is replaced.
 */
export type CliWrapperState = 'current' | 'outdated' | 'unrecognized' | 'absent';

export interface CliWrapperHost {
  platform: NodeJS.Platform;
  homeDir: string;
  /** The folder of the running bundle; it holds the current form of the script. */
  bundleRoot: string;
}

/** SHA-256 (LF line ends) of every released form: install.sh of v0.3, v0.11, v0.12 and v0.14; install.ps1 of v0.12. */
export const RELEASED_WRAPPERS: ReadonlySet<string> = new Set([
  'adcd9e3de2b9869b1f911de61605fbd89204e4df12af27b360a77fe106057783',
  'b8f253bfaec62c61f201d2451a8030b779f5d7370ce5fd9d3c7323462945ab9f',
  'bcb39e052d6ebb20f61748504e8ea4691409faecbabbebc0e47c6a39fd7ec397',
  'bd168b7a07e1118f15e149059e993cbe54580aae3a852749de471d631798ca08',
  // The hand-over form without the check of whose service an older version would operate.
  'fa7633560f11f462ac9d23fc082010c8df52e3af2610689cd09692f7adb31f26',
]);

function wrapperPaths(host: CliWrapperHost): { installed: string; source: string } | null {
  if (host.platform !== 'win32') {
    return { installed: path.join(host.homeDir, '.local', 'bin', 'azito'), source: path.join(host.bundleRoot, 'cli-wrapper.sh') };
  }
  const prefix = resolveInstallPrefix(host.bundleRoot);
  if (prefix === null) return null;
  return { installed: path.join(prefix, 'bin', 'azito.cmd'), source: path.join(host.bundleRoot, 'cli-wrapper.cmd') };
}

const withLf = (text: string): string => text.replace(/\r\n/g, '\n');

function currentWrapperBody(text: string): string {
  const normalized = withLf(text).replace(/\n+$/, '\n');
  const withoutMarkers = normalized.replace(/^# AZITO install prefix(?: real)?: .*\n/gm, '');
  return withoutMarkers.replace(
    /^AZITO_PREFIX="\$\{AZITO_PREFIX:-}"\nif \[ -z "\$AZITO_PREFIX" \]; then\n  AZITO_PREFIX=.*\nfi$/m,
    'AZITO_PREFIX="${AZITO_PREFIX:-$HOME/.azito}"',
  );
}

export function inspectCliWrapper(host: CliWrapperHost): CliWrapperState {
  const paths = wrapperPaths(host);
  if (!paths) return 'absent';
  const entry = fs.lstatSync(paths.installed, { throwIfNoEntry: false });
  if (!entry) return 'absent';
  // A link is somebody's arrangement: writing through it would change another file.
  if (!entry.isFile()) return 'unrecognized';
  const installed = withLf(fs.readFileSync(paths.installed, 'utf-8'));
  if (installed === withLf(fs.readFileSync(paths.source, 'utf-8'))
    || (installed.includes('# AZITO install prefix: ') && currentWrapperBody(installed) === withLf(fs.readFileSync(paths.source, 'utf-8')))) return 'current';
  return RELEASED_WRAPPERS.has(crypto.createHash('sha256').update(installed).digest('hex')) ? 'outdated' : 'unrecognized';
}

/** Brings a released older script up to date; returns what was found. */
export function updateCliWrapper(host: CliWrapperHost): CliWrapperState {
  const state = inspectCliWrapper(host);
  const paths = wrapperPaths(host);
  if (state !== 'outdated' || !paths) return state;
  const text = fs.readFileSync(paths.source, 'utf-8');
  const tmp = `${paths.installed}.tmp`;
  fs.writeFileSync(tmp, host.platform === 'win32' ? withLf(text).replace(/\n/g, '\r\n') : text, { mode: 0o755 });
  fs.renameSync(tmp, paths.installed);
  return state;
}
