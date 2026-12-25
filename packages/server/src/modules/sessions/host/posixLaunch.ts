import { spawn } from 'child_process';

export interface CgroupProbe {
  /** `/proc/self/cgroup`. */
  cgroup: string;
  /** `systemctl [--user] show -p KillMode --value <unit>`. */
  killMode(unit: string, userManager: boolean): Promise<string>;
}

/**
 * A systemd service whose KillMode ends the whole control group (systemd's default) takes a detached child with it at a
 * restart, so there the runner needs a scope of its own. The units AZITO installs use KillMode=process.
 */
export async function needsSystemdScope(probe: CgroupProbe): Promise<{ scope: false } | { scope: true; userManager: boolean }> {
  const unified = probe.cgroup.split('\n').find((line) => line.startsWith('0::'));
  const segments = unified?.slice(3).split('/') ?? [];
  const unit = segments.at(-1) ?? '';
  if (!unit.endsWith('.service')) return { scope: false };
  const userManager = segments.slice(0, -1).some((segment) => /^user@\d+\.service$/.test(segment));
  const mode = await probe.killMode(unit, userManager);
  return mode === 'process' || mode === 'none' ? { scope: false } : { scope: true, userManager };
}

export function scopeCommand(command: string[], userManager: boolean): string[] {
  return ['systemd-run', ...(userManager ? ['--user'] : []), '--scope', '--collect', '--quiet', '--', ...command];
}

/**
 * A detached child: enough on Linux with KillMode=process and on macOS (both measured). `env` is its whole environment:
 * nothing of the hub's (its tokens would be readable from the runner by what `claude` runs).
 */
export function spawnDetached(command: string[], cwd: string, env: Record<string, string>): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command[0], command.slice(1), { cwd, env, detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}
