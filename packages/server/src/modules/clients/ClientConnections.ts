/** The part of a `ws` WebSocket needed to cut it. */
export interface CloseableSocket {
  close(code: number, reason: string): void;
  terminate(): void;
  on(event: 'close', listener: () => void): unknown;
}

/** The open WebSockets of each client, so that taking its credential away also ends what is already connected. */
export class ClientConnections {
  private sockets = new Map<number, Set<CloseableSocket>>();

  add(clientId: number, socket: CloseableSocket): void {
    const open = this.sockets.get(clientId) ?? new Set<CloseableSocket>();
    this.sockets.set(clientId, open.add(socket));
    socket.on('close', () => {
      open.delete(socket);
      if (open.size === 0 && this.sockets.get(clientId) === open) this.sockets.delete(clientId);
    });
  }

  closeAll(clientId: number): void {
    for (const socket of this.sockets.get(clientId) ?? []) {
      socket.close(1008, 'Revoked');
      // Not left to the closing handshake: until the peer answers it (or `ws` gives up, 30 s), its frames are still delivered.
      socket.terminate();
    }
    this.sockets.delete(clientId);
  }
}
