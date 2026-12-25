import { type MuxRef, type MuxDriverKind, type MuxPaneIndex, formatMuxRef, hasPaneNumber, muxPaneIndex, formatWindowId, isMisaoWindowId, muxRefFromTmuxTarget, parseMuxRef, stripPaneSuffix, tmuxTargetFromMuxRef } from '@azito/shared';
import { sessionKindOf } from './sessionKind';
import type { Session, TmuxWindow } from '../pages/workspace/types';

export type TerminalRef =
  | { kind: 'windowId'; serverName: string; windowId: number; pane: number }
  | { kind: 'ref'; serverName: string; ref: string; pane: number };

export type ConnectPaneFn = (refOrServerName: TerminalRef | string, targetOrProjectId?: string | number, projectId?: number) => void;

export interface LegacyTerminalTabId {
  kind: 'legacy';
  serverName: string;
  target: string;
  /** The `.N` of the id: tmux's own pane number (misao: the ordinal, the same thing). Null when the id names none. */
  paneNumber: MuxPaneIndex | null;
}

export type ParsedTerminalTabId = TerminalRef | LegacyTerminalTabId;

export function terminalTabId(r: TerminalRef): string {
  if (r.kind === 'windowId') {
    return `terminal:${r.serverName}::w${r.windowId}.${r.pane}`;
  }
  return `terminal:${r.serverName}::ref:${encodeURIComponent(r.ref)}.${r.pane}`;
}

export function parseTerminalTabId(id: string): ParsedTerminalTabId | null {
  if (!id.startsWith('terminal:')) return null;
  const rest = id.slice('terminal:'.length);

  const dcIdx = rest.indexOf('::');
  if (dcIdx >= 0) {
    const serverName = rest.slice(0, dcIdx);
    const after = rest.slice(dcIdx + 2);

    const wMatch = after.match(/^w(\d+)\.(\d+)$/);
    if (wMatch) {
      return { kind: 'windowId', serverName, windowId: parseInt(wMatch[1], 10), pane: parseInt(wMatch[2], 10) };
    }

    const refMatch = after.match(/^ref:(.+)\.(\d+)$/);
    if (refMatch) {
      return { kind: 'ref', serverName, ref: decodeURIComponent(refMatch[1]), pane: parseInt(refMatch[2], 10) };
    }

    return null;
  }

  const slashIdx = rest.indexOf('/');
  if (slashIdx < 0) return null;
  const serverName = rest.slice(0, slashIdx);
  const target = rest.slice(slashIdx + 1);
  const { windowPart, paneNumber } = splitPaneSuffix(target);
  return { kind: 'legacy', serverName, target: windowPart, paneNumber };
}

export function terminalRefFromWindow(
  serverName: string,
  windowId: number | null,
  ref: string,
  pane: number,
): TerminalRef {
  if (windowId !== null) {
    return { kind: 'windowId', serverName, windowId, pane };
  }
  return { kind: 'ref', serverName, ref, pane };
}

/** What a target-string open knows about its server: the sessions the server reported and its mux kind. */
export interface TerminalTargetContext {
  sessions?: Session[];
  /** undefined until the server list has reported this server. */
  muxKind?: MuxDriverKind;
}

export type TargetResolution =
  | { status: 'ready'; ref: TerminalRef }
  /** Not decidable yet: the server's mux kind or (for a non-tmux server) its sessions have not arrived. */
  | { status: 'wait' }
  /** The server's sessions are loaded and the target names no window on a non-tmux server. */
  | { status: 'unresolved' };

export function splitPaneSuffix(target: string): { windowPart: string; paneNumber: MuxPaneIndex | null } {
  const dotIdx = target.lastIndexOf('.');
  if (dotIdx >= 0 && /^\d+$/.test(target.slice(dotIdx + 1))) {
    return { windowPart: target.slice(0, dotIdx), paneNumber: muxPaneIndex(parseInt(target.slice(dotIdx + 1), 10)) };
  }
  return { windowPart: target, paneNumber: null };
}

/**
 * Resolve a `<session>:<window>[.<pane>]` target to a TerminalRef. The server-reported windowId / ref in `sessions`
 * always wins. A tmux-kind ref is synthesised from the target only for a tmux server: on any other mux kind it would
 * name a window that does not exist, so the result waits for sessions (or is unresolved once they are loaded).
 */
