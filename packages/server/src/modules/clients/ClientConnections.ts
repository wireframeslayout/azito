/**
 * What each client has open right now (WebSockets and HTTP requests), so that taking its credential away also ends it. An entry
 * is the function that cuts it; the caller removes it when the connection ends by itself.
 */
export class ClientConnections {
  private cuts = new Map<number, Set<() => void>>();

  add(clientId: number, cut: () => void): () => void {
    const open = this.cuts.get(clientId) ?? new Set<() => void>();
    this.cuts.set(clientId, open.add(cut));
    return () => {
      open.delete(cut);
      if (open.size === 0 && this.cuts.get(clientId) === open) this.cuts.delete(clientId);
    };
  }

  closeAll(clientId: number): void {
    for (const cut of this.cuts.get(clientId) ?? []) cut();
    this.cuts.delete(clientId);
  }
}
