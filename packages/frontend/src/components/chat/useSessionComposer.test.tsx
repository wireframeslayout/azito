// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSessionComposer } from './useSessionComposer';
import type { SessionDetail } from './sessionTypes';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});
vi.mock('../../hooks/useServerPath', () => ({ useServerPath: () => null }));
const { confirm } = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => confirm }));

const detail = (turns: { commandId: string }[] = []) => ({ session: { id: 7, serverName: 'local', cwd: '/p' }, turns, conversations: [] }) as unknown as SessionDetail;
let posted: { id: string; text: string }[];
/** What the hub does with the next message: 'lost' accepts it and the answer never arrives. */
let next: 'ok' | 'lost' | 'refused';
let accepted: { commandId: string }[];

beforeEach(() => {
  localStorage.clear();
  posted = [];
  accepted = [];
  next = 'ok';
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    if (!options?.method) return new Response(JSON.stringify(detail(accepted)), { status: 200 });
    const body = JSON.parse(options.body as string) as { id: string; text: string };
    posted.push(body);
    if (next === 'refused') return new Response('{"error":"no","code":"needs_resolution"}', { status: 409 });
    accepted.push({ commandId: body.id });
    if (next === 'lost') throw new TypeError('network');
    return new Response('{"turn":{}}', { status: 202 });
  }));
});
afterEach(() => vi.unstubAllGlobals());

const open = (turns: { commandId: string }[] = []) => renderHook(() => useSessionComposer(detail(turns), () => {}));
const send = async (view: ReturnType<typeof open>, text: string) => {
  let answer: string | null = null;
  await act(async () => { answer = await view.result.current.send(text); });
  return answer;
};

describe('a message whose outcome is not known', () => {
  it('keeps its ID across a reload, so that sending it again is not a second message', async () => {
    next = 'lost';
    expect(await send(open(), 'deploy')).not.toBeNull();
    next = 'ok';
    // The page is loaded again; the hub does not list the turn yet.
    expect(await send(open(), 'deploy')).toBeNull();
    expect(posted[1].id).toBe(posted[0].id);
  });

  it('is settled by what the hub lists when the page is loaded again: the restored draft goes', async () => {
    next = 'lost';
    await send(open(), 'deploy');
    localStorage.setItem('azito.transcript.draft.session-7', 'deploy');
    open(accepted);
    expect(localStorage.getItem('azito:chat-pending:7')).toBeNull();
    expect(localStorage.getItem('azito.transcript.draft.session-7')).toBeNull();
  });

  it('is looked up before an edited text goes out under a new ID', async () => {
    next = 'lost';
    await send(open(), 'deploy');
    next = 'ok';
    expect(await send(open(), 'deploy to staging')).toBeNull();
    expect(posted).toHaveLength(2);
    expect(posted[1].id).not.toBe(posted[0].id);
  });

  it('is forgotten when the hub refused it', async () => {
    next = 'refused';
    await send(open(), 'deploy');
    expect(localStorage.getItem('azito:chat-pending:7')).toBeNull();
  });
});

it('asks whether the earlier processes are gone, confirms the named starts and sends the same message', async () => {
  const launches = [{ generation: 2, instance: 1 }];
  const calls: { url: string; body: unknown }[] = [];
  let confirmed = false;
  vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit) => {
    calls.push({ url, body: JSON.parse(options.body as string) });
    if (url.endsWith('/confirm-stopped')) { confirmed = true; return new Response('{"confirmed":true}', { status: 200 }); }
    return confirmed
      ? new Response('{"turn":{}}', { status: 202 })
      : new Response(JSON.stringify({ error: 'x', code: 'unconfirmed_processes', launches }), { status: 409 });
  }));
  confirm.mockResolvedValue(true);
  expect(await send(open(), 'go')).toBeNull();
  expect(calls.map((c) => c.url)).toEqual(['/api/sessions/7/turns', '/api/sessions/7/confirm-stopped', '/api/sessions/7/turns']);
  expect(calls[1].body).toEqual({ launches });
  expect(calls[2].body).toEqual(calls[0].body);
});