export function resolveTerminalRefFromTarget(serverName: string, target: string, ctx: TerminalTargetContext = {}): TargetResolution {
  // A target string carries tmux's own pane number, which only the listing can turn into the ordinal a ref holds.
  const { windowPart, paneNumber } = splitPaneSuffix(target);
  // A tmux server keeps its first-match naming; any other mux must name one window, or the server decides.
  const found = ctx.sessions ? findSessionWindowByTarget(ctx.sessions, windowPart, ctx.muxKind !== 'tmux', ctx.muxKind) : null;
  if (found === 'ambiguous') return { status: 'unresolved' };
  const win = found;
  if (win) {
    const pane = ordinalOfNumber(win, paneNumber);
    return {
      status: 'ready',
      ref: win.windowId !== null
        ? { kind: 'windowId', serverName, windowId: win.windowId, pane }
        : { kind: 'ref', serverName, ref: win.ref, pane },
    };
  }
  if (ctx.muxKind === 'tmux') {
    // Not listed (yet): a number cannot be turned into an ordinal, so wait; the server resolves the target if it never is.
    if (paneNumber !== null) return { status: 'wait' };
    let muxRef: MuxRef;
    try {
      muxRef = muxRefFromTmuxTarget(windowPart);
    } catch {
      muxRef = { kind: 'tmux', workspace: '', window: windowPart };
    }
    return { status: 'ready', ref: { kind: 'ref', serverName, ref: formatMuxRef(muxRef), pane: 1 } };
  }
  if (ctx.muxKind === undefined || !ctx.sessions) return { status: 'wait' };
  return { status: 'unresolved' };
}

/**
 * The ordinal of the pane a target's number names (1 without a number). A number no listed pane has is kept as the
 * ordinal (at least 1): a tab saved before numbers and ordinals were told apart means its ordinal by it.
 */
function ordinalOfNumber(win: TmuxWindow, paneNumber: MuxPaneIndex | null): number {
  if (paneNumber === null) return 1;
  return win.panes.find((p) => hasPaneNumber(p, paneNumber))?.ordinal ?? Math.max(Number(`${paneNumber}`), 1);
}

export function terminalRefFromTarget(serverName: string, target: string, ctx: TerminalTargetContext = {}): TerminalRef | null {
  const r = resolveTerminalRefFromTarget(serverName, target, ctx);
  return r.status === 'ready' ? r.ref : null;
}

/**
 * The session window a `<session>:<window id | index | name>` target (no pane suffix) names, as reported by the server.
 * An id or index matches exactly; a name must match one window when `strictNames` ('ambiguous' otherwise), so a
 * duplicated name never connects to an arbitrary one of them.
 *
 * A server can list a tmux and a misao session of the same name. A misao window id names its window in any session;
 * an index or a name is read in the sessions of `kind` only (the mux a bare target means: the server's default),
 * so it never lands on the other mux's window of the same index or name. Without `kind` every session is searched.
 */
function findSessionWindowByTarget(sessions: Session[], windowPart: string, strictNames = false, kind?: MuxDriverKind): TmuxWindow | 'ambiguous' | null {
  const colonIdx = windowPart.indexOf(':');
  if (colonIdx < 0) return null;
  const sessionName = windowPart.slice(0, colonIdx);
  const winSpec = windowPart.slice(colonIdx + 1);
  for (const sess of sessions) {
    if (sess.name !== sessionName) continue;
    const ofKind = kind === undefined || sessionKindOf(sess) === kind;
    const byId = sess.windows.find((w) => refWindowId(w.ref) === winSpec);
    if (byId && (ofKind || isMisaoWindowId(winSpec))) return byId;
    if (!ofKind) continue;
    const byIndex = sess.windows.find((w) => String(w.index) === winSpec);
    if (byIndex) return byIndex;
    const byName = sess.windows.filter((w) => w.name === winSpec);
    if (byName.length === 1 || (byName.length > 1 && !strictNames)) return byName[0];
    if (byName.length > 1) return 'ambiguous';
  }
  return null;
}

function refWindowId(ref: string): string | null {
  try {
    return parseMuxRef(ref).window;
  } catch {
    return null;
  }
}

/** The ref the server reported for the window a `<session>:<window>[.<pane>]` target names. */
export function findSessionWindowRef(sessions: Session[], target: string): string | null {
  const found = findSessionWindowByTarget(sessions, stripPaneSuffix(target));
  return found === null || found === 'ambiguous' ? null : found.ref;
}

/**
 * Identity of the terminal connection a view opens. XTermView keys its connect effect on this, so a change of the ref
 * the connection is built from (a tmux-kind ref used before sessions arrived turning into a windowId) reconnects
 * even when `target` is unchanged.
 */
