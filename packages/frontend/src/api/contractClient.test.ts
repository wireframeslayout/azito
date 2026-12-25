import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, apiWithStatus } from './client';
import { callApi, callApiWithStatus, contractPath } from './contractClient';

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
