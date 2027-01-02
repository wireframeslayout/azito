// The fires of an automation, newest first: a page at first, older ones when asked for, and what may have changed read again.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AutomationFireView } from '@azito/contract';
import { callApiWithStatus } from '../../../api/contractClient';
import { withRequestTimeout } from '../../../lib/requestTimeout';
import { refusalOf, type SessionRefusal } from '../../chat/sessionErrors';
import { isActive } from './fireModel';

export const PAGE = 50;
/** The most a page may hold. */
const MAX_PAGE = 100;
/** A read again goes back this many pages at most: an older fire that has not ended is read by itself. */
export const MAX_REREAD_PAGES = 3;

export interface FireList {
  fires: AutomationFireView[];
  /** Null: there are no older ones. */
  nextBefore: number | null;
  /** The folders of fires that are over that are still there. */
  worktreesLeft: number;
}

class Refused extends Error {
  constructor(readonly refusal: SessionRefusal) { super(refusal.error); }
}

async function readPage(automationId: number, limit: number, before: number | null): Promise<FireList> {
  const { status, body } = await withRequestTimeout((signal) => callApiWithStatus('GET /api/automations/:id/fires', {
    params: { id: String(automationId) },
    query: { limit: String(limit), ...(before !== null && { before: String(before) }) },
  }, { signal }));
  if (status !== 200 || !('fires' in body)) throw new Refused(refusalOf(body) ?? { error: `HTTP ${status}` });
  return body;
}

/** One fire as it is now: the page that ends with it. */
export async function readFire(automationId: number, fireId: number): Promise<AutomationFireView | null> {
  const { fires } = await readPage(automationId, 1, fireId + 1);
  return fires[0]?.id === fireId ? fires[0] : null;
}

/** Those named, as they are now, as few pages as hold them: ids near each other are read at once. */
async function readFires(automationId: number, ids: readonly number[]): Promise<AutomationFireView[]> {
  let left = [...new Set(ids)].sort((a, b) => b - a);
  const found: AutomationFireView[] = [];
  while (left.length > 0) {
    const { fires } = await readPage(automationId, left.length === 1 ? 1 : MAX_PAGE, left[0] + 1);
    const wanted = new Set(left);
    found.push(...fires.filter((fire) => wanted.has(fire.id)));
    // One that is not in the page it would be in is gone.
    const reached = fires[fires.length - 1]?.id ?? 0;
    left = left.filter((id) => id < reached);
  }
  return found;
}

const newestFirst = (fires: Iterable<AutomationFireView>): AutomationFireView[] => [...fires].sort((a, b) => b.id - a.id);

/**
 * The newest pages, reaching back to what is held that has not ended, and what is older of that and of `changed`. Numbers
 * run without a gap within an automation.
 */
async function readNewest(
  automationId: number, held: FireList | null, changed: readonly number[],
): Promise<{ pages: FireList; singles: AutomationFireView[] }> {
  const waited = held?.fires.filter(isActive) ?? [];
  const oldestWaited = waited.length > 0 ? waited[waited.length - 1].id : null;
  const newest = held?.fires[0]?.number ?? null;
  const fires: AutomationFireView[] = [];
  let before: number | null = null;
  let worktreesLeft = 0;
  for (let read = 0; read < MAX_REREAD_PAGES; read += 1) {
    const page: FireList = await readPage(automationId, PAGE, before);
    fires.push(...page.fires);
    before = page.nextBefore;
    // As the newest read of it says.
    if (read === 0) worktreesLeft = page.worktreesLeft;
    const last = page.fires[page.fires.length - 1];
    const joined = newest === null || (last !== undefined && last.number <= newest + 1);
    const reached = oldestWaited === null || (last !== undefined && last.id <= oldestWaited);
    if (before === null || (joined && reached)) break;
  }
  const lowest = fires[fires.length - 1]?.id ?? Infinity;
  const older = [...waited.map((fire) => fire.id), ...changed].filter((id) => id < lowest);
  return { pages: { fires, nextBefore: before, worktreesLeft }, singles: await readFires(automationId, older) };
}

/** What was just read over what is held. Where the two no longer meet, what was held is let go, to be read again by asking for more. */
export function mergeNewest(held: FireList | null, { pages, singles }: { pages: FireList; singles: AutomationFireView[] }): FireList {
  const lowest = pages.fires[pages.fires.length - 1];
  const meets = held !== null && held.fires.length > 0 && lowest !== undefined && lowest.number <= held.fires[0].number + 1;
  if (!meets) return pages;
  const byId = new Map([...held.fires, ...pages.fires, ...singles].map((fire) => [fire.id, fire]));
  // The end of the list is that of whichever reaches further back.
  const further = held.fires[held.fires.length - 1].id < lowest.id;
  return { fires: newestFirst(byId.values()), nextBefore: further ? held.nextBefore : pages.nextBefore, worktreesLeft: pages.worktreesLeft };
}

export function useAutomationFires(automationId: number) {
  const [list, setList] = useState<FireList | null>(null);
  const [error, setError] = useState<SessionRefusal | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<SessionRefusal | null>(null);
  const held = useRef(list);
  held.current = list;
  const reading = useRef<{ again: boolean } | null>(null);
  const reads = useRef(0);
  /** The fires whose subthread changed since they were read. */
  const changed = useRef(new Set<number>());
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const refusalIn = (err: unknown): SessionRefusal => (err instanceof Refused ? err.refusal : { error: err instanceof Error ? err.message : String(err) });

  // One read at a time, and one more after it for what was asked for meanwhile.
  const refresh = useCallback(function start(): number {
    if (reading.current) {
      reading.current.again = true;
      return reads.current + 1;
    }
    const current = { again: false };
    reading.current = current;
    const mine = ++reads.current;
    const asked = [...changed.current];
    changed.current.clear();
    void readNewest(automationId, held.current, asked).then(
      (read) => {
        if (!alive.current) return;
        setList((now) => mergeNewest(now, read));
        setError(null);
      },
      (err: unknown) => {
        // To be asked again by the next read.
        for (const id of asked) changed.current.add(id);
        if (alive.current) setError(refusalIn(err));
      },
    ).finally(() => {
      reading.current = null;
      if (current.again && alive.current) start();
    });
    return mine;
  }, [automationId]);
  useEffect(() => { refresh(); }, [refresh]);

  const loadMore = async () => {
    const before = held.current?.nextBefore;
    if (before == null || loadingMore) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await readPage(automationId, PAGE, before);
      // Only while the list still ends where this goes on from.
      if (alive.current) setList((now) => (now?.nextBefore === before ? { ...page, fires: [...now.fires, ...page.fires] } : now));
    } catch (err) {
      if (alive.current) setMoreError(refusalIn(err));
    } finally {
      if (alive.current) setLoadingMore(false);
    }
  };

  /** Says that a fire is to be read again by the next read, also one that has ended long ago. */
  const touch = (fireId: number) => { changed.current.add(fireId); };

  return { list, error, refresh, touch, loadMore, loadingMore, moreError };
}
