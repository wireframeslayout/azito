// Where a `claude` on the hub's own machine reaches the hub. The request carries the conversation's key, so the address is
// the one the hub is listening on (a number, never a name that could be resolved elsewhere) and one of this machine's own:
// the system delivers to such an address without sending anything out.
import type { AddressInfo } from 'node:net';

export interface HubAddress {
  url: string;
  /** The host alone, as `NO_PROXY` names it. */
  host: string;
}

const isLoopback = (ip: string): boolean => ip === '::1' || ip.startsWith('127.');

/** `ownAddresses`: the addresses of this machine's network interfaces. Throws rather than name anything else. */
export function ownHubUrl(listening: AddressInfo | string | null, ownAddresses: readonly string[]): HubAddress {
  if (listening === null || typeof listening === 'string') throw new Error('The hub is not listening on a network address');
  const { address, port } = listening;
  if (!isLoopback(address) && !ownAddresses.includes(address)) throw new Error(`${address} is not an address of this machine`);
  return { url: `http://${address.includes(':') ? `[${address}]` : address}:${port}`, host: address };
}
