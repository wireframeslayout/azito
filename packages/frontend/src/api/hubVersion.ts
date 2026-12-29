// The screen is the one of the hub's version it was loaded from. An answer from an OLDER hub (rolled back) may lack fields this
// screen draws, so its body is never handed on; a newer or unknown one is only said. The version is a header of every answer.

import i18n from 'i18next';
import { compareVersions, HUB_VERSION_HEADER } from '@azito/shared';

export type HubChange = 'none' | 'newer' | 'rolled_back';

export interface HubVersionState {
  change: HubChange;
  /** The dialog of a rollback; its band stays when this is closed. */
  dialogOpen: boolean;
  /** The screen is following an in-app update, which loads the page again by itself. */
  updating: boolean;
}

/** A save or send that the screen cannot go on with, because the hub was rolled back. */
export class HubRolledBackError extends Error {
  constructor() {
    super(i18n.t('common:hubVersion.refused'));
    this.name = 'HubRolledBackError';
  }
}

/** What an in-app update is followed by: its answers must arrive from whichever version is running. */
const UNJUDGED_PATHS = new Set(['/health', '/system/update/progress']);
/** Posted by the screen itself, on a timer or on a reconnect: not something the person pressed. */
const BACKGROUND_POSTS = new Set(['/ws-ticket', '/browser/keepalive']);

let state: HubVersionState = { change: 'none', dialogOpen: false, updating: false };
/** The version of the first answer: the one this screen belongs to. */
let baseline: string | null = null;
let confirming: Promise<{ header: string | null; version: string }> | null = null;
const listeners = new Set<() => void>();

function set(next: Partial<HubVersionState>): void {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

export function subscribeHubVersion(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const getHubVersionState = (): HubVersionState => state;
export const closeHubVersionDialog = (): void => set({ dialogOpen: false });
export const setHubUpdating = (updating: boolean): void => { if (updating !== state.updating) set({ updating }); };

function changeTo(observed: string | null, from: string): HubChange {
  if (observed === from) return 'none';
  // Only versions from before the header existed send none.
  if (observed === null) return 'rolled_back';
  try {
    const order = compareVersions(observed, from);
    return order < 0 ? 'rolled_back' : order > 0 ? 'newer' : 'none';
  } catch {
    // Not comparable (a source checkout's `dev`): the hub changed, and nothing says it went back.
    return 'newer';
  }
}

/** `GET /api/health`, past every copy on the way. Given by the client, which does the fetching. */
type ReadHealth = () => Promise<Response>;

async function askHealth(readHealth: ReadHealth): Promise<{ header: string | null; version: string }> {
  const res = await readHealth();
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const { version } = (await res.json()) as { version: string };
  return { header: res.headers.get(HUB_VERSION_HEADER), version };
}

/** One answer may be a stale copy on the way (a proxy, a service worker): the hub itself is asked before it counts. */
async function isRolledBack(from: string, readHealth: ReadHealth): Promise<boolean> {
  confirming ??= askHealth(readHealth).finally(() => { confirming = null; });
  const health = await confirming;
  // No header on either, yet the version this screen is of: something on the way drops the header.
  return changeTo(health.header, from) === 'rolled_back' && (health.header !== null || health.version !== from || from === 'dev');
}

/**
 * What a request gets once the hub is known to be rolled back. A read stays pending (the view keeps what it has); a save or
 * send is refused at once, and the notice is shown again.
 */
function withhold(method: string, path: string): Promise<never> {
  if (method === 'GET' || method === 'HEAD' || BACKGROUND_POSTS.has(path)) return new Promise<never>(() => {});
  set({ dialogOpen: true });
  return Promise.reject(new HubRolledBackError());
}

const isUnjudged = (path: string): boolean => UNJUDGED_PATHS.has(path.split('?')[0]);

/** Before a request is sent: nothing more goes to a hub that is known to be rolled back. */
export function heldBeforeSending(method: string, path: string): Promise<never> | null {
  return state.change === 'rolled_back' && !isUnjudged(path) ? withhold(method, path) : null;
}

/** Before the body of an answer is handed on. A failed answer is not judged: a proxy's 502 has no version either. */
export async function assertSameHub(method: string, path: string, res: Response, readHealth: ReadHealth): Promise<void> {
  if (!res.ok || isUnjudged(path)) return;
  const observed = res.headers?.get(HUB_VERSION_HEADER) ?? null;
  if (baseline === null) {
    baseline = observed;
    return;
  }
  if (state.change !== 'rolled_back') {
    const change = changeTo(observed, baseline);
    if (change === 'none') return;
    if (change === 'newer') {
      if (state.change !== 'newer') set({ change });
      return;
    }
    if (!(await isRolledBack(baseline, readHealth))) return;
    set({ change, dialogOpen: true });
  }
  return withhold(method, path);
}