export function terminalConnectionKey(serverName: string, target: string, ref: TerminalRef | undefined): string {
  return `${serverName}|${target}|${ref ? terminalTabId(ref) : ''}`;
}

/** WS params for a target-only connection: the window part and the pane are sent apart, so `ws:win.2` is pane 2. */
export function legacyTargetWsParams(serverName: string, target: string, cols: number, rows: number): Record<string, string> {
  const { windowPart, paneNumber } = splitPaneSuffix(target);
  // Without a listing the number cannot be turned into an ordinal. A tmux attach shows the window and reads no pane, and on
  // misao the two are the same, so it goes as `pane`.
  return { server: serverName, target: windowPart, pane: paneNumber === null ? '1' : `${paneNumber}`, cols: String(cols), rows: String(rows) };
}

export function terminalWsParams(r: TerminalRef, cols: number, rows: number): Record<string, string> {
  if (r.kind === 'windowId') {
    return {
      server: r.serverName,
      windowId: String(r.windowId),
      pane: String(r.pane),
      cols: String(cols),
      rows: String(rows),
    };
  }
  return {
    server: r.serverName,
    ref: r.ref,
    pane: String(r.pane),
    cols: String(cols),
    rows: String(rows),
  };
}

export function windowApiPath(r: TerminalRef, action?: string): string {
  if (r.kind === 'windowId') {
    return action ? `/windows/${r.windowId}/${action}` : `/windows/${r.windowId}`;
  }
  return action
    ? `/servers/${r.serverName}/mux/windows/${encodeURIComponent(r.ref)}/${action}`
    : `/servers/${r.serverName}/mux/windows/${encodeURIComponent(r.ref)}`;
}

/** The request that kills the window of a ref: registered windows (windowId form) use DELETE, unregistered ones the mux POST route. */
export function windowKillRequest(r: TerminalRef): { path: string; method: 'DELETE' | 'POST' } {
  return { path: windowApiPath(r, 'kill'), method: r.kind === 'windowId' ? 'DELETE' : 'POST' };
}

export function paneApiPath(r: TerminalRef, action?: string): string {
  if (r.kind === 'windowId') {
    return action
      ? `/windows/${r.windowId}/panes/${r.pane}/${action}`
      : `/windows/${r.windowId}/panes/${r.pane}`;
  }
  return action
    ? `/servers/${r.serverName}/mux/windows/${encodeURIComponent(r.ref)}/panes/${r.pane}/${action}`
    : `/servers/${r.serverName}/mux/windows/${encodeURIComponent(r.ref)}/panes/${r.pane}`;
}

/** The request that deletes a pane. With a `handle` the server deletes exactly that pane (a repeat is a no-op) instead of re-resolving the ordinal. */
export function paneDeletePath(r: TerminalRef, handle?: string): string {
  const path = paneApiPath(r);
  return handle ? `${path}?handle=${encodeURIComponent(handle)}` : path;
}

export function terminalRefDisplayLabel(r: TerminalRef): string {
  if (r.kind === 'windowId') return formatWindowId(r.windowId);
  try {
    const parsed = parseMuxRef(r.ref);
    return `${parsed.workspace}:${parsed.window}`;
  } catch {
    return r.ref;
  }
}

/**
 * Pane to show after a window was respawned: the old pane when `sessions` (which must be fetched
 * after the respawn) lists the window with that many panes, otherwise pane 1 - a respawned window can come back with fewer panes, and an
 * ordinal that no longer exists would surface as a generic "window gone" error.
 */
export function resolveRespawnedPane(oldPane: number, sessions: Session[] | undefined, windowId: number): number {
  const win = sessions?.flatMap((s) => s.windows).find((w) => w.windowId === windowId);
  return win && oldPane <= win.panes.length ? oldPane : 1;
}

/**
 * The ref a terminal tab is re-pointed at after its window was respawned. Always windowId form:
 * a window's tmux_target / misao handle is not a MuxRef, so a `ref` tab built from it can never
 * connect. The old tab's pane ordinal is kept only when post-respawn `sessions` list it for the window (else 1).
 */
export function retargetedTerminalRef(oldTabId: string, serverName: string, windowId: number, sessions?: Session[]): TerminalRef {
  const old = parseTerminalTabId(oldTabId);
  const pane = old && old.kind !== 'legacy' ? resolveRespawnedPane(old.pane, sessions, windowId) : 1;
  return { kind: 'windowId', serverName, windowId, pane };
}

export function terminalRefMatchesWindow(r: TerminalRef, windowId: number): boolean {
  return r.kind === 'windowId' && r.windowId === windowId;
}

