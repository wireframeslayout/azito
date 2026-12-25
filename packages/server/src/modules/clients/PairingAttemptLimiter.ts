/** Wrong entries one peer may make within the window before it has to wait. */
const PEER_LIMIT = 5;
const WINDOW_MS = 5 * 60 * 1000;
const MAX_PEERS = 1000;

interface PeerRecord {
  failures: number;
  since: number;
}

export class PairingAttemptLimiter {
  private peers = new Map<string, PeerRecord>();

  constructor(private now: () => number = Date.now) {}

  /** Seconds the peer still has to wait, or 0. */
  retryAfterSeconds(peer: string): number {
    const record = this.current(peer);
    if (!record || record.failures < PEER_LIMIT) return 0;
    return Math.ceil((record.since + WINDOW_MS - this.now()) / 1000);
  }

  recordFailure(peer: string): void {
    const record = this.current(peer);
    if (record) {
      record.failures += 1;
      return;
    }
    // A Map keeps insertion order, so the first key is the oldest peer.
    if (this.peers.size >= MAX_PEERS) this.peers.delete(this.peers.keys().next().value!);
    this.peers.set(peer, { failures: 1, since: this.now() });
  }

  private current(peer: string): PeerRecord | undefined {
    const record = this.peers.get(peer);
    if (record && record.since + WINDOW_MS <= this.now()) {
      this.peers.delete(peer);
      return undefined;
    }
    return record;
  }
}
