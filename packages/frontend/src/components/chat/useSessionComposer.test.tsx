// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { discard, enqueue, outgoingOf, resend, resetOutbox, type Submitted } from '../../lib/chatOutbox';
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
/**
 * What the hub does with the next message: 'lost' accepts it, the answer never arrives and it is not listed yet; 'lost-listed'
 * lists it already; 'held' answers when `release` is called.
 */
let next: 'ok' | 'lost' | 'lost-listed' | 'refused' | 'gone' | 'held';
let release: (status: number) => void;
let accepted: { commandId: string }[];

beforeEach(() => {
  localStorage.clear();
  resetOutbox();
  posted = [];
  accepted = [];
  next = 'ok';
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    if (!options?.method) return new Response(JSON.stringify(detail(accepted)), { status: 200 });
    const body = JSON.parse(options.body as string) as { id: string; text: string };
    posted.push(body);
    if (next === 'held') {
      const status = await new Promise<number>((resolve) => { release = resolve; });
      // The hub takes an ID once, however often it is sent.
      if (status === 202 && !accepted.some((turn) => turn.commandId === body.id)) accepted.push({ commandId: body.id });
      return new Response(status === 202 ? '{"turn":{}}' : '{"error":"no","code":"busy"}', { status });
    }
    if (next === 'refused') return new Response('{"error":"no","code":"needs_resolution"}', { status: 409 });
    if (next === 'gone') return new Response('{"error":"no","code":"reference_not_found","numbers":["W-9"]}', { status: 409 });
    if (next === 'lost') throw new TypeError('network');
    if (!accepted.some((turn) => turn.commandId === body.id)) accepted.push({ commandId: body.id });
    if (next === 'lost-listed') throw new TypeError('network');
    return new Response('{"turn":{}}', { status: 202 });
  }));
});
afterEach(() => vi.unstubAllGlobals());

const DRAFT = 'azito.transcript.draft.session-7';
const open = (turns: { commandId: string }[] = []) => renderHook((listed: { commandId: string }[]) => useSessionComposer(detail(listed), () => {}), { initialProps: turns });
/** The page is loaded again: what is in this browser's storage stays. */
const reload = async (view: ReturnType<typeof open>, turns: { commandId: string }[] = []) => {
  view.unmount();
  resetOutbox();
  const again = open(turns);
  await act(async () => {});
  return again;
};
const send = async (view: ReturnType<typeof open>, text: string) => {
  let answer: Submitted = null;
  await act(async () => { answer = await view.result.current.submit(text); });
  return answer;
};
/** Sends without waiting for the answer. */
const start = async (view: ReturnType<typeof open>, text: string) => { await act(async () => { void view.result.current.submit(text); }); };
const kept = () => outgoingOf(7).map((message) => [message.text, message.accepted]);
const ids = () => posted.map((message) => message.id);
const texts = () => posted.map((message) => message.text);
/** Another tab of the same conversation: the same storage, nothing in memory. */
const otherTab = async () => {
  resetOutbox();
  const view = open();
  await act(async () => {});
  return view;
};

describe('a message whose outcome is not known', () => {
  it('stays in the list under its ID, never in the input, and goes out again under it after a reload', async () => {
    next = 'lost';
    const view = open();
    expect(await send(view, 'deploy')).toBe('returned');
    expect(localStorage.getItem(DRAFT)).toBeNull();
    expect(kept()).toEqual([['deploy', false]]);
    next = 'ok';
    await reload(view);
    expect(ids()).toEqual([ids()[0], ids()[0]]);
    expect(accepted).toHaveLength(1);
    expect(kept()).toEqual([['deploy', true]]);
  });

  it('holds back what is written after it, and lets it go once it is known to have arrived', async () => {
    next = 'lost';
    const view = open();
    await send(view, 'deploy');
    next = 'ok';
    await send(view, 'then test');
    expect(texts()).toEqual(['deploy']);
    // Listed later: accepted after all.
    await act(async () => view.rerender([{ commandId: ids()[0] }]));
    await act(async () => {});
    expect(texts()).toEqual(['deploy', 'then test']);
    expect(ids()[1]).not.toBe(ids()[0]);
    expect(kept()).toEqual([['then test', true]]);
  });

  it('is sent again, or let go, when the person says so', async () => {
    next = 'lost';
    const view = open();
    await send(view, 'deploy');
    await send(view, 'then test');
    await act(async () => resend(7, ids()[0]));
    expect(ids()).toEqual([ids()[0], ids()[0]]);
    next = 'ok';
    await act(async () => discard(7, ids()[0]));
    expect(texts()).toEqual(['deploy', 'deploy', 'then test']);
    expect(localStorage.getItem(DRAFT)).toBeNull();
  });

  it('counts as sent when the hub lists it although its answer was lost', async () => {
    next = 'lost-listed';
    expect(await send(open(), 'deploy')).toBeNull();
    expect(kept()).toEqual([['deploy', true]]);
  });

  it('is not put back by a later refusal, which says nothing about the earlier sending', async () => {
    next = 'lost';
    const view = open();
    await send(view, 'deploy');
    next = 'refused';
    await reload(view);
    expect(localStorage.getItem(DRAFT)).toBeNull();
    expect(kept()).toEqual([['deploy', false]]);
    expect(outgoingOf(7)[0].error).toBe('errors.needs_resolution');
  });

  it('is not sent again by itself when it is old', async () => {
    localStorage.setItem('azito:chat-outbox:7:2020-01-01T00:00:00Z:a', JSON.stringify({ id: 'a', text: 'long ago', at: '2020-01-01T00:00:00Z', attempts: 1, postedAt: 1, accepted: false, error: null }));
    const view = open();
    await act(async () => {});
    expect(posted).toEqual([]);
    await act(async () => resend(7, 'a'));
    expect(ids()).toEqual(['a']);
    view.unmount();
  });
});

