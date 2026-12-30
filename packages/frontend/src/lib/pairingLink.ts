/**
 * A pairing code carried by the address (`#pair=ABCD-EFGH`). It sits in the fragment, which a browser never sends to a server, so it
 * stays out of request logs; it is also removed from the address bar and the history as soon as it is read.
 */
export function takePairingCode(location: Pick<Location, 'hash' | 'pathname' | 'search'>, history: Pick<History, 'replaceState' | 'state'>): string {
  const code = new URLSearchParams(location.hash.slice(1)).get('pair');
  if (code === null) return '';
  history.replaceState(history.state, '', `${location.pathname}${location.search}`);
  return code;
}

let taken: string | undefined;

/** The code the app was opened with. Read once: the address no longer has it afterwards. */
export function openedPairingCode(): string {
  taken ??= takePairingCode(window.location, window.history);
  return taken;
}

/** A code that arrived later: kept, so that it is still offered when what showed it is replaced. */
export function keepPairingCode(code: string): void {
  taken = code;
}

/** Used or dismissed: it is not offered again. */
export function discardPairingCode(): void {
  taken = '';
}

export function pairingLink(origin: string, code: string): string {
  return `${origin}/#pair=${code}`;
}

/** True for an address that only opens on the machine it is shown on. */
export function isLoopbackHost(hostname: string): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
}
