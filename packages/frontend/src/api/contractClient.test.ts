import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, apiWithStatus } from './client';
import { callApi, callApiAt, callApiWithStatus, contractPath } from './contractClient';

vi.mock('./client', () => ({ api: vi.fn(), apiWithStatus: vi.fn() }));

beforeEach(() => vi.clearAllMocks());

describe('callApi', () => {
  it('passes a GET without options, with params and query encoded as before', async () => {
    await callApi('GET /api/servers/:name/resources', { params: { name: 'my host/1' }, query: { detail: '1' } });
    expect(api).toHaveBeenCalledWith('/servers/my%20host%2F1/resources?detail=1');
  });

  it('leaves out an undefined query value', async () => {
    await callApi('GET /api/servers/:name/resources', { params: { name: 'a' }, query: { detail: undefined } });
    expect(api).toHaveBeenCalledWith('/servers/a/resources');
  });

  it('sends the method and the JSON body', async () => {
    const body = { endpoint: 'e', keys: { p256dh: 'p', auth: 'a' } };
    await callApi('POST /api/notifications/subscribe', { body });
    expect(api).toHaveBeenCalledWith('/notifications/subscribe', { method: 'POST', body: JSON.stringify(body) });
  });

  it('hands back the status for callApiWithStatus', async () => {
    vi.mocked(apiWithStatus).mockResolvedValue({ status: 400, body: { error: 'x' } });
    await expect(callApiWithStatus('GET /api/chat-commands', { query: { worker_type: 'a b' } }))
      .resolves.toEqual({ status: 400, body: { error: 'x' } });
    expect(apiWithStatus).toHaveBeenCalledWith('/chat-commands?worker_type=a%20b');
  });

  it('is checked against the contract at compile time', () => {
    const misuse = () => {
      // @ts-expect-error the path parameter is required
      void callApi('GET /api/servers/:name/resources');
      // @ts-expect-error worker_type is required
      void callApiWithStatus('GET /api/chat-commands', { query: {} });
      // @ts-expect-error not a route of the contract
      void callApi('GET /api/nope');
      // @ts-expect-error a multipart route is not called with a JSON body
      void callApi('POST /api/windows/:id/attachments', { params: { id: '1' } });
    };
    expect(misuse).toBeTypeOf('function');
  });

  it('builds the path of a multipart or file route, keeping the slashes of a wildcard', () => {
    expect(contractPath('POST /api/windows/:id/attachments', { params: { id: '3' } })).toBe('/windows/3/attachments');
    expect(contractPath('GET /api/media/*', { params: { '*': 'a b/c#d' } })).toBe('/media/a%20b/c%23d');
  });

  it('types the body by the status', () => {
    const read = async () => {
      const result = await callApiWithStatus('GET /api/chat-commands', { query: { worker_type: 'a' } });
      if (result.status === 200) return result.body.commands.length;
      // @ts-expect-error an error body has no commands
      void result.body.commands;
      return result.body.error;
    };
    const conflict = async () => {
      const result = await callApiWithStatus('GET /api/servers/:name/resources', { params: { name: 'a' } });
      return result.status === 404 ? result.body.error : null;
    };
    expect([read, conflict]).toHaveLength(2);
  });
});

describe('callApiAt', () => {
  it('sends the path as it is written, with the method of the route', async () => {
    await callApiAt('GET /api/servers/:name/resources', `/servers/${'a b'}/resources`);
    await callApiAt('DELETE /api/projects/:id', `/projects/${3}`);
    expect(vi.mocked(api).mock.calls).toEqual([['/servers/a b/resources'], ['/projects/3', { method: 'DELETE' }]]);
  });

  it('passes a signal on', async () => {
    const { signal } = new AbortController();
    await callApi('GET /api/projects', undefined, { signal });
    expect(api).toHaveBeenCalledWith('/projects', { signal });
  });

  it.each([
    ['another route under it', () => callApiAt('GET /api/servers/:name', '/servers/local/status')],
    ['a required query value left out', () => callApiAt('GET /api/servers/:name/files/binary', '/servers/local/files/binary?path=a')],
  ])('fails in a test for %s', (_name, call) => {
    expect(call).toThrow();
    expect(api).not.toHaveBeenCalled();
  });

  it('is checked against the contract at compile time', () => {
    const misuse = () => {
      // @ts-expect-error not the path of the route
      void callApiAt('GET /api/servers/:name/resources', '/projects/1');
      // @ts-expect-error the path of another route under it
      void callApiAt('GET /api/servers/:name/resources', `/servers/x/status`);
      // @ts-expect-error `path` and `projectId` are required
      void callApiAt('GET /api/servers/:name/files/binary', '/servers/x/files/binary');
    };
    expect(misuse).toBeTypeOf('function');
  });
});