export function isTabOfPane(tab: { type: string; serverName?: string; target?: string; terminalRef?: TerminalRef }, serverName: string, windowId: number, ordinal: number): boolean {
  if (tab.type !== 'terminal' || tab.serverName !== serverName) return false;
  if (tab.terminalRef?.kind === 'windowId' && tab.terminalRef.windowId === windowId && tab.terminalRef.pane === ordinal) return true;
  if (tab.target) {
    const m = tab.target.match(/^w(\d+)\.(\d+)$/);
    if (m && parseInt(m[1], 10) === windowId && parseInt(m[2], 10) === ordinal) return true;
  }
  return false;
}

type PaneDeleteTab = { id: string; type: string; serverName?: string; target?: string; terminalRef?: TerminalRef };

export function tabsToCloseAfterPaneDelete<T extends PaneDeleteTab>(
  tabs: T[],
  ctx: { serverName: string; windowId: number; ordinal: number; windowKind: MuxDriverKind | undefined },
): T[] {
  if (ctx.windowKind !== 'misao') return [];
  return tabs.filter((tab) => isTabOfPane(tab, ctx.serverName, ctx.windowId, ctx.ordinal));
}

/**
 * A TerminalRef that can actually be addressed: a positive integer windowId or a
 * non-empty ref string, plus a positive integer pane. Guards against callers that
 * hand an object (or nothing) where a windows.id was expected — such a ref would
 * otherwise become the tab id `…::w[object Object].1` and loop on /ws forever.
 */
function isParsableMuxRef(ref: string): boolean {
  try {
    parseMuxRef(ref);
    return true;
  } catch {
    return false;
  }
}

export function isValidTerminalRef(r: unknown): r is TerminalRef {
  if (!r || typeof r !== 'object') return false;
  const x = r as Partial<TerminalRef> & { windowId?: unknown; ref?: unknown };
  if (typeof x.serverName !== 'string' || !x.serverName) return false;
  if (typeof x.pane !== 'number' || !Number.isInteger(x.pane) || x.pane < 1) return false;
  if (x.kind === 'windowId') return typeof x.windowId === 'number' && Number.isInteger(x.windowId) && x.windowId > 0;
  if (x.kind === 'ref') return typeof x.ref === 'string' && x.ref.length > 0 && !x.ref.includes('[object ') && isParsableMuxRef(x.ref);
  return false;
}

/**
 * The tmux target string (`<session>:<window>.<pane>`) a TerminalRef currently maps to, or
 * null when it cannot be derived yet (windowId form whose window is not in `sessions`).
 * Consumers that still key off a tmux target (window-exists check, WindowStatusDropdown,
 * pane-loading-state fallback) use this instead of the `w<id>` placeholder connectPane stores.
 */
export function resolveTerminalTarget(r: TerminalRef, sessions: Session[] | undefined): string | null {
  if (r.kind === 'ref') {
    try {
      const muxRef = parseMuxRef(r.ref);
      // A misao ref carries a window id, not a name: take the name from sessions (null until the window is listed).
      if (muxRef.kind === 'misao') return findSessionWindow(sessions, (w) => sameMisaoWindow(w.ref, muxRef.window), r.pane);
      return paneTarget(tmuxTargetFromMuxRef(muxRef), sessions, (w) => w.ref === r.ref, r.pane);
    } catch {
      return null;
    }
  }
  return findSessionWindow(sessions, (w) => w.windowId === r.windowId, r.pane);
}

function sameMisaoWindow(ref: string, windowId: string): boolean {
  const parsed = parseMuxRef(ref);
  return parsed.kind === 'misao' && parsed.window === windowId;
}

/** `window` with the number of the pane at `ordinal`, or alone where no such pane is listed: an ordinal is never written as a number. */
function paneTarget(window: string, sessions: Session[] | undefined, match: (w: TmuxWindow) => boolean, ordinal: number): string {
  const pane = sessions?.flatMap((s) => s.windows).find(match)?.panes.find((p) => p.ordinal === ordinal);
  return pane ? `${window}.${pane.index}` : window;
}

function findSessionWindow(sessions: Session[] | undefined, match: (w: TmuxWindow) => boolean, ordinal: number): string | null {
  for (const sess of sessions ?? []) {
    const win = sess.windows.find(match);
    if (win) return paneTarget(`${sess.name}:${win.name}`, sessions, (w) => w === win, ordinal);
  }
  return null;
}

