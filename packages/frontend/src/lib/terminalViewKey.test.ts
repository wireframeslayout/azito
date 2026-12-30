import { describe, expect, it } from 'vitest';
import type { Session, Window } from '../pages/workspace/types';
import { findRegisteredWindow, terminalViewKey } from './terminalViewKey';
import type { TerminalRef } from './terminalRef';

const tmux = '{"kind":"tmux","workspace":"main","window":"w"}';
const misao = '{"kind":"misao","workspace":"main","window":"w_01J8ZQ4Y6H3N5C7B9D2F4G6K8M"}';
const byId = (pane = 1): TerminalRef => ({ kind: 'windowId', serverName: 'local', windowId: 7, pane });
const byRef = (ref: string, pane = 1): TerminalRef => ({ kind: 'ref', serverName: 'local', ref, pane });
const listed = (ref: string, windowId: number | null): Session[] => [{ name: 'main', windows: [{ index: 1, name: 'w', windowId, ref, panes: [] }] }] as never;
const row = (muxRef: string): Window => ({ id: 7, serverName: 'local', muxRef: JSON.parse(muxRef) }) as never;

describe('the same terminal', () => {
  it('is one for two panes of a tmux window, and two for two panes of a misao window', () => {
    expect(terminalViewKey(byId(1), listed(tmux, 7), undefined)).toBe(terminalViewKey(byId(2), listed(tmux, 7), undefined));
    expect(terminalViewKey(byId(1), listed(misao, 7), undefined)).not.toBe(terminalViewKey(byId(2), listed(misao, 7), undefined));
  });

  it('is one for a window opened by its number and by its name, from the listing or from its row', () => {
    expect(terminalViewKey(byRef(tmux), listed(tmux, 7), undefined)).toBe(terminalViewKey(byId(), listed(tmux, 7), undefined));
    expect(terminalViewKey(byRef(tmux), undefined, row(tmux))).toBe(terminalViewKey(byId(), undefined, row(tmux)));
  });

  it('goes by the name while no number is known, and counts no pane until the window is known to be misao', () => {
    expect(terminalViewKey(byRef(tmux, 2), listed(tmux, null), undefined)).toBe(terminalViewKey(byRef(tmux, 1), undefined, undefined));
    expect(terminalViewKey(byId(1), undefined, undefined)).toBe(terminalViewKey(byId(2), undefined, undefined));
  });

  it('keeps servers apart', () => {
    expect(terminalViewKey({ ...byId(), serverName: 'other' }, undefined, undefined)).not.toBe(terminalViewKey(byId(), undefined, undefined));
  });
});

describe('the registered window of a terminal', () => {
  it('is found by its number or its ref, on its own server only', () => {
    expect(findRegisteredWindow(byId(), [row(tmux)])?.id).toBe(7);
    expect(findRegisteredWindow(byRef(tmux), [row(tmux)])?.id).toBe(7);
    expect(findRegisteredWindow({ ...byId(), serverName: 'other' }, [row(tmux)])).toBeUndefined();
  });
});
