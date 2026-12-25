// Where the hub tells a claude of its own machine to reach it, and that the request goes there and nowhere else.
import http from 'node:http';
import os from 'node:os';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { buildClaudeEnv, withDirectHost } from '../sessions/host/runnerEnv';
import { ownHubUrl } from './hubAddress';

const local = Object.values(os.networkInterfaces()).flatMap((list) => list ?? []);
const address = (ip: string, port = 3001): AddressInfo => ({ address: ip, port, family: ip.includes(':') ? 'IPv6' : 'IPv4' });

describe('the address of the hub for its own machine', () => {
  it('is the one it listens on, with IPv6 in brackets', () => {
    expect(ownHubUrl(address('127.0.0.1'), [])).toEqual({ url: 'http://127.0.0.1:3001', host: '127.0.0.1' });
    expect(ownHubUrl(address('::1', 8080), [])).toEqual({ url: 'http://[::1]:8080', host: '::1' });
    expect(ownHubUrl(address('100.64.0.7'), ['100.64.0.7'])).toEqual({ url: 'http://100.64.0.7:3001', host: '100.64.0.7' });
    expect(ownHubUrl(address('fd7a:115c:a1e0::1'), ['fd7a:115c:a1e0::1'])).toEqual({ url: 'http://[fd7a:115c:a1e0::1]:3001', host: 'fd7a:115c:a1e0::1' });
  });

  it('is never an address of another machine, nor a guess when the hub does not listen', () => {
    expect(() => ownHubUrl(address('203.0.113.9'), ['100.64.0.7'])).toThrow(/not an address of this machine/);
    expect(() => ownHubUrl(null, [])).toThrow(/not listening/);
    expect(() => ownHubUrl('/run/hub.sock', [])).toThrow(/not listening/);
  });

  it('reaches a hub that listens on an address of a network interface, from that address', async () => {
    for (const { address: ip } of local.filter((i) => !i.internal && !i.address.startsWith('fe80'))) {
      const seen: string[] = [];
      const server = http.createServer((req, res) => { seen.push(req.socket.remoteAddress!); res.end('ok'); });
      await new Promise<void>((resolve) => server.listen(0, ip, resolve));
      const { url } = ownHubUrl(server.address(), local.map((i) => i.address));
      expect(await (await fetch(url)).text()).toBe('ok');
      // The connection starts where it ends: it never left this machine.
      expect(seen).toEqual([ip]);
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('a proxy of the user', () => {
  const source = { HTTP_PROXY: 'http://proxy:8080', NO_PROXY: 'example.com', no_proxy: 'internal' };

  it('is told to leave the hub out, so that the key is not sent to it', () => {
    const env = withDirectHost('linux', buildClaudeEnv('linux', source, null), '100.64.0.7');
    expect(env.NO_PROXY).toBe('example.com,internal,100.64.0.7');
    expect(env.no_proxy).toBe(env.NO_PROXY);
    expect(env.HTTP_PROXY).toBe('http://proxy:8080');
    expect(withDirectHost('linux', {}, '::1')).toEqual({ NO_PROXY: '::1', no_proxy: '::1' });
  });

  it('has one NO_PROXY on Windows, where names have no case', () => {
    expect(withDirectHost('win32', { No_Proxy: 'example.com' }, '127.0.0.1')).toEqual({ NO_PROXY: 'example.com,127.0.0.1' });
  });
});
