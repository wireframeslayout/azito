import { execFile } from 'child_process';
import fs from 'fs';
import { promisify } from 'util';

export interface LingerProbe {
  /** `/proc/self/cgroup`. */
  cgroup: string;
  /** `loginctl show-user <uid> -p Linger --value`. */
  linger(): Promise<string>;
}

export function lingerProbe(uid: number): LingerProbe {
  return {
    cgroup: fs.readFileSync('/proc/self/cgroup', 'utf8'),
    linger: async () => (await promisify(execFile)('loginctl', ['show-user', String(uid), '-p', 'Linger', '--value'], { timeout: 10_000 })).stdout.trim(),
  };
}

/**
 * A service of the user's systemd ends with that systemd, which ends when the user logs out unless lingering is on: a
 * conversation would end with it, whatever the unit's KillMode. Null when runners outlive a logout (or this is no such service).
 */
export async function logoutEndsRunners(probe: LingerProbe): Promise<string | null> {
  if (!/\/user@\d+\.service\//.test(probe.cgroup)) return null;
  const linger = await probe.linger().catch(() => null);
  if (linger === 'yes') return null;
  return 'The agent runs in the user\'s systemd without lingering, so a logout would end the conversation. Run `loginctl enable-linger` on that machine.';
}
