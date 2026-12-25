import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { DevtoolsToken } from './devtoolsToken';
import { registerAuthHook } from '../../app/authHook';

const key = Buffer.alloc(32, 1);
const token = new DevtoolsToken(key);

describe('DevtoolsToken', () => {
  const segment = token.issueSegment(1000);

  it('accepts its own path, and everything the frontend loads relative to it', () => {
    expect(token.accepts(`${segment}/@abc/devtools_app.html`, 1000)).toBe(true);
    expect(token.accepts(`${segment}/@abc/core/sdk/sdk.js`, 1000)).toBe(true);
    expect(DevtoolsToken.strip(`${segment}/@abc/x.js`)).toBe('@abc/x.js');
  });

  it('refuses no signature, another key, a changed one and an expired one', () => {
    expect(token.accepts('@abc/devtools_app.html')).toBe(false);
    expect(new DevtoolsToken(Buffer.alloc(32, 2)).accepts(`${segment}/@abc/x`, 1000)).toBe(false);
    expect(token.accepts(`${segment}x/@abc/x`, 1000)).toBe(false);
    expect(token.accepts(`${segment}/@abc/x`, 1000 + 25 * 60 * 60 * 1000)).toBe(false);
  });

  it('is what /devtools-fe asks for in the hook, with no Authorization header', async () => {
    const app = Fastify();
    registerAuthHook(app, { isDevtoolsPath: (path: string) => token.accepts(path) } as never);
    app.get('/devtools-fe/*', async () => 'file');
    const signed = token.issueSegment();
    expect((await app.inject({ url: `/devtools-fe/${signed}/@abc/a.js` })).statusCode).toBe(200);
    expect((await app.inject({ url: '/devtools-fe/@abc/a.js' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'HEAD', url: '/devtools-fe/@abc/a.js' })).statusCode).toBe(401);
    await app.close();
  });
});
