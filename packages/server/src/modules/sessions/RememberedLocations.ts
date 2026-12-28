import type { IServerTransport } from '../servers/transport/ServerTransport';
import type { StartLocation, StartLocationPolicy } from './StartLocationPolicy';

export const REMEMBERED_MS = 5_000;

interface Entry {
  /** A server that was edited has another transport: what was verified through the old one is not used. */
  transport: IServerTransport;
  location: Promise<StartLocation>;
  /** Infinity while the folder is being verified: whoever asks meanwhile shares that verification. */
  expiresAt: number;
}

/**
 * {@link StartLocationPolicy.resolve} for the `@` file search, which asks at every few keystrokes: a verified folder is kept for a
 * few seconds, counted from the verification. The hub's own records (server, isolation, registered folder, folder asked for) are
 * read every time, and a kept folder is used only while the registered folder and the folder itself still resolve to the same
 * real paths, so a folder swapped for a link or a removed worktree is verified again. Not for starting anything.
 */
export class RememberedLocations implements Pick<StartLocationPolicy, 'resolve'> {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly policy: Pick<StartLocationPolicy, 'registered' | 'resolve'>) {}

  async resolve(projectId: number, serverName: string, requested: string | null): Promise<StartLocation> {
    const { server, folder, transport } = this.policy.registered(projectId, serverName);
    const key = JSON.stringify([projectId, server.name, folder, requested]);
    const known = this.entries.get(key);
    if (known?.transport === transport && await this.isStillGood(known, folder)) return { ...await known.location, server };
    // Someone else may have begun to verify while the kept folder was being looked at.
    const current = this.entries.get(key);
    if (current !== known && current?.transport === transport) return current.location;

    this.forgetExpired();
    const entry: Entry = { transport, location: this.policy.resolve(projectId, serverName, requested), expiresAt: Infinity };
    this.entries.set(key, entry);
    entry.location.then(
      () => { entry.expiresAt = Date.now() + REMEMBERED_MS; },
      // A refusal is not kept: the next request asks again.
      () => { if (this.entries.get(key) === entry) this.entries.delete(key); },
    );
    return entry.location;
  }

  private async isStillGood(entry: Entry, folder: string): Promise<boolean> {
    if (entry.expiresAt === Infinity) return true;
    if (Date.now() >= entry.expiresAt) return false;
    const { root, cwd } = await entry.location;
    const files = entry.transport.files();
    // A failure is not an answer about the folder: the full verification that follows reports it.
    return Promise.all([files.realpath(folder), files.realpath(cwd)])
      .then(([rootNow, cwdNow]) => rootNow === root && cwdNow === cwd, () => false);
  }

  private forgetExpired(): void {
    for (const [key, entry] of this.entries) if (Date.now() >= entry.expiresAt) this.entries.delete(key);
  }
}
