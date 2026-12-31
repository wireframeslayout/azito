// What a fire is on screen: how it stands, where a press of it leads, what can be done with it, and which are said as one.
import type { AutomationFireView, AutomationView } from '@azito/contract';

export type FireResult = 'done' | 'running' | 'waiting_approval' | 'queued' | 'skipped' | 'failed' | 'stopped' | 'cancelled';

export function resultOf({ state, outcome }: AutomationFireView): FireResult {
  switch (state) {
    case 'started': return 'running';
    case 'reserved': return 'queued';
    case 'ended': return outcome === 'stopped' ? 'stopped' : 'done';
    default: return state;
  }
}

export const isActive = ({ state }: AutomationFireView): boolean => state === 'waiting_approval' || state === 'reserved' || state === 'started';

/** `action`: the detail of what waits for a person. `thread`: the subthread of the fire. Null: there is nowhere to go. */
export function destinationOfFire({ state, childThreadId, childThread }: AutomationFireView): 'action' | 'thread' | null {
  if (state === 'waiting_approval') return 'action';
  return childThreadId !== null && childThread !== 'gone' ? 'thread' : null;
}

export type FireOperation = 'cancel' | 'stop' | 'rerun';

export function operationOf(fire: AutomationFireView, target: AutomationView['target']['kind']): FireOperation | null {
  if (fire.state === 'started') return 'stop';
  if (isActive(fire)) return 'cancel';
  return fire.issue && target === 'issues' ? 'rerun' : null;
}

export type FireRowModel =
  | { kind: 'fire'; key: string; gone: boolean; fire: AutomationFireView; grouped: boolean }
  | { kind: 'skipped'; key: string; gone: boolean; count: number; /** More of them may be among the fires not read yet. */ more: boolean; open: boolean; fires: AutomationFireView[] };

const fireRow = (fire: AutomationFireView, grouped: boolean): FireRowModel => ({ kind: 'fire', key: `f:${fire.id}`, gone: false, fire, grouped });

/**
 * The rows of the list, newest first: two or more skipped fires in a row are one, which `open` shows one by one.
 * `keys` remembers the group of each fire, so that a group keeps its key as it grows at either end.
 */
export function fireRows(fires: readonly AutomationFireView[], open: ReadonlySet<string>, hasMore: boolean, keys: Map<number, string>): FireRowModel[] {
  const rows: FireRowModel[] = [];
  for (let start = 0, end = 0; start < fires.length; start = end) {
    end = start + 1;
    if (fires[start].state === 'skipped') while (fires[end]?.state === 'skipped') end += 1;
    const run = fires.slice(start, end);
    if (run.length < 2) {
      rows.push(fireRow(run[0], false));
      continue;
    }
    const key = run.map((fire) => keys.get(fire.id)).find((known) => known !== undefined) ?? `s:${run[run.length - 1].id}`;
    for (const fire of run) keys.set(fire.id, key);
    const shown = open.has(key);
    rows.push({ kind: 'skipped', key, gone: false, count: run.length, more: hasMore && end === fires.length, open: shown, fires: run });
    if (shown) rows.push(...run.map((fire) => fireRow(fire, true)));
  }
  return rows;
}
