import { execFile, spawn } from 'child_process';
import fs from 'fs';
import { promisify } from 'util';

export interface CgroupProbe {
  /** `/proc/self/cgroup`. */
  cgroup: string;
  /** `systemctl [--user] show -p KillMode --value <unit>`; rejects when systemd cannot be asked. */
  killMode(unit: string, userManager: boolean): Promise<string>;
  /** Whether a scope can be made at all (`systemd-run ... -- true`). */
  canScope(userManager: boolean): Promise<boolean>;
}

export type ScopeDecision = { scope: false } | { scope: true; userManager: boolean } | { refused: string };

/**
 * A systemd service whose KillMode ends the whole control group (systemd's default) takes a detached child with it at a
 * restart, so there the runner needs a scope of its own. The units AZITO installs use KillMode=process. A conversation
 * must survive a restart of the hub: where that cannot be arranged (no scope, and KillMode=process not confirmed), no
 * runner is started and the reason says what to change.
 */
export async function needsSystemdScope(probe: CgroupProbe): Promise<ScopeDecision> {
  const unified = probe.cgroup.split('\n').find((line) => line.startsWith('0::'));
  const segments = unified?.slice(3).split('/') ?? [];
  const unit = segments.at(-1) ?? '';
  if (!unit.endsWith('.service')) return { scope: false };
  const userManager = segments.slice(0, -1).some((segment) => /^user@\d+\.service$/.test(segment));
  const mode = await probe.killMode(unit, userManager).catch(() => null);
  if (mode === 'process' || mode === 'none') return { scope: false };
  if (await probe.canScope(userManager)) return { scope: true, userManager };
  const found = mode === null ? 'its KillMode cannot be read' : `its KillMode is ${mode}`;
  return { refused: `The hub runs in the systemd service ${unit} (${found}) and no scope can be made, so a restart of the hub would end the conversation. Set KillMode=process in the unit.` };
}

export function scopeCommand(command: string[], userManager: boolean): string[] {
  // No password prompt: a hub has no one to type it.
  return ['systemd-run', ...(userManager ? ['--user'] : []), '--no-ask-password', '--scope', '--collect', '--quiet', '--', ...command];
}

/** A user service may be started without the variable `systemctl --user` finds its bus by. */
export function userRuntimeEnv(env: Record<string, string | undefined>, uid: number): Record<string, string> {
  return { XDG_RUNTIME_DIR: env.XDG_RUNTIME_DIR || `/run/user/${uid}` };
}

export function systemdProbe(uid: number, env: Record<string, string | undefined>): CgroupProbe {
  const run = promisify(execFile);
  const options = { timeout: 10_000, env: { ...env, ...userRuntimeEnv(env, uid) } };
  return {
    cgroup: fs.readFileSync('/proc/self/cgroup', 'utf8'),
    killMode: async (unit, userManager) => {
      const args = [...(userManager ? ['--user'] : []), 'show', '-p', 'KillMode', '--value', unit];
      return (await run('systemctl', args, options)).stdout.trim();
    },
    canScope: async (userManager) => {
      const [file, ...args] = scopeCommand(['true'], userManager);
      return run(file, args, options).then(() => true, () => false);
    },
  };
}

/**
 * A detached child: enough on Linux with KillMode=process and on macOS (both measured). `env` is its whole environment:
 * nothing of the hub's (its tokens would be readable from the runner by what `claude` runs).
 */
export function spawnDetached(command: string[], cwd: string, env: Record<string, string>, logFile: string): Promise<void> {
  // What the launcher or the runner prints is what tells why it did not start.
  const log = fs.openSync(logFile, 'a', 0o600);
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command[0], command.slice(1), { cwd, env, detached: true, stdio: ['ignore', log, log] });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  }).finally(() => fs.closeSync(log));
}
