import fs from 'fs';
import os from 'os';

/**
 * When this machine started, as its clock tells it now. On Linux a process's start is known as time since then, so what is
 * worked out for it moves with every correction of the clock (WSL2 steps by seconds under load, and by hours after the
 * computer slept): two readings are compared only after the difference between their `bootMs` is taken out.
 */
export interface BootClock {
  /** A new one with each start of the machine: a process of an earlier one is never one that runs now. */
  bootId: string;
  bootMs: number;
}

/** Null where a process's start is a fixed time that no correction moves (macOS, Windows), or where it cannot be read. */
export function readBootClock(platform: NodeJS.Platform): BootClock | null {
  if (platform !== 'linux') return null;
  try {
    const bootId = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
    return { bootId, bootMs: Math.round(Date.now() - os.uptime() * 1000) };
  } catch {
    return null;
  }
}

/**
 * What has to be added to a start time read by `then` to compare it with one read by `now`; null when the machine was started
 * anew in between (nothing of then runs now). 0 where one of the two is not known.
 */
export function clockShift(then: BootClock | null | undefined, now: BootClock | null): number | null {
  if (!then || !now) return 0;
  return then.bootId === now.bootId ? now.bootMs - then.bootMs : null;
}
