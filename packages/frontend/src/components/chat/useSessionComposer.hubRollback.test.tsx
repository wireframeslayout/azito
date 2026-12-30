// @vitest-environment jsdom
// The hub is rolled back under a conversation: what was not sent goes back to the input and is kept nowhere to be sent later.
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HUB_VERSION_HEADER } from '@azito/shared';
import type { SessionDetail } from './sessionTypes';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});
vi.mock('../../hooks/useServerPath', () => ({ useServerPath: () => null }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => vi.fn() }));

const detail = { session: { id: 7, serverName: 'local', cwd: '/p' }, turns: [], conversations: [] } as unknown as SessionDetail;
let rolledBack: boolean;
let posted: string[];
/** A POST the hub has not answered yet. */
let held: ((response: Response) => void) | null;
let hold: boolean;
let held_locks: number;

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: rolledBack ? {} : { [HUB_VERSION_HEADER]: 'v0.15.0-rc.1' },
});

/** `navigator.locks` shared by the tabs: one holder of a name at a time. */
function fakeLocks() {
  let tail: Promise<unknown> = Promise.resolve();
  return { request: (_name: string, work: () => Promise<unknown>) => {
    const run = tail.then(async () => { held_locks += 1; try { await work(); } finally { held_locks -= 1; } });
    tail = run;
    return run;
  } };
}

beforeEach(() => {
  localStorage.clear();
  rolledBack = false;
  posted = [];
  held = null;
  hold = false;
  held_locks = 0;
  vi.stubGlobal('navigator', { locks: fakeLocks() });
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    if (url === '/api/health') return answer({ version: rolledBack ? 'v0.14.0-rc.6' : 'v0.15.0-rc.1' });
    if (options?.method !== 'POST') return answer(detail);
    posted.push((JSON.parse(options.body as string) as { text: string }).text);
    if (hold) return new Promise<Response>((resolve) => { held = resolve; });
    return answer({ turn: {} }, 202);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/** A page of its own: its modules, and the storage all tabs share. */
async function tab() {
  vi.resetModules();
  const [{ useSessionComposer }, outbox, hub, client, drafts, { useReturnUnsentMessages }] = await Promise.all([
    import('./useSessionComposer'), import('../../lib/chatOutbox'), import('../../api/hubVersion'), import('../../api/client'),
    import('../transcript/composerDraftStore'), import('./useReturnUnsentMessages'),
  ]);
  // The first answer of the page sets its version.
  await client.api('/sessions');
  const view = renderHook(() => { useReturnUnsentMessages(); return useSessionComposer(detail, () => {}); });
  await act(async () => {});
  return {
    ...outbox, ...hub, view,
    draft: () => drafts.getDraft('session-7').text,
    /** The page finds out, by reading. */
    notice: async () => { await act(async () => { void client.api('/tasks'); }); await act(async () => {}); },
  };
}

const stored = () => Object.keys(localStorage).filter((key) => key.startsWith('azito:chat-outbox:'))
  .map((key) => (JSON.parse(localStorage.getItem(key)!) as { text: string; attempts: number }))
  .map(({ text, attempts }) => [text, attempts]);
const turn = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 10)));

describe('a message sent after the hub was rolled back', () => {
  it('is refused before it is written down, and nothing holds the turn to send', async () => {
    const page = await tab();
    rolledBack = true;
    await page.notice();
    let outcome: unknown;
    await act(async () => { outcome = await page.view.result.current.submit('deploy'); });
    expect(outcome).toMatchObject({ restore: ['deploy'] });
    expect(stored()).toEqual([]);
    expect(posted).toEqual([]);
    expect(held_locks).toBe(0);
  });

  it('written down just before it was known: taken off the list and given back, unsent', async () => {
    const page = await tab();
    rolledBack = true;
    // Kept, waiting for its turn, when the page finds out.
    act(() => { expect(page.enqueue(7, 'deploy', crypto.randomUUID())).toBe(true); });
    await page.notice();
    expect(stored()).toEqual([]);
    expect(page.draft()).toBe('deploy');
    expect(posted).toEqual([]);
  });
});

describe('a message already on its way when the hub was rolled back', () => {
  it('stays, by the usual rule; those behind it go back, and the turn is given up', async () => {
    const page = await tab();
    hold = true;
    await act(async () => { void page.view.result.current.submit('first'); });
    let second: unknown;
    await act(async () => { void page.view.result.current.submit('second').then((outcome) => { second = outcome; }); });
    rolledBack = true;
    await page.notice();
    expect(stored()).toEqual([['first', 1]]);
    // Its answer comes from the older hub: whether it arrived is not known, and no read is waited on.
    await act(async () => { held!(answer({ turn: {} }, 202)); });
    await turn();
    expect(stored()).toEqual([['first', 1]]);
    // The input that waits for it puts it back.
    expect(second).toMatchObject({ restore: ['second'] });
    expect(posted).toEqual(['first']);
    expect(held_locks).toBe(0);
  });

  it('lets go of the turn when the look for it is what meets the older hub', async () => {
    const page = await tab();
    hold = true;
    await act(async () => { void page.view.result.current.submit('first'); });
    rolledBack = true;
    // The answer is lost on the way: the page reads the conversation to see whether it arrived.
    await act(async () => { held!(answer({ error: 'bad gateway' }, 502)); });
    await turn();
    expect(page.isHubRolledBack()).toBe(true);
    expect(held_locks).toBe(0);
    expect(stored()).toEqual([['first', 1]]);
  });
});

describe('two tabs of one conversation', () => {
  it('neither holds the other back, and what was never sent is left for no later page', async () => {
    const a = await tab();
    const b = await tab();
    rolledBack = true;
    await a.notice();
    await act(async () => { await a.view.result.current.submit('from a'); });
    await b.notice();
    await act(async () => { await b.view.result.current.submit('from b'); });
    expect(stored()).toEqual([]);
    expect(posted).toEqual([]);
    expect(held_locks).toBe(0);
  });

  it('the one that finds out empties what the other was waiting to send', async () => {
    const a = await tab();
    const b = await tab();
    hold = true;
    await act(async () => { void a.view.result.current.submit('from a'); });
    await act(async () => { void b.view.result.current.submit('from b'); });
    rolledBack = true;
    await a.notice();
    expect(stored()).toEqual([['from a', 1]]);
    expect(a.draft()).toBe('from b');
    await act(async () => { held!(answer({ turn: {} }, 202)); });
    await turn();
    expect(held_locks).toBe(0);
    expect(posted).toEqual(['from a']);
  });
});
