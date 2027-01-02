import fs from 'fs';
import path from 'path';
import { isReleaseMode, resolveRoot } from './releaseInfo';
import type { SecretFileGuard } from './os/secretFileGuard';

export function readEnvValue(filePath: string, key: string): string | undefined {
  if (!fs.existsSync(filePath)) return undefined;

  const content = fs.readFileSync(filePath, 'utf-8');
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) continue;

    const k = trimmed.slice(0, eqIndex).trim();
    if (k !== key) continue;

    let value = trimmed.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    return value;
  }
  return undefined;
}

/**
 * The value as every reader of `hub/.env` gets it back unchanged: run.sh sources the file in sh, systemd reads it as an
 * `EnvironmentFile`, and the hub (`readEnvValue`, like `node --env-file`) strips one pair of quotes and unescapes nothing.
 * Nothing is expanded inside single quotes; double quotes serve a value with a `'` that sh would leave alone in them.
 * A value neither form can carry is refused. A Windows path stays bare: only run.ps1 and the hub read it there.
 */
export function formatEnvValue(value: string): string {
  if (/^([A-Za-z]:\\|\\\\)/.test(value) || /^[A-Za-z0-9_@+=:,./-]*$/.test(value)) return value;
  if (!/[\r\n]/.test(value)) {
    if (!value.includes("'")) return `'${value}'`;
    if (!/["$`\\]/.test(value)) return `"${value}"`;
  }
  throw new Error(`This value cannot be written to .env (it has a line break, or a ' together with one of " $ \` \\): ${JSON.stringify(value)}`);
}

/**
 * Sets `KEY=value` in an env file: replaces the existing assignment in place, otherwise appends one (creating the
 * file with mode 600 when it does not exist). Other lines, comments included, are kept as they are.
 */
export function upsertEnvValue(filePath: string, key: string, value: string, guard: SecretFileGuard): void {
  const line = `${key}=${formatEnvValue(value)}`;
  if (!fs.existsSync(filePath)) {
    guard.writeSecretFile(filePath, `${line}\n`);
    return;
  }
  const lines = fs.readFileSync(filePath, 'utf-8').split('\n');
  const index = lines.findIndex((l) => l.trim().startsWith(`${key}=`));
  if (index >= 0) {
    lines[index] = line;
  } else {
    // the last element is '' when the file ends with a newline: keep that ending
    if (lines[lines.length - 1] === '') lines.pop();
    lines.push(line, '');
  }
  // The file holds secrets (tokens): the guard tightens an existing file that was looser, before the new content goes in.
  guard.writeSecretFile(filePath, lines.join('\n'));
}

/**
 * The `.env` the hub is configured from. Release mode follows run.sh (scripts/run-hub.sh): the stable file beside the
 * versioned bundle directories (`hub/.env`, the parent of `hub/current`) wins, the bundle's own `.env` is the fallback.
 * A source checkout uses `packages/server/.env`.
 */
export function resolveServerEnvPath(): string {
  if (isReleaseMode()) {
    const bundleRoot = resolveRoot();
    const stable = path.join(path.dirname(bundleRoot), '.env');
    const bundled = path.join(bundleRoot, '.env');
    // run.sh order: stable file, then the bundle's. With neither present, name the stable one (it outlives version dirs).
    if (fs.existsSync(stable) || !fs.existsSync(bundled)) return stable;
    return bundled;
  }
  return path.join(resolveRoot(), 'packages', 'server', '.env');
}
