import type { IServerTransport } from '../servers/transport/ServerTransport';
import type { StartLocation, StartLocationPolicy } from './StartLocationPolicy';

export const REMEMBERED_MS = 5_000;

interface Verified {
  location: StartLocation;
  /** What the folder asked for resolved to: a link pointed elsewhere asks for another folder. Null when none was asked for. */
  asked: string | null;
}

interface Entry {
  /** A server that was edited has another transport: what was verified through the old one is not used. */
  transport: IServerTransport;
  verified: Promise<Verified>;
  /** Infinity while the folder is being verified: whoever asks meanwhile shares that verification. */
  expiresAt: number;
}

/**
 * {@link StartLocationPolicy.resolve} for the `@` file search, which asks at every few keystrokes: a verified folder is kept for a
 * few seconds, counted from the verification. The hub's own records (server, isolation, registered folder, folder asked for) are
 * read every time, and a kept or shared folder is used only while the registered folder, the folder asked for and the folder
 * itself still resolve to the same real paths, so a folder swapped for a link or a removed worktree is verified again. Not for
 * starting anything.
 */
export class RememberedLocations implements Pick<StartLocationPolicy, 'resolve'> {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly policy: Pick<StartLocationPolicy, 'registered' | 'resolve'>) {}

  async resolve(projectId: number, serverName: string, requested: string | null): Promise<StartLocation> {
    const { server, folder, transport } = this.policy.registered(projectId, serverName);
    const key = JSON.stringify([projectId, server.name, folder, requested]);
    // Twice: someone else may have begun to verify while the first one was being looked at.
    let seen: Entry | undefined;
    for (let known = this.entries.get(key); known && known !== seen && known.transport === transport; known = this.entries.get(key)) {
      const kept = await this.stillGood(known, folder, requested);
      if (kept) return { ...kept, server };
      seen = known;
    }

    this.forgetExpired();
    const entry: Entry = { transport, verified: this.verify(projectId, serverName, requested, transport), expiresAt: Infinity };
    this.entries.set(key, entry);
    entry.verified.then(
      () => { entry.expiresAt = Date.now() + REMEMBERED_MS; },
      // A refusal is not kept: the next request asks again.
      () => { if (this.entries.get(key) === entry) this.entries.delete(key); },
    );
    return (await entry.verified).location;
  }

  private async verify(projectId: number, serverName: string, requested: string | null, transport: IServerTransport): Promise<Verified> {
    // Before the verification: a link changed during it then differs from what is looked at the next time.
    const asked = requested === null ? null : await transport.files().realpath(requested).catch(() => null);
    return { asked, location: await this.policy.resolve(projectId, serverName, requested) };
  }

  private async stillGood(entry: Entry, folder: string, requested: string | null): Promise<StartLocation | null> {
    if (Date.now() >= entry.expiresAt) return null;
    const { location, asked } = await entry.verified;
    const files = entry.transport.files();
    try {
      const [rootNow, cwdNow, askedNow] = await Promise.all([
        files.realpath(folder), files.realpath(location.cwd), requested === null ? null : files.realpath(requested),
      ]);
      return rootNow === location.root && cwdNow === location.cwd && askedNow === asked ? location : null;
    } catch {
      return null; // not an answer about the folder: the full verification that follows reports it
    }
  }

  private forgetExpired(): void {
    for (const [key, entry] of this.entries) if (Date.now() >= entry.expiresAt) this.entries.delete(key);
  }
}