describe('a reload while sending', () => {
  it('sends again under the same IDs and in order, and puts nothing into the input', async () => {
    next = 'held';
    const view = open();
    await start(view, 'first');
    await start(view, 'second');
    next = 'ok';
    await reload(view);
    expect(texts()).toEqual(['first', 'first', 'second']);
    expect(ids()[1]).toBe(ids()[0]);
    expect(localStorage.getItem(DRAFT)).toBeNull();
    expect(accepted).toHaveLength(2);
  });

  it('keeps what was accepted out of what is given back when the rest is refused', async () => {
    next = 'held';
    const view = open();
    let answers: Promise<Submitted[]>;
    await act(async () => { answers = Promise.all([view.result.current.submit('A'), view.result.current.submit('B')]); });
    await act(async () => { next = 'refused'; release(202); });
    expect(await answers!).toMatchObject([null, { restore: ['B'] }]);
    expect(texts()).toEqual(['A', 'B']);
    expect(kept()).toEqual([['A', true]]);
  });
});

describe('two tabs', () => {
  it('share the list: the second sends it under the same ID and neither has it as a draft', async () => {
    next = 'held';
    await start(open(), 'A');
    const first = release;
    next = 'ok';
    await otherTab();
    expect(ids()).toEqual([ids()[0], ids()[0]]);
    await act(async () => first(202));
    expect(accepted).toHaveLength(1);
    expect(localStorage.getItem(DRAFT)).toBeNull();
  });

  it('does not give back a refused one that the other tab has sent too', async () => {
    next = 'held';
    await start(open(), 'A');
    const first = release;
    await otherTab();
    await act(async () => first(409));
    expect(localStorage.getItem(DRAFT)).toBeNull();
    await act(async () => release(202));
    expect(accepted).toHaveLength(1);
  });
});

describe('a refusal', () => {
  it('gives back the message and those behind it that were never sent, in order', async () => {
    next = 'held';
    const view = open();
    let answers: Promise<Submitted[]>;
    await act(async () => { answers = Promise.all([view.result.current.submit('first'), view.result.current.submit('second')]); });
    await act(async () => release(409));
    expect(await answers!).toMatchObject([{ restore: ['first', 'second'] }, 'returned']);
    expect(texts()).toEqual(['first']);
    expect(kept()).toEqual([]);
  });

  it('of one nobody waits for (written where the conversation was started) goes to the input with the reason', async () => {
    enqueue(7, 'first message', crypto.randomUUID());
    next = 'refused';
    const view = open();
    await act(async () => {});
    expect(localStorage.getItem(DRAFT)).toBe('first message');
    expect(view.result.current.refusal).toBe('errors.needs_resolution');
    expect(kept()).toEqual([]);
  });

  it('does not come from a request that did not reach the sessions API', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, options?: RequestInit) => (options?.method
      ? new Response('{"error":"forbidden"}', { status: 403 })
      : new Response(JSON.stringify(detail()), { status: 200 }))));
    await send(open(), 'deploy');
    expect(kept()).toEqual([['deploy', false]]);
  });
});

it('drops what an unreleased build kept, and leaves the input as it is', async () => {
  localStorage.setItem('azito:chat-pending:7', JSON.stringify({ id: 'a', text: 'A' }));
  localStorage.setItem(DRAFT, 'A');
  open();
  await act(async () => {});
  expect(localStorage.getItem('azito:chat-pending:7')).toBeNull();
  expect(localStorage.getItem(DRAFT)).toBe('A');
  expect(posted).toEqual([]);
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

describe('a resend that is refused because a named conversation is gone', () => {
  it('goes back to the input: the hub refuses it only after finding no record of the ID', async () => {
    const view = open();
    await act(async () => {});
    next = 'lost';
    await send(view, 'ask @W-9');
    expect(kept()).toEqual([['ask @W-9', false]]);
    next = 'gone';
    await act(async () => { resend(7, ids()[0]!); });
    expect(ids()).toEqual([ids()[0], ids()[0]]);
    expect(kept()).toEqual([]);
    expect(localStorage.getItem(DRAFT)).toBe('ask @W-9');
    expect(view.result.current.refusal).toBe('errors.reference_not_found');
  });
});

it('puts a message sent from outside the input back into it, with the reason, when it is refused', async () => {
  next = 'refused';
  const view = open();
  await act(async () => { await view.result.current.send('cancel everything'); });
  expect(localStorage.getItem(DRAFT)).toBe('cancel everything');
  expect(view.result.current.refusal).not.toBeNull();
});
