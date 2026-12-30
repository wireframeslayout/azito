/**
 * The relay of one browser session: finds Chromium's port and keeps the relay up. A relay that
 * could not be started (or stopped) is tried again at the next `ensure`; until then `problem`
 * says why, and the browser itself keeps working.
 */
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { startCdpRelay, type CdpActivityListener, type CdpRelay } from './cdpRelay';

const PORT_FILE = 'DevToolsActivePort';
const PORT_WAIT_MS = 2000;
const PORT_POLL_MS = 50;

/** Removes what an earlier Chromium of this profile left, so that only the new one's port is read. */
export async function removeDevToolsPortFile(profileDir: string): Promise<void> {
  await rm(path.join(profileDir, PORT_FILE), { force: true });
}

// Chromium writes the port on the first line, a moment after it has started; the file may not be there yet.
async function readDevToolsPort(profileDir: string): Promise<number> {
  const file = path.join(profileDir, PORT_FILE);
  const deadline = Date.now() + PORT_WAIT_MS;
  for (;;) {
    try {
      const [first, ...rest] = (await readFile(file, 'utf8')).split(/\r?\n/);
      const port = Number(first);
      if (rest.length > 0 && Number.isInteger(port) && port > 0) return port;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    if (Date.now() >= deadline) throw new Error(`Chromium did not write its port to ${file}`);
    await new Promise((resolve) => setTimeout(resolve, PORT_POLL_MS));
  }
}

export class CdpEndpoint {
  private relay: CdpRelay | null = null;
  private starting: Promise<void> | null = null;
  private closed = false;
  private _problem: string | null = null;

  constructor(
    private profileDir: string,
    private listenPort: number,
    private onActivity: CdpActivityListener,
  ) {}

  get problem(): string | null { return this._problem; }

  async ensure(): Promise<void> {
    if (this.relay || this.closed) return;
    this.starting ??= this.start().finally(() => { this.starting = null; });
    await this.starting;
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.starting;
    const relay = this.relay;
    this.relay = null;
    await relay?.close();
  }

  private async start(): Promise<void> {
    try {
      this.relay = await startCdpRelay({
        listenPort: this.listenPort,
        upstreamPort: await readDevToolsPort(this.profileDir),
        onActivity: this.onActivity,
        onFailure: (err) => {
          this.relay = null;
          this.fail(err);
        },
      });
      this._problem = null;
    } catch (err) {
      this.fail(err as NodeJS.ErrnoException);
    }
  }

  private fail(err: NodeJS.ErrnoException): void {
    const problem = err.code === 'EADDRINUSE'
      ? `Port ${this.listenPort} is in use by another program, so the CDP endpoint does not reach this browser.`
      : `The CDP endpoint could not be started: ${err.message}`;
    if (problem !== this._problem) console.warn(`[browser] ${problem}`);
    this._problem = problem;
  }
}
