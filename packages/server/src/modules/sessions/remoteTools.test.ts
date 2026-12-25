import { describe, expect, it } from 'vitest';
import { remoteHubEndpoint } from './remoteTools';

describe('remoteHubEndpoint', () => {
  it('is the public address of the hub, when another machine could reach it', () => {
    expect(remoteHubEndpoint('https://hub.example.ts.net')).toEqual({ url: 'https://hub.example.ts.net', host: 'hub.example.ts.net' });
    expect(remoteHubEndpoint('http://100.64.0.1:3001/')).toEqual({ url: 'http://100.64.0.1:3001', host: '100.64.0.1' });
  });

  it.each(['http://127.0.0.1:3001', 'http://localhost:3001', 'http://[::1]:3001', 'http://0.0.0.0:3001', 'http://localhost.:3001', 'http://hub.localhost:3001', 'http://[::ffff:127.0.0.1]:3001', 'http://[::]:3001', 'not a url'])(
    'is none for %s: an agent would reach itself, or nothing', (url) => {
      expect(remoteHubEndpoint(url)).toBeNull();
    },
  );
});
