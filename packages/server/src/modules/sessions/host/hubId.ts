import { execFileSync } from 'child_process';
import { createHash, randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

/** What tells this machine from another: the OS's own machine identifier, or the host name where there is none to read. */
function machineIdentifier(): string {
  try {
    if (process.platform === 'linux') return fs.readFileSync('/etc/machine-id', 'utf8').trim() || os.hostname();
    if (process.platform === 'darwin') {
      const found = /"IOPlatformUUID" = "([^"]+)"/.exec(execFileSync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], { encoding: 'utf8' }));
      return found?.[1] ?? os.hostname();
    }
    const query = execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], { encoding: 'utf8', windowsHide: true });
    return /MachineGuid\s+REG_SZ\s+(\S+)/.exec(query)?.[1] ?? os.hostname();
  } catch {
    return os.hostname();
  }
}

interface HubIdFile {
  id: string;
  /** A hash of the machine the ID was made on. */
  machine: string;
  /** The data was moved here and the hub has not yet dealt with what was under way. */
  moved?: boolean;
}

/**
 * The ID of this hub installation on this machine: conversation numbers are only unique within one database, so an agent
 * keeps each hub's runner files apart by it. Kept beside the database. A copy of the data started on another machine gets an
 * ID of its own, so that two hubs never speak to the same runners; runners left behind end by themselves once no hub comes,
 * and until then the look for a `claude` with the conversation's ID stops a second one.
 */
export function readHubId(dataDir: string, identify: () => string = machineIdentifier, warn: (line: string) => void = console.warn): string {
  const file = path.join(dataDir, 'hub-id');
  const machine = createHash('sha256').update(identify()).digest('hex').slice(0, 16);
  let stored: Partial<HubIdFile> | null = null;
  if (fs.existsSync(file)) {
    const text = fs.readFileSync(file, 'utf8');
    try {
      stored = JSON.parse(text) as Partial<HubIdFile>;
    } catch {
      stored = {};
    }
  }
  if (stored?.id && stored.machine === machine) return stored.id;
  if (stored) warn('[sessions] the hub ID was made on another machine (a moved or copied data folder): a new one is made for this one');
  const made: HubIdFile = { id: randomUUID(), machine, ...(stored ? { moved: true } : {}) };
  fs.writeFileSync(file, JSON.stringify(made), { mode: 0o600 });
  return made.id;
}

/** Runs `deal` once after the data was moved to this machine (also when the ID was made by a command before the hub ran). */
export function onHubMoved(dataDir: string, deal: () => void): void {
  const file = path.join(dataDir, 'hub-id');
  const { moved, ...stored } = JSON.parse(fs.readFileSync(file, 'utf8')) as HubIdFile;
  if (!moved) return;
  deal();
  fs.writeFileSync(file, JSON.stringify(stored), { mode: 0o600 });
}
