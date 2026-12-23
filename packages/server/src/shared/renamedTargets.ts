import { windowKey } from '@azito/shared';

/**
 * Renamed tmux windows, for the parties that go on naming a window by the target it had when they started (a supervisor
 * process, a running execution). In memory: a hub restart rebuilds the entries as the supervisors register again.
 */
export class RenamedTargets {
  /** Current key -> the target the window started with. */
  private readonly originals = new Map<string, string>();
  /** Original key -> the target the window has now. */
  private readonly currents = new Map<string, string>();

  record(serverName: string, from: string, to: string): void {
    const original = this.originalOf(serverName, from);
    this.originals.delete(windowKey(serverName, from));
    this.currents.delete(windowKey(serverName, original));
    if (windowKey(serverName, original) === windowKey(serverName, to)) return;
    this.originals.set(windowKey(serverName, to), original);
    this.currents.set(windowKey(serverName, original), to);
  }

  /** Something new started in the window under its current name, so that name is the first one from here on. */
  startedAs(serverName: string, target: string): void {
    const original = this.originals.get(windowKey(serverName, target));
    if (original === undefined) return; // the first name itself, or no rename at all
    this.currents.delete(windowKey(serverName, original));
    this.originals.delete(windowKey(serverName, target));
  }

  originalOf(serverName: string, target: string): string {
    return this.originals.get(windowKey(serverName, target)) ?? target;
  }

  currentOf(serverName: string, target: string): string {
    return this.currents.get(windowKey(serverName, target)) ?? target;
  }
}
