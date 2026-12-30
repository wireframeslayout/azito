import type { Session, Window } from '../pages/workspace/types';
import { refKindOf } from './sessionKind';
import { muxRefJson, type TerminalRef } from './terminalRef';

/** The row among `windows` that a terminal shows: by its number, or by its ref. */
export function findRegisteredWindow(ref: TerminalRef, windows: readonly Window[]): Window | undefined {
  return windows.find((w) => w.serverName === ref.serverName
    && (ref.kind === 'windowId' ? w.id === ref.windowId : muxRefJson(w.muxRef) === ref.ref));
}

/**
 * What is the same terminal has the same string. The window goes by its number where one is known, else by its ref (its
 * name). The pane counts only on misao: tmux draws every pane of a window at one size, and so does what is not yet known
 * to be misao.
 */
export function terminalViewKey(ref: TerminalRef, sessions: readonly Session[] | undefined, row: Window | undefined): string {
  const listed = sessions?.flatMap((session) => session.windows)
    .find((w) => (ref.kind === 'windowId' ? w.windowId === ref.windowId : w.ref === ref.ref));
  const windowId = listed?.windowId ?? row?.id ?? (ref.kind === 'windowId' ? ref.windowId : null);
  const muxRef = listed?.ref ?? muxRefJson(row?.muxRef) ?? (ref.kind === 'ref' ? ref.ref : undefined);
  const window = windowId !== null ? `w${windowId}` : `ref:${muxRef}`;
  const pane = refKindOf(muxRef) === 'misao' ? `.${ref.pane}` : '';
  return `terminal:${ref.serverName}::${window}${pane}`;
}