/**
 * Recover a TerminalRef from a persisted tab `target` when the tab carries no terminalRef: `w<id>` (what connectPane
 * stores for windowId tabs) → windowId form, a `<session>:<window>` target → resolved like a target string (it may
 * still be waiting for sessions / the server's mux kind), anything else → `none`.
 */
export function resolveTabTargetRef(serverName: string, target: string, ctx: TerminalTargetContext = {}): TargetResolution | { status: 'none' } {
  const m = /^w(\d+)(?:\.(\d+))?$/.exec(target);
  if (m) return { status: 'ready', ref: { kind: 'windowId', serverName, windowId: parseInt(m[1], 10), pane: m[2] ? parseInt(m[2], 10) : 1 } };
  if (target.includes(':')) return resolveTerminalRefFromTarget(serverName, target, ctx);
  return { status: 'none' };
}

export function terminalRefFromTabTarget(serverName: string, target: string, ctx: TerminalTargetContext = {}): TerminalRef | null {
  const r = resolveTabTargetRef(serverName, target, ctx);
  return r.status === 'ready' ? r.ref : null;
}

/**
 * The ref to register an untracked window with. A tmux server keeps the original behaviour (the ref is built from the
 * tmux target). Any other mux kind never gets a tmux ref synthesised: it uses the ref the terminal was opened with, or
 * the one the server reported in sessions, and is null (not registrable yet) when neither is available.
 */
export function resolveWindowRegistrationRef(opts: {
  muxKind: MuxDriverKind | undefined;
  target: string;
  terminalRef?: TerminalRef;
  sessions?: Session[];
}): string | null {
  const { muxKind, target, terminalRef, sessions } = opts;
  if (muxKind === 'tmux') {
    try { return formatMuxRef(muxRefFromTmuxTarget(stripPaneSuffix(target))); } catch { return null; }
  }
  // Unknown server kind: wait (null) rather than guess. A ref is adopted only when its kind matches the confirmed kind —
  // a legacy / persisted tab synthesises a tmux ref from its target before sessions arrive, even on a misao server.
  if (muxKind === undefined) return null;
  if (terminalRef?.kind === 'ref') {
    try {
      if (parseMuxRef(terminalRef.ref).kind === muxKind) return terminalRef.ref;
    } catch { /* unparseable: fall through to sessions */ }
  }
  return sessions ? findSessionWindowRef(sessions, target) : null;
}

/** The tab a just-registered window opens as: the id the registration API returned, never a ref rebuilt from the target. */
export function registeredWindowTerminalRef(serverName: string, windowId: number): TerminalRef {
  return { kind: 'windowId', serverName, windowId, pane: 1 };
}

/**
 * A window row's `muxRef` as the JSON string every ref consumer compares and sends. The server returns it as a MuxRef
 * object, so it must be normalised before any `===` against a TerminalRef / TmuxWindow ref string.
 */
export function muxRefJson(ref: MuxRef | undefined): string | undefined {
  return ref ? formatMuxRef(ref) : undefined;
}

/**
 * Whether a ref-form terminal tab shows the window a window row's `target` names. A tmux ref is compared with the ref
 * built from the target; a misao row stores `<workspace>:<window id>` (the target of a ref-only registration).
 * A window registered with a window-name target cannot be matched this way — it carries a windowId tab instead.
 */
export function refTabMatchesTarget(tabRef: string, target: string): boolean {
  try {
    const parsedRef = parseMuxRef(tabRef);
    const windowTarget = stripPaneSuffix(target);
    if (parsedRef.kind === 'misao') return windowTarget === `${parsedRef.workspace}:${parsedRef.window}`;
    return tabRef === formatMuxRef(muxRefFromTmuxTarget(windowTarget));
  } catch {
    return false;
  }
}

/**
 * What `POST /tasks/:id/windows` is sent for one window. tmux keeps the name-based target alone; every other mux kind must
 * identify the window by its ref (a name-only registration would be stored with a tmux-kind ref), and its target is the
 * ref's `<workspace>:<window>`. A non-tmux window without a resolved ref cannot be registered (null).
 */
export function taskWindowRegistration(opts: {
  muxKind: MuxDriverKind | undefined;
  target: string;
  ref: string | null | undefined;
}): { target: string; ref?: string } | null {
  const { muxKind, target, ref } = opts;
  if (muxKind === 'tmux') return { target };
  if (muxKind === undefined || !ref) return null;
  try {
    const parsed = parseMuxRef(ref);
    if (parsed.kind !== muxKind) return null;
    return { target: `${parsed.workspace}:${parsed.window}`, ref };
  } catch { return null; }
}
