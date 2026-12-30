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
  /** False: not a byte of the request left the browser. True: it did, and what came of it is not known. */
  constructor(readonly sent: boolean) {
    super(i18n.t('common:hubVersion.refused'));
    this.name = 'HubRolledBackError';
  }
}

/** `GET /api/health`, past every copy on the way. Given by the client, which does the fetching. */
type ReadHealth = () => Promise<Response>;

/** While rolled back, the hub is asked this often whether it is back. */
export const RECHECK_MS = 30_000;
/** What an in-app update is followed by: its answers must arrive from whichever version is running. */
const UNJUDGED_PATHS = new Set(['/health', '/system/update/progress']);
/** Posted by the screen itself, on a timer or on a reconnect: not something the person pressed. */
const BACKGROUND_POSTS = new Set(['/ws-ticket', '/browser/keepalive']);

let state: HubVersionState = { change: 'none', dialogOpen: false, updating: false };
/** The version of the first answer: the one this screen belongs to. */
let baseline: string | null = null;
let asking: Promise<HubChange> | null = null;
let recheckTimer: ReturnType<typeof setInterval> | null = null;
let healthReader: ReadHealth;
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
export const isHubRolledBack = (): boolean => state.change === 'rolled_back';
export const closeHubVersionDialog = (): void => set({ dialogOpen: false });
export const setHubUpdating = (updating: boolean): void => { if (updating !== state.updating) set({ updating }); };

function changeTo(observed: string, from: string): HubChange {
  if (observed === from) return 'none';
  try {
    const order = compareVersions(observed, from);
    return order < 0 ? 'rolled_back' : order > 0 ? 'newer' : 'none';
  } catch {
    // Not comparable (a source checkout's `dev`): the hub changed, and nothing says it went back.
    return 'newer';
  }
}

/**
 * What the hub itself says it is, against the version of this screen. A hub from before the header says it in the body only;
 * the same version there means that something on the way dropped the header.
 */
function askHub(): Promise<HubChange> {
  asking ??= (async () => {
    const res = await healthReader();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { version } = (await res.json()) as { version: string };
    return changeTo(res.headers.get(HUB_VERSION_HEADER) ?? version, baseline!);
  })().finally(() => { asking = null; });
  return asking;
}

async function recheck(): Promise<void> {
  // A hub that cannot be asked leaves things as they are.
  const change = await askHub().catch(() => null);
  if (change === null || change === 'rolled_back' || !isHubRolledBack()) return;
  clearInterval(recheckTimer!);
  set({ change, dialogOpen: false });
}

function enterRolledBack(): void {
  if (isHubRolledBack()) return;
  // Only for a screen that shows the notice: signed out, nobody waits for the hub.
  recheckTimer = setInterval(() => { if (listeners.size > 0) void recheck(); }, RECHECK_MS);
  set({ change: 'rolled_back', dialogOpen: true });
}

/** Whether a request is not to be sent as things are. */
export const isHeld = (path: string): boolean => isHubRolledBack() && !UNJUDGED_PATHS.has(path.split('?')[0]);

/** Resolves once the hub is not rolled back (any more). `signal` gives the wait up. */
export function whenHubRecovered(signal?: AbortSignal | null): Promise<void> {
  if (!isHubRolledBack()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const done = (end: () => void) => { unsubscribe(); signal?.removeEventListener('abort', abort); end(); };
    const abort = () => done(() => reject(signal!.reason));
    const unsubscribe = subscribeHubVersion(() => { if (!isHubRolledBack()) done(resolve); });
    signal?.addEventListener('abort', abort);
    if (signal?.aborted) abort();
  });
}

/** `work`, or `instead` as soon as the hub is rolled back: for a read that something else waits on. */
export function unlessRolledBack<T, U>(work: () => Promise<T>, instead: U): Promise<T | U> {
  if (isHubRolledBack()) return Promise.resolve(instead);
  let unsubscribe = () => {};
  const rolledBack = new Promise<U>((resolve) => { unsubscribe = subscribeHubVersion(() => { if (isHubRolledBack()) resolve(instead); }); });
  return Promise.race([work(), rolledBack]).finally(() => unsubscribe());
}

function refusal(path: string, sent: boolean): HubRolledBackError {
  if (!BACKGROUND_POSTS.has(path)) set({ dialogOpen: true });
  return new HubRolledBackError(sent);
}

/**
 * For a save or send that has not left yet: the hub is asked first whether it is back. Rejects, with the notice shown
 * again, when it is not.
 */
export async function passWrite(path: string): Promise<void> {
  if (!isHubRolledBack()) return;
  if (!BACKGROUND_POSTS.has(path)) await recheck();
  if (isHubRolledBack()) throw refusal(path, false);
}

/** For a save or send whose answer came from a rolled-back hub. */
export const refusedAfterSending = (path: string): HubRolledBackError => refusal(path, true);

/**
 * Whether the body of an answer must not be handed on. A failed answer is not judged: a proxy's 502 has no version either.
 * One answer may be a stale copy on the way (a proxy, a service worker): the hub itself is asked before it counts.
 */
export async function isFromRolledBackHub(path: string, res: Response, readHealth: ReadHealth): Promise<boolean> {
  if (!res.ok || UNJUDGED_PATHS.has(path.split('?')[0])) return false;
  healthReader = readHealth;
  const observed = res.headers?.get(HUB_VERSION_HEADER) ?? null;
  if (baseline === null) {
    baseline = observed;
    return false;
  }
  if (isHubRolledBack()) return true;
  // Only versions from before the header existed send none.
  let change = observed === null ? 'rolled_back' : changeTo(observed, baseline);
  if (change === 'rolled_back') change = await askHub();
  if (change === 'rolled_back') {
    enterRolledBack();
    return true;
  }
  if (change === 'newer') {
    if (state.change !== 'newer') set({ change });
  } else if (observed === baseline && state.change === 'newer') {
    set({ change: 'none' });
  }
  return false;
}
