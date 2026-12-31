/** How long a withdrawn start is remembered: far longer than a request can still be on its way. */
const KEEP_MS = 60 * 60 * 1000;
const KEEP_MAX = 1000;

/**
 * The start requests that were given up before the hub had them. In memory only: a hub that stops takes the requests
 * still on their way with it.
 */
export class WithdrawnStarts {
  /** When each is forgotten, the oldest first. */
  private readonly until = new Map<string, number>();

  add(threadId: number, requestId: string): void {
    const key = `${threadId}:${requestId}`;
    this.until.delete(key);
    this.until.set(key, Date.now() + KEEP_MS);
    for (const [oldest, until] of this.until) {
      if (this.until.size <= KEEP_MAX && until > Date.now()) break;
      this.until.delete(oldest);
    }
  }

  has(threadId: number, requestId: string): boolean {
    return (this.until.get(`${threadId}:${requestId}`) ?? 0) > Date.now();
  }
}
